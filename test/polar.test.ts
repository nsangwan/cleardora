import * as runtime from "../src/telemetryRuntime";
import {
  createExecutionContext,
  waitOnExecutionContext,
} from "cloudflare:test";
import { sample } from "../src/samples";
import * as ops from "../src/opsTelemetry";
import worker from "../src/index";
import { vi, afterEach, describe, expect, it } from "vitest";
import { env, exports } from "cloudflare:workers";
import { runDurableObjectAlarm, runInDurableObject } from "cloudflare:test";
import { createHmac, randomBytes } from "node:crypto";
import { polarWebhook } from "../src/polar";
import { compile, hash } from "../src/compiler";

const url = "https://cleardora.pistacks.com/api/webhooks/polar";
const key = randomBytes(32);
const bindings = {
  ...env,
  POLAR_WEBHOOK_SECRET: "whsec_" + key.toString("base64"),
  POLAR_BENEFIT_ID: "benefit",
};
function signed(body: string, offset = 0, sent = body, signingKey = key) {
  const ts = Math.floor(Date.now() / 1000) + offset;
  const mac = createHmac("sha256", signingKey)
    .update("delivery." + ts + "." + body)
    .digest("base64");
  return new Request(url, {
    method: "POST",
    body: sent,
    headers: {
      "webhook-id": "delivery",
      "webhook-timestamp": String(ts),
      "webhook-signature":
        "v1," + Buffer.alloc(32).toString("base64") + " v1," + mac,
    },
  });
}
describe("Polar webhook", () => {
  it("serves health and restricts webhook methods", async () => {
    expect((await exports.default.fetch(new URL("/health", url))).status).toBe(
      200,
    );
    for (const method of ["GET", "HEAD"]) {
      const res = await exports.default.fetch(url, { method });
      expect(res.status).toBe(405);
      expect(res.headers.get("Allow")).toBe("POST");
    }
  });
  it("rejects unsigned, unconfigured, altered and expired requests", async () => {
    expect(
      (await exports.default.fetch(url, { method: "POST", body: "{}" })).status,
    ).toBe(401);
    expect((await polarWebhook(signed("{}"), env)).status).toBe(401);
    for (const req of [
      signed("{}", 0, "{} "),
      signed("{}", -301),
      signed("{}", 310),
    ])
      expect((await polarWebhook(req, bindings)).status).toBe(401);
  });
  it.each(["polar_raw_€", "whsec_raw-utf8", bindings.POLAR_WEBHOOK_SECRET])(
    "accepts raw UTF-8 signatures and acknowledges unrelated events",
    async (secret) => {
      for (const event of [
        { type: "unknown.event" },
        { type: "order.paid", data: { product_id: "other" } },
        { type: "benefit_grant.created", data: { product_id: "other" } },
      ]) {
        const body = JSON.stringify(event);
        const req = signed(body, 0, body, Buffer.from(secret));
        expect(
          (
            await polarWebhook(req, {
              ...bindings,
              POLAR_WEBHOOK_SECRET: secret,
            })
          ).status,
        ).toBe(200);
      }
    },
  );
  it("bounds streamed bytes before authentication", async () => {
    const bytes = new Uint8Array(256 * 1024 + 1);
    const body = new ReadableStream<Uint8Array>({
      start(c) {
        c.enqueue(bytes.slice(0, -1));
        c.enqueue(bytes.slice(-1));
        c.close();
      },
    });
    expect(
      (await polarWebhook(new Request(url, { method: "POST", body }), bindings))
        .status,
    ).toBe(413);
    expect(
      (await exports.default.fetch(url, { method: "POST", body: bytes }))
        .status,
    ).toBe(413);
  });
  function grantFixture() {
    const id = crypto.randomUUID();
    const stub = env.DORA_DO.getByName("polar:" + hash(id));
    const read = () =>
      runInDurableObject(stub, (_, state) =>
        state.storage.sql
          .exec<{ v: string }>("SELECT v FROM state WHERE k='grant'")
          .toArray()
          .map((row) => JSON.parse(row.v)),
      );
    const send = async (
      active: boolean,
      benefit = "benefit",
      timestamp = active ? "2026-01-01T00:00:00Z" : "2026-01-02T00:00:00Z",
    ) => {
      const event = {
        type: active ? "benefit_grant.created" : "benefit_grant.revoked",
        timestamp,
        data: {
          id,
          benefit_id: benefit,
          is_granted: active,
          is_revoked: !active,
          label: "€",
        },
      };
      expect(
        (
          await polarWebhook(
            signed(JSON.stringify(event, null, 2) + "\n"),
            bindings,
          )
        ).status,
      ).toBe(200);
    };
    return { read, send, stub };
  }

  it("orders new events against legacy millisecond records", async () => {
    const { read, send, stub } = grantFixture();
    const at = Date.parse("2026-01-01T00:00:00.001Z");
    await runInDurableObject(stub, (_, state) => {
      state.storage.sql.exec(
        "INSERT INTO state VALUES('grant', ?)",
        JSON.stringify({ at, granted: false }),
      );
    });
    await send(true, "benefit", "2026-01-01T00:00:00.000999999Z");
    expect(await read()).toMatchObject([{ granted: false }]);
    await send(true, "benefit", "2026-01-01T00:00:00.001000001Z");
    expect(await read()).toMatchObject([{ granted: true }]);
  });

  it.each([
    ["000900Z", "000100Z", true],
    ["000000002Z", "000000001Z", true],
    ["000100Z", "000100000+00:00", false],
    ["000100Z", "000100001Z", false],
  ] as const)(
    "orders grant %s and revocation %s in either delivery order",
    async (grant, revoke, expected) => {
      for (const first of [true, false]) {
        const { read, send } = grantFixture();
        for (const active of [first, !first]) {
          await send(
            active,
            "benefit",
            "2026-01-01T00:00:00." + (active ? grant : revoke),
          );
        }
        expect(await read()).toMatchObject([{ granted: expected }]);
      }
    },
  );

  it("authenticates exact UTF-8 bytes and persists only matching grants with replay protection", async () => {
    const { read, send } = grantFixture();
    await send(true, "other");
    expect(await read()).toEqual([]);
    await send(true);
    expect(await read()).toMatchObject([{ granted: true }]);
    await send(false);
    await send(false);
    await send(true);
    expect(await read()).toMatchObject([{ granted: false }]);
  });
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function request(
  path: string,
  body?: unknown,
  bearer = "",
  bindingsOverride: Env & { POLAR_WEBHOOK_SECRET?: string } = env,
) {
  return worker.fetch(
    new Request(new URL(path, url), {
      method: body === undefined ? "GET" : "POST",
      headers: bearer ? { Authorization: "Bearer " + bearer } : {},
      body: typeof body === "string" ? body : JSON.stringify(body),
    }),
    bindingsOverride,
    createExecutionContext(),
  );
}

it("rejects Polar redirects without forwarding the license or accepting a grant", async () => {
  const validate = vi.fn(async () =>
    Response.redirect("https://example.org/", 307),
  );
  vi.stubGlobal("fetch", validate);
  for (const path of ["/api/license", "/api/v1/entitlement"]) {
    const response = await request(path, {}, "dummy");
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ pro: false });
    expect(validate).toHaveBeenCalledWith(
      expect.any(String),
      expect.objectContaining({ redirect: "manual" }),
    );
  }
  expect(validate).toHaveBeenCalledTimes(2);
});

function customer() {
  const id = crypto.randomUUID(),
    license = crypto.randomUUID(),
    subscription_id = crypto.randomUUID();
  const validate = vi.fn(async () =>
    Response.json({
      organization_id: env.POLAR_ORGANIZATION_ID,
      benefit_id: env.POLAR_BENEFIT_ID,
      id: license,
      status: "granted",
    }),
  );
  vi.stubGlobal("fetch", validate);
  async function deliver(
    type: string,
    data: object,
    timestamp = "2026-01-01T00:00:00Z",
  ) {
    const response = await polarWebhook(
      signed(JSON.stringify({ type, data, timestamp })),
      { ...env, POLAR_WEBHOOK_SECRET: bindings.POLAR_WEBHOOK_SECRET },
    );
    expect(response.status).toBe(200);
  }
  const grant = (active: boolean) =>
    deliver(
      active ? "benefit_grant.created" : "benefit_grant.revoked",
      {
        id,
        subscription_id,
        benefit_id: env.POLAR_BENEFIT_ID,
        is_granted: active,
        is_revoked: !active,
        properties: active ? { license_key_id: license } : {},
      },
      active ? "2026-01-01T00:00:00Z" : "2026-01-02T00:00:00Z",
    );
  const order = (
    status: string,
    month = "01",
    product: string = env.POLAR_PRODUCT_ID,
  ) =>
    deliver(status === "paid" ? "order.paid" : "order.refunded", {
      id: id + month,
      created_at: `2026-${month}-01T00:00:00Z`,
      status,
      subscription_id,
      product_id: product,
      paid: true,
      total_amount: 14900,
    });
  const billing = env.DORA_DO.getByName(
    "subscription:" + hash(subscription_id),
  );
  return {
    orderId: id + "01",
    validate,
    grant,
    order,
    alarm: () => runDurableObjectAlarm(billing),
  };
}
const lookup = async () =>
  (
    await request(
      "/api/v1/entitlement",
      { email: "ignored@example.org" },
      "key",
    )
  ).json();

it("uses only scoped, live Bearer validation and bounds the lookup", async () => {
  const { validate } = customer();
  expect(
    (await request("/api/v1/entitlement", { grant_id: "anything" })).status,
  ).toBe(401);
  expect(
    (await request("/api/v1/entitlement", "x".repeat(1025), "key")).status,
  ).toBe(413);
  expect(validate).not.toHaveBeenCalled();
  for (const fields of [
    { organization_id: "wrong" },
    { benefit_id: "wrong" },
    { status: "revoked" },
    { expires_at: "2024-01-01" },
  ]) {
    validate.mockResolvedValueOnce(
      Response.json({
        id: "id",
        organization_id: env.POLAR_ORGANIZATION_ID,
        benefit_id: env.POLAR_BENEFIT_ID,
        status: "granted",
        ...fields,
      }),
    );
    expect(await lookup()).toEqual({ pro: false });
  }
  expect(await lookup()).toEqual({ pro: true });
});

it("enforces signed revocation across both license checks, REST and MCP exports despite stale validation", async () => {
  const { grant } = customer();
  await grant(true);
  for (const pro of [true, false]) {
    if (!pro) {
      await grant(false);
      await grant(true);
    }
    expect(await lookup()).toEqual({ pro });
    expect(await (await request("/api/license", {}, "key")).json()).toEqual({
      pro,
    });
    const register = sample(1);
    expect((await request("/api/compile", register, "key")).status).toBe(
      pro ? 200 : 402,
    );
    const rpc = await (
      await request(
        "/mcp",
        {
          id: 1,
          jsonrpc: "2.0",
          method: "tools/call",
          params: { name: "compile_dora_xbrl_csv", arguments: { register } },
        },
        "key",
      )
    ).json<any>();
    expect(rpc.result.isError).toBe(!pro);
    expect(!!rpc.result.structuredContent.downloadUrl).toBe(pro);
  }
});

it("blocks unmocked outbound traffic even after fetch mocks are restored", async () => {
  const response = await fetch("https://telemetry.invalid/v1/ingest");
  expect(response.status).toBe(503);
  expect(await response.text()).toBe("Test network disabled");
});

it("still expires ZIP objects without contacting Ops", async () => {
  const zip = env.DORA_DO.getByName("zip:" + crypto.randomUUID());
  const fetch = vi.fn();
  vi.stubGlobal("fetch", fetch);
  await runInDurableObject(zip, (_, state) => {
    state.storage.sql.exec(
      "INSERT INTO state VALUES(?,?)",
      "name",
      JSON.stringify("test.zip"),
    );
    return state.storage.setAlarm(Date.now() + 86_400_000);
  });
  expect(await runDurableObjectAlarm(zip)).toBe(true);
  expect(await zip.download()).toBeNull();
  expect(fetch).not.toHaveBeenCalled();
});

it.each([
  ["zero", { total_amount: 0, net_amount: 100 }],
  ["fraction", { total_amount: 0.5 }],
  ["string", { total_amount: "100" }],
  ["missing ID", { id: undefined }],
  ["blank ID", { id: " " }],
  ["sandbox", { sandbox: true }],
  ["is_test", { is_test: true }],
  ["test", { test: true }],
  ["test metadata", { metadata: { test: true } }],
  ["full discount", { discount_percentage: 100 }],
  ["unpaid", { paid: false, status: "pending" }],
  ["internal", {}],
  ["preview", {}],
  ["custom port", {}],
  ["Vitest", {}],
] as const)("does not queue %s orders for Ops", async (kind, fields) => {
  if (kind !== "Vitest")
    vi.spyOn(runtime, "isTestRuntime").mockReturnValue(false);
  const subscription_id = crypto.randomUUID();
  const data = {
    id: crypto.randomUUID(),
    created_at: new Date().toISOString(),
    subscription_id,
    product_id: env.POLAR_PRODUCT_ID,
    status: "paid",
    paid: true,
    total_amount: 100,
    ...fields,
  };
  const req = signed(JSON.stringify({ type: "order.paid", data }));
  if (kind === "internal") req.headers.set("X-PiStack-Internal", "1");
  const response = await polarWebhook(
    kind === "preview"
      ? new Request("http://localhost/api/webhooks/polar", req)
      : kind === "custom port"
        ? new Request(url.replace(".com/", ".com:5101/"), req)
        : req,
    bindings,
  );
  expect(response.status).toBe(kind.endsWith("ID") ? 400 : 200);
  const billing = env.DORA_DO.getByName(
    "subscription:" + hash(subscription_id),
  );
  expect(await runDurableObjectAlarm(billing)).toBe(false);
});

it("rechecks Vitest at alarm delivery even for a queued production payment", async () => {
  const { order, alarm, validate } = customer();
  const guard = vi.spyOn(runtime, "isTestRuntime").mockReturnValue(false);
  await order("paid");
  guard.mockRestore();
  expect(await alarm()).toBe(true);
  expect(validate).not.toHaveBeenCalled();
});

it("ignores legacy pending markers without payment evidence", async () => {
  const billing = env.DORA_DO.getByName("subscription:" + crypto.randomUUID());
  vi.spyOn(runtime, "isTestRuntime").mockReturnValue(false);
  const fetch = vi.fn();
  vi.stubGlobal("fetch", fetch);
  await runInDurableObject(billing, (_, state) => {
    state.storage.sql.exec(
      "INSERT INTO state VALUES('paid:legacy', ?)",
      JSON.stringify("pending"),
    );
    return state.storage.setAlarm(Date.now() + 60_000);
  });
  expect(await runDurableObjectAlarm(billing)).toBe(true);
  expect(fetch).not.toHaveBeenCalled();
});

it("counts a matching payment once and orders full refunds against renewals", async () => {
  vi.spyOn(runtime, "isTestRuntime").mockReturnValue(false);
  const { orderId, grant, order, alarm, validate } = customer();
  await order("paid", "01", "unrelated");
  expect(await alarm()).toBe(false);
  await Promise.all([order("paid"), order("paid")]);
  expect(await alarm()).toBe(true);
  expect(validate).toHaveBeenCalledTimes(1);
  expect(validate).toHaveBeenCalledWith(
    ops.OPS_INGEST_URL,
    expect.objectContaining({
      redirect: "manual",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        app: "cleardora",
        kind: "funnel",
        stage: "checkout_paid",
        metadata: { order_id: orderId, totalAmountCents: 14900 },
        route: "/api/webhooks/polar",
        isBot: false,
      }),
    }),
  );
  await grant(true);
  await order("partially_refunded");
  expect(await lookup()).toEqual({ pro: true });
  await order("refunded");
  await order("paid");
  expect(await lookup()).toEqual({ pro: false });
  await order("paid", "02");
  await order("refunded");
  expect(await lookup()).toEqual({ pro: true });
  validate.mockClear();
  expect(await alarm()).toBe(true);
  expect(validate).toHaveBeenCalledTimes(1);
});

it("retries failed paid deliveries without losing entitlement or replaying acknowledged orders", async () => {
  vi.spyOn(runtime, "isTestRuntime").mockReturnValue(false);
  const { grant, order, alarm, validate } = customer();
  await grant(true);
  await order("paid");
  for (const failure of [503, 307, 0]) {
    if (failure)
      validate.mockResolvedValueOnce(new Response(null, { status: failure }));
    else validate.mockRejectedValueOnce(new Error("timeout"));
    expect(await alarm()).toBe(true);
    expect(await lookup()).toEqual({ pro: true });
  }
  validate.mockClear();
  expect(await alarm()).toBe(true);
  await order("paid");
  expect(await alarm()).toBe(true);
  expect(await alarm()).toBe(false);
  expect(validate).toHaveBeenCalledTimes(1);
  expect(await lookup()).toEqual({ pro: true });
});

const navigation = {
  referer: new URL("/pricing", url).href,
  "cf-connecting-ip": "192.0.2.44",
  "sec-fetch-site": "same-origin",
  "sec-fetch-user": "?1",
  "sec-fetch-mode": "navigate",
  "sec-fetch-dest": "document",
  "user-agent": "Mozilla/5.0 (Test)",
};

function checkoutReference(res: Response, target: string) {
  expect(res.status).toBe(307);
  const location = new URL(res.headers.get("location")!);
  const ids = location.searchParams.getAll("reference_id");
  expect(ids).toEqual([
    expect.stringMatching(
      /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/,
    ),
  ]);
  location.searchParams.delete("reference_id");
  expect(location.href).toBe(target);
  return ids[0];
}

async function checkout(req: Request, bindings = env) {
  const ctx = createExecutionContext();
  const response = await worker.fetch(req, bindings, ctx);
  await waitOnExecutionContext(ctx);
  return response;
}

it("counts only activated checkout navigations and suppresses rapid repeats", async () => {
  const spy = vi.spyOn(ops, "emitOps");
  const redirect = async (
    headers: Record<string, string>,
    path = "/checkout/pro",
    method = "GET",
  ) => {
    const res = await checkout(
      new Request(new URL(path, url), { headers, method }),
    );
    checkoutReference(res, env.POLAR_CHECKOUT_URL);
    expect(res.headers.get("Cache-Control")).toContain("no-store");
    return res.headers.get("set-cookie");
  };
  for (const path of [
    "/checkout/pro",
    "/api/checkout/pro?url=https://example.org",
  ]) {
    const cookie = await redirect(navigation, path);
    expect(cookie).toContain("Max-Age=30");
    expect(
      await redirect({ ...navigation, cookie: "__Host-cd_checkout=1" }, path),
    ).not.toContain("__Host-cd_checkout=");
  }
  await redirect({ ...navigation, "sec-fetch-site": "cross-site" });
  await redirect(
    { ...navigation, "sec-fetch-site": "same-site" },
    "https://dora.pistacks.com/api/checkout/pro",
  );
  const { "sec-fetch-site": site, referer, ...direct } = navigation;
  expect(await redirect(direct)).toBeNull();
  expect(await redirect({ ...direct, "sec-fetch-site": "none" })).toBeNull();

  expect(await redirect({ ...direct, referer })).toContain("Max-Age=30");
  for (const invalid of [
    "invalid",
    "https://cleardora.pistacks.com.example.org/",
  ])
    expect(await redirect({ ...direct, referer: invalid })).toBeNull();
  await redirect({});
  for (const ip of ["", "2a06:98c0:3600::103"])
    expect(
      await redirect({ ...navigation, "cf-connecting-ip": ip }),
    ).toBeNull();
  await redirect(navigation, "/checkout/pro", "HEAD");
  const unknown = await worker.fetch(
    new Request(new URL("/checkout/unknown", url), { headers: navigation }),
    env,
    createExecutionContext(),
  );
  expect(unknown.status).toBe(404);
  expect(unknown.headers.has("location")).toBe(false);
  await redirect(navigation, "/checkout/pro?internal=1");
  for (const extra of [
    { "X-PiStack-Internal": "1" },
    { "sec-fetch-site": "none", referer },
    { "user-agent": "Mozilla/5.0 HeadlessChrome" },
    { "user-agent": "Mozilla/5.0 Prefetch" },
    { "user-agent": "Mozilla/5.0 Prerender" },
    { "user-agent": "Mozilla/5.0 (ExampleBot)" },
    { "user-agent": "curl/8.0" },
    { "user-agent": "Mozilla/5.0 Playwright" },
    { "user-agent": "Mozilla/5.0 qa-audit.mjs" },
    { "x-preview": "1" },
    { "sec-purpose": "prefetch" },
    { purpose: "prefetch", "sec-purpose": "other" },
    { "x-purpose": "prerender" },
    { "sec-fetch-user": "?0" },
    { "sec-fetch-dest": "iframe" },
    { "sec-fetch-mode": "cors" },
  ] as Record<string, string>[])
    expect(await redirect({ ...navigation, ...extra })).toBeNull();
  await worker.fetch(
    new Request(new URL("/checkout/pro", url), { headers: navigation }),
    { ...env, POLAR_CHECKOUT_URL: "" } as unknown as Env,
    createExecutionContext(),
  );
  expect(spy.mock.calls.map((c) => c[2])).toEqual(
    Array(3).fill(
      expect.objectContaining({
        stage: "upgrade_click",
        route: "/checkout/pro",
        ipHash: expect.stringMatching(/^[a-f0-9]{16}$/),
      }),
    ),
  );
});

it("routes Polar's old success URL to canonical license activation", async () => {
  const response = await exports.default.fetch(
    "https://dora.pistacks.com/?checkout=success&other=ignored",
    { redirect: "manual" },
  );
  expect(response.status).toBe(302);
  expect(response.headers.get("location")).toBe(
    "https://cleardora.pistacks.com/pricing?checkout=success",
  );
});

it("serves the Wise form or a machine-readable 503 when Polar is missing", async () => {
  const bindings = { ...env, POLAR_CHECKOUT_URL: "" } as unknown as Env;
  for (const path of ["/checkout/pro", "/api/checkout/pro"]) {
    const page = await request(path, undefined, "", bindings);
    expect(page.status).toBe(200);
    expect(await page.text()).toContain(
      'id="wise-invoice-panel" class="wise-panel" open',
    );
    const api = await worker.fetch(
      new Request(new URL(path, url), {
        headers: { Accept: "application/json" },
      }),
      bindings,
      createExecutionContext(),
    );
    expect(api.status).toBe(503);
    expect(await api.json()).toMatchObject({
      wiseInvoiceUrl:
        "https://cleardora.pistacks.com/pricing#wise-invoice-panel",
    });
  }
});

it.each(["http://cleardora.pistacks.com", "https://localhost:5215"])(
  "excludes Wrangler previews on %s from checkout and upload telemetry",
  async (origin) => {
    const spy = vi.spyOn(ops, "emitOps");
    const res = await checkout(
      new Request(origin + "/checkout/pro", { headers: navigation }),
    );
    checkoutReference(res, env.POLAR_CHECKOUT_URL);
    expect(res.headers.has("set-cookie")).toBe(false);
    expect(ops.runStage(new Request(origin + "/api/ingest"))).toBeNull();
    expect(spy).not.toHaveBeenCalled();
  },
);

it("excludes automated previews, internal runs and empty samples", async () => {
  const spy = vi.spyOn(ops, "emitOps");
  const post = (path: string, body: unknown, headers: Record<string, string>) =>
    worker.fetch(
      new Request(new URL(path, url), {
        method: "POST",
        body: JSON.stringify(body),
        headers,
      }),
      env,
      createExecutionContext(),
    );
  for (const header of ["x-preview", "x-synthetic", "x-pistack-internal"]) {
    await post("/api/validate", sample(0), { "x-sample": "1", [header]: "1" });
    await post(
      "/mcp",
      {
        jsonrpc: "2.0",
        id: 1,
        method: "tools/call",
        params: {
          name: "validate_lei_checksum",
          arguments: { lei: "5493001KJTIIGC8Y1R12" },
        },
      },
      { [header]: "1" },
    );
  }
  await post("/api/validate", {}, { "x-sample": "1" });
  expect(spy).not.toHaveBeenCalled();
  await post("/api/validate", sample(0), { "x-sample": "1" });
  expect(spy.mock.calls.map((c) => c[2])).toEqual([
    expect.objectContaining({ stage: "sample_run" }),
  ]);
});

it("attributes each normalized MCP tool using only allowlisted labels", async () => {
  const spy = vi.spyOn(ops, "emitOps");
  const inputs = {
    validate_dora_roi: { register: sample(0) },
    compile_dora_xbrl_csv: { register: sample(0) },
    validate_lei_checksum: { lei: "5493001KJTIIGC8Y1R12" },
    lookup_dora_template_schema: { template: "b_01.01" },
  };
  for (const [name, args] of Object.entries(inputs)) {
    await request("/mcp", {
      jsonrpc: "2.0",
      id: 1,
      method: "tools/call",
      params: {
        name,
        arguments: args,
        clientInfo: {
          name: " Codex-MCP-Client ",
          version: "private@example.org",
        },
      },
    });
  }
  expect(
    spy.mock.calls
      .map((c) => c[2])
      .filter((e) => e.kind === "funnel" && e.stage === "mcp_call"),
  ).toEqual(
    Object.keys(inputs).map((toolName) => ({
      app: "cleardora",
      kind: "funnel",
      route: "/mcp",
      stage: "mcp_call",
      toolName,
      clientInfo: { name: "codex-mcp-client" },
    })),
  );
});

it("discards private and malformed client labels", async () => {
  const spy = vi.spyOn(ops, "emitOps");
  const names = [
    "codex@example.org",
    "cursor-private",
    "codex" + " ".repeat(60),
    ["codex"],
    {},
    123,
    null,
  ];
  for (const name of names)
    await request("/mcp", {
      jsonrpc: "2.0",
      id: 1,
      method: "ping",
      params: { clientInfo: { name } },
    });
  expect(spy.mock.calls.map((c) => c[2])).toEqual(
    names.map(() => ({
      app: "cleardora",
      kind: "funnel",
      route: "/mcp",
      stage: "mcp_call",
      toolName: "ping",
      clientInfo: { name: "unknown" },
    })),
  );
});

it("counts discovery and normalized calls and includes upgrade metadata inside JSON-RPC results", async () => {
  const spy = vi.spyOn(ops, "emitOps");
  const rpc = async (method: string, params = {}) =>
    (
      await request("/mcp", { jsonrpc: "2.0", id: 3, method, params })
    ).json<any>();
  expect((await (await request("/mcp", "{")).json<any>()).error.code).toBe(
    -32700,
  );
  for (const params of [
    {},
    { name: "validate_dora_roi", arguments: { register: {} } },
    { name: "validate_lei_checksum", arguments: { lei: " " } },
  ])
    expect((await rpc("tools/call", params)).error.code).toBe(-32602);
  expect(spy).not.toHaveBeenCalled();
  const init = await rpc("initialize", { clientInfo: { name: "cursor" } }),
    list = await rpc("tools/list", {
      clientInfo: { name: "codex-mcp-client" },
    });
  for (const result of [
    init,
    list,
    await rpc("tools/call", {
      name: "validate_lei_checksum",
      arguments: { lei: "5493001KJTIIGC8Y1R12" },
    }),
  ]) {
    expect(Object.keys(result).sort()).toEqual(["id", "jsonrpc", "result"]);
    expect(result.result._meta.upgrade).toMatchObject({
      oneTimeUsd: 199,
      advisorPassUrl: "https://cleardora.pistacks.com/checkout/advisor-pass",
      polarCheckoutUrl: "https://cleardora.pistacks.com/checkout/filing-pass",
      wiseIntakeUrl: "https://cleardora.pistacks.com/api/v1/lead",
      limits: {
        free: { monthlyMcpCalls: 100 },
        pro: { monthlyMcpCalls: 10000 },
      },
    });
  }
  expect(spy.mock.calls.map((c) => c[2])).toEqual([
    ...[
      ["initialize", "cursor"],
      ["tools/list", "codex-mcp-client"],
      ["validate_lei_checksum", "unknown"],
    ].map(([toolName, name]) =>
      expect.objectContaining({
        stage: "mcp_call",
        toolName,
        clientInfo: { name },
      }),
    ),
  ]);
  for (const header of [
    "x-vitest",
    "x-pistack-internal",
    "x-synthetic",
    "x-ops-capture",
  ])
    expect(
      ops.synthetic(new Request(url, { headers: { [header]: "1" } })),
    ).toBe(true);
});

it("requires the matching signed grant when webhook enforcement is enabled", async () => {
  const { grant } = customer();
  const check = async () =>
    (
      await request("/api/v1/entitlement", {}, "key", {
        ...env,
        POLAR_WEBHOOK_SECRET: bindings.POLAR_WEBHOOK_SECRET,
      })
    ).json();
  expect(await check()).toEqual({ pro: false });
  await grant(true);
  expect(await check()).toEqual({ pro: true });
  await grant(false);
  expect(await check()).toEqual({ pro: false });
});

it("does not send discovery or malformed bearer requests to Polar", async () => {
  const { validate } = customer();
  for (const method of ["initialize", "tools/list", "tools/call"]) {
    const r = await request(
      "/mcp",
      { jsonrpc: "2.0", id: 1, method, params: {} },
      "key",
    );
    expect(r.status).toBe(200);
  }
  expect(validate).not.toHaveBeenCalled();
});

it("distinguishes sample replays, failed runs and successful own registers with a Pro CTA", async () => {
  const spy = vi.spyOn(ops, "emitOps");
  const example = JSON.stringify(sample(0));
  const own = JSON.parse(
    example.replaceAll("990000DORATEST000133", "5493001KJTIIGC8Y1R12"),
  );
  await request("/api/validate", sample(0));
  await request("/api/validate", {});
  const result = await (await request("/api/validate", own)).json<any>();
  expect(result.valid).toBe(true);
  expect(result.proUpgrade.url).toBe(
    "https://cleardora.pistacks.com/checkout/filing-pass",
  );
  expect(
    spy.mock.calls
      .map((c) => c[2])
      .filter((e) => e.kind === "funnel")
      .map((e) => e.stage),
  ).toEqual(["sample_run", "real_run", "real_run", "own_data_success"]);
});

it.each(["validate", "validate-zip", "extract", "ingest"])(
  "attributes sample replay and verified own data on /api/%s",
  async (endpoint) => {
    const spy = vi.spyOn(ops, "emitOps");
    for (const own of [false, true]) {
      const example = JSON.stringify(sample());
      const data = own
        ? example.replaceAll("990000DORATEST000133", "5493001KJTIIGC8Y1R12")
        : example;
      const route = "/api/" + endpoint;
      const form = new FormData();
      form.append("file", new Blob([data]), "register.json");
      const response = await worker.fetch(
        new Request(new URL(route, url), {
          method: "POST",
          ...(endpoint === "ingest"
            ? { body: form }
            : {
                headers: { "Content-Type": "application/json" },
                body:
                  endpoint === "validate-zip"
                    ? JSON.stringify(compile(JSON.parse(data)))
                    : endpoint === "extract"
                      ? JSON.stringify({ text: data })
                      : data,
              }),
        }),
        env,
        createExecutionContext(),
      );
      expect((await response.json<any>()).valid).toBe(true);
      expect(spy.mock.calls.map(([, , event]) => event)).toEqual(
        (own ? ["real_run", "own_data_success"] : ["sample_run"]).map((stage) =>
          expect.objectContaining({ kind: "funnel", route, stage }),
        ),
      );
      spy.mockClear();
    }
  },
);

const passEnv = {
  ...env,
  POLAR_WEBHOOK_SECRET: bindings.POLAR_WEBHOOK_SECRET,
  POLAR_PASS_199_PRODUCT_ID: "single",
  POLAR_ADVISOR_499_PRODUCT_ID: "group",
  POLAR_PASS_199_URL: "https://buy.polar.sh/test-single",
  POLAR_ADVISOR_499_URL: "https://buy.polar.sh/test-group",
};
it.each([
  ["single", 1],
  ["group", 10],
] as const)(
  "checks %s grants, paid orders, LEI allocation, refunds and retries",
  async (product_id, limit) => {
    const id = crypto.randomUUID(),
      license = crypto.randomUUID();
    const created_at = new Date().toISOString();
    const grant = {
      id: crypto.randomUUID(),
      order_id: id,
      benefit_id: "pass-benefit",
      is_granted: true,
      is_revoked: false,
      properties: { license_key_id: license },
    };
    const order = {
      id,
      product_id,
      created_at,
      paid: true,
      status: "paid",
      total_amount: limit === 1 ? 19900 : 49900,
      ...(limit === 1 ? { reference_id: crypto.randomUUID() } : {}),
    };
    const deliver = async (
      type: string,
      data: object,
      timestamp = created_at,
    ) => {
      expect(
        (
          await polarWebhook(
            signed(JSON.stringify({ type, data, timestamp })),
            passEnv,
          )
        ).status,
      ).toBe(200);
    };
    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        Response.json({
          id: license,
          organization_id: env.POLAR_ORGANIZATION_ID,
          benefit_id: grant.benefit_id,
          status: "granted",
        }),
      ),
    );
    const access = async () =>
      (await request("/api/license", {}, "key", passEnv)).json<any>();
    const build = async (i: number) =>
      (await request("/api/compile", sample(i), "key", passEnv)).status;
    await deliver("benefit_grant.created", grant);
    await deliver("order.created", {
      ...order,
      status: "pending",
      paid: false,
    });
    expect(await access()).toEqual({ pro: false });
    await deliver(limit === 1 ? "order.paid" : "order.created", order);
    expect(await access()).toMatchObject({ pro: true, leiLimit: limit });
    expect(await build(1)).toBe(limit === 1 ? 402 : 200);
    const edited = sample();
    edited.tables["b_01.01"][0].name = "Edited sample";
    const inconsistent = sample();
    inconsistent.tables["b_01.01"][0].entityLei = "5493001KJTIIGC8Y1R12";
    expect((await request("/api/deliverables/workbook", inconsistent, "key", passEnv)).status).toBe(422);
    expect((await request("/api/deliverables/workbook", sample(1), "key", passEnv)).status)
      .toBe(limit === 1 ? 402 : 200);
    const demo = await request("/api/compile", edited, "key", passEnv);
    expect(await demo.json<any>()).toMatchObject({ demo: true });
    const own = JSON.parse(
      JSON.stringify(sample()).replaceAll(
        "990000DORATEST000133",
        "5493001KJTIIGC8Y1R12",
      ),
    );
    for (let i = 0; i < 2; i++)
      expect((await request("/api/compile", own, "key", passEnv)).status).toBe(
        200,
      );
    const mixed = sample(1);
    const first = mixed.tables["b_01.01"][0].entityLei;
    const partial = JSON.parse(
      JSON.stringify(mixed).replaceAll(first, "5493001KJTIIGC8Y1R12"),
    );
    expect(
      (await request("/api/compile", partial, "key", passEnv)).status,
    ).toBe(422);
    const response = await request(
      "/mcp",
      {
        id: 1,
        jsonrpc: "2.0",
        method: "tools/call",
        params: {
          name: "compile_dora_xbrl_csv",
          arguments: { register: sample(1) },
        },
      },
      "key",
      passEnv,
    );
    expect((await response.json<any>()).result.isError).toBe(limit === 1);
    await deliver("order.refunded", { ...order, status: "refunded" });
    await deliver("order.paid", order);
    await deliver("benefit_grant.updated", { ...grant, product_id });
    expect(await access()).toEqual({ pro: false });
    expect(await build(0)).toBe(402);
  },
);
it.each([1, 10] as const)(
  "reserves at most %i distinct LEIs across concurrent exports and enforces expiry",
  async (limit) => {
    const db = env.DORA_DO.getByName("order:" + crypto.randomUUID());
    const now = BigInt(Date.now()) * 1000000n;
    await db.recordOrder("order", String(now), false, limit);
    const results = await Promise.all(
      Array.from({ length: limit + 1 }, (_, i) =>
        db.passAccess([hash(String(i))]),
      ),
    );
    expect(results.filter(Boolean)).toHaveLength(limit);
    const expired = env.DORA_DO.getByName("order:" + crypto.randomUUID());
    await expired.recordOrder(
      "old",
      String(now - 367n * 86400000000000n),
      false,
      limit,
    );
    expect(await expired.passAccess()).toBe(false);
  },
);
it("ignores checkout probes even with simulated same-origin fetch metadata", async () => {
  const spy = vi.spyOn(ops, "emitOps");
  for (const referer of ["", "https://example.org/"]) {
    const res = await checkout(new Request(new URL("/checkout/pro", url), {
      headers: { ...navigation, referer },
    }));
    checkoutReference(res, env.POLAR_CHECKOUT_URL);
    expect(res.headers.get("set-cookie")).toContain("__Host-cd_ref=");
  }
  const pair = await Promise.all(["filing-pass", "advisor-pass"].map(name =>
    checkout(new Request(new URL("/checkout/" + name, url)), passEnv),
  ));
  expect(checkoutReference(pair[0], passEnv.POLAR_PASS_199_URL)).not.toBe(
    checkoutReference(pair[1], passEnv.POLAR_ADVISOR_499_URL),
  );
  expect(spy).not.toHaveBeenCalled();
});

it("suppresses simultaneous plan sweeps while keeping independent redirects", async () => {
  const spy = vi.spyOn(ops, "emitOps");
  const responses = await Promise.all(
    ["filing-pass", "advisor-pass"].map((name) =>
      checkout(
        new Request(new URL("/checkout/" + name, url), { headers: navigation }),
        passEnv,
      ),
    ),
  );
  expect(checkoutReference(responses[0], passEnv.POLAR_PASS_199_URL)).not.toBe(
    checkoutReference(responses[1], passEnv.POLAR_ADVISOR_499_URL),
  );
  expect(spy).not.toHaveBeenCalled();
});

it.each(["filing-pass", "advisor-pass"])(
  "tracks activated %s only once and strips referrers",
  async (name) => {
    const get = (headers: Record<string, string>) =>
      checkout(
        new Request(new URL("/checkout/" + name, url), { headers }),
        passEnv,
      );
    expect((await get({})).headers.has("set-cookie")).toBe(false);
    const spy = vi.spyOn(ops, "emitOps");
    expect(
      (await get({ ...navigation, "sec-fetch-site": "none" })).headers.has(
        "set-cookie",
      ),
    ).toBe(false);
    const res = await get(navigation);
    expect(spy).toHaveBeenCalledTimes(1);
    expect(spy.mock.calls[0][2]).toMatchObject({
      stage: "upgrade_click",
      route: "/checkout/" + name,
      ipHash: hash("cleardora:192.0.2.44").slice(0, 16),
    });
    checkoutReference(
      res,
      name === "filing-pass"
        ? passEnv.POLAR_PASS_199_URL
        : passEnv.POLAR_ADVISOR_499_URL,
    );
    expect(res.headers.get("referrer-policy")).toBe("no-referrer");
    expect(res.headers.get("set-cookie")).toContain(
      "__Host-cd_checkout=1; Max-Age=30",
    );
    const retry = await get({ ...navigation, cookie: "__Host-cd_checkout=1" });
    const reference = new URL(retry.headers.get("location")!).searchParams.get("reference_id");
    expect(retry.headers.get("set-cookie")).toContain(`__Host-cd_ref=${reference};`);
    expect(retry.headers.get("set-cookie")).not.toContain("__Host-cd_checkout=");
    expect(spy).toHaveBeenCalledTimes(1);
  },
);

it("issues fresh Polar references and resolves checkout aliases before tracking", async () => {
  const spy = vi.spyOn(ops, "emitOps");
  const references = new Set<string>();
  const bindings = {
    ...passEnv,
    POLAR_PASS_199_URL:
      "https://buy.polar.sh/annual?plan=single&reference_id=old",
  };
  for (const [name, target] of Object.entries({
    pro: passEnv.POLAR_CHECKOUT_URL,
    "filing-pass": "https://buy.polar.sh/annual?plan=single",
    "advisor-pass": passEnv.POLAR_ADVISOR_499_URL,
  })) {
    const route = "/checkout/" + name;
    for (const path of [
      route,
      route + "/",
      "/api" + route,
      "/api" + route + "/",
      "/api/v1" + route,
      "/api/v1" + route + "/",
    ]) {
      const res = await checkout(
        new Request(new URL(path + "?reference_id=caller", url), {
          headers: navigation,
        }),
        bindings,
      );
      const ref = checkoutReference(res, target);
      references.add(ref);
      expect(await env.DORA_DO.getByName("reference:" + hash(ref)).checkout())
        .toMatchObject({ route, workspace: expect.stringMatching(/^[0-9a-f]{64}$/) });
      expect(spy).toHaveBeenCalledTimes(1);
      expect(spy.mock.calls[0][2]).toMatchObject({
        stage: "upgrade_click",
        route,
      });
      spy.mockClear();
    }
  }
  expect(references.size).toBe(18);
}, 10000);

it("polls signed receipts by order, checkout and mapped reference without granting access", async () => {
  const res = await checkout(new Request(new URL("/checkout/filing-pass", url)), passEnv);
  const ref = checkoutReference(res, passEnv.POLAR_PASS_199_URL);
  const orderId = crypto.randomUUID(), checkoutId = crypto.randomUUID();
  const receipt = async (body: object) => {
    const response = await checkout(new Request(new URL("/api/v1/receipt", url), {
      method: "POST", headers: { cookie: "__Host-cd_ref=" + ref },
      body: JSON.stringify(body),
    }), passEnv);
    return response.json();
  };
  const deliver = async (status: string) => {
    const data = {
      product_id: "single", id: orderId, checkout_id: checkoutId,
      metadata: { reference_id: ref }, paid: true, status, total_amount: 19900,
      created_at: new Date().toISOString(),
    };
    expect((await polarWebhook(signed(JSON.stringify({ type: "order." + status, data })), passEnv)).status).toBe(200);
  };
  expect(await receipt({ checkoutId })).toEqual({ status: "pending" });
  await deliver("paid");
  for (const query of [{ orderId }, { checkoutId }, {}])
    expect(await receipt(query)).toEqual({ status: "paid" });
  await deliver("refunded");
  await deliver("paid");
  for (const query of [{ orderId }, { checkoutId }, {}])
    expect(await receipt(query)).toEqual({ status: "refunded" });
});

it.each(["compile", "deliverables/workbook", "deliverables/chase-pack", "deliverables/review-record", "mcp"])(
  "reports blocked and completed %s to Ops and suppresses internal QA", async (kind) => {
    vi.spyOn(runtime, "isTestRuntime").mockReturnValue(false);
    const events: string[] = [];
    vi.stubGlobal("fetch", vi.fn(async (target, init) => {
      if (target === ops.OPS_INGEST_URL) {
        const event = JSON.parse(init.body);
        if (event.stage?.startsWith("export")) events.push(event.stage);
      }
      return Response.json({});
    }));
    const register = sample();
    const body = kind === "mcp" ? {
      jsonrpc: "2.0", id: 1, method: "tools/call",
      params: { name: "compile_dora_xbrl_csv", arguments: { register } },
    } : { register };
    const run = async (paid: boolean, internal = false) => {
      const ctx = createExecutionContext();
      const req = new Request(new URL(kind === "mcp" ? "/mcp" : "/api/" + kind, url), {
        method: "POST", body: JSON.stringify(body),
        headers: {
          ...(paid && { Authorization: "Bearer test-key" }),
          ...(internal && { "X-PiStack-Internal": "1" }),
        },
      });
      const response = await worker.fetch(req, { ...env, PRO_KEY: "test-key" }, ctx);
      await waitOnExecutionContext(ctx);
      if (!paid && kind === "mcp")
        expect((await response.json<any>()).result.structuredContent.status).toBe(402);
      else expect(response.status).toBe(paid ? 200 : 402);
    };
    await run(false);
    expect(events).toEqual(["export_attempt"]);
    await run(true);
    await run(false, true);
    await run(true, true);
    expect(events).toEqual(["export_attempt", "export_attempt", "export"]);
  },
);
