import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { env } from "cloudflare:workers";
import worker from "../src/index";
import { sample } from "../src/samples";
import { captureRun, scrub } from "../src/realRuns";
import { issue } from "../src/verifier";
import { ids } from "../src/templates";

const ingest = vi.fn<typeof fetch>();
beforeEach(() => {
  ingest
    .mockReset()
    .mockResolvedValue(Response.json({ ok: true }, { status: 202 }));
  vi.stubGlobal("fetch", ingest);
});
afterEach(() => {
  vi.unstubAllGlobals();
});

async function post(
  path: string,
  data: unknown,
  headers: Record<string, string> = {},
  token = "test-only",
) {
  const tasks: Promise<unknown>[] = [];
  const ctx = {
    waitUntil(p: Promise<unknown>) {
      tasks.push(p);
    },
  } as ExecutionContext;
  const request = new Request("https://unit.test" + path, {
    method: "POST",
    headers: { "Content-Type": "application/json", ...headers },
    body: JSON.stringify(data),
  });
  const response = await worker.fetch(
    request,
    { ...env, OPS_EVAL_INGEST_TOKEN: token },
    ctx,
  );
  return { response, flush: () => Promise.all(tasks) };
}
const feedback = "/api/price-feedback";
const email = "user@example.com";
it("forwards only bounded Filing Pass feedback with server timestamp", async () => {
  const note = "I'd pay $49/month";
  const { response } = await post(feedback, {
    email,
    note,
    app: "other",
    plan: "other",
    targetPrice: "override",
  });
  expect(await response.json()).toEqual({ ok: true });
  const [url, init] = ingest.mock.calls[0];
  expect(url).toBe("https://ops.pistacks.com/v1/evals/price-feedback");
  expect(init).toMatchObject({
    method: "POST",
    redirect: "manual",
    signal: expect.anything(),
  });
  expect(JSON.parse(String(init?.body))).toEqual({
    app: "cleardora",
    plan: "filing",
    email,
    note,
    targetPrice: "$49",
    timestamp: expect.any(String),
  });
});
it("rejects invalid email, notes, cross-origin submissions and oversize bodies before forwarding", async () => {
  for (const data of [
    {},
    { email: "a@b" },
    { email: "bad..address@example.com" },
    { email, note: 1 },
    { email, note: "a".repeat(1001) },
  ])
    expect((await post(feedback, data)).response.status).toBe(400);
  expect(
    (await post(feedback, { email, extra: "€".repeat(3000) })).response.status,
  ).toBe(413);
  expect(
    (await post(feedback, { email }, { origin: "https://other.test" })).response
      .status,
  ).toBe(403);
  expect(ingest).not.toHaveBeenCalled();
});
it("rejects redirects and network failures without leaking upstream errors", async () => {
  ingest
    .mockResolvedValueOnce(Response.redirect("https://other.test", 307))
    .mockRejectedValueOnce(Error("private"));
  for (let i = 0; i < 2; i++) {
    const { response } = await post(feedback, { email });
    expect(response.status).toBe(502);
    expect(await response.json()).toMatchObject({ ok: false });
  }
  expect(JSON.parse(String(ingest.mock.calls[0][1]?.body))).toMatchObject({
    note: "",
    targetPrice: "",
  });
});

const lei = "5493001KJTIIGC8Y1R12";
const rpc = (name: string, args: unknown) => ({
  jsonrpc: "2.0",
  id: 1,
  method: "tools/call",
  params: { name, arguments: args },
});
it.each([" 990000DORATEST000133 ", "990000doratest000133"])(
  "excludes normalized sample LEI %s from real runs",
  async (lei) => {
    await (await post("/api/lei", { lei })).flush();
    await (await post("/mcp", rpc("validate_lei_checksum", { lei }))).flush();
    expect(ingest).not.toHaveBeenCalled();
  },
);

it("excludes samples, previews, internal requests and unconfigured workers", async () => {
  for (const headers of [
    "X-Sample",
    "X-Preview",
    "X-PiStack-Internal",
    "X-Synthetic",
  ])
    await (await post("/api/lei", { lei }, { [headers]: "1" })).flush();
  await (await post("/api/lei?internal=1", { lei })).flush();
  await (await post("/api/lei", { lei }, {}, "")).flush();
  await (await post("/api/validate", sample())).flush();
  await (
    await post("/mcp", rpc("validate_dora_roi", { register: sample() }))
  ).flush();
  expect(ingest).not.toHaveBeenCalled();
});
it("authenticates in waitUntil and survives a failed real-run POST", async () => {
  ingest.mockRejectedValueOnce(Error("offline"));
  const { response, flush } = await post("/api/lei", { lei });
  expect(await response.json()).toMatchObject({ valid: true });
  await flush();
  expect(ingest).toHaveBeenCalledTimes(1);
  const [url, init] = ingest.mock.calls[0];
  expect(url).toBe("https://ops.pistacks.com/v1/evals/real-runs");
  expect(init?.headers).toEqual({
    Authorization: "Bearer test-only",
    "Content-Type": "application/json",
  });
  expect(init?.redirect).toBe("manual");
  expect(JSON.parse(String(init?.body))).toMatchObject({
    app: "cleardora",
    route: "/api/lei",
    runId: expect.any(String),
    inputPayload: { hasLei: true },
    outputPayload: { valid: true },
    errors: [],
    warnings: [],
    durationMs: expect.any(Number),
    ts: expect.any(String),
  });
});
it("bounds multilingual registers and scrubs secrets and card numbers before upload", async () => {
  const row = {
    entityLei: lei,
    name: "Bearer abc123 sk-live-hidden 4111-1111-1111-1111 api_key=private",
  };
  const register = {
    tables: {
      [ids[0]]: [row, ...Array(150).fill({ name: "字".repeat(600) })],
    },
  };
  await (await post("/api/validate", register)).flush();
  const body = String(ingest.mock.calls[0][1]?.body);
  expect(new TextEncoder().encode(body).length).toBeLessThan(65536);
  expect(body).not.toMatch(/abc123|hidden|4111|private/);
  expect(body).not.toContain("字");
  expect(JSON.parse(body).inputPayload.rowCounts[ids[0]]).toBe(151);
});
const contacts = [
  "Sasha Exampleton",
  "sasha+ops@example.test",
  "sasha%2Bops%40example%2Etest",
  "+1 (202) 555-0147",
  "2025550147",
];
it("omits register identities and echoed validation text from serialized API and MCP uploads", async () => {
  const register = sample();
  const text = contacts.join(" ");
  register.parameters.entityID = text;
  Object.assign(register.tables[ids[0]][0], {
    entityLei: lei,
    name: contacts[0],
    country: text,
  });
  Object.assign(register.tables[ids[10]][0], {
    legalName: text,
    latinName: text,
    providerId: text,
  });
  for (const [path, data] of [
    ["/api/validate", register],
    ["/mcp", rpc("validate_dora_roi", { register })],
    ["/api/lei", { lei: text }],
  ] as const) {
    ingest.mockClear();
    await (await post(path, data)).flush();
    const body = String(ingest.mock.calls[0][1]?.body);
    for (const value of [...contacts, lei]) expect(body).not.toContain(value);
    const payload = JSON.parse(body);
    expect(payload.outputPayload.valid).toBe(false);
    if (path !== "/api/lei") {
      expect(payload.errors).toContainEqual(
        expect.objectContaining({ id: "DORA-03", count: expect.any(Number) }),
      );
      expect(payload.outputPayload.checks).toHaveLength(30);
    }
  }
});

it("only sends known rule codes and counts for warnings and errors", async () => {
  const text = contacts.join(" ");
  const diagnostic = issue(1, text, text, text, text);
  const waitUntil = vi.fn();
  captureRun(
    { waitUntil } as unknown as ExecutionContext,
    new Request("https://unit.test/api/validate"),
    { ...env, OPS_EVAL_INGEST_TOKEN: "test-only" },
    Date.now(),
    { lei },
    {
      warnings: [{ ...diagnostic, severity: "warning" }],
      errors: [diagnostic, diagnostic],
      checks: [{ id: diagnostic.id, status: text }],
      expectedCheckDigits: text,
    },
  );
  await waitUntil.mock.calls[0][0];
  const body = String(ingest.mock.calls[0][1]?.body);
  for (const value of contacts) expect(body).not.toContain(value);
  const rule = { id: "DORA-01", ebaRuleRef: "EBA-330" };
  expect(JSON.parse(body)).toMatchObject({
    warnings: [{ ...rule, count: 1 }],
    errors: [{ ...rule, count: 2 }],
    outputPayload: { checks: [] },
  });
});

it.each(contacts.slice(1))("redacts embedded contact data %s", (value) => {
  expect(scrub("before " + value + " after")).toBe("before [REDACTED] after");
});

it("captures each execution once, excluding MCP discovery and invalid calls", async () => {
  const register = sample();
  register.tables[ids[0]][0].entityLei = lei;
  for (const [path, data] of [
    ["/api/validate", register],
    ["/api/compile", { register }],
    ["/api/extract", { text: JSON.stringify(register) }],
    ["/api/validate-zip", { base64: "AAAA", filename: "bad.zip" }],
    ["/mcp", rpc("validate_lei_checksum", { lei })],
    ["/mcp", rpc("validate_dora_roi", { register })],
    ["/mcp", rpc("compile_dora_xbrl_csv", { register })],
  ] as const) {
    ingest.mockClear();
    await (await post(path, data)).flush();
    expect(ingest, path).toHaveBeenCalledTimes(1);
    expect(JSON.parse(String(ingest.mock.calls[0][1]?.body)).route).toBe(path);
  }
  ingest.mockClear();
  await (await post("/mcp", rpc("validate_dora_roi", {}))).flush();
  await (
    await post("/mcp", { jsonrpc: "2.0", id: 1, method: "tools/list" })
  ).flush();
  expect(ingest).not.toHaveBeenCalled();
});

it("returns the user result while the eval request is pending", async () => {
  let finish!: (response: Response) => void;
  const pending = new Promise<Response>((resolve) => {
    finish = resolve;
  });
  ingest.mockReturnValueOnce(pending);
  const { response, flush } = await post("/api/lei", { lei });
  expect(response.status).toBe(200);
  await vi.waitFor(() => expect(ingest).toHaveBeenCalledTimes(1));
  finish(new Response(null, { status: 503 }));
  await flush();
});

it("keeps the price disclosure outside checkout tracking and includes the retention notice", async () => {
  const response = await worker.fetch(
    new Request("https://unit.test/pricing"),
    env,
    {} as ExecutionContext,
  );
  const html = await response.text();
  const disclosure = html.match(
    /<details class="price-feedback">[\s\S]*?<\/details>/,
  )?.[0];
  expect(html).toContain(
    'Get the $199 Filing Pass ↗</a><details class="price-feedback">',
  );
  expect(disclosure).toContain(
    "<summary>Need a lower price? Tell us what's fair.</summary>",
  );
  expect(disclosure).not.toMatch(/data-upgrade|checkout\/pro/);
  expect(html).toContain("up to 30 days");
});
