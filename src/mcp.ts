import { sample } from "./samples";
import registry from "../server.json";
import {
  PRO_CHECKOUT_URL,
  PRO_MONTHLY_USD,
  PRICING_URL,
  WISE_INVOICE_URL,
  proUpgrade,
  FILING_URL,
  passes,
} from "./upgrade";
import { ids, schemas } from "./templates";
import { LEI_FORMAT_HINT, validateLei } from "./lei";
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
// The first contract in the sample has a complete, self-contained set of linked rows.
function minimalExample() {
  const register = sample();
  for (const rows of Object.values(register.tables)) rows.splice(1);
  return { register };
}
const MINIMAL_VALID_REGISTER_EXAMPLE = minimalExample();

const register = {
  type: "object",
  description:
    "Complete DORA Register of Information JSON object with EBA 4.0 reporting parameters and 15 template tables (GET https://cleardora.pistacks.com/api/sample returns a complete 30/30 valid example). parameters.entityID must match b_01.01[0].entityLei (rs:<20-char LEI>.IND for a single entity in b_01.02, or .CON when b_01.02 has >1 entity) and parameters.refPeriod must match b_01.01[0].refPeriod (YYYY-MM-DD).",
  examples: [MINIMAL_VALID_REGISTER_EXAMPLE.register],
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
      "Check and compile an EBA 4.0 xBRL-CSV ZIP package with a filing pass or Pro. Pass { register: { parameters, tables } } with matching parameters and b_01.01/b_01.02 rows (see GET https://cleardora.pistacks.com/api/sample).",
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
        "20-character ISO 17442 Legal Entity Identifier (18 uppercase alphanumeric characters followed by 2 MOD 97-10 check digits, no internal spaces or hyphens). Lowercase letters and surrounding whitespace are normalized. Example: 5493001KJTIIGC8Y1R12.",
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

function buildRepairHint(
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
    summary = LEI_FORMAT_HINT;
  } else if (toolIndex === 3) {
    summary =
      'Supply one of the 15 EBA DORA 4.0 template IDs in { template: "b_02.01" }.';
  } else {
    const hints = [];
    if (hasDora03 || !failingRules.length)
      hints.push(
        "Match parameters.entityID (rs:<LEI>.IND or .CON) to b_01.01[0].entityLei and refPeriod to the reporting date. Set baseCurrency and decimalsMonetary.",
      );
    if (hasDora15 || !failingRules.length)
      hints.push(
        "Supply register.tables[b_02.01] (contracts or ict_contracts) with contractRef, arrangementType (eba_CO:x1–x3), currency and annualExpense.",
      );
    if (failingRules.includes("DORA-16") || !failingRules.length)
      hints.push(
        "Supply register.tables[b_02.02] (serviceLines) with matching contractRef, entityLei, providerId, idType, functionId, serviceCode (eba_TA:S01–S19) and startDate.",
      );
    summary =
      hints.join(" ") ||
      `Fix failing DORA rules (${failingRules.join(", ")}) in register.tables and re-run validate_dora_roi. Fetch ${SAMPLE_URL} for a complete 30/30 passing register.`;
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
            ...passes,
            checkoutUrl: FILING_URL,
            polarCheckoutUrl: FILING_URL,
            wiseInvoiceUrl: WISE_INVOICE_URL,
            pricingUrl: PRICING_URL,
          },
        }),
  };
}

export const mcpMetadata = {
  upgrade: {
    ...passes,
    pricingUrl: PRICING_URL,
    polarCheckoutUrl: FILING_URL,
    checkoutUrl: FILING_URL,
    wiseInvoiceUrl: WISE_INVOICE_URL,
    wiseIntakeUrl: new URL("/api/v1/lead", PRICING_URL).href,
    limits: {
      free: {
        monthlyMcpCalls: 100,
        monthlyExports: 0,
        monthlyAi: 2,
      },
      pro: {
        monthlyMcpCalls: 10000,
        monthlyExports: "unlimited",
        monthlyAi: 100,
      },
    },
  },
};

const { limits, advisor } = mcpMetadata.upgrade;
const pricing = [
  `Free: ${limits.free.monthlyMcpCalls} MCP calls/month for validation, LEI checks and schema lookup, no ZIP exports.`,
  `${passes.plan} for ${passes.leiLimit} LEI: ${passes.filingPassUrl}`,
  `${advisor.plan} Pass ($${advisor.oneTimeUsd} once) for up to ${advisor.leiLimit} LEIs: ${advisor.url}`,
  `Both passes include unlimited register checks and ZIP exports for ${passes.months} months without auto-renewal. LEI checks and schema lookups share ${limits.free.monthlyMcpCalls} calls/month on either pass.`,
  `Pro ($${PRO_MONTHLY_USD}/mo): ${limits.pro.monthlyMcpCalls.toLocaleString("en-US")} MCP calls/month and unlimited ZIP exports: ${PRO_CHECKOUT_URL}`,
  `Recover a Polar receipt: ${passes.receiptUrl}`,
  `Wise B2B invoice: ${WISE_INVOICE_URL}`,
  "After payment, set the Authorization: Bearer <Polar license key> header on /mcp requests.",
].join("\n");

const listedTools = tools.map((tool) => ({
  ...tool,
  description: `${tool.description}\n${pricing}`,
}));

export async function mcp(
  body: any,
  access: boolean | (() => Promise<boolean>),
  quota: (registerTool: boolean) => Promise<boolean>,
  run: (input: any, compile: boolean) => Promise<any>,
  onCall?: (
    toolName: string,
    lei?: string,
    check?: ReturnType<typeof validateLei>,
  ) => void,
) {
  let pro = access === true;
  const { id, method, params } = body ?? {};
  const reply = (result: any) => {
    if (method !== "ping") result._meta = mcpMetadata;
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
  if (method === "initialize") {
    onCall?.(method);
    return reply({
      serverInfo,
      capabilities: { tools: {} },
      protocolVersion: versions.includes(params?.protocolVersion)
        ? params.protocolVersion
        : versions[2],
    });
  }
  if (method === "ping" || method === "tools/list") {
    onCall?.(method);
    return reply(method === "ping" ? {} : { tools: listedTools });
  }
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
    (i < 2 && (!registerArg || registerArg.missingRules.length > 0)) ||
    (i === 2 && !leiArg) ||
    (i === 3 && !templateArg)
  )
    return err(-32602, "Invalid tool or arguments", {
      _meta: mcpMetadata,
      hint:
        i < 0
          ? "Unknown tool name. Call tools/list to inspect available tools."
          : i < 2
            ? "Pass { register: { parameters, tables } } with matching parameters.entityID (rs:<LEI>.IND|.CON), parameters.refPeriod (YYYY-MM-DD), parameters.baseCurrency (iso4217:EUR), and tables (b_01.01..b_99.01)."
            : i === 2
              ? 'Pass { lei: "5493001KJTIIGC8Y1R12" } with a 20-character ISO 17442 LEI string.'
              : 'Pass { template: "b_01.01" } using one of the 15 EBA DORA 4.0 template IDs.',
      sampleUrl: SAMPLE_URL,
      ...(i >= 0
        ? {
            repairHint: buildRepairHint(pro, i, registerArg?.missingRules),
          }
        : {}),
      ...(pro ? {} : { proUpgrade: proUpgrade(1) }),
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
    const allowed = await quota(i < 2);
    data = !allowed
      ? { error: "Monthly MCP quota reached.", status: 429 }
      : i === 3
        ? schemas[templateArg!]
        : i === 2
          ? validateLei(leiArg!)
          : await run(registerArg!.register, i === 1);
    if (allowed) {
      if (i === 2) onCall?.(tools[i].name, leiArg!, data);
      else onCall?.(tools[i].name);
    }
  } catch {
    data = {
      error: "Invalid register. Supply parameters and template arrays.",
    };
  }
  const needsRepairHint =
    i < 2 &&
    data.status !== 402 &&
    data.status !== 429 &&
    (data.valid === false || !!data.error);
  const structuredContent = {
    ...data,
    ...(data.status === 402
      ? { repairHint: {
          summary: "Purchase export access, request a Wise invoice or recover your Polar receipt. Send your license as a Bearer token.",
          upgrade: mcpMetadata.upgrade,
        } }
      : {}),
    ...(needsRepairHint
      ? {
          repairHint: buildRepairHint(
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
