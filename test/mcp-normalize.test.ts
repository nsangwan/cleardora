import { describe, expect, it } from "vitest";
import { env, exports } from "cloudflare:workers";
import { sample } from "../src/samples";
import { computeValidLei, validateLei } from "../src/lei";
import { ids } from "../src/templates";

async function rpc(method: string, params: unknown = {}) {
  const res = await exports.default.fetch("https://dora.pistacks.com/mcp", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "X-PiStack-Internal": "1",
    },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
  });
  return res.json<any>();
}

async function callValidate(args: unknown) {
  return rpc("tools/call", {
    name: "validate_dora_roi",
    arguments: args,
  });
}

describe("MCP argument & DORA-03 normalization", () => {
  it("normalizes stringified JSON arguments and stringified register payloads", async () => {
    const reg = sample(0);

    const res1 = await callValidate(JSON.stringify({ register: reg }));
    expect(res1.result.isError).toBe(false);
    expect(res1.result.structuredContent.valid).toBe(true);
    expect(res1.result.structuredContent.passed).toBe(30);

    const res2 = await callValidate({ register: JSON.stringify(reg) });
    expect(res2.result.structuredContent.valid).toBe(true);
    expect(res2.result.structuredContent.passed).toBe(30);

    const res3 = await callValidate({
      register: JSON.stringify(JSON.stringify(reg)),
    });
    expect(res3.result.structuredContent.valid).toBe(true);
  });

  it("unwraps common wrapper envelopes and direct top-level registers", async () => {
    const reg = sample(0);
    for (const args of [
      { payload: reg },
      { data: reg },
      { roi: reg },
      { register: { register: reg } },
      { register: { payload: reg } },
      reg,
    ]) {
      const res = await callValidate(args);
      expect(res.result.structuredContent.valid).toBe(true);
      expect(res.result.structuredContent.passed).toBe(30);
    }
  });

  it("normalizes snake_case parameters, parameter container aliases, and uppercase table IDs", async () => {
    const reg = sample(0);
    const upperTables = Object.fromEntries(
      Object.entries(reg.tables).map(([k, v]) => [k.toUpperCase(), v]),
    );
    const res = await callValidate({
      register: {
        reporting_parameters: {
          entity_id: `  rs:${reg.tables["b_01.01"][0].entityLei.toLowerCase()}.ind  `,
          ref_period: "2026-12-31T00:00:00Z",
          base_currency: "iso4217:eur",
          decimals_monetary: 0,
          decimals_integer: 0,
        },
        tables: upperTables,
      },
    });
    expect(res.result.structuredContent.valid).toBe(true);
    expect(res.result.structuredContent.passed).toBe(30);
  });

  it("canonicalizes bare currency, eba_CU currency, bare LEI entityID, ISO midnight dates, and lowercase LEI in rows", async () => {
    const reg = sample(0);
    const lei = reg.tables["b_01.01"][0].entityLei;

    reg.parameters.entityID = lei.toLowerCase();
    reg.parameters.baseCurrency = "eur";
    reg.parameters.refPeriod = "2026-12-31T00:00:00.000Z";
    reg.tables["b_01.01"][0].entityLei = " " + lei.toLowerCase() + " ";
    reg.tables["b_01.01"][0].refPeriod = "2026-12-31T00:00:00+00:00";

    const res = await callValidate({ register: reg });
    expect(res.result.structuredContent.valid).toBe(true);
    expect(res.result.structuredContent.passed).toBe(30);

    // Also test eba_CU:EUR in parameters.baseCurrency
    const reg2 = sample(0);
    reg2.parameters.baseCurrency = "eba_CU:EUR";
    const res2 = await callValidate({ register: reg2 });
    expect(res2.result.structuredContent.valid).toBe(true);
  });

  it("unambiguously derives omitted parameters from single-entity and multi-entity registers", async () => {
    const single = sample(0);
    const singleRes = await callValidate({
      register: { tables: single.tables },
    });
    expect(singleRes.result.structuredContent.valid).toBe(true);
    expect(singleRes.result.structuredContent.passed).toBe(30);

    const multi = sample(1);
    const multiRes = await callValidate({
      register: { tables: multi.tables },
    });
    expect(multiRes.result.structuredContent.valid).toBe(true);
    expect(multiRes.result.structuredContent.passed).toBe(30);
  });

  it("unambiguously derives omitted b_01.01 entityLei/refPeriod from parameters (vice versa)", async () => {
    const reg = sample(0);
    reg.tables["b_01.01"][0].refPeriod = "";
    reg.tables["b_01.01"][0].entityLei = "";

    const res = await callValidate({ register: reg });
    expect(res.result.structuredContent.valid).toBe(true);
    expect(res.result.structuredContent.passed).toBe(30);
  });

  it("supports snake_case row keys in tables", async () => {
    const reg = sample(0);
    const row = reg.tables["b_01.01"][0];
    const snakeRow = {
      entity_lei: row.entityLei,
      name: row.name,
      country: row.country,
      entity_type: row.entityType,
      nca: row.nca,
      ref_period: row.refPeriod,
    };
    const res = await callValidate({
      register: {
        parameters: reg.parameters,
        tables: { ...reg.tables, "b_01.01": [snakeRow] },
      },
    });
    expect(res.result.structuredContent.valid).toBe(true);
  });

  it("normalizes template and lei tool aliases cleanly", async () => {
    const tmpl = await rpc("tools/call", {
      name: "lookup_dora_template_schema",
      arguments: { template_id: " B_01.01 " },
    });
    expect(tmpl.result.structuredContent.id).toBe("b_01.01");
    expect(tmpl.result.structuredContent.proUpgrade.url).toBe(
      env.POLAR_CHECKOUT_URL,
    );

    const lei = await rpc("tools/call", {
      name: "validate_lei_checksum",
      arguments: { entity_lei: " 5493001KJTIIGC8Y1R12 " },
    });
    expect(lei.result.structuredContent.valid).toBe(true);
  });

  it("exposes concrete matching register examples in tools/list and Polar checkout URL", async () => {
    const list = await rpc("tools/list");
    const validateTool = list.result.tools.find(
      (t: any) => t.name === "validate_dora_roi",
    );
    expect(validateTool.inputSchema.properties.register.examples).toHaveLength(1);
    const ex = validateTool.inputSchema.properties.register.examples[0];
    expect(validateLei(ex.tables["b_01.01"][0].entityLei).valid).toBe(true);
    expect(ex.parameters.entityID).toBe(
      `rs:${ex.tables["b_01.01"][0].entityLei}.IND`,
    );
    expect(ex.parameters.refPeriod).toBe(ex.tables["b_01.01"][0].refPeriod);

    // Calling validate_dora_roi with the exact tools/list example must pass DORA-03 and DORA-07 cleanly
    const exRes = await callValidate({ register: ex });
    const exErrorIds = exRes.result.structuredContent.errors.map(
      (e: any) => e.id,
    );
    expect(exErrorIds).not.toContain("DORA-03");
    expect(exErrorIds).not.toContain("DORA-07");

    const res = await callValidate({ register: sample(0) });
    expect(res.result.structuredContent.proUpgrade).toMatchObject({
      url: env.POLAR_CHECKOUT_URL,
      plan: "ClearDORA Pro ($149/mo)",
    });
  });
});

describe("Genuine DORA-03 and DORA-07 mismatches MUST still fail", () => {
  it("fails DORA-03 when parameters.entityID conflicts with b_01.01[0].entityLei", async () => {
    const reg = sample(0);
    const otherLei = computeValidLei("111111111111111111");
    reg.parameters.entityID = `rs:${otherLei}.IND`;

    const res = await callValidate({ register: reg });
    expect(res.result.structuredContent.valid).toBe(false);
    const dora03 = res.result.structuredContent.errors.find(
      (e: any) => e.id === "DORA-03",
    );
    expect(dora03).toBeTruthy();
    expect(dora03.fix).toContain(otherLei);
    expect(dora03.fix).toContain(reg.tables["b_01.01"][0].entityLei);
    expect(res.result.structuredContent.proUpgrade.url).toBe(
      env.POLAR_CHECKOUT_URL,
    );
  });

  it("fails DORA-03 when bare LEI in parameters.entityID conflicts with b_01.01[0].entityLei", async () => {
    const reg = sample(0);
    const conflictLei = computeValidLei("222222222222222222");
    reg.parameters.entityID = conflictLei;

    const res = await callValidate({ register: reg });
    expect(res.result.structuredContent.valid).toBe(false);
    const dora03 = res.result.structuredContent.errors.find(
      (e: any) => e.id === "DORA-03",
    );
    expect(dora03).toBeTruthy();
    expect(dora03.fix).toContain(conflictLei);
    expect(dora03.fix).toContain(reg.tables["b_01.01"][0].entityLei);
  });

  it("fails DORA-03 when multi-entity consolidation explicitly specifies .IND instead of .CON", async () => {
    const reg = sample(1);
    expect(reg.tables["b_01.02"].length).toBeGreaterThan(1);
    reg.parameters.entityID = reg.parameters.entityID.replace(/\.CON$/, ".IND");

    const res = await callValidate({ register: reg });
    expect(res.result.structuredContent.valid).toBe(false);
    const dora03 = res.result.structuredContent.errors.find(
      (e: any) => e.id === "DORA-03",
    );
    expect(dora03).toBeTruthy();
    expect(dora03.fix).toContain(".CON");
  });

  it("fails DORA-03 when baseCurrency is an invalid currency code", async () => {
    for (const bad of ["iso4217:ZZZ", "ZZZ", "EURO"]) {
      const reg = sample(0);
      reg.parameters.baseCurrency = bad;
      const res = await callValidate({ register: reg });
      expect(res.result.structuredContent.valid).toBe(false);
      expect(
        res.result.structuredContent.errors.map((e: any) => e.id),
      ).toContain("DORA-03");
    }
  });

  it("fails DORA-03 when decimalsMonetary is explicitly non-zero", async () => {
    for (const bad of ["-3", "2", 2]) {
      const reg = sample(0);
      (reg.parameters as any).decimalsMonetary = bad;
      const res = await callValidate({ register: reg });
      expect(res.result.structuredContent.valid).toBe(false);
      expect(
        res.result.structuredContent.errors.map((e: any) => e.id),
      ).toContain("DORA-03");
    }
  });

  it("fails DORA-03 and DORA-07 on invalid refPeriod date", async () => {
    const reg = sample(0);
    reg.parameters.refPeriod = "2026-02-29";
    const res = await callValidate({ register: reg });
    const errorIds = res.result.structuredContent.errors.map((e: any) => e.id);
    expect(errorIds).toContain("DORA-03");
    expect(errorIds).toContain("DORA-07");
  });

  it("fails DORA-07 when parameters.refPeriod conflicts with b_01.01[0].refPeriod", async () => {
    const reg = sample(0);
    reg.parameters.refPeriod = "2025-12-31";
    const res = await callValidate({ register: reg });
    expect(res.result.structuredContent.valid).toBe(false);
    expect(
      res.result.structuredContent.errors.map((e: any) => e.id),
    ).toContain("DORA-07");
  });

  it("fails DORA-03 when baseCurrency is omitted and b_01.02 has conflicting currencies", async () => {
    const reg = sample(1);
    reg.tables["b_01.02"][1].currency = "eba_CU:USD";
    const { baseCurrency: _omit, ...restParams } = reg.parameters;
    const res = await callValidate({
      register: { parameters: restParams, tables: reg.tables },
    });
    expect(res.result.structuredContent.valid).toBe(false);
    expect(
      res.result.structuredContent.errors.map((e: any) => e.id),
    ).toContain("DORA-03");
  });

  it("fails DORA-03 on empty register", async () => {
    const res = await callValidate({ register: { tables: {} } });
    expect(res.result.structuredContent.valid).toBe(false);
    expect(
      res.result.structuredContent.errors.map((e: any) => e.id),
    ).toContain("DORA-03");
  });
});

describe("MCP normalization security & edge cases", () => {
  it("blocks prototype pollution attempts", async () => {
    const malicious = JSON.parse(
      '{"register":{"__proto__":{"polluted":true},"parameters":{"constructor":{"prototype":{"polluted":true}}},"tables":{"b_01.01":[{"__proto__":{"polluted":true},"entityLei":"990000DORATEST000181"}]}}}',
    );
    await callValidate(malicious);
    expect(({} as any).polluted).toBeUndefined();
  });

  it("rejects deeply nested wrapper envelopes and invalid shapes with -32602", async () => {
    let nested: any = sample(0);
    for (let i = 0; i < 8; i++) nested = { register: nested };
    const deepRes = await callValidate(nested);
    expect(deepRes.error.code).toBe(-32602);

    const emptyRes = await callValidate({});
    expect(emptyRes.error.code).toBe(-32602);
    expect(emptyRes.error.data.hint).toContain("parameters.entityID");
    expect(emptyRes.error.data.sampleUrl).toBe(
      "https://dora.pistacks.com/api/sample",
    );
    expect(emptyRes.error.data.proUpgrade.url).toBe(env.POLAR_CHECKOUT_URL);

    const badTables = await callValidate({
      register: { parameters: {}, tables: 123 },
    });
    expect(badTables.error.code).toBe(-32602);
  });

  it("does not mutate the caller register object", async () => {
    const reg = sample(0);
    const snapshot = JSON.stringify(reg);
    reg.tables[ids[0]][0].entityLei = reg.tables[ids[0]][0].entityLei.toLowerCase();
    const before = JSON.stringify(reg);
    await callValidate({ register: reg });
    expect(JSON.stringify(reg)).toBe(before);
    expect(before).not.toBe(snapshot);
  });
});
