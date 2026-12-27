import { sendPaid, type PaidMetadata } from "./opsTelemetry";
import { DurableObject } from "cloudflare:workers";
import { randomBytes, createHmac, timingSafeEqual } from "node:crypto";
import { Buffer } from "node:buffer";
import { ids, leiType, yes, type Row, type Register } from "./templates";
import { country } from "./verifier";
import { validateCanonicalLei } from "./lei";
import type { compile } from "./compiler";
export const secret = () => randomBytes(24).toString("hex");
type Entry = { v: string };
type Invite = {
  expires: number;
  used: boolean;
  contractRef: string;
  serviceCode: string;
  providerId: string;
};
export type Supplier = {
  legalName: string;
  lei: string;
  parentLei?: string;
  country: string;
  locationOfDataStorage: string;
  locationOfDataProcessing: string;
  subcontractors?: { legalName: string; lei: string; country: string }[];
};
type Outcome = { error: string; status: number } | { ok: true };
export class DoraWorkspaceDO extends DurableObject<Env> {
  // A response cookie cannot suppress parallel requests already in flight.
  // Hold only the telemetry decision, never the redirect. Keep hashes in memory only.
  private pendingPlans = new Map<string, string>();
  async isolatedCheckout(actor: string, route: string) {
    const pending = this.pendingPlans.get(actor);
    if (pending !== undefined) {
      if (pending !== route) this.pendingPlans.set(actor, "");
      return false;
    }
    this.pendingPlans.set(actor, route);
    await new Promise((resolve) => setTimeout(resolve, 350));
    const isolated = this.pendingPlans.get(actor) === route;
    this.pendingPlans.delete(actor);
    return isolated;
  }

  private sql = this.ctx.storage.sql;
  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    this.sql.exec(
      "CREATE TABLE IF NOT EXISTS state(k TEXT PRIMARY KEY,v TEXT NOT NULL)",
    );
  }
  private get<T>(k: string): T | undefined {
    const row = this.sql
      .exec<Entry>("SELECT v FROM state WHERE k=?", k)
      .toArray()[0];
    return row && JSON.parse(row.v);
  }
  private put(k: string, v: unknown) {
    this.sql.exec(
      "INSERT OR REPLACE INTO state VALUES(?,?)",
      k,
      JSON.stringify(v),
    );
  }
  // One object per Polar grant. Duplicate and older deliveries cannot undo revocation.
  recordGrant(
    at: string | number,
    granted: boolean,
    license?: string,
    billing?: string,
    benefit?: string,
  ) {
    // Legacy records and in-flight RPCs use numeric milliseconds. JSON stores
    // nanoseconds as a decimal string to avoid losing precision.
    const nanos = (value: string | number) =>
      typeof value === "number" ? BigInt(value) * 1_000_000n : BigInt(value);
    const incoming = nanos(at);
    const prior = this.get<{ at: string | number; granted: boolean }>("grant");
    if (prior) {
      const previous = nanos(prior.at);
      // Backfill a replay of a matching legacy event without changing its status.
      if (previous === incoming && prior.granted === granted) {
        if (license && !this.get("license")) this.put("license", license);
        if (billing && !this.get("billing")) this.put("billing", billing);
        return;
      }
      if (
        previous > incoming ||
        (previous === incoming && (!prior.granted || granted))
      )
        return;
    }
    if (benefit) this.put("benefit", benefit);
    this.put("grant", { at: incoming.toString(), granted });
    if (license) this.put("license", license);
    if (billing) this.put("billing", billing);
  }
  linkLicense(grant: string, at: string) {
    const prior = this.get<{ at: string; grant: string }>("link");
    if (!prior || BigInt(at) > BigInt(prior.at))
      this.put("link", { grant, at });
  }
  linkedGrant() {
    return this.get<{ grant: string }>("link")?.grant ?? null;
  }
  entitlement(license: string) {
    return {
      granted:
        !!this.get<{ granted: boolean }>("grant")?.granted &&
        this.get<string>("license") === license,
      benefit: this.get<string>("benefit") ?? null,
      billing: this.get<string>("billing") ?? null,
    };
  }
  // A late refund of an earlier renewal must not cancel a newer paid period.
  async recordOrder(
    order: string,
    created: string,
    refunded: boolean,
    limit?: 1 | 10,
    payment?: PaidMetadata,
  ) {
    const last = this.get<{ created: string; refunded: boolean }>("latest");
    // One-time order dates are immutable. A refund always wins.
    if (limit && last && (last.refunded || !refunded)) return;
    if (
      !limit &&
      last &&
      (BigInt(created) < BigInt(last.created) ||
        (created === last.created && last.refunded))
    )
      return;
    this.put("latest", { created, refunded });
    if (limit) {
      const expiry = new Date(Number(BigInt(created) / 1000000n));
      const month = expiry.getUTCMonth();
      expiry.setUTCFullYear(expiry.getUTCFullYear() + 1);
      if (expiry.getUTCMonth() !== month) expiry.setUTCDate(0);
      this.put("pass", { limit, expires: expiry.getTime() });
    }
    const key = "paid:" + order;
    if (refunded || !payment || this.get(key)) return;
    // No await between checking the order, queueing it and scheduling delivery.
    // Existing true markers represent already counted orders.
    this.put(key, payment);
    await this.ctx.storage.setAlarm(Date.now() + 1000);
  }
  // Synchronous so concurrent exports cannot exceed the order's allocation.
  passAccess(leis: string[] = []) {
    const pass = this.get<{ limit: 1 | 10; expires: number }>("pass");
    if (!pass || this.refunded() || Date.now() >= pass.expires) return false;
    if (leis.length) {
      const used = new Set(this.get<string[]>("leis") ?? []);
      for (const lei of leis) {
        used.add(lei);
        if (used.size > pass.limit) return false;
      }
      this.put("leis", [...used]);
    }
    return pass;
  }
  refunded() {
    return this.get<{ refunded: boolean }>("latest")?.refunded ?? false;
  }
  reserve(kind: "ai" | "compile" | "mcp", pro: boolean) {
    const k = kind + new Date().toISOString().slice(0, 7),
      used = this.get<number>(k) ?? 0;
    if (
      used >=
      (kind === "mcp"
        ? pro
          ? 10000
          : 100
        : pro
          ? kind === "ai"
            ? 100
            : Infinity
          : 2)
    )
      return false;
    this.put(k, used + 1);
    return true;
  }
  async startCheckout(route: string, workspace: string) {
    this.put("checkout", { route, workspace });
    await this.ctx.storage.setAlarm(Date.now() + 7 * 86400000);
  }
  checkout() {
    return this.get<{ route: string; workspace: string }>("checkout");
  }
  // Only signed Polar events write receipt state. Never return license data.
  recordReceipt(refunded: boolean, order: string) {
    if (this.get("receipt") !== "refunded") {
      this.put("receipt", refunded ? "refunded" : "paid");
      this.put("order", order);
    }
  }
  receiptStatus() {
    // Existing one-time purchases already have signed billing state.
    if (this.get("pass")) return this.refunded() ? "refunded" : "paid";
    return this.get<string>("receipt") ?? "pending";
  }
  async store(file: ReturnType<typeof compile>, owner: string) {
    this.put("owner", owner);
    this.put("name", file.filename);
    for (let i = 0; i < file.base64.length; i += 500000)
      this.put("part" + i, file.base64.slice(i, i + 500000));
    this.put("length", file.base64.length);
    await this.ctx.storage.setAlarm(Date.now() + 86400000);
  }
  download(owner?: string) {
    if (!owner || this.get("owner") !== owner) return null;
    const filename = this.get<string>("name");
    if (!filename) return null;
    let base64 = "";
    for (let i = 0; i < this.get<number>("length")!; i += 500000)
      base64 += this.get<string>("part" + i);
    return { filename, base64 };
  }
  async alarm() {
    // Zip expiry and billing use separate object names in this namespace.
    if (this.get("name") || this.get("checkout")) {
      // deleteAll drops the table while this instance can still serve downloads.
      this.sql.exec("DELETE FROM state");
      return;
    }
    const pending = this.sql
      // Legacy "pending" strings have no verifiable order or amount.
      .exec<{ k: string; v: string }>(
        "SELECT k,v FROM state WHERE k GLOB 'paid:*' AND json_type(v)='object' LIMIT 10",
      )
      .toArray();
    if (!pending.length) return;
    // Rearm before network I/O. An extra wake after success is harmless and
    // avoids cancelling a concurrent renewal's alarm.
    await this.ctx.storage.setAlarm(Date.now() + 60_000);
    for (const { k, v } of pending) {
      if (!(await sendPaid(JSON.parse(v)))) break;
      this.put(k, true);
    }
  }
  badge(period?: string) {
    if (period) this.put("period", period);
    return this.get<string>("period") ?? null;
  }
  signingKey() {
    const key = this.get<string>("secret");
    if (key) return key;
    const generated = secret();
    this.put("secret", generated);
    return generated;
  }
  register() {
    return this.get<Register>("register") ?? null;
  }
  private sign(id: string) {
    return createHmac("sha256", this.signingKey())
      .update(id)
      .digest("hex");
  }
  invite(r: Register, contractRef: string, serviceCode: string) {
    const line = r.tables[ids[4]].find(
      (x) => x.contractRef === contractRef && x.serviceCode === serviceCode,
    );
    if (!line) return null;
    const id = secret(),
      expires = Date.now() + 7 * 86400000;
    const previous = this.register();
    if (previous && JSON.stringify(previous) !== JSON.stringify(r)) {
      this.sql.exec("DELETE FROM state WHERE length(k)=48");
    }
    this.put("register", r);
    this.put(id, {
      expires,
      contractRef,
      serviceCode,
      providerId: line.providerId,
      used: false,
    });
    return { token: id + "." + this.sign(id), expires };
  }
  private lookup(token: string) {
    const [id, sig] = token.split(".");
    if (
      !/^[a-f0-9]{48}\.[a-f0-9]{64}$/.test(token) ||
      !timingSafeEqual(Buffer.from(sig), Buffer.from(this.sign(id)))
    )
      return;
    const v = this.get<Invite>(id);
    if (v && !v.used && v.expires > Date.now()) return v;
  }
  available(token: string) {
    return !!this.lookup(token);
  }
  submit(token: string, data: Supplier): Outcome {
    const v = this.lookup(token);
    if (!v)
      return { error: "Invalid, used or expired invitation.", status: 410 };
    const {
      lei,
      parentLei,
      locationOfDataProcessing,
      locationOfDataStorage,
      subcontractors = [],
    } = data;
    if (!Array.isArray(subcontractors))
      return { error: "Expected subcontractor list.", status: 422 };
    const people = [data, ...subcontractors];
    if (
      !Array.isArray(subcontractors) ||
      people.some(
        (p) =>
          typeof p.legalName !== "string" ||
          !p.legalName.trim() ||
          !validateCanonicalLei(p.lei).valid ||
          !country(p.country),
      ) ||
      new Set(people.map((x) => x.lei)).size !== people.length ||
      (parentLei && !validateCanonicalLei(parentLei).valid) ||
      !country(locationOfDataProcessing) ||
      !country(locationOfDataStorage)
    )
      return {
        error: "Check each legal name, unique LEI checksum and eba_GA country.",
        status: 422,
      };
    const r = this.register()!,
      { contractRef, serviceCode, providerId } = v;
    const matches = (x: Row) =>
      x.contractRef === contractRef &&
      x.serviceCode === serviceCode &&
      x.providerId === providerId;
    const lines = r.tables[ids[4]].filter(matches);
    if (!lines.length)
      return { error: "Service changed. Request a fresh link.", status: 409 };
    const providers = r.tables[ids[10]];
    for (const p of people) {
      const existing = providers.find((x) => x.providerId === p.lei);
      if (
        existing &&
        p.lei !== providerId &&
        existing.legalName !== p.legalName
      )
        return {
          error: "Provider identity conflict. Contact the register owner.",
          status: 409,
        };
      if (!existing || p.lei === providerId) {
        const record = {
          providerId: p.lei,
          idType: leiType,
          legalName: p.legalName,
          latinName: p.legalName,
          country: p.country,
          providerType: "eba_CT:x212",
          parentId: (p === data && parentLei) || p.lei,
          parentType: leiType,
        };
        if (existing) Object.assign(existing, record);
        else providers.push(record);
      }
    }
    for (const x of lines)
      Object.assign(x, {
        providerId: lei,
        idType: leiType,
        storage: yes,
        locationOfDataStorage,
        locationOfDataProcessing,
      });
    for (const x of r.tables[ids[13]].filter(matches))
      Object.assign(x, { providerId: lei, idType: leiType });
    if (
      !r.tables[ids[4]].some(
        (x) => x.contractRef === contractRef && x.providerId === providerId,
      )
    )
      for (const x of r.tables[ids[7]])
        if (x.contractRef === contractRef && x.providerId === providerId)
          Object.assign(x, { providerId: lei, idType: leiType });
    const previous = r.tables[ids[11]];
    const removed = new Set([providerId]);
    const same = (x: Row) =>
      x.contractRef === contractRef && x.serviceCode === serviceCode;
    for (const x of previous.filter(same).sort((a, b) => +a.rank - +b.rank))
      if (removed.has(x.recipientId)) removed.add(x.providerId);
    const chain = previous.filter(
      (x) => !same(x) || !removed.has(x.providerId),
    );
    if (
      chain.some((x) => same(x) && people.some((p) => p.lei === x.providerId))
    )
      return { error: "Supplier already belongs to this chain.", status: 409 };
    r.tables[ids[11]] = chain.concat(
      people.map((p, i) => ({
        contractRef,
        serviceCode,
        providerId: p.lei,
        idType: leiType,
        rank: i ? "2" : "1",
        recipientId: i ? lei : "",
        recipientType: i ? leiType : "",
      })),
    );
    return this.ctx.storage.transactionSync(() => {
      this.put("register", r);
      this.put(token.split(".")[0], { ...v, used: true });
      return { ok: true } as const;
    });
  }
}
