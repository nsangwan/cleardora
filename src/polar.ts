import { shouldSkipOpsFetch } from "./opsTelemetry";
import { hash } from "./compiler";

export const receiptId = (id: unknown): id is string =>
  typeof id === "string" && /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i.test(id);

const validId = (id: unknown): id is string =>
  typeof id === "string" && /^[\w-]{1,128}$/.test(id);

function excludedPayment(source: Record<string, unknown> | undefined) {
  return (
    !!source &&
    (source.is_test ||
      source.test ||
      source.sandbox ||
      source.environment === "sandbox" ||
      source.environment === "test" ||
      source.discount_percentage === 100 ||
      source.discount_percentage === "100")
  );
}

function billingKey(data: { subscription_id?: unknown; order_id?: unknown }) {
  if (validId(data.subscription_id))
    return "subscription:" + hash(data.subscription_id);
  if (validId(data.order_id)) return "order:" + hash(data.order_id);
}

// Polar authenticates the bearer. Only its validated key ID may select a grant.
export async function grantAllows(
  env: Env & { POLAR_WEBHOOK_SECRET?: string },
  id: unknown,
  benefit: unknown,
) {
  if (!validId(id) || !validId(benefit)) return false;
  const legacy = benefit === env.POLAR_BENEFIT_ID;
  const license = hash(id);
  const grant = await env.DORA_DO.getByName("license:" + license).linkedGrant();
  // Before endpoint setup, preserve online validation for existing customers.
  // Once enabled, incomplete or pending webhook writes cannot confer access.
  if (!grant) return legacy && !env.POLAR_WEBHOOK_SECRET?.trim();
  const state = await env.DORA_DO.getByName("polar:" + grant).entitlement(
    license,
  );
  if (
    !state.granted ||
    (state.benefit ? state.benefit !== hash(benefit) : !legacy)
  )
    return false;
  if (state.billing?.startsWith("order:")) {
    const pass = await env.DORA_DO.getByName(state.billing).passAccess();
    return pass && { ...pass, billing: state.billing };
  }
  return (
    legacy &&
    (!state.billing || !(await env.DORA_DO.getByName(state.billing).refunded()))
  );
}
const encoder = new TextEncoder();
const events = new Set([
  "benefit_grant.created",
  "benefit_grant.updated",
  "benefit_grant.cycled",
  "benefit_grant.revoked",
]);

function reply(status: number) {
  return new Response(null, {
    status,
    headers: {
      "Cache-Control": "no-store",
      ...(status === 405 ? { Allow: "POST" } : {}),
    },
  });
}

export async function readBody(req: Request, limit = 256 * 1024) {
  if (Number(req.headers.get("content-length")) > limit) return reply(413);
  const reader = req.body?.getReader();
  if (!reader) return new Uint8Array();
  let bytes = new Uint8Array(Math.min(limit, 16384));
  let size = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (size + value.length > limit) {
        void reader.cancel().catch(() => {});
        return reply(413);
      }
      if (size + value.length > bytes.length) {
        const next = new Uint8Array(
          Math.min(limit, Math.max(bytes.length * 2, size + value.length)),
        );
        next.set(bytes);
        bytes = next;
      }
      bytes.set(value, size);
      size += value.length;
    }
    return bytes.subarray(0, size);
  } catch {
    return reply(400);
  } finally {
    reader.releaseLock();
  }
}

async function verified(headers: Headers, body: Uint8Array, secret?: string) {
  const id = headers.get("webhook-id");
  const ts = headers.get("webhook-timestamp");
  const signatures = headers.get("webhook-signature");
  const key = secret?.trim();
  if (
    !key ||
    !id ||
    !/^[\w-]{1,128}$/.test(id) ||
    !ts ||
    !/^\d+$/.test(ts) ||
    Math.abs(Math.floor(Date.now() / 1000) - Number(ts)) > 300 ||
    !signatures ||
    signatures.length > 1024
  )
    return false;
  try {
    const keys = [encoder.encode(key)];
    if (key.startsWith("whsec_")) {
      // Current Standard Webhooks keys are decoded. Legacy Polar endpoints
      // used the entire prefixed string as UTF-8 instead.
      try {
        const decoded = Uint8Array.from(atob(key.slice(6)), (c) =>
          c.charCodeAt(0),
        );
        if (decoded.length) keys.unshift(decoded);
      } catch {
        // A raw signing secret can also begin with this prefix.
      }
    }
    const candidates = signatures
      .split(/\s+/)
      .filter((sig) => /^v1,[A-Za-z0-9+/]{43}=$/.test(sig))
      .map((sig) => encoder.encode(sig.slice(3)));
    if (!candidates.length) return false;
    const prefix = encoder.encode(`${id}.${ts}.`);
    const message = new Uint8Array(prefix.length + body.length);
    message.set(prefix);
    message.set(body, prefix.length);
    for (const raw of keys) {
      const hmac = await crypto.subtle.importKey(
        "raw",
        raw,
        { name: "HMAC", hash: "SHA-256" },
        false,
        ["sign"],
      );
      const mac = await crypto.subtle.sign("HMAC", hmac, message);
      const expected = encoder.encode(
        btoa(String.fromCharCode(...new Uint8Array(mac))),
      );
      if (
        candidates.some((sig) => crypto.subtle.timingSafeEqual(expected, sig))
      )
        return true;
    }
    return false;
  } catch {
    return false;
  }
}

function eventNanoseconds(timestamp: unknown): bigint | null {
  if (typeof timestamp !== "string") return null;
  const match =
    /^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2})(?:\.(\d{1,9}))?(Z|[+-]\d{2}:?\d{2})$/i.exec(
      timestamp,
    );
  if (!match) return null;
  // Parse only whole seconds so Date cannot truncate the fractional part.
  const milliseconds = Date.parse(match[1] + match[3]);
  if (!Number.isFinite(milliseconds)) return null;
  return (
    BigInt(milliseconds) * 1_000_000n + BigInt((match[2] ?? "").padEnd(9, "0"))
  );
}

export async function polarWebhook(
  req: Request,
  env: Pick<
    Env,
    | "DORA_DO"
    | "POLAR_PRODUCT_ID"
    | "POLAR_PASS_199_PRODUCT_ID"
    | "POLAR_ADVISOR_499_PRODUCT_ID"
  > & {
    POLAR_WEBHOOK_SECRET?: string;
    POLAR_BENEFIT_ID?: string;
  },
) {
  if (req.method !== "POST") return reply(405);
  const bytes = await readBody(req);
  if (bytes instanceof Response) return bytes;
  if (!(await verified(req.headers, bytes, env.POLAR_WEBHOOK_SECRET)))
    return reply(401);

  let event;
  try {
    event = JSON.parse(
      new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes),
    );
  } catch {
    return reply(400);
  }
  if (typeof event?.type !== "string") return reply(400);
  const { data, timestamp } = event;
  const product = data?.product_id ?? data?.product?.id;
  const limit =
    product && product === env.POLAR_PASS_199_PRODUCT_ID
      ? 1
      : product && product === env.POLAR_ADVISOR_499_PRODUCT_ID
        ? 10
        : undefined;
  if (
    event.type === "order.created" ||
    event.type === "order.paid" ||
    event.type === "order.refunded"
  ) {
    if (!env.POLAR_PRODUCT_ID) return reply(503);
    if (!product || (!limit && product !== env.POLAR_PRODUCT_ID))
      return reply(200);
    const created = eventNanoseconds(data.created_at);
    if (!validId(data.id) || created === null) return reply(400);
    const refunded = event.type === "order.refunded";
    if (
      refunded
        ? data.status !== "refunded"
        : data.status !== "paid" ||
          data.paid !== true ||
          !(data.total_amount > 0)
    )
      return reply(200);
    // Raw Polar order events carry the order itself in data. Keep the
    // telemetry decision separate from entitlement and refund processing.
    const payment =
      !refunded &&
      Number.isSafeInteger(data.total_amount) &&
      !excludedPayment(event) &&
      !excludedPayment(data) &&
      !excludedPayment(data.metadata) &&
      !excludedPayment(data.discount) &&
      req.headers.get("x-preview") !== "1" &&
      !shouldSkipOpsFetch(req)
        ? { order_id: data.id, totalAmountCents: data.total_amount }
        : undefined;
    const billing = limit
      ? "order:" + hash(data.id)
      : billingKey({ ...data, order_id: data.id })!;
    try {
      await env.DORA_DO.getByName(billing).recordOrder(
        hash(data.id),
        created.toString(),
        refunded,
        limit,
        payment,
      );
      const order = hash(data.id);
      const receipt = (kind: string, id: string) =>
        env.DORA_DO.getByName(kind + ":" + hash(id.toLowerCase()));
      if (receiptId(data.id))
        await receipt("order", data.id).recordReceipt(refunded, order);
      if (receiptId(data.checkout_id))
        await receipt("polar-checkout", data.checkout_id).recordReceipt(refunded, order);
      const ref = data.metadata?.reference_id ?? data.reference_id;
      if (receiptId(ref)) {
        const checkout = receipt("reference", ref);
        const route = limit === 1 ? "filing-pass" : limit === 10 ? "advisor-pass" : "pro";
        if ((await checkout.checkout())?.route === "/checkout/" + route)
          await checkout.recordReceipt(refunded, order);
      }
      return reply(200);
    } catch {
      return reply(503);
    }
  }
  if (!events.has(event.type)) return reply(200);
  if (product != null && !limit && product !== env.POLAR_PRODUCT_ID)
    return reply(200);
  if (!env.POLAR_BENEFIT_ID) return reply(503);
  if (typeof data?.benefit_id !== "string") return reply(400);
  // Polar can omit product_id on grants. Only signed paid orders unlock passes.
  const oneTime = validId(data.order_id) && !data.subscription_id;
  if (limit && !oneTime) return reply(400);
  if (!oneTime && data.benefit_id !== env.POLAR_BENEFIT_ID) return reply(200);
  const at = eventNanoseconds(timestamp);
  if (
    at === null ||
    !validId(data.id) ||
    typeof data.is_granted !== "boolean" ||
    typeof data.is_revoked !== "boolean"
  )
    return reply(400);
  const granted =
    event.type !== "benefit_grant.revoked" &&
    data.is_granted &&
    !data.is_revoked;
  try {
    const grant = hash(data.id);
    const keyId =
      data.properties?.license_key_id ??
      (!granted ? data.previous_properties?.license_key_id : undefined);
    const license = validId(keyId) ? hash(keyId) : undefined;
    await env.DORA_DO.getByName("polar:" + grant).recordGrant(
      at.toString(),
      granted,
      license,
      billingKey(data),
      hash(data.benefit_id),
    );
    if (license)
      await env.DORA_DO.getByName("license:" + license).linkLicense(
        grant,
        at.toString(),
      );
    return reply(200);
  } catch {
    return reply(503);
  }
}
