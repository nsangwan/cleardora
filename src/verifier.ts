import {
  ids,
  schemas,
  domains,
  leiType,
  yes,
  no,
  normalize,
  type Row,
  type Register,
} from "./templates";
import { authorities } from "./samples";
import codes from "./codes.json";
import { validateCanonicalLei } from "./lei";
import {
  ID_TYPES,
  validateIdSyntax,
  isEligibleProviderIdType,
} from "./identifiers";
export { validateLei, computeValidLei } from "./lei";
export const REPORTING_PROFILE = "cleardora-eba-4.0-prep-v1";
const refs =
  "EBA-330 EBA-PKG-01 EBA-PARAM-01 EBA-808 EBA-FILE-01 EBA-CSV-01 EBA-DATE-01 EBA-NUM-01 ISO-17442 ISO-17442 VR-0101 VR-0102 VR-0103 EBA-DOMAIN-01 VR-0201 VR-0202 VR-0203 VR-0301 VR-0302 VR-0401 VR-0501 VR-0502-RANK VR-0502-DATA VR-0601 VR-0601-LINK VR-0701 VR-9901 EBA-CONC-01 EBA-EXPIRY-01 EBA-DEACT-INFO".split(
    " ",
  );
export const rules = refs.map((ebaRuleRef, i) => ({
  id: "DORA-" + String(i + 1).padStart(2, "0"),
  ebaRuleRef,
}));
export function issue(
  num: number,
  template: string,
  field: string,
  message: string,
  fix: string,
  severity: "error" | "warning" = "error",
  row?: number,
) {
  return { ...rules[num - 1], template, field, severity, message, fix, row };
}
export type Issue = ReturnType<typeof issue>;
export const date = (s: string) =>
  /^\d{4}-\d\d-\d\d$/.test(s) &&
  Number.isFinite(Date.parse(s)) &&
  new Date(s).toISOString().slice(0, 10) === s;
const amount = (s: string) =>
    /^\d+(\.\d+)?$/.test(s) && Number.isFinite(Number(s)),
  integer = (s: string) => /^\d+$/.test(s) && Number.isSafeInteger(+s);
export const country = (s: string) =>
  codes.GA.includes(s) && /^eba_GA:[A-Z]{2}$/.test(s);
const currency = (s: string) =>
  codes.CU.includes(s) && /^eba_CU:[A-Z]{3}$/.test(s);
const service = (s: string) => /^eba_TA:S(0[1-9]|1[0-9])$/.test(s);
const bool = (s: string) => s === yes || s === no;
const entityType = (s: string) =>
  codes.CT.includes(s) && !["eba_CT:x212", "eba_CT:x213"].includes(s);
const providerKey = (
  s: string,
  type: string,
  providerType = "eba_CT:x212",
  countryCode = "",
) =>
  validateIdSyntax(s, type) &&
  isEligibleProviderIdType(type, providerType, countryCode).eligible;
const key = (...v: string[]) => JSON.stringify(v);
const lineKey = (v: Row) => key(v.contractRef, v.serviceCode, v.providerId);
export function verify(input: Register, initial: Issue[] = []) {
  const { tables, parameters: p } = normalize(input),
    issues: Issue[] = [];
  let totalErrors = 0;
  let totalWarnings = 0;
  let truncated = false;
  const failedErrorRuleIds = new Set<string>();
  const failedWarningRuleIds = new Set<string>();

  const recordIssue = (item: Issue) => {
    if (item.severity === "error") {
      totalErrors++;
      failedErrorRuleIds.add(item.id);
    } else {
      totalWarnings++;
      failedWarningRuleIds.add(item.id);
    }
    if (
      issues.length < 500 ||
      (item.severity === "error" && issues.every((x) => x.severity === "warning"))
    ) {
      issues.push(item);
    } else {
      truncated = true;
    }
  };
  for (const init of initial) recordIssue(init);

  const [a, b, c, d, e, f, g, h, i, j, k, l, m, n, o] = ids.map(
    (id) => tables[id],
  );
  const root = a[0],
    period = p.refPeriod;
  let t = 0,
    row: number | undefined;
  const fail = (
    num: number,
    field: string,
    msg: string,
    fix: string,
    warn = false,
  ) => {
    recordIssue(
      issue(
        num,
        ids[t] ?? "parameters.csv",
        field,
        msg,
        fix,
        warn ? "warning" : "error",
        row,
      ),
    );
  };
  function each(idx: number, fn: (r: Row) => void) {
    t = idx;
    tables[ids[t]].forEach((r, i) => {
      row = i + 1;
      fn(r);
    });
    row = undefined;
  }
  t = -1;
  const dora03Issues: string[] = [];
  if (!/^rs:[A-Z0-9]{18}\d\d\.(IND|CON)$/.test(p.entityID)) {
    dora03Issues.push(
      `parameters.entityID must be rs:<20-char LEI>.IND or .CON (got "${p.entityID || ""}")`,
    );
  } else {
    if (p.entityID.slice(3, 23) !== root?.entityLei) {
      dora03Issues.push(
        `parameters.entityID LEI (${p.entityID.slice(3, 23)}) must match b_01.01[0].entityLei (${root?.entityLei || "missing"})`,
      );
    }
    if (b.length > 1 && !p.entityID.endsWith(".CON")) {
      dora03Issues.push(
        `parameters.entityID must end with .CON when b_01.02 has ${b.length} entities`,
      );
    }
  }
  if (!date(period)) {
    dora03Issues.push(
      `parameters.refPeriod must be a valid YYYY-MM-DD date (got "${period || ""}")`,
    );
  }
  if (
    !p.baseCurrency.startsWith("iso4217:") ||
    !currency("eba_CU:" + p.baseCurrency.slice(8))
  ) {
    dora03Issues.push(
      `parameters.baseCurrency must be iso4217:<3-letter ISO 4217 code> (got "${p.baseCurrency || ""}")`,
    );
  }
  if (p.decimalsMonetary !== "0") {
    dora03Issues.push(
      `parameters.decimalsMonetary must be "0" (got "${p.decimalsMonetary || ""}")`,
    );
  }
  if (dora03Issues.length > 0)
    fail(
      3,
      "parameters",
      "Reporting parameters do not match the register.",
      dora03Issues.join("; ") +
        ". Use rs:<LEI>.IND or .CON, an ISO date, iso4217:EUR and monetary decimals 0.",
    );
  if (!date(period) || root?.refPeriod !== period)
    fail(
      7,
      "refPeriod",
      "Reference dates differ or are invalid.",
      "Match b_01.01 to parameters.csv using YYYY-MM-DD.",
    );
  ids.forEach((id, idx) => {
    const seen = new Set<string>();
    each(idx, (r) => {
      const pk = key(...schemas[id].primaryKey.map((x) => r[x]));
      if (seen.has(pk))
        fail(
          6,
          "primaryKey",
          "Duplicate template key.",
          "Keep one row per " + schemas[id].primaryKey.join(", "),
        );
      seen.add(pk);
      for (const [field, v] of Object.entries(r)) {
        if (!v) continue;
        if (
          /Date$|^lastAudit$|^lastUpdate$|^refPeriod$/.test(field) &&
          !date(v)
        )
          fail(
            7,
            field,
            "Invalid calendar date in " + field + ".",
            "Use YYYY-MM-DD.",
          );
        if (["totalAssets", "annualExpense"].includes(field) && !amount(v))
          fail(
            8,
            field,
            "Invalid decimal in " + field + ".",
            "Enter a non-negative number without currency symbols or grouping.",
          );
        const domain = domains[field];
        if (
          domain &&
          ((["storage", "exitPlan"].includes(field) && !bool(v)) ||
            (field === "sensitivity" && !/^eba_ZZ:x79[123]$/.test(v)) ||
            (field === "reliance" && !/^eba_ZZ:x79[4567]$/.test(v)) ||
            (field === "termination" && !/^eba_CO:x[4-9]$/.test(v)) ||
            !v.startsWith(domain.split(":")[0] + ":") ||
            !(codes as Record<string, string[]>)[
              domain.split(":")[0].slice(4)
            ]?.includes(v) ||
            (field === "serviceCode" && !service(v)))
        )
          fail(
            14,
            field,
            "Invalid " + field + " domain member.",
            "Use a published " + domain + " member.",
          );
        const type = (
          {
            providerId: r.idType,
            recipientId: r.recipientType,
            parentId: r.parentType,
            alternateId: r.alternateType,
          } as Row
        )[field];
        if (
          field.endsWith("Lei") ||
          type === leiType ||
          (["providerId", "recipientId", "parentId"].includes(field) &&
            !type &&
            v.length === 20)
        ) {
          const check = validateCanonicalLei(v);
          if (!check.format)
            fail(
              9,
              field,
              "LEI must have 18 uppercase letters or digits and two check digits.",
              "Check the 20-character identifier.",
            );
          if (!check.valid)
            fail(
              10,
              field,
              "LEI fails ISO 17442 MOD 97-10.",
              check.expectedCheckDigits
                ? "Expected check digits " +
                    check.expectedCheckDigits +
                    ". Verify against the source."
                : "Correct the LEI format first.",
            );
        }
      }
    });
  });
  const entities = new Set(b.map((r) => r.entityLei)),
    contracts = new Map(d.map((r) => [r.contractRef, r])),
    providers = new Map(k.map((r) => [r.providerId, r])),
    functions = new Map(m.map((r) => [r.functionId, r])),
    assessments = new Map(n.map((r) => [lineKey(r), r])),
    lines = new Set(e.map(lineKey));
  const provider = (r: Row) =>
    !!r.providerId && providers.get(r.providerId)?.idType === r.idType;
  t = 0;
  if (!root?.entityLei)
    fail(
      9,
      "entityLei",
      "Missing maintaining entity LEI.",
      "Supply the 20-character LEI.",
    );
  if (
    a.length !== 1 ||
    !root?.name.trim() ||
    !country(root.country) ||
    !Object.hasOwn(authorities, root.country.slice(7)) ||
    !entityType(root.entityType) ||
    ![
      authorities[root.country.slice(7)]?.toLowerCase(),
      ...(root.country === "eba_GA:BE" ? ["fsma"] : []),
      "ecb",
      "esma",
    ].includes(root.nca.toLowerCase())
  )
    fail(
      11,
      "country",
      "Maintaining entity or supervisor is invalid.",
      "Supply one entity with EEA country, eba_CT type and matching authority.",
    );
  t = 1;
  if (!entities.has(root?.entityLei))
    fail(
      12,
      "entityLei",
      "Maintaining LEI missing from consolidation.",
      "Add the maintaining entity to b_01.02.",
    );
  each(1, (r) => {
    if (!r.entityLei)
      fail(9, "entityLei", "Missing entity LEI.", "Enter a 20-character LEI.");
    if (
      !r.name.trim() ||
      !country(r.country) ||
      !entityType(r.entityType) ||
      !amount(r.totalAssets) ||
      +r.totalAssets <= 0 ||
      !currency(r.currency) ||
      (r.parentLei && !entities.has(r.parentLei))
    )
      fail(
        12,
        "totalAssets",
        "Incomplete entity or invalid assets, parent or currency.",
        "Supply entity details, positive assets and eba_CU currency.",
      );
  });
  each(2, (r) => {
    if (
      !r.branchId.trim() ||
      !entities.has(r.headOfficeLei) ||
      !country(r.country) ||
      entities.has(r.branchId)
    )
      fail(
        13,
        "branchId",
        "Invalid branch or head office.",
        "Use a distinct branch ID, host country and in-scope LEI.",
      );
  });
  t = 3;
  if (!d.length)
    fail(
      15,
      "contractRef",
      "No ICT contracts supplied.",
      "Add contractual arrangements in b_02.01 (contractRef, arrangementType eba_CO:x1–x3, currency eba_CU:XXX, annualExpense).",
    );
  if (!e.length)
    fail(
      16,
      "serviceCode",
      "No contractual service lines supplied.",
      "Add the relevant b_02.02 service rows.",
    );
  each(3, (r) => {
    if (
      !r.contractRef.trim() ||
      contracts.get(r.contractRef) !== r ||
      !/^eba_CO:x[123]$/.test(r.arrangementType) ||
      !currency(r.currency) ||
      !amount(r.annualExpense) ||
      (r.arrangementType === "eba_CO:x3" &&
        contracts.get(r.overarchingRef)?.arrangementType !== "eba_CO:x2")
    )
      fail(
        15,
        "contractRef",
        "Invalid contract, type, parent or annual cost.",
        "Use a unique reference, eba_CO:x1–x3, currency and non-negative expense. Link subsequent contracts to a master.",
      );
  });
  const direct = new Set(l.filter((x) => x.rank === "1").map(lineKey)),
    hard = new Map<string, Set<string>>(),
    spend = new Map<string, number>(),
    counted = new Set<string>();
  each(4, (r) => {
    const id = lineKey(r),
      fn = functions.get(r.functionId),
      ass = assessments.get(id);
    if (
      !contracts.has(r.contractRef) ||
      !entities.has(r.entityLei) ||
      !provider(r) ||
      !service(r.serviceCode)
    )
      fail(
        16,
        "contractRef",
        "Service line references an unknown contract, entity, provider or service.",
        "Match b_02.01, b_01.02 and b_05.01 and use S01–S19.",
      );
    if (
      !date(r.startDate) ||
      (r.endDate && (!date(r.endDate) || r.endDate < r.startDate))
    )
      fail(
        16,
        "endDate",
        "Contract dates are invalid or end precedes start.",
        "Set a valid start date and a later or equal end date.",
      );
    if ([r.noticePeriod, r.providerNotice].some((v) => v && !integer(v)))
      fail(
        16,
        "noticePeriod",
        "Invalid notice period.",
        "Enter non-negative whole days.",
      );
    if (!direct.has(id))
      fail(
        22,
        "providerId",
        "Missing direct supplier at rank 1.",
        "Add the service provider to b_05.02.",
      );
    if (
      (r.storage === yes || r.sensitivity) &&
      (!country(r.locationOfDataStorage) ||
        !country(r.locationOfDataProcessing))
    )
      fail(
        23,
        "locationOfDataStorage",
        "Data locations are missing or invalid.",
        "Specify storage and processing countries with eba_GA:.",
      );
    if (!fn || fn.entityLei !== r.entityLei || (fn.criticality === yes && !ass))
      fail(
        25,
        "functionId",
        "Missing function or critical service assessment.",
        "Match the entity and function in b_06.01 and add its b_07.01 assessment.",
      );
    if (
      fn?.criticality === yes &&
      /^eba_ZZ:x(959|960)$/.test(ass?.substitutability ?? "")
    ) {
      const set = hard.get(r.providerId) ?? new Set<string>();
      set.add(r.functionId);
      hard.set(r.providerId, set);
    }
    const pair = key(r.providerId, r.contractRef);
    if (!counted.has(pair)) {
      spend.set(
        r.providerId,
        (spend.get(r.providerId) ?? 0) +
          Number(contracts.get(r.contractRef)?.annualExpense),
      );
      counted.add(pair);
    }
    if (
      !r.termination &&
      ((r.endDate && r.endDate < period) || !r.noticePeriod)
    )
      fail(
        29,
        "endDate",
        "Expired contract or missing notice period.",
        "Confirm termination, renewal and notice days.",
        true,
      );
  });
  each(5, (r) => {
    if (
      !contracts.has(r.contractRef) ||
      !contracts.has(r.linkedRef) ||
      r.contractRef === r.linkedRef
    )
      fail(
        17,
        "linkedRef",
        "Invalid contract link.",
        "Reference two distinct existing contracts.",
      );
  });
  for (const [idx, rows] of [
    [6, g],
    [7, h],
    [8, i],
  ] as const) {
    const signed = new Set(rows.map((r) => r.contractRef)),
      num = idx === 7 ? 19 : 18;
    each(idx, (r) => {
      if (
        !contracts.has(r.contractRef) ||
        (idx === 7
          ? !provider(r)
          : !entities.has(r.entityLei) || r.signed !== "true")
      )
        fail(
          num,
          "contractRef",
          "Unknown or unsigned signatory link.",
          "Check contract and signing party IDs.",
        );
    });
    if (idx !== 8)
      each(3, (r) => {
        if (!signed.has(r.contractRef))
          fail(
            num,
            "contractRef",
            idx === 7
              ? "Missing provider signature."
              : "Missing financial entity signature.",
            "Add a row in " + ids[idx] + ".",
          );
      });
  }
  const branches = new Map(c.map((x) => [x.branchId, x.headOfficeLei]));
  each(9, (r) => {
    if (
      !contracts.has(r.contractRef) ||
      !entities.has(r.entityLei) ||
      !(
        (r.indicator === "eba_ZZ:x839" && !r.branchId) ||
        (r.indicator === "eba_ZZ:x838" &&
          branches.get(r.branchId) === r.entityLei)
      )
    )
      fail(
        20,
        "indicator",
        "Invalid service recipient or branch.",
        "Match contract, entity and branch indicator.",
      );
  });
  each(10, (r) => {
    const primaryOk = providerKey(r.providerId, r.idType, r.providerType, r.country);
    const parentOk =
      !(r.parentId || r.parentType) ||
      providerKey(r.parentId, r.parentType, "eba_CT:x212", r.country);
    const altOk =
      !(r.alternateId || r.alternateType) ||
      (r.alternateId && r.alternateType === leiType
        ? true // Non-empty LEI syntax/checksum already validated by DORA-09/DORA-10 above
        : providerKey(r.alternateId, r.alternateType, r.providerType, r.country));
    if (
      providers.get(r.providerId) !== r ||
      !primaryOk ||
      !r.legalName.trim() ||
      !country(r.country) ||
      !/^eba_CT:x21[23]$/.test(r.providerType) ||
      !parentOk ||
      !altOk
    ) {
      const elig = isEligibleProviderIdType(r.idType, r.providerType, r.country);
      fail(
        21,
        !altOk ? "alternateId" : "providerId",
        !elig.eligible && elig.reason
          ? elig.reason
          : !altOk
            ? "Alternate provider identifier is invalid or ineligible for this provider type."
            : "Invalid ICT provider identity, name, country or parent.",
        r.providerType === "eba_CT:x212"
          ? `Supply an ISO 17442 LEI (${ID_TYPES.LEI}) or, for EEA legal persons, an EUID (${ID_TYPES.EUID}).`
          : "Use a unique eligible identifier and matching eba_qCO type.",
      );
    }
  });
  const chain = new Map(l.map((r) => [lineKey(r), r]));
  each(11, (r) => {
    const parent = chain.get(key(r.contractRef, r.serviceCode, r.recipientId));
    if (
      chain.get(lineKey(r)) !== r ||
      !integer(r.rank) ||
      !provider(r) ||
      !service(r.serviceCode) ||
      !contracts.has(r.contractRef) ||
      (r.rank === "1"
        ? !lines.has(lineKey(r)) || !!r.recipientId
        : +r.rank < 2 ||
          !parent ||
          +parent.rank !== +r.rank - 1 ||
          parent.idType !== r.recipientType ||
          r.recipientId === r.providerId)
    )
      fail(
        22,
        "rank",
        "Supply chain has an orphan, cycle or rank gap.",
        "Start at the direct provider and link each supplier to rank − 1 in this contract and service.",
      );
  });
  each(12, (r) => {
    if (
      !/^F[1-9]\d*$/.test(r.functionId) ||
      functions.get(r.functionId) !== r ||
      !entities.has(r.entityLei) ||
      !r.activity.startsWith("eba_TA:x") ||
      !codes.TA.includes(r.activity) ||
      !bool(r.criticality) ||
      !integer(r.rto) ||
      !integer(r.rpo) ||
      !/^eba_ZZ:x79[1239]$/.test(r.impact)
    )
      fail(
        24,
        "functionId",
        "Invalid function, activity, criticality or recovery target.",
        "Use F plus a number, matching entity, licensed activity and impact. Supply non-negative RTO and RPO.",
      );
  });
  each(13, (r) => {
    if (
      !lines.has(lineKey(r)) ||
      !provider(r) ||
      !contracts.has(r.contractRef) ||
      !service(r.serviceCode) ||
      !/^eba_ZZ:x(959|96[012])$/.test(r.substitutability) ||
      !bool(r.exitPlan) ||
      !date(r.lastAudit) ||
      !/^eba_ZZ:x(798|966|967|0)$/.test(r.reintegration)
    )
      fail(
        26,
        "exitPlan",
        "Incomplete or unmatched exit assessment.",
        "Match a service line and supply substitutability, exit plan, audit date and reintegration.",
      );
    else if (
      r.lastAudit !== "9999-12-31" &&
      Date.parse(period) - Date.parse(r.lastAudit) > 365 * 86400000
    )
      fail(
        26,
        "lastAudit",
        "Audit is over 365 days old.",
        "Schedule a review.",
        true,
      );
  });
  const defs = new Set<string>();
  each(14, (r) => {
    if (!r.code.trim() || !r.description.trim() || defs.has(r.code))
      fail(
        27,
        "code",
        "Missing or repeated definition.",
        "Use a unique code and non-empty description.",
      );
    defs.add(r.code);
  });
  const total = d.reduce((s, r) => s + Number(r.annualExpense), 0);
  each(10, (r) => {
    if (
      (spend.get(r.providerId) ?? 0) > total / 2 ||
      (hard.get(r.providerId)?.size ?? 0) >= 2
    )
      fail(
        28,
        "providerId",
        "Provider exceeds half of reported spend or supports multiple hard-to-replace critical functions.",
        "Review exposure and alternatives. Compare spend in a common currency.",
        true,
      );
  });
  issues.sort((a, b) => a.id.localeCompare(b.id));
  const errors = issues.filter((x) => x.severity === "error"),
    warnings = issues.filter((x) => x.severity === "warning");
  return {
    valid: totalErrors === 0,
    passed: 30 - failedErrorRuleIds.size,
    totalErrors,
    totalWarnings,
    failedRuleIds: [...failedErrorRuleIds].sort(),
    returnedFindings: issues.length,
    truncated,
    reportingProfile: REPORTING_PROFILE,
    errors,
    warnings,
    checks: rules.map((rule) => ({
      ...rule,
      status: failedErrorRuleIds.has(rule.id)
        ? "error"
        : failedWarningRuleIds.has(rule.id)
          ? "warning"
          : "pass",
    })),
    baseline:
      "ClearDORA preparation checks (DORA-30 · Framework 4.0 profile). Confirm EBA Small Validation Rules deactivations and local NCA portal rules before filing.",
  };
}
