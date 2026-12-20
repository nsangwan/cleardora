import registry from "../server.json";
import {
  PRICING_URL,
  WISE_INVOICE_URL,
  proUpgrade,
  validatePolarCheckoutUrl,
} from "./upgrade";
import { ids, schemas } from "./templates";
import { validateLei } from "./lei";
import {
  normalizeMcpArguments,
  normalizeMcpLeiArg,
  normalizeMcpRegisterArgs,
  normalizeMcpTemplateArg,
} from "./mcpNormalize";
export const versions = ["2025-03-26", "2025-06-18", "2025-11-25"];
export const serverInfo = { name: "cleardora", version: registry.version };
const tableDescriptions: Record<string, string> = {
  "b_01.01":
    "Entity maintaining the register (1 row: entityLei, name, country, entityType, nca, refPeriod). Primary key: entityLei.",
  "b_01.02":
    "Financial entities within the scope of consolidation (entityLei, name, country, entityType, hierarchy, parentLei, lastUpdate, inclusionDate, deletionDate, currency, totalAssets in nominal base currency units). Primary key: entityLei.",
  "b_01.03":
    "Branches of financial entities outside the head office member state (branchId, headOfficeLei, name, country). Supply [] if none. Primary key: branchId.",
  "b_02.01":
    "Contractual arrangements general information (contractRef, arrangementType, overarchingRef, currency, annualExpense in nominal currency units). Primary key: contractRef.",
  "b_02.02":
    "Contractual arrangements specific information linking contracts, entities, ICT providers, functions, dates, notice periods in days, storage and locations (eba_GA:CC). Primary key: (contractRef, entityLei, providerId, idType, functionId, serviceCode).",
  "b_02.03":
    "Linked or overarching contractual arrangements (contractRef, linkedRef, linked). Supply [] if none. Primary key: (contractRef, linkedRef).",
  "b_03.01":
    "Entities signing contractual arrangements for receiving ICT services (contractRef, entityLei, signed). Primary key: (contractRef, entityLei).",
  "b_03.02":
    "ICT third-party service providers signing contractual arrangements (contractRef, providerId, idType). Primary key: (contractRef, providerId).",
  "b_03.03":
    "Entities making use of ICT services under the contract when distinct from signing entities (contractRef, entityLei, signed). Supply [] if none. Primary key: (contractRef, entityLei).",
  "b_04.01":
    "Financial entities making use of the ICT services (contractRef, entityLei, indicator, branchId). Primary key: (contractRef, entityLei, indicator, branchId).",
  "b_05.01":
    "ICT third-party service providers master register (providerId, idType, alternateId, alternateType, legalName, latinName, providerType, country, currency, annualExpense, parentId, parentType). Primary key: providerId.",
  "b_05.02":
    "ICT service sub-contracting supply chain ranking (contractRef, serviceCode, providerId, idType, rank starting at 1, recipientId, recipientType). Primary key: (contractRef, serviceCode, providerId, idType).",
  "b_06.01":
    "Identification of critical or important functions (functionId, activity, name, entityLei, criticality, reason, assessmentDate, rto and rpo in minutes, impact). Primary key: functionId.",
  "b_07.01":
    "Assessments of ICT services supporting critical or important functions (contractRef, providerId, idType, serviceCode, substitutability, reason, lastAudit, exitPlan, reintegration, impact, alternatives, alternativeNames). Primary key: (contractRef, providerId, idType, serviceCode).",
  "b_99.01":
    "Definitions of entity-internal codes and terms used across the register (code, description, definition3..definition19). Supply [] if none. Primary key: code.",
};
const register = {
  type: "object",
  description:
    "Complete DORA Register of Information JSON object with EBA 4.0 reporting parameters and 15 template tables (GET https://cleardora.pistacks.com/api/sample returns a complete 30/30 valid example). parameters.entityID must match b_01.01[0].entityLei (rs:<20-char LEI>.IND for a single entity in b_01.02, or .CON when b_01.02 has >1 entity) and parameters.refPeriod must match b_01.01[0].refPeriod (YYYY-MM-DD).",
  examples: [
    {
      parameters: {
        entityID: "rs:990000DORATEST000133.IND",
        refPeriod: "2026-12-31",
        baseCurrency: "iso4217:EUR",
        decimalsMonetary: "0",
        decimalsInteger: "0",
      },
      tables: {
        "b_01.01": [
          {
            entityLei: "990000DORATEST000133",
            name: "Example Financial Entity",
            country: "eba_GA:DE",
            entityType: "eba_CT:x12",
            nca: "BaFin",
            refPeriod: "2026-12-31",
          },
        ],
        "b_01.02": [
          {
            entityLei: "990000DORATEST000133",
            name: "Example Financial Entity",
            country: "eba_GA:DE",
            entityType: "eba_CT:x12",
            hierarchy: "eba_RP:x210",
            parentLei: "",
            lastUpdate: "2026-12-31",
            inclusionDate: "2025-01-17",
            deletionDate: "",
            currency: "eba_CU:EUR",
            totalAssets: "50000000",
          },
        ],
      },
    },
  ],
  properties: {
    parameters: {
      type: "object",
      description:
        "EBA xBRL-CSV reporting parameters written to reports/parameters.csv (entityID, refPeriod, baseCurrency, decimalsMonetary, decimalsInteger).",
      properties: {
        entityID: {
          type: "string",
          description:
            "Reporting entity identifier formatted as rs:<20-char LEI>.IND (individual) or rs:<20-char LEI>.CON (consolidated group), matching b_01.01[0].entityLei. Example: rs:990000DORATEST000133.IND.",
          examples: ["rs:990000DORATEST000133.IND"],
        },
        refPeriod: {
          type: "string",
          description:
            "Reporting reference date in ISO 8601 YYYY-MM-DD format, matching b_01.01[0].refPeriod. Example: 2026-12-31.",
          examples: ["2026-12-31"],
        },
        baseCurrency: {
          type: "string",
          description:
            "Reporting base currency prefixed with iso4217: and an uppercase 3-letter ISO 4217 code. Example: iso4217:EUR.",
          examples: ["iso4217:EUR"],
        },
        decimalsMonetary: {
          type: "string",
          description:
            'Monetary precision exponent for xBRL-CSV export; ClearDORA profile requires "0". Example: "0".',
          examples: ["0"],
        },
        decimalsInteger: {
          type: "string",
          description:
            'Integer precision exponent for xBRL-CSV export; defaults to "0". Example: "0".',
          examples: ["0"],
        },
      },
    },
    tables: {
      type: "object",
      description:
        "Map of all 15 EBA 4.0 DORA Register of Information template tables keyed by lowercase template ID (b_01.01 through b_99.01). Each row may use field names or EBA cNNNN column codes.",
      properties: Object.fromEntries(
        ids.map((id) => [
          id,
          {
            type: "array",
            description: tableDescriptions[id],
            items: { type: "object" },
          },
        ]),
      ),
    },
  },
  required: ["parameters", "tables"],
};
const toolConfigs = [
  {
    name: "validate_dora_roi",
    title: "Validate DORA Register of Information",
    description:
      "Check a DORA register against 30 EBA 4.0 preparation rules. Pass { register: { parameters, tables } } where parameters.entityID matches b_01.01[0].entityLei (rs:<LEI>.IND or .CON) and parameters.refPeriod matches b_01.01[0].refPeriod (YYYY-MM-DD). Fetch a complete 30/30 passing example from GET https://cleardora.pistacks.com/api/sample.",
    key: "register",
    schema: register,
    annotations: {
      title: "Validate DORA Register of Information",
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    },
  },
  {
    name: "compile_dora_xbrl_csv",
    title: "Compile DORA xBRL-CSV Filing Package",
    description:
      "Check and compile an EBA 4.0 xBRL-CSV ZIP package using an export credit. Pass { register: { parameters, tables } } with matching parameters and b_01.01/b_01.02 rows (see GET https://cleardora.pistacks.com/api/sample).",
    key: "register",
    schema: register,
    annotations: {
      title: "Compile DORA xBRL-CSV Filing Package",
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: false,
      openWorldHint: false,
    },
  },
  {
    name: "validate_lei_checksum",
    title: "Validate ISO 17442 LEI Checksum",
    description: "Check an ISO 17442 identifier and return expected digits.",
    key: "lei",
    schema: {
      type: "string",
      description:
        "20-character ISO 17442 Legal Entity Identifier (18 uppercase alphanumeric characters followed by 2 MOD 97-10 check digits, no spaces or hyphens). Example: 5493001KJTIIGC8Y1R12.",
      examples: ["5493001KJTIIGC8Y1R12"],
    },
    annotations: {
      title: "Validate ISO 17442 LEI Checksum",
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    },
  },
  {
    name: "lookup_dora_template_schema",
    title: "Look up DORA RoI Template Schema",
    description: "Get RoI columns, domain prefixes and foreign keys.",
    key: "template",
    schema: {
      type: "string",
      enum: ids,
      description:
        "Lowercase EBA DORA 4.0 Register of Information template identifier from b_01.01 through b_99.01. Example: b_01.01.",
      examples: ["b_01.01"],
    },
    annotations: {
      title: "Look up DORA RoI Template Schema",
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    },
  },
];
export const tools = toolConfigs.map(
  ({ name, title, description, key, schema, annotations }) => ({
    name,
    title,
    description,
    inputSchema: {
      type: "object",
      properties: { [key]: schema },
      required: [key],
    },
    annotations,
  }),
);
const SAMPLE_URL = "https://cleardora.pistacks.com/api/sample";

const MINIMAL_VALID_REGISTER_EXAMPLE = {
  register: {
    parameters: {
      entityID: "rs:990000DORATEST000133.IND",
      refPeriod: "2026-12-31",
      baseCurrency: "iso4217:EUR",
      decimalsMonetary: "0",
      decimalsInteger: "0",
    },
    tables: {
      "b_01.01": [
        {
          entityLei: "990000DORATEST000133",
          name: "Example Financial Entity",
          country: "eba_GA:DE",
          entityType: "eba_CT:x12",
          nca: "BaFin",
          refPeriod: "2026-12-31",
        },
      ],
      "b_01.02": [
        {
          entityLei: "990000DORATEST000133",
          name: "Example Financial Entity",
          country: "eba_GA:DE",
          entityType: "eba_CT:x12",
          hierarchy: "eba_RP:x210",
          parentLei: "",
          lastUpdate: "2026-12-31",
          inclusionDate: "2025-01-17",
          deletionDate: "",
          currency: "eba_CU:EUR",
          totalAssets: "50000000",
        },
      ],
      "b_02.01": [
        {
          contractRef: "ICT-2026-001",
          arrangementType: "eba_CO:x1",
          overarchingRef: "",
          currency: "eba_CU:EUR",
          annualExpense: "120000",
        },
      ],
    },
  },
};

function buildRepairHint(
  checkout: string,
  pro: boolean,
  toolIndex: number,
  errors?: Array<{ id?: string; message?: string }>,
) {
  const failingRules = Array.isArray(errors)
    ? [...new Set(errors.map((e) => e?.id).filter((id): id is string => !!id))]
    : [];
  const hasDora15 = failingRules.includes("DORA-15");
  const hasDora03 = failingRules.includes("DORA-03");

  let summary: string;
  if (toolIndex === 2) {
    summary =
      'Supply a 20-character ISO 17442 LEI string in { lei: "5493001KJTIIGC8Y1R12" }.';
  } else if (toolIndex === 3) {
    summary =
      'Supply one of the 15 EBA DORA 4.0 template IDs in { template: "b_02.01" }.';
  } else if (hasDora15) {
    summary =
      'Supply at least one ICT contractual arrangement in register.tables["b_02.01"] (aliases accepted: contracts, ictContracts, contractualArrangements, b_02_01, B_02.01, b0201; single object or array) with contractRef, arrangementType (eba_CO:x1–x3), currency (eba_CU:EUR), and annualExpense.';
  } else if (failingRules.length > 0) {
    summary = `Fix failing DORA rules (${failingRules.join(", ")}) in register.tables and re-run validate_dora_roi. Fetch ${SAMPLE_URL} for a complete 30/30 passing register.`;
  } else {
    summary = `Pass { register: { parameters, tables } } with matching parameters and EBA 4.0 template arrays (b_01.01..b_99.01), or fetch ${SAMPLE_URL} for a complete 30/30 passing example.`;
  }

  if (hasDora03 || (toolIndex < 2 && !failingRules.length)) {
    summary =
      'Supply populated register.tables rows. Match register.parameters.entityID to b_01.01[0].entityLei as rs:<20-char LEI>.IND or .CON (use .CON for multiple entities in b_01.02). Match refPeriod to b_01.01[0].refPeriod (YYYY-MM-DD). Set baseCurrency to your ISO 4217 currency (e.g. iso4217:EUR) and decimalsMonetary to "0".' +
      (hasDora15 ? " " + summary : "");
  }

  const minimalValidExample =
    toolIndex === 2
      ? { lei: "5493001KJTIIGC8Y1R12" }
      : toolIndex === 3
        ? { template: "b_02.01" }
        : MINIMAL_VALID_REGISTER_EXAMPLE;

  return {
    summary,
    ...(failingRules.length > 0 ? { failingRules } : {}),
    sampleUrl: SAMPLE_URL,
    minimalValidExample,
    ...(pro
      ? {}
      : {
          upgrade: {
            plan: "ClearDORA Pro ($149/mo)",
            polarCheckoutUrl: validatePolarCheckoutUrl(checkout) ?? PRICING_URL,
            wiseInvoiceUrl: WISE_INVOICE_URL,
            pricingUrl: PRICING_URL,
          },
        }),
  };
}

export async function mcp(
  body: any,
  access: boolean | (() => Promise<boolean>),
  checkout: string,
  quota: () => Promise<boolean>,
  run: (input: any, compile: boolean) => Promise<any>,
) {
  let pro = access === true;
  const { id, method, params } = body ?? {};
  const reply = (result: any) => {
    if (method !== "ping") {
      const polarCheckoutUrl = validatePolarCheckoutUrl(checkout);
      result._meta = {
        upgrade: {
          plan: "ClearDORA Pro",
          monthlyUsd: 149,
          pricingUrl: PRICING_URL,
          polarCheckoutUrl,
          checkoutUrl: polarCheckoutUrl
            ? new URL("/checkout/pro", PRICING_URL).href
            : null,
          wiseInvoiceUrl: WISE_INVOICE_URL,
          wiseIntakeUrl: new URL("/api/v1/lead", PRICING_URL).href,
          limits: {
            free: {
              monthlyMcpCalls: 100,
              monthlyExports: 2,
              monthlyAi: 2,
              entities: 1,
              contracts: 10,
            },
            pro: {
              monthlyMcpCalls: 10000,
              monthlyExports: "unlimited",
              monthlyAi: 100,
            },
          },
        },
      };
    }
    return Response.json({ jsonrpc: "2.0", id, result });
  };
  const err = (code: number, message: string, data?: Record<string, unknown>) =>
    Response.json({
      jsonrpc: "2.0",
      id: id ?? null,
      error: data ? { code, message, data } : { code, message },
    });
  if (id != null && typeof id !== "string" && typeof id !== "number")
    return Response.json({
      jsonrpc: "2.0",
      id: null,
      error: { code: -32600, message: "Invalid request" },
    });
  if (body?.jsonrpc !== "2.0" || typeof method !== "string")
    return err(-32600, "Invalid request");
  if (id === undefined) return new Response(null, { status: 202 });
  if (method === "initialize")
    return reply({
      serverInfo,
      capabilities: { tools: {} },
      protocolVersion: versions.includes(params?.protocolVersion)
        ? params.protocolVersion
        : versions[2],
    });
  if (method === "ping") return reply({});
  if (method === "tools/list") return reply({ tools });
  if (method !== "tools/call") return err(-32601, "Unknown method");
  const i = tools.findIndex((x) => x.name === params?.name),
    args = normalizeMcpArguments(params?.arguments);
  const registerArg =
    i >= 0 && i < 2 && args ? normalizeMcpRegisterArgs(args) : null;
  const leiArg = i === 2 && args ? normalizeMcpLeiArg(args) : null;
  const templateArg = i === 3 && args ? normalizeMcpTemplateArg(args) : null;
  if (
    i < 0 ||
    !args ||
    (i < 2 && !registerArg) ||
    (i === 2 && !leiArg) ||
    (i === 3 && !templateArg)
  )
    return err(-32602, "Invalid tool or arguments", {
      hint:
        i < 0
          ? "Unknown tool name. Call tools/list to inspect available tools."
          : i < 2
            ? "Pass { register: { parameters, tables } } with matching parameters.entityID (rs:<LEI>.IND|.CON), parameters.refPeriod (YYYY-MM-DD), parameters.baseCurrency (iso4217:EUR), and tables (b_01.01..b_99.01)."
            : i === 2
              ? 'Pass { lei: "5493001KJTIIGC8Y1R12" } with a 20-character ISO 17442 LEI string.'
              : 'Pass { template: "b_01.01" } using one of the 15 EBA DORA 4.0 template IDs.',
      sampleUrl: SAMPLE_URL,
      ...(i >= 0 ? { repairHint: buildRepairHint(checkout, pro, i) } : {}),
      ...(pro ? {} : { proUpgrade: proUpgrade(checkout, 1) }),
    });
  if (typeof access === "function") {
    try {
      pro = await access();
    } catch {
      return err(-32603, "License verification unavailable");
    }
  }
  let data;
  try {
    data = !(await quota())
      ? { error: "Monthly MCP quota reached." }
      : i === 3
        ? schemas[templateArg!]
        : i === 2
          ? validateLei(leiArg!)
          : await run(registerArg, i === 1);
  } catch {
    data = {
      error: "Invalid register. Supply parameters and template arrays.",
    };
  }
  const needsRepairHint = i < 2 && (data.valid === false || !!data.error);
  const structuredContent = {
    ...data,
    ...(needsRepairHint
      ? {
          repairHint: buildRepairHint(
            checkout,
            pro,
            i,
            Array.isArray(data.errors) ? data.errors : undefined,
          ),
        }
      : {}),
    ...(pro || data.proUpgrade
      ? {}
      : {
          proUpgrade: proUpgrade(
            checkout,
            data.error || data.valid === false ? 1 : 0,
            i === 3 && !data.error ? 1 : 0,
          ),
        }),
  };
  return reply({
    structuredContent,
    isError: !!data.error,
    content: [{ type: "text", text: JSON.stringify(structuredContent) }],
  });
}
