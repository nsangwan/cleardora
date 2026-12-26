import { ids, yes, normalize, type Register } from "./templates";
import { verify, REPORTING_PROFILE } from "./verifier";
import { buildXlsx, quoteSheetRef, type XlsxWriteCell, type XlsxWriteSheet } from "./xlsx";
import { getServiceLabel } from "./serviceMap";
import { ID_TYPES, ID_TYPE_LABELS, isEligibleProviderIdType, validateIdSyntax, type EbaIdType } from "./identifiers";
import { canonicalRegisterDigest } from "./ingest";

export interface DeliverableMeta {
  sourceFilename?: string;
  sourceDigest?: string;
  packageDigest?: string;
  generatedAt?: string;
  revision?: number;
}

// ---------------------------------------------------------------------------
// 1. Formula-Live Board & NCA Pre-Filing Readiness Workbook (.xlsx)
// ---------------------------------------------------------------------------

export function buildReadinessWorkbook(
  input: Register,
  verificationInput?: ReturnType<typeof verify>,
  meta: DeliverableMeta = {},
): Uint8Array {
  const register = normalize(input);
  const v = verificationInput ?? verify(register);
  const registerDigest = canonicalRegisterDigest(register);
  const generatedAt = meta.generatedAt ?? new Date().toISOString();

  const root = register.tables["b_01.01"][0];
  const contracts = register.tables["b_02.01"];
  const serviceLines = register.tables["b_02.02"];
  const providers = new Map(register.tables["b_05.01"].map((p) => [p.providerId, p]));
  const functions = new Map(register.tables["b_06.01"].map((f) => [f.functionId, f]));
  const assessments = new Map(
    register.tables["b_07.01"].map((a) => [
      `${a.contractRef}|${a.serviceCode}|${a.providerId}`,
      a,
    ]),
  );

  // Determine currency & expense completeness across b_02.01 contracts
  const rawCurrencies = contracts.map((c) => c.currency.replace(/^eba_CU:/, "").trim());
  const hasMissingOrInvalidCurrency = rawCurrencies.some((c) => !/^[A-Z]{3}$/.test(c));
  const hasMissingOrInvalidExpense = contracts.some(
    (c) => !c.annualExpense || !/^\d+(\.\d+)?$/.test(c.annualExpense),
  );
  const contractCurrencies = new Set(rawCurrencies.filter((c) => /^[A-Z]{3}$/.test(c)));
  const singleCurrency =
    !hasMissingOrInvalidCurrency && !hasMissingOrInvalidExpense && contractCurrencies.size === 1
      ? [...contractCurrencies][0]
      : null;
  const numericSpendTotal = contracts.reduce(
    (sum, c) =>
      sum +
      (c.annualExpense && /^\d+(\.\d+)?$/.test(c.annualExpense) ? Number(c.annualExpense) : 0),
    0,
  );

  // Sheet 2: Rule Matrix (exactly 30 rows so COUNTIF is 100% faithful to verify())
  const ruleMatrixSheet: XlsxWriteSheet = {
    name: "Rule Matrix",
    headers: ["Rule ID", "EBA Rule Ref", "Category", "Status"],
    colWidths: [14, 22, 28, 14],
    rows: v.checks.map((c) => [
      c.id,
      c.ebaRuleRef,
      c.id <= "DORA-06"
        ? "Package & Encoding"
        : c.id <= "DORA-10"
          ? "Dates, Numbers & LEI"
          : c.id <= "DORA-22"
            ? "Entity, Contract & Supply Chain"
            : "Functions, Exit & Concentration",
      c.status,
    ]),
  };

  // Sheet 3: Rule Exceptions (all returned findings + explicit truncation notice if >500)
  const allFindings = [...v.errors, ...v.warnings];
  const exceptionRows: XlsxWriteCell[][] = allFindings.map((f) => [
    f.id,
    f.ebaRuleRef,
    f.template,
    f.row ?? "",
    f.severity,
    f.field,
    f.message,
    f.fix,
  ]);
  if (v.truncated) {
    exceptionRows.push([
      "TRUNCATED",
      "—",
      "—",
      "",
      "warning",
      "—",
      `Showing ${v.returnedFindings} of ${v.totalErrors + v.totalWarnings} total findings (${v.totalErrors} errors, ${v.totalWarnings} warnings).`,
      "Resolve highest-frequency template errors and re-run verification.",
    ]);
  }
  const exceptionsSheet: XlsxWriteSheet = {
    name: "Rule Exceptions",
    headers: [
      "Rule ID",
      "EBA Ref",
      "Template",
      "Row",
      "Severity",
      "Field",
      "Finding",
      "Remediation",
    ],
    colWidths: [12, 16, 14, 8, 12, 22, 48, 48],
    rows: exceptionRows,
  };

  // Sheet 4: ICT Contracts — ONE ROW PER UNIQUE b_02.01 CONTRACT (zero double-counting!)
  const lastContractRow = contracts.length + 1;
  const contractRows: XlsxWriteCell[][] = contracts.map((c, idx) => {
    const rowNum = idx + 2;
    const linkedLines = serviceLines.filter((l) => l.contractRef === c.contractRef);
    const primaryProviderIds = [...new Set(linkedLines.map((l) => l.providerId).filter(Boolean))];
    const providerNames = primaryProviderIds
      .map((pid) => providers.get(pid)?.legalName || pid)
      .join("; ");
    const serviceSummary = [...new Set(linkedLines.map((l) => l.serviceCode).filter(Boolean))]
      .map((sc) => `${sc.replace(/^eba_TA:/, "")} (${getServiceLabel(sc)})`)
      .join("; ");
    const hasCritical = linkedLines.some((l) => functions.get(l.functionId)?.criticality === yes);
    const expenseNum = Number.isFinite(Number(c.annualExpense)) && c.annualExpense !== ""
      ? Number(c.annualExpense)
      : 0;
    const ccy = c.currency.replace(/^eba_CU:/, "") || "UNKNOWN";

    const concCell: XlsxWriteCell = singleCurrency && contracts.length > 0
      ? {
          type: "formula",
          formula: `IF(SUM(E2:E${lastContractRow})>0,E${rowNum}/SUM(E2:E${lastContractRow}),0)`,
          cached: numericSpendTotal > 0 ? expenseNum / numericSpendTotal : 0,
          style: 3,
        }
      : {
          type: "string",
          value: hasMissingOrInvalidCurrency || hasMissingOrInvalidExpense
            ? "Incomplete currency/spend"
            : "Mixed currencies",
        };

    return [
      c.contractRef,
      providerNames || "Unlinked",
      primaryProviderIds.join("; "),
      serviceSummary || "Unassigned",
      { type: "number", value: expenseNum, style: 2 },
      ccy,
      concCell,
      linkedLines[0]?.startDate || "",
      linkedLines[0]?.endDate || "",
      linkedLines[0]?.noticePeriod || "",
      hasCritical ? "Yes" : "No",
    ];
  });

  const contractsSheet: XlsxWriteSheet = {
    name: "ICT Contracts",
    headers: [
      "Contract Ref",
      "ICT Provider(s)",
      "Provider ID(s)",
      "EBA ICT Service(s)",
      "Annual Expense",
      "Currency",
      "Spend Share (%)",
      "Start Date",
      "End Date",
      "Notice Days",
      "Supports Critical Function",
    ],
    colWidths: [18, 28, 24, 34, 18, 10, 16, 13, 13, 12, 22],
    rows: contractRows,
  };

  // Sheet 5: Critical Functions & 4th Party Supply Chain
  const supplyRows: XlsxWriteCell[][] = register.tables["b_05.02"].map((s) => {
    const prov = providers.get(s.providerId);
    const line = serviceLines.find(
      (l) =>
        l.contractRef === s.contractRef &&
        l.serviceCode === s.serviceCode &&
        (s.rank === "1" ? l.providerId === s.providerId : true),
    );
    const fn = line ? functions.get(line.functionId) : undefined;
    const ass = assessments.get(`${s.contractRef}|${s.serviceCode}|${s.providerId}`);
    const rtoMin = fn?.rto ? Number(fn.rto) : NaN;
    const rpoMin = fn?.rpo ? Number(fn.rpo) : NaN;

    return [
      s.contractRef,
      s.serviceCode,
      getServiceLabel(s.serviceCode),
      Number(s.rank) || s.rank,
      s.providerId,
      prov?.legalName || "Unknown provider",
      s.recipientId || "Direct (Financial Entity)",
      fn?.functionId || "",
      fn?.name || "",
      fn?.criticality === yes ? "Yes" : fn?.criticality ? "No" : "",
      Number.isFinite(rtoMin) ? `${rtoMin}m (${rtoMin === 0 ? 0 : Math.ceil(rtoMin / 60)}h)` : "",
      Number.isFinite(rpoMin) ? `${rpoMin}m (${rpoMin === 0 ? 0 : Math.ceil(rpoMin / 60)}h)` : "",
      ass?.exitPlan === yes ? "Yes" : ass?.exitPlan ? "No" : "",
      ass?.lastAudit || "",
    ];
  });

  const supplySheet: XlsxWriteSheet = {
    name: "Critical Functions & 4th Party",
    headers: [
      "Contract Ref",
      "Service Code",
      "Service Label",
      "Chain Rank",
      "Provider ID",
      "Provider Name",
      "Supplies To (Recipient ID)",
      "Function ID",
      "Function Name",
      "Critical?",
      "RTO (min / EBA hrs)",
      "RPO (min / EBA hrs)",
      "Exit Plan?",
      "Last Audit Date",
    ],
    colWidths: [16, 14, 28, 12, 24, 26, 24, 12, 24, 11, 18, 18, 12, 14],
    rows: supplyRows,
  };

  // Sheet 1: Executive Summary (with live cross-sheet formulas!)
  const rmRef = quoteSheetRef("Rule Matrix");
  const ctRef = quoteSheetRef("ICT Contracts");

  const execRows: XlsxWriteCell[][] = [
    ["Maintaining Entity", root?.name || "Not specified", "Reporting Profile", REPORTING_PROFILE],
    ["Maintaining LEI", root?.entityLei || "Not specified", "Scope / Entity ID", register.parameters.entityID || ""],
    ["NCA Supervisor", root?.nca || "Not specified", "Reference Date", register.parameters.refPeriod || ""],
    ["Generated At (UTC)", generatedAt, "Revision", meta.revision ?? 1],
    ["Canonical Register SHA-256", registerDigest, "Source File", meta.sourceFilename || "Register JSON"],
    ["", "", "", ""],
    [
      "ClearDORA Preparation Score (out of 30)",
      {
        type: "formula",
        formula: `30-COUNTIF(${rmRef}!D2:D31,"error")`,
        cached: v.passed,
        style: 4,
      },
      "Blocking Errors (Authoritative Uncapped)",
      { type: "number", value: v.totalErrors, style: 4 },
    ],
    [
      "Advisory Warnings (Authoritative Uncapped)",
      { type: "number", value: v.totalWarnings, style: 4 },
      "Unique ICT Contracts (b_02.01)",
      contracts.length > 0
        ? {
            type: "formula",
            formula: `COUNTA(${ctRef}!A2:A${lastContractRow})`,
            cached: contracts.length,
            style: 4,
          }
        : { type: "number", value: 0, style: 4 },
    ],
    [
      "Total Annual ICT Spend",
      singleCurrency && contracts.length > 0
        ? {
            type: "formula",
            formula: `SUM(${ctRef}!E2:E${lastContractRow})`,
            cached: numericSpendTotal,
            style: 2,
          }
        : contracts.length === 0
          ? { type: "number", value: 0, style: 2 }
          : {
              type: "string",
              value:
                hasMissingOrInvalidCurrency || hasMissingOrInvalidExpense
                  ? "Incomplete currency or spend data — consolidated total suppressed"
                  : `Mixed currencies (${[...contractCurrencies].join(", ")}) — see per-currency totals below`,
            },
      "Spend Currency Basis",
      singleCurrency ||
        (contracts.length
          ? hasMissingOrInvalidCurrency || hasMissingOrInvalidExpense
            ? "Incomplete"
            : "Mixed (no FX applied)"
          : "N/A"),
    ],
  ];

  // If mixed currencies (with valid ISO 3-letter codes), add exact per-currency SUMIF rows
  if (!singleCurrency && contractCurrencies.size >= 1) {
    execRows.push(["", "", "", ""]);
    execRows.push(["Per-Currency Spend Summary", "Contract Spend", "Currency", "Basis"]);
    for (const ccy of [...contractCurrencies].sort()) {
      // Strictly allowlist 3-letter ISO currency codes before emitting in formula
      if (!/^[A-Z]{3}$/.test(ccy)) continue;
      const ccySum = contracts
        .filter((c) => c.currency.replace(/^eba_CU:/, "") === ccy)
        .reduce((s, c) => s + (c.annualExpense && /^\d+(\.\d+)?$/.test(c.annualExpense) ? Number(c.annualExpense) : 0), 0);
      execRows.push([
        `Total in ${ccy}`,
        {
          type: "formula",
          formula: `SUMIF(${ctRef}!F2:F${lastContractRow},"${ccy}",${ctRef}!E2:E${lastContractRow})`,
          cached: ccySum,
          style: 2,
        },
        ccy,
        "Nominal (no FX conversion)",
      ]);
    }
  }

  // 15-template completeness matrix
  execRows.push(["", "", "", ""]);
  execRows.push(["EBA 4.0 Template", "Populated Rows", "Filing Indicator", "Notes"]);
  for (const tid of ids) {
    const count = register.tables[tid].length;
    execRows.push([
      tid.toUpperCase(),
      { type: "number", value: count, style: 4 },
      count > 0 ? "true" : "false",
      count > 0 ? "Populated" : "Header-only CSV required in xBRL-CSV ZIP (Rule 808)",
    ]);
  }

  const execSheet: XlsxWriteSheet = {
    name: "Executive Summary",
    headers: ["Metric / Field", "Value", "Context / Metric", "Detail"],
    colWidths: [34, 38, 32, 44],
    rows: execRows,
  };

  return buildXlsx([execSheet, ruleMatrixSheet, exceptionsSheet, contractsSheet, supplySheet]);
}

// ---------------------------------------------------------------------------
// 2. Evidence-Based Vendor Chase Pack & Internal Action List (.md)
// ---------------------------------------------------------------------------

export interface EvidenceRequest {
  party: "vendor" | "internal";
  providerId?: string;
  providerName?: string;
  contractRefs: string[];
  serviceCodes: string[];
  missingFact: string;
  sourceRule: string;
  basis: string;
  suggestedAction: string;
}

function escapeMd(s: string): string {
  return s.replace(/[<>`*_[\]#|]/g, (ch) => "\\" + ch);
}

export function buildEvidenceChasePack(
  input: Register,
  verificationInput?: ReturnType<typeof verify>,
): { requests: EvidenceRequest[]; markdown: string } {
  const register = normalize(input);
  const v = verificationInput ?? verify(register);
  const root = register.tables["b_01.01"][0];
  const entityName = root?.name || "our financial entity";
  const period = register.parameters.refPeriod || "the upcoming reporting period";

  const providers = new Map(register.tables["b_05.01"].map((p) => [p.providerId, p]));
  const lines = register.tables["b_02.02"];
  const functions = new Map(register.tables["b_06.01"].map((f) => [f.functionId, f]));
  const assessments = new Map(
    register.tables["b_07.01"].map((a) => [`${a.contractRef}|${a.serviceCode}|${a.providerId}`, a]),
  );

  const requests: EvidenceRequest[] = [];

  // 1. Check each provider for eligible identifier gaps (respecting valid EEA EUID!)
  for (const p of register.tables["b_05.01"]) {
    const pLines = lines.filter((l) => l.providerId === p.providerId);
    const contractRefs = [...new Set(pLines.map((l) => l.contractRef))];
    const serviceCodes = [...new Set(pLines.map((l) => l.serviceCode))];

    const syntaxOk = validateIdSyntax(p.providerId, p.idType);
    const elig = isEligibleProviderIdType(p.idType, p.providerType, p.country);

    if (!syntaxOk || !elig.eligible) {
      requests.push({
        party: "vendor",
        providerId: p.providerId,
        providerName: p.legalName || p.providerId,
        contractRefs,
        serviceCodes,
        missingFact:
          p.providerType === "eba_CT:x212"
            ? "Active 20-character ISO 17442 LEI (or valid EEA EUID for EU/EEA legal persons)"
            : "Valid eligible DORA identifier",
        sourceRule: "DORA-09 / DORA-10 / DORA-21",
        basis: "ITS (EU) 2024/2956 Art. 3 & Annex I (B_05.01 provider identification)",
        suggestedAction:
          elig.reason ||
          `Confirm active LEI (or EEA EUID if established in the EU/EEA) for ${p.legalName || p.providerId}.`,
      });
    }

    // Check data storage/processing location gaps on this provider's service lines
    const missingLocLines = pLines.filter(
      (l) =>
        (l.storage === yes || !!l.sensitivity) &&
        (!l.locationOfDataStorage || !l.locationOfDataProcessing),
    );
    if (missingLocLines.length > 0) {
      requests.push({
        party: "vendor",
        providerId: p.providerId,
        providerName: p.legalName || p.providerId,
        contractRefs: [...new Set(missingLocLines.map((l) => l.contractRef))],
        serviceCodes: [...new Set(missingLocLines.map((l) => l.serviceCode))],
        missingFact: "Countries of data storage and data processing (ISO 3166-1 alpha-2)",
        sourceRule: "DORA-23",
        basis: "ITS (EU) 2024/2956 Annex I (B_02.02.0150 / B_02.02.0160)",
        suggestedAction:
          "Confirm exact countries where financial entity data is stored and processed under the contract.",
      });
    }

    // Check critical-function subcontracting confirmation (never assuming subcontractors exist!)
    const critLines = pLines.filter((l) => functions.get(l.functionId)?.criticality === yes);
    for (const cl of critLines) {
      const hasSub = register.tables["b_05.02"].some(
        (s) =>
          s.contractRef === cl.contractRef &&
          s.serviceCode === cl.serviceCode &&
          Number(s.rank) >= 2,
      );
      if (!hasSub) {
        requests.push({
          party: "vendor",
          providerId: p.providerId,
          providerName: p.legalName || p.providerId,
          contractRefs: [cl.contractRef],
          serviceCodes: [cl.serviceCode],
          missingFact: "Confirmation of whether ICT subcontractors support this critical/important function (and their LEI/EUID & country if applicable)",
          sourceRule: "B_05.02 Completeness Review",
          basis: "DORA Reg. (EU) 2022/2554 Art. 28(3) & ITS (EU) 2024/2956 (B_05.02 supply chain)",
          suggestedAction:
            "Confirm in writing either (a) no material ICT subcontractors are used, or (b) provide Rank 2+ subcontractor legal names, LEI/EUIDs, and HQ countries.",
        });
      }

      // Check overdue audit (>365 days, respecting 9999-12-31 sentinel!)
      const ass = assessments.get(`${cl.contractRef}|${cl.serviceCode}|${cl.providerId}`);
      if (
        ass?.lastAudit &&
        ass.lastAudit !== "9999-12-31" &&
        register.parameters.refPeriod &&
        Date.parse(register.parameters.refPeriod) - Date.parse(ass.lastAudit) > 365 * 86400000
      ) {
        requests.push({
          party: "internal",
          providerId: p.providerId,
          providerName: p.legalName || p.providerId,
          contractRefs: [cl.contractRef],
          serviceCodes: [cl.serviceCode],
          missingFact: `Last qualifying audit date (${ass.lastAudit}) is older than 365 days`,
          sourceRule: "DORA-26 (ClearDORA review policy)",
          basis: "Internal review policy check (confirm applicable audit cadence & whether a qualifying audit report is available)",
          suggestedAction:
            "Internal compliance/risk owner: verify latest qualifying audit date or schedule an updated review.",
        });
      }

      if (!ass) {
        requests.push({
          party: "internal",
          providerId: p.providerId,
          providerName: p.legalName || p.providerId,
          contractRefs: [cl.contractRef],
          serviceCodes: [cl.serviceCode],
          missingFact: "Missing B_07.01 substitutability, exit plan, and reintegration assessment",
          sourceRule: "DORA-25 / DORA-26",
          basis: "ITS (EU) 2024/2956 Annex I (B_07.01 assessment of critical/important ICT services)",
          suggestedAction:
            "Internal risk/IT owner: complete substitutability, exit plan, and reintegration fields in B_07.01.",
        });
      }
    }
  }

  // Group external vendor requests strictly by provider (zero cross-vendor leakage)
  const vendorByProvider = new Map<string, EvidenceRequest[]>();
  const internalReqs: EvidenceRequest[] = [];
  for (const req of requests) {
    if (req.party === "internal") {
      internalReqs.push(req);
    } else {
      const key = req.providerId || req.providerName || "unknown";
      const list = vendorByProvider.get(key) ?? [];
      list.push(req);
      vendorByProvider.set(key, list);
    }
  }

  const md: string[] = [
    `# DORA Register Evidence Chase Pack (Drafts)`,
    ``,
    `- **Maintaining Entity:** ${escapeMd(entityName)}`,
    `- **Reporting Reference Date:** ${escapeMd(period)}`,
    `- **Current Preparation Score:** ${v.passed}/30 (${v.totalErrors} errors, ${v.totalWarnings} warnings)`,
    `- **Notice:** Draft outreach templates only. Review all contract references and applicability with your compliance officer before sending.`,
    ``,
  ];

  if (vendorByProvider.size === 0 && internalReqs.length === 0) {
    md.push(`No external vendor evidence gaps or internal assessment gaps detected in the current register.`);
  }

  if (vendorByProvider.size > 0) {
    md.push(`## External ICT Provider Draft Emails (${vendorByProvider.size} provider(s))`, ``);
    for (const [pid, list] of vendorByProvider.entries()) {
      const pName = list[0].providerName || pid;
      const contracts = [...new Set(list.flatMap((x) => x.contractRefs))].join(", ") || "Active ICT Agreement";
      md.push(
        `### Provider: ${escapeMd(pName)}`,
        `**Subject:** DORA Register of Information (${escapeMd(period)}) — Confirmation Requested (${escapeMd(contracts)})`,
        ``,
        `Dear ${escapeMd(pName)} Compliance / Account Team,`,
        ``,
        `As part of our Digital Operational Resilience Act (Regulation (EU) 2022/2554, Art. 28(3)) Register of Information preparation for ${escapeMd(entityName)} (reference date ${escapeMd(period)}), we are verifying our records for agreement(s) **${escapeMd(contracts)}**.`,
        ``,
        `Please confirm the following item(s):`,
        ...list.map(
          (item, i) =>
            `${i + 1}. **${escapeMd(item.missingFact)}** — ${escapeMd(item.suggestedAction)} _(Ref: ${escapeMd(item.basis)})_`,
        ),
        ``,
        `If we have shared a ClearDORA single-use supplier link with you, you may submit these details directly there; otherwise please reply to this email with your confirmation.`,
        ``,
        `Kind regards,`,
        `${escapeMd(entityName)} Compliance / Third-Party Risk Team`,
        ``,
        `---`,
        ``,
      );
    }
  }

  if (internalReqs.length > 0) {
    md.push(`## Internal Entity Owner Actions (${internalReqs.length} item(s))`, ``);
    for (const item of internalReqs) {
      md.push(
        `- **${escapeMd(item.providerName || item.providerId || "Register")}** (${escapeMd(item.contractRefs.join(", "))}): ${escapeMd(item.missingFact)} — ${escapeMd(item.suggestedAction)} _[${escapeMd(item.sourceRule)}]_`,
      );
    }
    md.push(``);
  }

  return { requests, markdown: md.join("\n") };
}

// ---------------------------------------------------------------------------
// 3. Printable Pre-Filing Readiness & Internal Review Record (.html)
// ---------------------------------------------------------------------------

function escHtml(s: string): string {
  return s
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

export function buildInternalReviewRecord(
  input: Register,
  verificationInput?: ReturnType<typeof verify>,
  meta: DeliverableMeta = {},
): string {
  const register = normalize(input);
  const v = verificationInput ?? verify(register);
  const registerDigest = canonicalRegisterDigest(register);
  const generatedAt = meta.generatedAt ?? new Date().toISOString();
  const root = register.tables["b_01.01"][0];
  const contracts = register.tables["b_02.01"];
  const entities = register.tables["b_01.02"];
  const providers = register.tables["b_05.01"];

  const ruleRows = v.checks
    .map(
      (c) =>
        `<tr><td><code>${escHtml(c.id)}</code></td><td>${escHtml(c.ebaRuleRef)}</td><td class="st-${escHtml(c.status)}">${escHtml(c.status.toUpperCase())}</td></tr>`,
    )
    .join("");

  const totalFindingsCount = v.totalErrors + v.totalWarnings;
  const shownCount = Math.min(100, v.errors.length + v.warnings.length);
  const omittedCount = Math.max(0, totalFindingsCount - shownCount);
  const exceptionRows = [...v.errors, ...v.warnings]
    .slice(0, 100)
    .map(
      (f) =>
        `<tr><td><code>${escHtml(f.id)}</code></td><td>${escHtml(f.template)}</td><td>${f.row ? escHtml(String(f.row)) : "—"}</td><td>${escHtml(f.severity.toUpperCase())}</td><td>${escHtml(f.message)}</td><td>${escHtml(f.fix)}</td></tr>`,
    )
    .join("");

  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>DORA Register Pre-Filing Readiness &amp; Internal Review Record</title>
<style>
  body { font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif; color: #131a24; margin: 24px auto; max-width: 960px; line-height: 1.5; font-size: 13.5px; }
  header { border-bottom: 3px solid #0f2942; padding-bottom: 14px; margin-bottom: 20px; }
  h1 { font-family: Georgia, serif; font-size: 22px; margin: 0 0 6px; color: #0f2942; }
  h2 { font-family: Georgia, serif; font-size: 16px; margin: 22px 0 8px; color: #0f2942; border-bottom: 1px solid #d8d1c2; padding-bottom: 4px; }
  .meta { display: grid; grid-template-columns: repeat(2, 1fr); gap: 8px 20px; background: #fbfaf6; border: 1px solid #d8d1c2; padding: 14px; border-radius: 4px; }
  .meta div strong { display: block; font-size: 11px; text-transform: uppercase; color: #4b5563; }
  code { font-family: ui-monospace, Menlo, Consolas, monospace; font-size: 12px; word-break: break-all; }
  table { width: 100%; border-collapse: collapse; margin: 10px 0 18px; font-size: 12.5px; }
  th, td { border: 1px solid #d8d1c2; padding: 6px 8px; text-align: left; vertical-align: top; }
  th { background: #0f2942; color: #ffffff; }
  .st-pass { color: #165b33; font-weight: 700; }
  .st-warning { color: #8a6518; font-weight: 700; }
  .st-error { color: #b42318; font-weight: 700; }
  .disclaimer { background: #fef2f2; border: 1px solid #f2b8b3; padding: 10px 14px; border-radius: 4px; font-size: 12px; color: #7f1d1d; margin: 16px 0; }
  .signoff { display: grid; grid-template-columns: 1fr 1fr; gap: 20px; margin-top: 24px; }
  .signbox { border: 1px solid #b7ae9b; padding: 14px; border-radius: 4px; min-height: 90px; }
  @media print { body { margin: 0; max-width: none; } thead { display: table-header-group; } .signoff { page-break-inside: avoid; } }
</style>
</head>
<body>
<header>
  <h1>DORA Register Pre-Filing Readiness &amp; Internal Review Record</h1>
  <div>Technical preparation summary — ClearDORA (${escHtml(REPORTING_PROFILE)}) · Generated ${escHtml(generatedAt)}</div>
</header>

<div class="meta">
  <div><strong>Maintaining Entity</strong>${escHtml(root?.name || "Not specified")}</div>
  <div><strong>Maintaining LEI &amp; Scope</strong><code>${escHtml(register.parameters.entityID || root?.entityLei || "Not specified")}</code></div>
  <div><strong>Target Supervisor (NCA)</strong>${escHtml(root?.nca || "Not specified")} (${escHtml(root?.country || "—")})</div>
  <div><strong>Reporting Reference Date</strong>${escHtml(register.parameters.refPeriod || "Not specified")}</div>
  <div><strong>ClearDORA Preparation Checks</strong><strong>${v.passed} / 30</strong> (${v.totalErrors} blocking error(s), ${v.totalWarnings} warning(s))</div>
  <div><strong>Scope Counts</strong>${entities.length} entity(ies) · ${contracts.length} contract(s) · ${providers.length} ICT provider(s)</div>
  <div><strong>Canonical Register SHA-256</strong><code>${escHtml(registerDigest)}</code></div>
  <div><strong>Source File Digest</strong><code>${escHtml(meta.sourceDigest || "N/A")}</code>${meta.packageDigest ? `<br><strong>Compiled ZIP SHA-256</strong><code>${escHtml(meta.packageDigest)}</code>` : ""}</div>
</div>

<div class="disclaimer">
  <strong>Technical Preparation Notice:</strong> This document records automated ClearDORA preparation checks against the normalized register at the timestamp above. It is not an electronic signature, independent assurance report, legal opinion, or confirmation of NCA portal acceptance. Confirm local NCA submission rules and EBA Small Validation Rules deactivations before filing.
</div>

<h2>ClearDORA 30-Rule Preparation Matrix</h2>
<table>
  <thead><tr><th>Rule ID</th><th>Profile Reference</th><th>Status</th></tr></thead>
  <tbody>${ruleRows}</tbody>
</table>

<h2>Open Findings &amp; Warnings (${v.totalErrors} errors, ${v.totalWarnings} warnings${omittedCount > 0 ? ` — showing first ${shownCount}, ${omittedCount} omitted` : ""})</h2>
${
  exceptionRows
    ? `<table><thead><tr><th>Rule</th><th>Template</th><th>Row</th><th>Severity</th><th>Finding</th><th>Remediation</th></tr></thead><tbody>${exceptionRows}</tbody></table>`
    : `<p>No open errors or warnings recorded in the ClearDORA 30-rule preparation profile.</p>`
}

<h2>Internal Review Sign-Off (Manual)</h2>
<div class="signoff">
  <div class="signbox"><strong>Compliance Officer / Register Owner</strong><br><br>Name: ___________________________<br>Date: ___________________________</div>
  <div class="signbox"><strong>Chief Risk Officer / Internal Audit</strong><br><br>Name: ___________________________<br>Date: ___________________________</div>
</div>
</body>
</html>`;
}
