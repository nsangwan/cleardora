import { mcp } from "../src/mcp";
import { describe, expect, it, vi } from "vitest";
import { exports } from "cloudflare:workers";
import { sample } from "../src/samples";
import { computeValidLei, validateLei } from "../src/lei";
import { ids } from "../src/templates";

async function rpc(method: string, params: unknown = {}) {
  const res = await exports.default.fetch(
    "https://cleardora.pistacks.com/mcp",
    {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-PiStack-Internal": "1",
      },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
    },
  );
  return res.json<any>();
}

async function callValidate(args: unknown) {
  return rpc("tools/call", {
    name: "validate_dora_roi",
    arguments: args,
  });
}

describe("validate_lei_checksum", () => {
  const check = (lei: unknown) =>
    rpc("tools/call", {
      name: "validate_lei_checksum",
      arguments: { lei },
    });
  it("explains how to repair malformed LEIs", async () => {
    const { result } = await check("INVALID");
    expect(result.structuredContent).toMatchObject({
      valid: false,
      format: false,
      expectedLei: null,
      expectedCheckDigits: null,
      message: expect.stringContaining("ISO 17442"),
      repairHint: expect.stringContaining("^[A-Z0-9]{18}[0-9]{2}$"),
    });
    expect(result.structuredContent.repairHint).toContain(
      "990000DORATEST000133",
    );
    expect(JSON.parse(result.content[0].text)).toEqual(
      result.structuredContent,
    );
  });
  it.each([
    ["990000doratest000133", true, true],
    ["990000DORATEST000133", true, false],
    ["990000DORATEST000199", false, false],
  ] as const)("checks %s", async (lei, valid, normalized) => {
    const { result } = await check(lei);
    expect(result.structuredContent).toMatchObject({
      valid,
      format: true,
      normalized,
      normalizedLei: lei.toUpperCase(),
      expectedLei: "990000DORATEST000133",
      expectedCheckDigits: "33",
    });
    if (!valid) expect(result.structuredContent.repairHint).toContain("33");
  });
  it.each([null, 42, "", " "])("rejects invalid arguments %j", async (lei) => {
    const { error } = await check(lei);
    expect(error.code).toBe(-32602);
    expect(error.data.repairHint.summary).toContain("ISO 17442");
  });
});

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
      "https://cleardora.pistacks.com/checkout/filing-pass",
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
    expect(validateTool.inputSchema.properties.register.examples).toHaveLength(
      1,
    );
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
      url: "https://cleardora.pistacks.com/checkout/filing-pass",
      plan: "2027 Filing Pass ($199 once)",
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
      "https://cleardora.pistacks.com/checkout/filing-pass",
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
    expect(res.result.structuredContent.errors.map((e: any) => e.id)).toContain(
      "DORA-07",
    );
  });

  it("fails DORA-03 when baseCurrency is omitted and b_01.02 has conflicting currencies", async () => {
    const reg = sample(1);
    reg.tables["b_01.02"][1].currency = "eba_CU:USD";
    const { baseCurrency: _omit, ...restParams } = reg.parameters;
    const res = await callValidate({
      register: { parameters: restParams, tables: reg.tables },
    });
    expect(res.result.structuredContent.valid).toBe(false);
    expect(res.result.structuredContent.errors.map((e: any) => e.id)).toContain(
      "DORA-03",
    );
  });

  it("rejects partial reporting and contract inputs before license checks or metering", async () => {
    const { tables, parameters } = sample(0);
    const root = { "b_01.01": tables["b_01.01"] };
    const access = vi.fn(async () => false);
    const quota = vi.fn(async () => true);
    const run = vi.fn(async () => ({}));
    const onCall = vi.fn();
    for (const name of ["validate_dora_roi", "compile_dora_xbrl_csv"]) {
      for (const [args, rules] of [
        ...[
          undefined,
          null,
          [],
          {},
          [{}],
          [{ probe: true }],
          { rows: [{ serviceCode: " " }] },
        ].map((value) => [
          { parameters, tables: { ...tables, "b_02.02": value } },
          ["DORA-16"],
        ]),
        [{ contracts: tables["b_02.01"] }, ["DORA-03", "DORA-16"]],
        [{ parameters, tables: root }, ["DORA-15", "DORA-16"]],
        [
          { tables: root, contracts: { contractRef: "A" } },
          ["DORA-03", "DORA-16"],
        ],
        [{ parameters, tables: { ...tables, "b_02.01": [] } }, ["DORA-15"]],
        [
          {
            register: {
              parameters,
              tables: { ...tables, "b_02.01": [{ probe: true }] },
            },
          },
          ["DORA-15"],
        ],
      ]) {
        const response = await mcp(
          {
            jsonrpc: "2.0",
            id: 1,
            method: "tools/call",
            params: { name, arguments: args },
          },
          access,
          quota,
          run,
          onCall,
        );
        const { error } = await response.json<any>();
        expect(error.code).toBe(-32602);
        expect(error.data.repairHint.failingRules).toEqual(rules);
        expect(error.data._meta.upgrade.polarCheckoutUrl).toBe(
          "https://cleardora.pistacks.com/checkout/filing-pass",
        );
      }
    }
    expect(onCall).not.toHaveBeenCalled();
    expect(access).not.toHaveBeenCalled();
    expect(quota).not.toHaveBeenCalled();
    expect(run).not.toHaveBeenCalled();
  });

  it("rejects probes and conflicting sources before quota or verifier for both register tools", async () => {
    const { tables, parameters } = sample(0);
    const other = computeValidLei("222222222222222222");
    const quota = vi.fn(async () => true);
    const run = vi.fn(async () => ({}));
    for (const name of ["validate_dora_roi", "compile_dora_xbrl_csv"]) {
      for (const args of [
        {},
        { register: {} },
        {
          tables,
          reportingParams: parameters,
          reportingParameters: { entityID: other },
        },
        {
          tables,
          reportingParams: parameters,
          reportingParameters: JSON.stringify({ refPeriod: "2025-12-31" }),
        },
        { currency: "USD", payload: { register: { parameters, tables } } },
        {
          register: { tables, parameters },
          payload: { reportingEntityLEI: other },
        },
        {
          params: parameters,
          arguments: {
            reporting_params: { referenceDate: "2025-12-31" },
            register: { tables },
          },
        },
        { register: { tables: {} } },
        { parameters: sample(0).parameters },
        {
          payload: JSON.stringify({
            tables: { "b_01.01": [{}, { probe: true }, { name: " " }] },
          }),
        },
        { register: { contracts: [] } },
        { tables: { "b_01.01": [{ entityLei: { toString: null } }] } },
      ]) {
        const response = await mcp(
          {
            jsonrpc: "2.0",
            id: 1,
            method: "tools/call",
            params: { name, arguments: args },
          },
          false,
          quota,
          run,
        );
        const { error } = await response.json<any>();
        expect(error.code).toBe(-32602);
        expect(error.data.repairHint.summary).toContain("entityID");
        expect(
          error.data.repairHint.minimalValidExample.register.tables["b_01.01"],
        ).toHaveLength(1);
      }
    }
    expect(quota).not.toHaveBeenCalled();
    expect(run).not.toHaveBeenCalled();
  });

  it("accepts equivalent reporting aliases within and across sources", async () => {
    for (const index of [0, 1]) {
      const { tables, parameters } = sample(index);
      const aliases = {
        reportingEntityLEI: tables["b_01.01"][0].entityLei.toLowerCase(),
        currency: "eba_CU:eur",
        referenceDate: parameters.refPeriod + "T00:00:00.000Z",
      };
      const response = await callValidate({
        reportingParams: parameters,
        register: {
          tables,
          reportingParameters: { ...parameters, ...aliases },
        },
        base_currency: "eur",
      });
      expect(response.result.structuredContent.valid).toBe(true);
    }
  });

  it("rejects contradictory parameter and row aliases", async () => {
    const register = sample(0);
    register.parameters.reportingEntityLEI = "conflict";
    expect((await callValidate({ register })).error.code).toBe(-32602);
    delete register.parameters.reportingEntityLEI;
    register.tables["b_01.01"][0].entityLEI = "conflict";
    expect((await callValidate({ register })).error.code).toBe(-32602);
  });

  it("keeps intermediate reporting parameters and flags real mismatches with supplied contracts", async () => {
    const { tables, parameters } = sample(0);
    const { entityLei, ...other } = tables["b_01.01"][0];
    tables["b_01.01"] = [{ ...other, entityLEI: entityLei }];
    const nested = (lei: string) => ({
      arguments: JSON.stringify({
        reporting_params: {
          reporting_entity_lei: lei,
          reference_period: parameters.refPeriod,
          base_currency: parameters.baseCurrency,
        },
        register_of_information: { tables },
      }),
    });
    expect(
      (await callValidate(nested(entityLei))).result.structuredContent.valid,
    ).toBe(true);
    tables["b_02.01"] = [{ contractRef: "A" }];
    const { structuredContent: sc } = (await callValidate(nested("INVALID")))
      .result;
    expect(sc.valid).toBe(false);
    expect(sc.repairHint.failingRules).toEqual(
      expect.arrayContaining(["DORA-03", "DORA-15"]),
    );
    expect(sc.repairHint.summary).toContain("b_01.01[0].entityLei");
    expect(sc.repairHint.upgrade.polarCheckoutUrl).toBe(
      "https://cleardora.pistacks.com/checkout/filing-pass",
    );
    expect(sc.repairHint.upgrade.wiseInvoiceUrl).toBe(
      "https://cleardora.pistacks.com/pricing#wise-invoice-panel",
    );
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
      "https://cleardora.pistacks.com/api/sample",
    );
    expect(emptyRes.error.data.proUpgrade.url).toBe(
      "https://cleardora.pistacks.com/checkout/filing-pass",
    );

    const badTables = await callValidate({
      register: { parameters: {}, tables: 123 },
    });
    expect(badTables.error.code).toBe(-32602);
  });

  it("does not mutate the caller register object", async () => {
    const reg = sample(0);
    const snapshot = JSON.stringify(reg);
    reg.tables[ids[0]][0].entityLei =
      reg.tables[ids[0]][0].entityLei.toLowerCase();
    const before = JSON.stringify(reg);
    await callValidate({ register: reg });
    expect(JSON.stringify(reg)).toBe(before);
    expect(before).not.toBe(snapshot);
  });
});

describe("MCP DORA-15 alias, wrapper, single-object, and stringified JSON normalization", () => {
  it("normalizes all DORA b_02.01 contract aliases inside tables and at sibling level", async () => {
    const aliases = [
      "contracts",
      "ictContracts",
      "ict_contracts",
      "contractualArrangements",
      "contractual_arrangements",
      "arrangements",
      "b_02_01",
      "B_02.01",
      "b0201",
    ];

    for (const alias of aliases) {
      const reg = sample(0);
      const contracts = reg.tables["b_02.01"];
      const { ["b_02.01"]: _omit, ...restTables } = reg.tables;

      // Inside tables
      const resInside = await callValidate({
        register: {
          parameters: reg.parameters,
          tables: { ...restTables, [alias]: contracts },
        },
      });
      expect(resInside.result.structuredContent.valid).toBe(true);
      expect(resInside.result.structuredContent.passed).toBe(30);
      expect(resInside.result.structuredContent.repairHint).toBeUndefined();

      // At sibling level next to tables (even when tables['b_02.01'] is empty [])
      const resSibling = await callValidate({
        input: {
          parameters: reg.parameters,
          tables: { ...restTables, "b_02.01": [] },
          [alias]: contracts,
        },
      });
      expect(resSibling.result.structuredContent.valid).toBe(true);
      expect(resSibling.result.structuredContent.passed).toBe(30);
    }
  });

  it("finds intermediate contract aliases and rejects competing contract sets", async () => {
    const register = sample(0);
    const ict_contracts = register.tables["b_02.01"];
    register.tables["b_02.01"] = [];
    const data = { register, ict_contracts };
    const result = await callValidate({ payload: { data } });
    expect(result.result.structuredContent.valid).toBe(true);
    const sibling = await callValidate({ register, data: { ict_contracts } });
    expect(sibling.error.code).toBe(-32602);
    const conflict = await callValidate({
      data,
      contracts: [{ contractRef: "bad" }],
    });
    expect(conflict.error.code).toBe(-32602);
  });

  it("normalizes single-object-as-array for contracts and b_02.01 aliases", async () => {
    const reg = sample(0);
    const singleContract = reg.tables["b_02.01"][0];
    expect(singleContract).toBeTruthy();

    // Direct single object on contracts alias
    const res1 = await callValidate({
      input: {
        parameters: reg.parameters,
        tables: { ...reg.tables, "b_02.01": undefined },
        contracts: singleContract,
      },
    });
    const errors1 = res1.result.structuredContent.errors.map((e: any) => e.id);
    expect(errors1).not.toContain("DORA-15");

    // Stringified single object on b0201 alias
    const res2 = await callValidate({
      roi: {
        parameters: reg.parameters,
        tables: {
          ...reg.tables,
          "b_02.01": undefined,
          b0201: JSON.stringify(singleContract),
        },
      },
    });
    const errors2 = res2.result.structuredContent.errors.map((e: any) => e.id);
    expect(errors2).not.toContain("DORA-15");

    // Top-level standalone single-object contracts payload (without tables wrapper)
    const res3 = await callValidate({
      contracts: singleContract,
    });
    expect(res3.error.code).toBe(-32602);
    expect(res3.error.data.repairHint.failingRules).toEqual([
      "DORA-03",
      "DORA-16",
    ]);
  });

  it("unwraps nested wrapper combinations (input/register/roi/data/payload) and stringified JSON tables/arrays", async () => {
    const reg = sample(0);
    const contracts = reg.tables["b_02.01"];
    const { ["b_02.01"]: _omit, ...restTables } = reg.tables;

    const resNested = await callValidate({
      input: JSON.stringify({
        roi: {
          data: {
            parameters: JSON.stringify(reg.parameters),
            tables: JSON.stringify({
              ...restTables,
              ict_contracts: JSON.stringify(contracts),
            }),
          },
        },
      }),
    });
    expect(resNested.result.structuredContent.valid).toBe(true);
    expect(resNested.result.structuredContent.passed).toBe(30);

    // Also supports wrapped lei and template alias lookups
    const tmpl = await rpc("tools/call", {
      name: "lookup_dora_template_schema",
      arguments: { input: { payload: { template: "b0201" } } },
    });
    expect(tmpl.result.structuredContent.id).toBe("b_02.01");

    const lei = await rpc("tools/call", {
      name: "validate_lei_checksum",
      arguments: { data: { lei: "5493001KJTIIGC8Y1R12" } },
    });
    expect(lei.result.structuredContent.valid).toBe(true);
  });

  it("enforces prototype safety and bounded payload/key/row/recursion caps", async () => {
    // Prototype pollution in contracts and nested wrappers
    const malicious = JSON.parse(
      '{"input":{"__proto__":{"polluted":true},"constructor":{"prototype":{"polluted":true}},"contracts":{"__proto__":{"polluted":true},"contractRef":"C-1","arrangementType":"eba_CO:x1","currency":"eba_CU:EUR","annualExpense":"100"}}}',
    );
    await callValidate(malicious);
    expect(({} as any).polluted).toBeUndefined();

    // Excessive key count on object (>500 keys) rejected cleanly with -32602
    const manyKeys: Record<string, string> = {};
    for (let i = 0; i < 505; i++) manyKeys[`k_${i}`] = "v";
    const keyCapRes = await callValidate({ register: { tables: manyKeys } });
    expect(keyCapRes.error.code).toBe(-32602);

    // Excessive row count (>10,000 rows) rejected cleanly with -32602
    const tooManyRows = Array.from({ length: 10_001 }, () => ({
      contractRef: "C-1",
    }));
    const rowCapRes = await callValidate({
      register: { tables: { "b_02.01": tooManyRows } },
    });
    expect(rowCapRes.error.code).toBe(-32602);

    // Oversized stringified JSON (>4 MiB) rejected cleanly with -32602
    const hugeString = "{" + " ".repeat(4 * 1024 * 1024 + 10) + "}";
    const sizeCapRes = await callValidate({ register: hugeString });
    expect(sizeCapRes.error.code).toBe(-32602);

    // Excessive wrapper depth (>4 levels) rejected cleanly with -32602
    const deepWrapper = {
      input: { register: { roi: { data: { payload: sample(0) } } } },
    };
    const depthCapRes = await callValidate(deepWrapper);
    expect(depthCapRes.error.code).toBe(-32602);
  });

  it("returns actionable DORA-15 repairHint with minimalValidExample and live Polar + Wise B2B upgrade URLs", async () => {
    const reg = sample(0);
    reg.tables["b_02.01"] = [];

    const res = await callValidate({ register: reg });
    expect(res.error.code).toBe(-32602);
    const sc = res.error.data;
    expect(sc._meta.upgrade).toMatchObject({
      oneTimeUsd: 199,
      advisorPassUrl: "https://cleardora.pistacks.com/checkout/advisor-pass",
      pricingUrl: "https://cleardora.pistacks.com/pricing",
      polarCheckoutUrl: "https://cleardora.pistacks.com/checkout/filing-pass",
      wiseInvoiceUrl:
        "https://cleardora.pistacks.com/pricing#wise-invoice-panel",
      limits: {
        free: { monthlyMcpCalls: 100 },
        pro: { monthlyMcpCalls: 10000 },
      },
    });

    // repairHint assertions
    expect(sc.repairHint).toBeTruthy();
    expect(sc.repairHint.summary).toContain("b_02.01");
    expect(sc.repairHint.summary).toContain("contracts");
    expect(sc.repairHint.failingRules).toContain("DORA-15");
    expect(sc.repairHint.sampleUrl).toBe(
      "https://cleardora.pistacks.com/api/sample",
    );
    expect(sc.repairHint.minimalValidExample).toBeTruthy();
    expect(
      sc.repairHint.minimalValidExample.register.tables["b_02.01"],
    ).toHaveLength(1);
    expect(sc.repairHint.upgrade).toMatchObject({
      plan: "2027 Filing Pass ($199 once)",
      polarCheckoutUrl: "https://cleardora.pistacks.com/checkout/filing-pass",
      wiseInvoiceUrl:
        "https://cleardora.pistacks.com/pricing#wise-invoice-panel",
      pricingUrl: "https://cleardora.pistacks.com/pricing",
    });

    // proUpgrade also carries both Polar and Wise B2B URLs
    expect(sc.proUpgrade).toMatchObject({
      url: "https://cleardora.pistacks.com/checkout/filing-pass",
      wiseInvoiceUrl:
        "https://cleardora.pistacks.com/pricing#wise-invoice-panel",
    });

    const exRes = await callValidate(sc.repairHint.minimalValidExample);
    expect(exRes.result.structuredContent.valid).toBe(true);
  });

  it("includes repairHint with minimalValidExample and Polar + Wise URLs on -32602 invalid arguments", async () => {
    const res = await callValidate({});
    expect(res.error.data.repairHint.summary).toContain("ict_contracts");
    expect(res.error.code).toBe(-32602);
    expect(res.error.data.repairHint).toBeTruthy();
    expect(
      res.error.data.repairHint.minimalValidExample.register.tables["b_02.01"],
    ).toHaveLength(1);
    expect(res.error.data.repairHint.upgrade).toMatchObject({
      polarCheckoutUrl: "https://cleardora.pistacks.com/checkout/filing-pass",
      wiseInvoiceUrl:
        "https://cleardora.pistacks.com/pricing#wise-invoice-panel",
    });
  });

  it("verifies incomplete contract rows when service lines are supplied", async () => {
    const register = sample(0);
    register.tables["b_02.01"] = [{ contractRef: "A" }];
    const res = await callValidate({ register });
    expect(res.result.structuredContent.errors).toContainEqual(
      expect.objectContaining({
        id: "DORA-15",
        message: "Invalid contract, type, parent or annual cost.",
      }),
    );
  });

  it("still fails DORA-15 when contract fields are genuinely invalid", async () => {
    const reg = sample(0);
    reg.tables["b_02.01"][0].arrangementType = "INVALID";
    const res = await callValidate({ register: reg });
    expect(res.result.structuredContent.valid).toBe(false);
    expect(res.result.structuredContent.errors.map((e: any) => e.id)).toContain(
      "DORA-15",
    );
    expect(res.result.structuredContent.repairHint.failingRules).toContain(
      "DORA-15",
    );
  });
});

it("keeps upgrade links without suggesting register repairs for plan and quota limits", async () => {
  for (const status of [402, 429]) {
    const response = await mcp(
      {
        jsonrpc: "2.0",
        id: 1,
        method: "tools/call",
        params: {
          name: "compile_dora_xbrl_csv",
          arguments: { register: sample(1) },
        },
      },
      false,
      async () => status === 402,
      async () => ({ status: 402, error: "Pro required", valid: true }),
    );
    const { result } = await response.json<any>();
    expect(result.isError).toBe(true);
    expect(result.structuredContent.status).toBe(status);
    if (status === 402)
      expect(result.structuredContent.repairHint.upgrade.receiptUrl).toContain("/pricing#receipt");
    else expect(result.structuredContent.repairHint).toBeUndefined();
    expect(result._meta.upgrade.checkoutUrl).toBe(
      "https://cleardora.pistacks.com/checkout/filing-pass",
    );
  }
});

describe("MCP contract and service line inputs", () => {
  it("normalizes bounded row wrappers and intermediate service aliases", async () => {
    const register = sample();
    const contracts = register.tables["b_02.01"];
    const lines = register.tables["b_02.02"];
    register.tables["b_02.01"] = [];
    register.tables["b_02.02"] = [];
    for (const key of [
      "serviceLines",
      "service_lines",
      "contractualServiceLines",
      "ict_services",
      "contractServices",
      "b0202",
      "B_02_02",
    ]) {
      const response = await callValidate({
        payload: {
          register,
          ict_contracts: { items: JSON.stringify(contracts) },
          [key]: JSON.stringify({ data: { records: lines } }),
        },
      });
      expect(response.result.structuredContent.valid).toBe(true);
    }
  });

  it("accepts explicit nested lines and rejects conflicting sources or references", async () => {
    const register = sample();
    const lines = register.tables["b_02.02"];
    const contracts = register.tables["b_02.01"].map((row, i) => ({
      ...row,
      serviceLines: lines[i],
    }));
    register.tables["b_02.01"] = [];
    register.tables["b_02.02"] = [];
    expect(
      (await callValidate({ register, contracts })).result.structuredContent
        .valid,
    ).toBe(true);
    expect(
      (await callValidate({ register, contracts, serviceLines: lines })).error
        .code,
    ).toBe(-32602);
    contracts[0].serviceLines = lines[1];
    expect((await callValidate({ register, contracts })).error.code).toBe(
      -32602,
    );
  });

  it("rejects sibling, prototype, conflicting, and oversized service inputs", async () => {
    const register = sample();
    const serviceLines = register.tables["b_02.02"];
    register.tables["b_02.02"] = [];
    for (const args of [
      { register, data: { serviceLines } },
      {
        register,
        serviceLines: JSON.parse(
          '{"__proto__":{"serviceCode":"S01"},"constructor":{"prototype":{"polluted":true}}}',
        ),
      },
      { register, serviceLines, ictServices: serviceLines },
      {
        register,
        serviceLines: {
          rows: { items: { records: { data: { rows: serviceLines } } } },
        },
      },
      { register, serviceLines: { rows: Array(10001).fill({}) } },
    ])
      expect((await callValidate(args)).error.code).toBe(-32602);
    expect(({} as any).polluted).toBeUndefined();
  });

  it("returns a replayable DORA-16 repair and still verifies malformed single lines", async () => {
    const register = sample();
    register.tables["b_02.02"] = [];
    const { error } = await callValidate({ register });
    expect(error.code).toBe(-32602);
    const hint = error.data.repairHint;
    expect(hint.failingRules).toEqual(["DORA-16"]);
    expect(hint.summary).toContain("b_02.02");
    expect(hint.summary).toContain("contractRef");
    expect(hint.upgrade).toMatchObject({
      plan: "2027 Filing Pass ($199 once)",
      polarCheckoutUrl: "https://cleardora.pistacks.com/checkout/filing-pass",
      wiseInvoiceUrl:
        "https://cleardora.pistacks.com/pricing#wise-invoice-panel",
    });
    const example = hint.minimalValidExample;
    const [line] = example.register.tables["b_02.02"];
    expect((await callValidate(example)).result.structuredContent.passed).toBe(
      30,
    );
    example.register.tables["b_02.02"] = [];
    const args = { ...example, service_lines: line };
    expect((await callValidate(args)).result.structuredContent.valid).toBe(
      true,
    );
    line.contractRef = "unknown";
    const result = (await callValidate(args)).result.structuredContent;
    expect(result.valid).toBe(false);
    expect(result.repairHint.failingRules).toContain("DORA-16");
  });
});

it("shares the four-layer limit across JSON and arrangement wrappers", async () => {
  for (const id of ["b_02.01", "b_02.02"]) {
    const register = sample();
    let rows: unknown = register.tables[id];
    for (let i = 0; i < 4; i++) rows = JSON.stringify(rows);
    const validate = (value: unknown) =>
      callValidate({
        register: { ...register, tables: { ...register.tables, [id]: value } },
      });
    expect((await validate(rows)).result.structuredContent.valid).toBe(true);
    expect((await validate(JSON.stringify(rows))).error.code).toBe(-32602);
    expect((await validate({ items: rows })).error.code).toBe(-32602);
  }
});

it("keeps the DORA-16 hint for empty nested service rows on both tools", async () => {
  const register = sample();
  register.tables["b_02.02"] = [];
  const [first] = register.tables["b_02.01"];
  Object.assign(first, { serviceLines: [{}, { serviceCode: " " }] });
  for (const name of ["validate_dora_roi", "compile_dora_xbrl_csv"]) {
    const { error } = await rpc("tools/call", {
      name,
      arguments: { register },
    });
    expect(error.code).toBe(-32602);
    expect(error.data.repairHint.failingRules).toEqual(["DORA-16"]);
  }
});
