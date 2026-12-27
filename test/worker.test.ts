import worker from "../src/index";
import { createExecutionContext } from "cloudflare:test";
import registry from "../server.json";
import { beforeEach, afterEach, expect, it, vi } from "vitest";
import { env, exports } from "cloudflare:workers";
import { Buffer } from "node:buffer";
import { unzipSync, zipSync, strToU8, strFromU8 } from "fflate";
import { ids, schemas, type Register } from "../src/templates";
import { verify, validateLei, computeValidLei } from "../src/verifier";
import { compile, hash } from "../src/compiler";
import { validateZip } from "../src/zip";
import { sample } from "../src/samples";
import { routes } from "../src/pages";
import { tools, versions } from "../src/mcp";
import { runStage, shouldSkipOpsFetch, reportOps } from "../src/opsTelemetry";
import { extract } from "../src/extract";
beforeEach(() => {
  vi.stubGlobal(
    "fetch",
    vi.fn(() => Promise.reject(Error("Network forbidden"))),
  );
});
afterEach(() => {
  vi.unstubAllGlobals();
});
const call = (
  p: string,
  data?: unknown,
  headers: Record<string, string> = {},
) =>
  exports.default.fetch(
    "https://unit.test" + p,
    data === undefined
      ? { headers }
      : {
          method: "POST",
          body: JSON.stringify(data),
          headers: { "Content-Type": "application/json", ...headers },
        },
  );
const rpc = async (method: string, params: any = {}) =>
  (await call("/mcp", { jsonrpc: "2.0", id: 1, method, params })).json<any>();
for (const i of [0, 1])
  it("valid preset " + i, () => {
    const r = verify(sample(i));
    expect(r.errors).toEqual([]);
    expect(r.passed).toBe(30);
    expect(r.warnings).toEqual([]);
  });
it("broken preset", () =>
  expect(verify(sample(2)).errors.map((x) => x.id)).toEqual(
    expect.arrayContaining([
      "DORA-10",
      "DORA-14",
      "DORA-16",
      "DORA-22",
      "DORA-25",
    ]),
  ));
it("known LEI", () =>
  expect(validateLei("5493001KJTIIGC8Y1R12").valid).toBe(true));
it("expected digits", () =>
  expect(validateLei("5493001KJTIIGC8Y1R13").expectedCheckDigits).toBe("12"));
it("generated LEI", () =>
  expect(computeValidLei("5493001KJTIIGC8Y1R")).toBe("5493001KJTIIGC8Y1R12"));
it("normalizes standalone checks but keeps register identifiers strict", () => {
  expect(validateLei(" 5493001kjtiigc8y1r12 ").valid).toBe(true);
  const register = sample(0);
  const row = register.tables["b_01.01"][0];
  row.entityLei = row.entityLei.toLowerCase();
  expect(verify(register).errors.some((e) => e.id === "DORA-09")).toBe(true);
});
it.each([
  null,
  undefined,
  123,
  {},
  ["990000DORATEST000133"],
  "",
  "  ",
  "990000DORATEST0001XX",
  "990000DORATEſT000133",
])("rejects malformed LEI %j", (value) => {
  expect(validateLei(value)).toMatchObject({
    valid: false,
    format: false,
    expectedLei: null,
    expectedCheckDigits: null,
    normalizedLei: null,
    repairHint: expect.stringContaining("ISO 17442"),
  });
});
it("reject invalid prefix", () =>
  expect(() => computeValidLei("bad")).toThrow());
const mutations: [number, (r: Register) => unknown][] = [
  [3, (r) => (r.parameters.baseCurrency = "EUR")],
  [3, (r) => (r.parameters.decimalsMonetary = "-3")],
  [6, (r) => r.tables[ids[1]].push(r.tables[ids[1]][0])],
  [7, (r) => (r.tables[ids[4]][0].startDate = "2026-02-29")],
  [7, (r) => (r.parameters.refPeriod = "2026-01-01")],
  [8, (r) => (r.tables[ids[3]][0].annualExpense = "€1,000")],
  [9, (r) => (r.tables[ids[1]][0].entityLei = "bad")],
  [10, (r) => (r.tables[ids[7]][0].providerId = "5493001KJTIIGC8Y1R13")],
  [11, (r) => (r.tables[ids[0]][0].nca = "FAKE")],
  [12, (r) => (r.tables[ids[1]][0].totalAssets = "0")],
  [
    13,
    (r) =>
      r.tables[ids[2]].push({
        branchId: "A",
        country: "eba_GA:IE",
        headOfficeLei: "absent",
      }),
  ],
  [14, (r) => (r.tables[ids[4]][0].storage = "true")],
  [15, (r) => (r.tables[ids[3]][0].arrangementType = "eba_CO:x9")],
  [16, (r) => (r.tables[ids[4]][0].noticePeriod = "-2")],
  [16, (r) => (r.tables[ids[4]][0].providerId = "unknown")],
  [
    17,
    (r) => r.tables[ids[5]].push({ contractRef: "ICT-1", linkedRef: "ICT-1" }),
  ],
  [18, (r) => r.tables[ids[6]].pop()],
  [19, (r) => r.tables[ids[7]].pop()],
  [20, (r) => (r.tables[ids[9]][0].indicator = "unknown")],
  [21, (r) => (r.tables[ids[10]][0].legalName = " ")],
  [22, (r) => (r.tables[ids[11]][3].rank = "3")],
  [
    22,
    (r) => (r.tables[ids[11]][3].recipientId = r.tables[ids[11]][3].providerId),
  ],
  [22, (r) => r.tables[ids[11]].shift()],
  [23, (r) => (r.tables[ids[4]][0].locationOfDataStorage = "DE")],
  [24, (r) => (r.tables[ids[12]][0].rto = "-1")],
  [25, (r) => r.tables[ids[13]].shift()],
  [26, (r) => (r.tables[ids[13]][0].exitPlan = "")],
  [27, (r) => r.tables[ids[14]].push({ code: "test", description: "" })],
  [28, (r) => (r.tables[ids[3]][0].annualExpense = "999999")],
  [29, (r) => (r.tables[ids[4]][0].noticePeriod = "")],
];
for (const [i, [num, mutate]] of mutations.entries())
  it("DORA " + num + " mutation " + i, () => {
    const r = sample();
    mutate(r);
    const v = verify(r);
    expect((num >= 28 ? v.warnings : v.errors).map((x) => x.id)).toContain(
      "DORA-" + String(num).padStart(2, "0"),
    );
  });
it("30 baseline", () =>
  expect(verify(sample()).baseline).toContain("deactivations"));
it("old audit warns", () => {
  const r = sample();
  r.tables[ids[13]][0].lastAudit = "2024-12-31";
  expect(verify(r).warnings[0].id).toBe("DORA-26");
});
const pkg = compile(sample()),
  bytes = Buffer.from(pkg.base64, "base64");
it("19 files and digest", () => {
  expect(Object.keys(unzipSync(bytes))).toHaveLength(19);
  expect(hash(bytes)).toBe(pkg.sha256);
});
it("roundtrip ZIP", () =>
  expect(validateZip(bytes, pkg.filename).errors).toEqual([]));
it("RFC quotes, Unicode and embedded newline", () => {
  const r = sample(),
    name = 'Müller, "A"\r\nBB';
  r.tables[ids[0]][0].name = name;
  const p = compile(r);
  expect(
    validateZip(Buffer.from(p.base64, "base64"), p.filename).register.tables[
      ids[0]
    ][0].name,
  ).toBe(name);
});
it("all headers and indicators", () => {
  const files = unzipSync(bytes);
  for (const id of ids) {
    const b = files["reports/" + id + ".csv"];
    expect(b[0]).toBe(99);
    expect(strFromU8(b).split("\r\n")[0]).toBe(
      schemas[id].columns.map((x) => x.column).join(","),
    );
    expect(pkg.manifest.filingIndicators).toContain(
      id.toUpperCase() + "," + !!sample().tables[id].length,
    );
  }
});
for (const [n, file, data] of [
  [1, "reports/b_01.01.csv", "\ufeffbad"],
  [2, "META-INF/reportPackage.json", "{}"],
  [3, "reports/parameters.csv", "name,value"],
  [4, "reports/b_99.01.csv", ""],
  [4, "reports/FilingIndicators.csv", ""],
  [6, "reports/b_01.02.csv", '"broken'],
] as const)
  it("reject corrupt " + file, () => {
    const files = unzipSync(bytes);
    files[file] = strToU8(data);
    expect(
      validateZip(zipSync(files), pkg.filename).errors.map((x) => x.id),
    ).toContain("DORA-0" + n);
  });
it("5 filename", () =>
  expect(validateZip(bytes, "bad.zip").errors[0].id).toBe("DORA-05"));
it("non UTF8", () => {
  const f = unzipSync(bytes);
  f["reports/b_01.03.csv"] = new Uint8Array([255]);
  expect(validateZip(zipSync(f), pkg.filename).errors[0].id).toBe("DORA-01");
});
it("CSV mapping", () =>
  expect(
    extract("contractRef;vendor;service\nR1;ABC;S01")?.tables[ids[10]][0]
      .legalName,
  ).toBe("ABC"));
it("JSON extraction", async () =>
  expect(
    (
      await (
        await call("/api/extract", { text: JSON.stringify(sample()) })
      ).json<any>()
    ).valid,
  ).toBe(true));
const paidExport = (body: unknown) =>
  worker.fetch(
    new Request("https://unit.test/api/compile", {
      method: "POST",
      headers: { Authorization: "Bearer unit-key" },
      body: JSON.stringify(body),
    }),
    { ...env, PRO_KEY: "unit-key" },
    createExecutionContext(),
  );
it("export and download", async () => {
  const result = await (await paidExport(sample())).json<any>();
  const denied = await call("/api/compile", sample());
  expect(denied.status).toBe(402);
  expect((await denied.json<any>()).proUpgrade).toMatchObject({
    url: "https://cleardora.pistacks.com/checkout/filing-pass",
    advisorPassUrl: "https://cleardora.pistacks.com/checkout/advisor-pass",
    templateCount: 15,
    errorCount: 0,
  });
  expect((await call(result.downloadUrl)).status).toBe(402);
  const res = await worker.fetch(new Request("https://unit.test" + result.downloadUrl, {
    headers: { Authorization: "Bearer unit-key" },
  }), { ...env, PRO_KEY: "unit-key" }, createExecutionContext());
  expect(hash(new Uint8Array(await res.arrayBuffer()))).toBe(result.sha256);
});
it("upload archive", async () => {
  const res = await exports.default.fetch(
    "https://unit.test/api/validate-zip?filename=" + pkg.filename,
    { method: "POST", body: bytes },
  );
  expect((await res.json<any>()).valid).toBe(true);
});
it("error blocks export", async () =>
  expect((await call("/api/compile", sample(2))).status).toBe(422));
it("multi-entity plan", async () =>
  expect((await call("/api/compile", sample(1))).status).toBe(402));
it("quota concurrency", async () => {
  const db = env.DORA_DO.getByName(crypto.randomUUID());
  expect(
    (
      await Promise.all([1, 2, 3].map(() => db.reserve("compile", false)))
    ).filter(Boolean),
  ).toHaveLength(2);
});
it("AI quota", async () => {
  const db = env.DORA_DO.getByName(crypto.randomUUID());
  await db.reserve("ai", false);
  await db.reserve("ai", false);
  expect(await db.reserve("ai", false)).toBe(false);
  expect(await db.reserve("ai", true)).toBe(true);
});
it("signed supplier workflow", async () => {
  const register = sample(),
    line = register.tables[ids[4]][0];
  const invite = await (
    await call("/api/invite", { register, ...line })
  ).json<any>();
  const path = new URL(invite.url).pathname;
  expect((await call(path)).status).toBe(200);
  expect(
    (await call(path.slice(0, -1) + (path.endsWith("0") ? "1" : "0"))).status,
  ).toBe(410);
  const data = {
    legalName: "Test GmbH",
    lei: line.providerId,
    country: "eba_GA:DE",
    locationOfDataStorage: "eba_GA:DE",
    locationOfDataProcessing: "eba_GA:IE",
    subcontractors: [
      {
        legalName: "Sub",
        lei: computeValidLei("123456789012345678"),
        country: "eba_GA:NL",
      },
    ],
  };
  const api = "/api/v1" + path;
  expect((await call(api, { ...data, lei: "bad" })).status).toBe(422);
  expect((await call(api, data)).status).toBe(200);
  expect((await call(api, data)).status).toBe(410);
  const saved = await (
    await call("/api/workspace", undefined, { "x-workspace": invite.owner })
  ).json<Register>();
  expect(saved.tables[ids[10]][0].legalName).toBe(data.legalName);
  expect(saved.tables[ids[11]].at(-1)?.providerId).toBe(
    data.subcontractors[0].lei,
  );
  expect(verify(saved).valid).toBe(true);
});
for (const protocolVersion of versions)
  it(protocolVersion, async () =>
    expect(
      (await rpc("initialize", { protocolVersion })).result.protocolVersion,
    ).toBe(protocolVersion),
  );
function assertDescribedProperties(schema: any, path: string) {
  const props = schema?.properties;
  if (!props) return;
  for (const [key, prop] of Object.entries<any>(props)) {
    const next = `${path}.${key}`;
    expect(prop.description, next).toMatch(/\S/);
    assertDescribedProperties(prop, next);
  }
}

it("tool list", async () => {
  const { tools: listed } = (await rpc("tools/list")).result;
  expect(listed).toHaveLength(4);
  for (const tool of listed) {
    const readOnly = tool.name !== "compile_dora_xbrl_csv";
    expect(tool.title).toMatch(/\S/);
    expect(tool.annotations).toEqual({
      title: tool.title,
      readOnlyHint: readOnly,
      destructiveHint: false,
      idempotentHint: readOnly,
      openWorldHint: false,
    });
    expect(Object.keys(tool.inputSchema.properties).length).toBeGreaterThan(0);
    assertDescribedProperties(tool.inputSchema, tool.name);
  }
});
it("shows checkout terms and license activation on every listed tool", async () => {
  const { tools: listed, _meta } = (await rpc("tools/list")).result;
  const { upgrade } = _meta;
  expect(upgrade.checkoutUrl).toBe(
    "https://cleardora.pistacks.com/checkout/filing-pass",
  );
  expect(JSON.stringify(listed)).not.toMatch(
    /work\s*bench|deter\s*ministic|non[- ]summing|soc\s*rata|strictly\s+unbundled|evidence\s+graph|discrepancy\s+sheet|co[- ]pilot/i,
  );
  for (const { name, description } of listed) {
    expect(description, name).toContain(
      "Free: 100 MCP calls/month for validation, LEI checks and schema lookup, no ZIP exports.",
    );
    expect(description, name).toContain(
      "2027 Filing Pass ($199 once) for 1 LEI: https://cleardora.pistacks.com/checkout/filing-pass",
    );
    expect(description, name).toContain(
      "Advisor / Group Pass ($499 once) for up to 10 LEIs: https://cleardora.pistacks.com/checkout/advisor-pass",
    );
    expect(description, name).toContain(
      "unlimited register checks and ZIP exports for 12 months without auto-renewal",
    );
    expect(description, name).toContain(
      "LEI checks and schema lookups share 100 calls/month on either pass",
    );
    expect(description, name).toContain(
      "Pro ($149/mo): 10,000 MCP calls/month and unlimited ZIP exports: https://cleardora.pistacks.com/checkout/pro",
    );
    expect(description, name).toContain(
      "Wise B2B invoice: https://cleardora.pistacks.com/pricing#wise-invoice-panel",
    );
    expect(description, name).toContain(
      "Authorization: Bearer <Polar license key>",
    );
    for (const url of [
      upgrade.checkoutUrl,
      upgrade.advisorPassUrl,
      upgrade.wiseInvoiceUrl,
    ])
      expect(description, name).toContain(url);
  }
});
it("ping", async () => expect((await rpc("ping")).result).toEqual({}));
it("notifications", async () =>
  expect(
    (
      await call("/mcp", {
        jsonrpc: "2.0",
        method: "notifications/initialized",
      })
    ).status,
  ).toBe(202));
it("GET not allowed", async () =>
  expect((await call("/mcp")).status).toBe(405));
for (const [i, t] of tools.entries())
  it(String(t.name), async () => {
    const res = await rpc("tools/call", {
      name: t.name,
      arguments: {
        register: sample(),
        lei: sample().tables[ids[0]][0].entityLei,
        template: ids[0],
      },
    });
    const data = res.result.structuredContent;
    expect(data.proUpgrade).toBeTruthy();
    if (i === 1) expect(data.status).toBe(402);
    expect([data.valid, data.valid, data.valid, data.columns][i]).toBeTruthy();
  });
for (const path of [
  ...Object.keys(routes),
  "/sitemap.xml",
  "/llms.txt",
  "/robots.txt",
  "/.well-known/mcp.json",
  "/.well-known/mcp/server-card.json",
])
  it(path, async () => {
    expect(
      (
        await exports.default.fetch("https://unit.test" + path, {
          method: "HEAD",
        })
      ).status,
    ).toBe(200);
    const res = await call(path);
    expect(res.status).toBe(200);
    expect(res.headers.get("X-Frame-Options")).toBe("DENY");
    expect(await res.text()).toBeTruthy();
  });
it("badge", async () => {
  const res = await call("/badge/demo.svg");
  expect(res.headers.get("Content-Type")).toContain("image/svg+xml");
  expect(await res.text()).toContain("30/30");
});
it("indexnow", async () => {
  const k = "417190a388bb7aa90a71aec85e6e0eb7";
  expect(await (await call("/" + k + ".txt")).text()).toBe(k);
});
it("no ops or sentry", async () => {
  const request = new Request("https://cleardora.pistacks.com/", {
    headers: { "x-ops-capture": "1" },
  });
  expect(shouldSkipOpsFetch(request)).toBe(true);
  await reportOps(
    {
      app: "cleardora",
      kind: "error",
      route: "/",
      errorName: "test",
      message: "test",
    },
    request,
  );
  expect(fetch).not.toHaveBeenCalled();
});
it("recovery targets round up to hours and reimport as minutes", () => {
  const files = unzipSync(bytes);
  expect(strFromU8(files["reports/b_06.01.csv"])).toContain(",1,1,eba_ZZ:x793");
  expect(validateZip(bytes, pkg.filename).register.tables[ids[12]][0].rpo).toBe(
    "60",
  );
});
it("accept JSON ZIP envelope", async () =>
  expect((await (await call("/api/validate-zip", pkg)).json<any>()).valid).toBe(
    true,
  ));
it("empty register cannot pass by omission", () => {
  const r = sample();
  for (const id of ids.slice(3)) r.tables[id] = [];
  expect(verify(r).valid).toBe(false);
});
it("cross origin requests rejected", async () =>
  expect(
    (await call("/api/compile", sample(), { origin: "https://untrusted.test" }))
      .status,
  ).toBe(403));
it("unpublished badge is unverified", async () =>
  expect(
    await (await call("/badge/5493001KJTIIGC8Y1R12.svg")).text(),
  ).toContain("Unverified"));

it("isolates LEI and rank issues and reports identical counts via REST and MCP", async () => {
  const register = sample(3);
  const result = await (
    await call("/api/validate", register, { "x-sample": "1" })
  ).json<any>();
  expect(result.errors.map((e: { id: string }) => e.id)).toEqual([
    "DORA-10",
    "DORA-22",
  ]);
  expect(result.proUpgrade).toMatchObject({
    url: "https://cleardora.pistacks.com/checkout/filing-pass",
    errorCount: 2,
    templateCount: 15,
  });
  const response = await rpc("tools/call", {
    name: "validate_dora_roi",
    arguments: { register },
  });
  expect(response.result.structuredContent.proUpgrade).toEqual(
    result.proUpgrade,
  );
  expect(fetch).not.toHaveBeenCalled();
});

it("checks the sample ZIP before and after remediation", async () => {
  for (const fixed of [0, 1]) {
    const file = await (await call("/api/sample-zip?fixed=" + fixed)).json();
    const result = await (
      await call("/api/validate-zip", file, { "x-sample": "1" })
    ).json<any>();
    expect(
      result.errors.map((e: { ebaRuleRef: string }) => e.ebaRuleRef),
    ).toEqual(fixed ? [] : ["EBA-330", "EBA-808"]);
    expect(result.proUpgrade.errorCount).toBe(result.errors.length);
  }
  expect(fetch).not.toHaveBeenCalled();
});

it("publishes every page in both discovery documents", async () => {
  for (const path of ["/sitemap.xml", "/llms.txt"]) {
    const body = await (await call(path)).text();
    for (const route of Object.keys(routes))
      expect(body).toContain("https://cleardora.pistacks.com" + route);
  }
});

for (const [path, cc, nca] of [
  ["/acpr-france-dora-xbrl-csv", "FR", "ACPR"],
  ["/fma-austria-dora-register", "AT", "FMA"],
  ["/fsma-belgium-dora-roi", "BE", "NBB"],
]) {
  it("loads a matching register on " + path, async () => {
    expect(await (await call(path)).text()).toContain(
      'data-default="' + cc + '"',
    );
    const register = await (
      await call("/api/sample?cc=" + cc)
    ).json<Register>();
    expect(register.tables[ids[0]][0]).toMatchObject({
      country: "eba_GA:" + cc,
      nca,
    });
    expect(verify(register).errors).toEqual([]);
  });
}

it("accepts FSMA as an alternative Belgian supervisor only", () => {
  const be = sample(0, "BE"),
    fr = sample(0, "FR");
  be.tables[ids[0]][0].nca = fr.tables[ids[0]][0].nca = "FSMA";
  expect(verify(be).valid).toBe(true);
  expect(verify(fr).valid).toBe(false);
});

it("distinguishes live checks, examples and automatic LEI previews without network calls", async () => {
  const origin = "https://cleardora.pistacks.com";
  for (const path of [
    "/api/validate",
    "/api/validate-zip",
    "/api/compile",
    "/api/extract",
    "/mcp",
  ]) {
    for (const sample of [true, false]) {
      const req = new Request(origin + path, {
        headers: { "x-sample": sample ? "1" : "0" },
      });
      const stage = runStage(req);
      expect(stage).toBe(sample ? "sample_run" : "real_run");
      if (stage)
        await reportOps(
          { app: "cleardora", kind: "funnel", stage, route: path },
          req,
        );
    }
  }
  expect(
    runStage(
      new Request(origin + "/api/lei", { headers: { "x-preview": "1" } }),
    ),
  ).toBeNull();
  expect(fetch).not.toHaveBeenCalled();
});

const primary = "https://cleardora.pistacks.com";
const legacy = "https://dora.preps.in";

it("publishes matching registry and MCP discovery metadata", async () => {
  expect(registry.version).toBe("1.0.2");
  expect(registry.icons).toEqual([
    { src: primary + "/logo.png", mimeType: "image/png", sizes: ["512x512"] },
  ]);
  expect(registry.description.length).toBeLessThanOrEqual(100);
  expect(registry.websiteUrl).toBe(primary);
  expect(registry.remotes).toEqual([
    { type: "streamable-http", url: primary + "/mcp" },
  ]);
  expect(await (await call("/.well-known/mcp.json")).json()).toMatchObject({
    url: primary + "/mcp",
    icons: registry.icons,
    serverInfo: { version: registry.version },
  });
});

it("links to the canonical site, hub, support and beacon", async () => {
  const url = primary + "/b2b-advisory-api";
  const response = await exports.default.fetch(url);
  const html = await response.text();
  expect(html).toContain('rel="canonical" href="' + url + '"');
  expect(html).toContain('href="https://hub.pistacks.com"');
  expect(html).toContain("mailto:hello@pistacks.com");
  expect(html).toContain("https://ops.pistacks.com/beacon.js");
  expect(response.headers.get("Content-Security-Policy")).toContain(
    "connect-src 'self' https://ops.pistacks.com",
  );
});

for (const method of ["GET", "HEAD"]) {
  it(method + " redirects legacy pages, assets and endpoints", async () => {
    for (const path of [
      "/docs?a=x%2Fy&a=b+c",
      "/app.js",
      "/mcp",
      "/api/sample",
    ]) {
      const response = await exports.default.fetch(legacy + path, {
        method,
        redirect: "manual",
      });
      expect(response.status).toBe(301);
      expect(response.headers.get("Location")).toBe(primary + path);
    }
  });
}

it("serves static assets on the primary host", async () => {
  const response = await exports.default.fetch(primary + "/app.js");
  expect(response.status).toBe(200);
  expect(await response.text()).toContain("filing-pass");
});

for (const origin of [primary, legacy]) {
  it("handles API and MCP POSTs directly on " + origin, async () => {
    const post = (path: string, data: unknown) =>
      exports.default.fetch(origin + path, {
        method: "POST",
        redirect: "manual",
        headers: { origin, "Content-Type": "application/json" },
        body: JSON.stringify(data),
      });
    const api = await post("/api/lei", {
      lei: computeValidLei("123456789012345678"),
    });
    expect(api.status).toBe(200);
    expect(await api.json()).toMatchObject({ valid: true });
    const mcp = await post("/mcp", {
      jsonrpc: "2.0",
      id: 1,
      method: "initialize",
      params: {},
    });
    expect(mcp.status).toBe(200);
    expect(await mcp.json()).toMatchObject({
      result: { serverInfo: { version: registry.version } },
    });
  });
}

it("serves GET, HEAD, and OPTIONS /.well-known/mcp/server-card.json with CORS and Polar pricing", async () => {
  const headRes = await exports.default.fetch(
    "https://cleardora.pistacks.com/.well-known/mcp/server-card.json",
    { method: "HEAD" },
  );
  expect(headRes.status).toBe(200);
  expect(headRes.headers.get("Content-Type")).toContain("application/json");
  expect(headRes.headers.get("Access-Control-Allow-Origin")).toBe("*");
  expect(await headRes.text()).toBe("");

  const optRes = await exports.default.fetch(
    "https://cleardora.pistacks.com/.well-known/mcp/server-card.json",
    { method: "OPTIONS" },
  );
  expect(optRes.status).toBe(204);
  expect(optRes.headers.get("Access-Control-Allow-Origin")).toBe("*");

  const getRes = await exports.default.fetch(
    "https://cleardora.pistacks.com/.well-known/mcp/server-card.json",
  );
  expect(getRes.status).toBe(200);
  expect(getRes.headers.get("Content-Type")).toContain("application/json");
  expect(getRes.headers.get("Access-Control-Allow-Origin")).toBe("*");
  const card = await getRes.json<any>();
  expect(card.serverInfo).toMatchObject({
    name: registry.name,
    title: registry.title,
    version: registry.version,
    websiteUrl: "https://cleardora.pistacks.com",
  });
  expect(card.mcpEndpoint).toBe("https://cleardora.pistacks.com/mcp");
  expect(card.transport).toEqual({
    type: "streamable-http",
    endpoint: "https://cleardora.pistacks.com/mcp",
  });
  expect(card.discovery).toMatchObject({
    mcpManifest: "https://cleardora.pistacks.com/.well-known/mcp.json",
    serverCard:
      "https://cleardora.pistacks.com/.well-known/mcp/server-card.json",
    llmsTxt: "https://cleardora.pistacks.com/llms.txt",
  });
  expect(card.pricing).toMatchObject({
    proPlan: "ClearDORA Pro ($149/mo)",
    pricingUrl: "https://cleardora.pistacks.com/pricing",
    checkoutUrl: "https://cleardora.pistacks.com/checkout/filing-pass",
    wiseInvoiceUrl: "https://cleardora.pistacks.com/pricing#wise-invoice-panel",
  });
  expect(card.tools.map((t: any) => t.name)).toEqual(tools.map((t) => t.name));
});

it("surfaces MCP, server-card, Polar checkout, and Wise B2B upgrade URLs in /llms.txt", async () => {
  const body = await (await call("/llms.txt")).text();
  expect(body).toContain("https://cleardora.pistacks.com/mcp");
  expect(body).toContain(
    "https://cleardora.pistacks.com/.well-known/mcp/server-card.json",
  );
  expect(body.match(/\/checkout\/[a-z-]+/)?.[0]).toBe("/checkout/filing-pass");
  expect(body).toContain(
    "https://cleardora.pistacks.com/pricing#wise-invoice-panel",
  );
});

it("returns an inline-only ZIP for store: false", async () => {
  const response = await paidExport({
    register: sample(),
    store: false,
    publishBadge: true,
  });
  expect(response.status).toBe(200);
  const result = await response.json<any>();
  expect(result.base64).toBeTruthy();
  expect(result).not.toHaveProperty("downloadUrl");
});

it.each(["/", "/pricing", "/cbi-ireland-dora-register"])(
  "leads with the single-LEI pass on %s",
  async (path) => {
    const html = await (await call(path)).text();
    expect(
      html.match(
        /href="https:\/\/cleardora\.pistacks\.com\/checkout\/([^"]+)"/,
      )?.[1],
    ).toBe("filing-pass");
    expect(html).toContain("/checkout/advisor-pass");
    if (path === "/pricing") expect(html).not.toContain("/checkout/pro");
  },
);

it.each([
  "/cbi-ireland-dora-register", "/cssf-luxembourg-dora-roi",
  "/bafin-mvp-dora-roi-validator", "/dnb-mydnb-dora-xbrl-csv",
  "/fma-austria-dora-register", "/fsma-belgium-dora-roi",
  "/acpr-france-dora-xbrl-csv", "/dora-xbrl-csv-validator",
])("offers an inline LEI check before checkout on %s", async (path) => {
  const html = await (await call(path)).text();
  expect(html).toContain('for="lei"');
  expect(html.indexOf('for="lei"')).toBeLessThan(html.indexOf("/checkout/filing-pass"));
  expect(html).toContain('referrerpolicy="origin" href="https://cleardora.pistacks.com/checkout/filing-pass"');
  for (const field of ['<input id="lei"', '<output id="checksum"']) {
    expect(html).toContain(field);
    expect(html.indexOf(field)).toBeLessThan(html.indexOf("/checkout/filing-pass"));
  }
  expect(html.indexOf('class="price-feedback"')).toBeGreaterThan(html.indexOf("/checkout/filing-pass"));
});
