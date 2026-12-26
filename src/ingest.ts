import { parse } from "csv-parse/sync";
import countries from "i18n-iso-countries";
import enLocale from "i18n-iso-countries/langs/en.json";
import deLocale from "i18n-iso-countries/langs/de.json";
import frLocale from "i18n-iso-countries/langs/fr.json";
import { hash } from "./compiler";
import { ids, schemas, leiType, yes, no, normalize, type Register, type Row } from "./templates";
import { verify, REPORTING_PROFILE, type Issue } from "./verifier";
import { validateZip } from "./zip";
import { authorities } from "./samples";
import { parseXlsx, XlsxSecurityError, type ParsedSheet } from "./xlsx";
import { classifyServiceDescription } from "./serviceMap";
import { classifyRawIdentifier, ID_TYPES } from "./identifiers";
import codes from "./codes.json";

countries.registerLocale(enLocale as any);
countries.registerLocale(deLocale as any);
countries.registerLocale(frLocale as any);

export interface IntakeFinding {
  kind:
    | "bom_stripped"
    | "encoding_fallback"
    | "cached_formula"
    | "error_cell"
    | "hidden_sheet"
    | "inferred_assumption"
    | "source_evidence_id"
    | "unmapped_column"
    | "row_skipped"
    | "warning";
  sheet?: string;
  row?: number;
  column?: string;
  message: string;
}

export interface AmbiguityItem {
  id: string;
  category:
    | "date_format"
    | "decimal_format"
    | "currency_symbol"
    | "notice_period"
    | "rto_rpo_unit"
    | "service_code"
    | "provider_id"
    | "missing_header";
  sheet?: string;
  row?: number;
  field: string;
  rawValue: string;
  proposedValue?: string;
  message: string;
}

export interface IntakeReport {
  sourceKind: "zip" | "xlsx" | "csv" | "json" | "sample";
  sourceFilename: string;
  sourceDigest: string;
  registerDigest: string;
  detectedMode: string;
  sheetsProcessed: string[];
  sourceRowCount: number;
  importedRowCount: number;
  mappedColumns: Record<string, string>;
  unmappedColumns: string[];
  findings: IntakeFinding[];
  unresolvedDecisions: AmbiguityItem[];
}

export interface RegisterSnapshot {
  revision: number;
  sourceKind: IntakeReport["sourceKind"];
  sourceFilename: string;
  sourceDigest: string;
  registerDigest: string;
  reportingProfile: string;
  register: Register;
  archiveFindings: Issue[];
  intakeReport: IntakeReport;
  unmappedTables?: Record<string, Row[]>;
  verification: ReturnType<typeof verify>;
}

/**
 * Computes a deterministic SHA-256 digest of a normalized Register with sorted keys.
 */
export function canonicalRegisterDigest(register: Register): string {
  const norm = normalize(register);
  const canonical = {
    reportingProfile: REPORTING_PROFILE,
    parameters: Object.fromEntries(
      Object.entries(norm.parameters).sort(([a], [b]) => a.localeCompare(b)),
    ),
    tables: Object.fromEntries(
      ids.map((id) => [
        id,
        norm.tables[id].map((row) =>
          Object.fromEntries(
            Object.entries(row).sort(([a], [b]) => a.localeCompare(b)),
          ),
        ),
      ]),
    ),
  };
  return hash(JSON.stringify(canonical));
}

// ---------------------------------------------------------------------------
// Header Alias Normalization (80+ EN/DE/FR procurement & compliance aliases)
// ---------------------------------------------------------------------------

const HEADER_ALIASES: Record<string, string> = {
  // Maintaining entity / scope
  entitylei: "entityLei",
  reportinglei: "entityLei",
  financialentitylei: "entityLei",
  felei: "entityLei",
  entityname: "entityName",
  financialentity: "entityName",
  companyname: "entityName",
  entitycountry: "country",
  country: "country",
  jurisdiction: "country",
  entitytype: "entityType",
  nca: "nca",
  supervisor: "nca",
  competentauthority: "nca",
  refperiod: "refPeriod",
  reportingdate: "refPeriod",
  referencedate: "refPeriod",
  asofdate: "refPeriod",
  totalassets: "totalAssets",
  assets: "totalAssets",
  // Contract
  contractref: "contractRef",
  contract: "contractRef",
  contractid: "contractRef",
  contractnumber: "contractRef",
  agreementref: "contractRef",
  msaref: "contractRef",
  msareference: "contractRef",
  vertragsnummer: "contractRef",
  referencecontrat: "contractRef",
  arrangementtype: "arrangementType",
  contracttype: "arrangementType",
  overarchingref: "overarchingRef",
  mastercontract: "overarchingRef",
  annualexpense: "annualExpense",
  annualspend: "annualExpense",
  annualcost: "annualExpense",
  yearlycost: "annualExpense",
  yearlyspend: "annualExpense",
  acv: "annualExpense",
  contractvalue: "annualExpense",
  spend: "annualExpense",
  fee: "annualExpense",
  jahreskosten: "annualExpense",
  currency: "currency",
  ccy: "currency",
  waehrung: "currency",
  devise: "currency",
  // Provider
  providerid: "providerId",
  providerlei: "providerId",
  vendorlei: "providerId",
  supplierlei: "providerId",
  tpplei: "providerId",
  lei: "providerId",
  euid: "providerId",
  taxid: "providerId",
  vat: "providerId",
  vatnumber: "providerId",
  crn: "providerId",
  registrationnumber: "providerId",
  idtype: "idType",
  identifiertype: "idType",
  legalname: "legalName",
  vendor: "legalName",
  vendorname: "legalName",
  provider: "legalName",
  providername: "legalName",
  supplier: "legalName",
  suppliername: "legalName",
  ictprovider: "legalName",
  icttpp: "legalName",
  thirdpartyprovider: "legalName",
  dienstleister: "legalName",
  prestataire: "legalName",
  hqcountry: "hqCountry",
  providercountry: "hqCountry",
  vendorcountry: "hqCountry",
  suppliercountry: "hqCountry",
  headquarterscountry: "hqCountry",
  sitzland: "hqCountry",
  providertype: "providerType",
  parentid: "parentId",
  parentlei: "parentId",
  ultimateparentlei: "parentId",
  // Service & dates
  servicecode: "serviceCode",
  service: "serviceCode",
  ictservice: "serviceCode",
  servicetype: "serviceCode",
  servicecategory: "serviceCode",
  servicedescription: "serviceCode",
  ictservicedescription: "serviceCode",
  description: "serviceCode",
  startdate: "startDate",
  contractstart: "startDate",
  effectivedate: "startDate",
  vertragsbeginn: "startDate",
  enddate: "endDate",
  contractend: "endDate",
  expirydate: "endDate",
  expiry: "endDate",
  terminationdate: "endDate",
  vertragsende: "endDate",
  noticeperiod: "noticePeriod",
  noticedays: "noticePeriod",
  kuendigungsfrist: "noticePeriod",
  providernotice: "providerNotice",
  // Data locations
  storage: "storage",
  datastorage: "storage",
  storesdata: "storage",
  locationofdatastorage: "locationOfDataStorage",
  datastoragecountry: "locationOfDataStorage",
  storagecountry: "locationOfDataStorage",
  datalocation: "locationOfDataStorage",
  locationofdataprocessing: "locationOfDataProcessing",
  dataprocessingcountry: "locationOfDataProcessing",
  processingcountry: "locationOfDataProcessing",
  sensitivity: "sensitivity",
  reliance: "reliance",
  // Functions & Criticality
  functionid: "functionId",
  functionname: "functionName",
  businessfunction: "functionName",
  supportedfunction: "functionName",
  activity: "activity",
  licensedactivity: "activity",
  criticality: "criticality",
  critical: "criticality",
  iscritical: "criticality",
  cif: "criticality",
  criticalorimportant: "criticality",
  rto: "rto",
  recoverytimeobjective: "rto",
  rpo: "rpo",
  recoverypointobjective: "rpo",
  impact: "impact",
  // Exit / Substitutability (b_07.01)
  substitutability: "substitutability",
  exitplan: "exitPlan",
  hasexitplan: "exitPlan",
  lastaudit: "lastAudit",
  lastauditdate: "lastAudit",
  auditdate: "lastAudit",
  reintegration: "reintegration",
  // Subcontractor / 4th party
  subcontractor: "subcontractorName",
  subcontractorname: "subcontractorName",
  fourthparty: "subcontractorName",
  "4thparty": "subcontractorName",
  subcontractorlei: "subcontractorLei",
  fourthpartylei: "subcontractorLei",
  subcontractorcountry: "subcontractorCountry",
};

function normHeaderKey(raw: string): string {
  return raw
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-z0-9]/g, "");
}

// ---------------------------------------------------------------------------
// Domain Normalizers (Ambiguity-Safe)
// ---------------------------------------------------------------------------

const COUNTRY_SHORTCUTS: Record<string, string> = {
  UK: "GB",
  "UNITED KINGDOM": "GB",
  "GREAT BRITAIN": "GB",
  USA: "US",
  "UNITED STATES": "US",
  "UNITED STATES OF AMERICA": "US",
  DEUTSCHLAND: "DE",
  GERMANY: "DE",
  IRELAND: "IE",
  LUXEMBOURG: "LU",
  NETHERLANDS: "NL",
  "THE NETHERLANDS": "NL",
  HOLLAND: "NL",
  FRANCE: "FR",
  BELGIUM: "BE",
  AUSTRIA: "AT",
  OESTERREICH: "AT",
  SWITZERLAND: "CH",
  SCHWEIZ: "CH",
  SPAIN: "ES",
  ITALY: "IT",
  POLAND: "PL",
  SWEDEN: "SE",
  DENMARK: "DK",
  FINLAND: "FI",
  NORWAY: "NO",
  PORTUGAL: "PT",
  SINGAPORE: "SG",
};

export function normalizeCountry(raw: string): string {
  const s = raw.trim();
  if (!s) return "";
  if (s.startsWith("eba_GA:")) return s;
  const upper = s.toUpperCase();
  if (/^[A-Z]{2}$/.test(upper)) {
    const code = upper === "UK" ? "GB" : upper;
    return codes.GA.includes("eba_GA:" + code) ? "eba_GA:" + code : s;
  }
  if (COUNTRY_SHORTCUTS[upper]) return "eba_GA:" + COUNTRY_SHORTCUTS[upper];
  for (const lang of ["en", "de", "fr"] as const) {
    const alpha2 = countries.getAlpha2Code(s, lang);
    if (alpha2 && codes.GA.includes("eba_GA:" + alpha2)) {
      return "eba_GA:" + alpha2;
    }
  }
  return s;
}

export function normalizeCurrency(
  raw: string,
): { code: string; ambiguous?: string } {
  const s = raw.trim();
  if (!s) return { code: "" };
  if (s.startsWith("eba_CU:")) return { code: s };
  const upper = s.toUpperCase();
  if (/^[A-Z]{3}$/.test(upper) && codes.CU.includes("eba_CU:" + upper)) {
    return { code: "eba_CU:" + upper };
  }
  if (s === "€" || upper === "EURO" || upper === "EUROS") return { code: "eba_CU:EUR" };
  if (s === "£" || upper === "GBP" || upper === "STERLING") return { code: "eba_CU:GBP" };
  if (s === "$") {
    return {
      code: "eba_CU:USD",
      ambiguous: 'Bare "$" currency symbol mapped provisionally to USD; confirm currency (USD, CAD, AUD, etc.).',
    };
  }
  return { code: s };
}

export function normalizeBoolean(raw: string): string {
  const s = raw.trim().toLowerCase();
  if (!s) return "";
  if (s === yes.toLowerCase() || s === no.toLowerCase()) return raw.trim();
  if (["yes", "y", "true", "1", "ja", "oui", "critical", "cif"].includes(s)) return yes;
  if (["no", "n", "false", "0", "nein", "non", "standard"].includes(s)) return no;
  return raw.trim();
}

export function normalizeAmount(
  raw: string,
): { value: string; extractedCurrency?: string; ambiguous?: string } {
  let s = raw.trim();
  if (!s) return { value: "" };

  let extractedCurrency: string | undefined;
  let ambiguous: string | undefined;

  if (s.includes("€") || /\bEUR\b/i.test(s)) {
    extractedCurrency = "eba_CU:EUR";
    s = s.replace(/€|\bEUR\b/gi, "").trim();
  } else if (s.includes("£") || /\bGBP\b/i.test(s)) {
    extractedCurrency = "eba_CU:GBP";
    s = s.replace(/£|\bGBP\b/gi, "").trim();
  } else if (/\bCHF\b/i.test(s)) {
    extractedCurrency = "eba_CU:CHF";
    s = s.replace(/\bCHF\b/gi, "").trim();
  } else if (/\bUSD\b/i.test(s)) {
    extractedCurrency = "eba_CU:USD";
    s = s.replace(/\bUSD\b/gi, "").trim();
  } else if (s.includes("$")) {
    extractedCurrency = "eba_CU:USD";
    ambiguous = `Bare "$" in amount "${raw}" mapped provisionally to USD; confirm currency.`;
    s = s.replace(/\$/g, "").trim();
  }

  // Strip spaces & non-breaking spaces used as thousands grouping
  s = s.replace(/[\s\u00A0']/g, "");

  // Case 1: Both dot and comma present -> last separator is decimal
  if (s.includes(".") && s.includes(",")) {
    if (s.lastIndexOf(",") > s.lastIndexOf(".")) {
      // European: 1.250.000,50 -> 1250000.50
      s = s.replace(/\./g, "").replace(",", ".");
    } else {
      // US: 1,250,000.50 -> 1250000.50
      s = s.replace(/,/g, "");
    }
  } else if (/^\d{1,3}(?:\.\d{3})+$/.test(s)) {
    // Ambiguous single dot with 3 trailing digits e.g. "1.250" vs "1.250.000"
    if ((s.match(/\./g) || []).length >= 2) {
      s = s.replace(/\./g, "");
    } else {
      ambiguous = `Ambiguous numeric separator in "${raw}" (could be thousands or decimal). Confirm exact amount.`;
      s = s.replace(/\./g, "");
    }
  } else if (/^\d{1,3}(?:,\d{3})+$/.test(s)) {
    if ((s.match(/,/g) || []).length >= 2) {
      s = s.replace(/,/g, "");
    } else {
      ambiguous = `Ambiguous comma separator in "${raw}" (could be thousands or European decimal). Confirm exact amount.`;
      s = s.replace(/,/g, "");
    }
  } else if (/^\d+,\d{1,2}$/.test(s)) {
    // Unambiguous European decimal: 42000,50 -> 42000.50
    s = s.replace(",", ".");
  }

  return { value: s, extractedCurrency, ambiguous };
}

export function normalizeDateValue(
  raw: string,
  preferDmy = true,
): { value: string; ambiguous?: string } {
  const s = raw.trim();
  if (!s) return { value: "" };
  if (/^\d{4}-\d{2}-\d{2}$/.test(s)) return { value: s };

  // YYYY/MM/DD or YYYY.MM.DD
  const ymd = /^(\d{4})[/.](\d{1,2})[/.](\d{1,2})$/.exec(s);
  if (ymd) {
    return {
      value: `${ymd[1]}-${ymd[2].padStart(2, "0")}-${ymd[3].padStart(2, "0")}`,
    };
  }

  // DD.MM.YYYY or DD/MM/YYYY or MM/DD/YYYY
  const dmy = /^(\d{1,2})([./-])(\d{1,2})\2(\d{4})$/.exec(s);
  if (dmy) {
    const a = Number(dmy[1]);
    const b = Number(dmy[3]);
    const sep = dmy[2];
    const year = dmy[4];
    if (a > 12 && b <= 12) {
      return { value: `${year}-${String(b).padStart(2, "0")}-${String(a).padStart(2, "0")}` };
    }
    if (b > 12 && a <= 12) {
      return { value: `${year}-${String(a).padStart(2, "0")}-${String(b).padStart(2, "0")}` };
    }
    if (a <= 12 && b <= 12 && a !== b) {
      // Dot separator in EU is strongly DMY, slash is genuinely ambiguous
      const day = preferDmy ? a : b;
      const month = preferDmy ? b : a;
      return {
        value: `${year}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`,
        ambiguous:
          sep === "/"
            ? `Ambiguous slash date "${raw}" interpreted as DD/MM/YYYY (${year}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}); confirm day/month order.`
            : undefined,
      };
    }
    if (a === b && a <= 12) {
      return { value: `${year}-${String(a).padStart(2, "0")}-${String(b).padStart(2, "0")}` };
    }
  }
  return { value: s };
}

export function normalizeNoticeDays(
  raw: string,
): { value: string; ambiguous?: string } {
  const s = raw.trim();
  if (!s) return { value: "" };
  if (/^\d+$/.test(s)) return { value: s };
  const days = /^(\d+)\s*(?:days?|d|tage?n?|jours?)$/i.exec(s);
  if (days) return { value: days[1] };
  const months = /^(\d+)\s*(?:months?|mos?|monate?n?|mois)$/i.exec(s);
  if (months) {
    const approx = String(Number(months[1]) * 30);
    return {
      value: approx,
      ambiguous: `Calendar notice period "${raw}" provisionally converted to ${approx} days; confirm exact contractual day count.`,
    };
  }
  return { value: s };
}

export function normalizeRecoveryMinutes(
  raw: string,
): { value: string; ambiguous?: string } {
  const s = raw.trim();
  if (!s) return { value: "" };
  if (/^0$/.test(s)) return { value: "0" };
  const hrs = /^(\d+(?:\.\d+)?)\s*(?:h|hr|hrs|hours?|std|stunden|heures?)$/i.exec(s);
  if (hrs) return { value: String(Math.round(Number(hrs[1]) * 60)) };
  const mins = /^(\d+)\s*(?:m|min|mins|minutes?|minuten)$/i.exec(s);
  if (mins) return { value: mins[1] };
  const days = /^(\d+(?:\.\d+)?)\s*(?:d|days?|tage?n?)$/i.exec(s);
  if (days) return { value: String(Math.round(Number(days[1]) * 1440)) };
  if (/^\d+$/.test(s)) {
    return {
      value: s,
      ambiguous: `Bare recovery target "${raw}" assumed to be minutes; confirm unit (minutes vs hours).`,
    };
  }
  return { value: s };
}

// ---------------------------------------------------------------------------
// Mode A: Schema-Driven EBA 15-Template Workbook Importer
// ---------------------------------------------------------------------------

function matchEbaTemplateId(sheetName: string): string | null {
  const cleaned = sheetName.trim().toLowerCase().replace(/[\s-]+/g, "_");
  for (const id of ids) {
    if (cleaned === id || cleaned === id.replace(".", "_")) return id;
  }
  return null;
}

function tryImportEbaWorkbook(
  sheets: ParsedSheet[],
  findings: IntakeFinding[],
): { register: Register; unmappedTables: Record<string, Row[]>; matchedSheets: string[]; mappedColumns: Record<string, string>; unmappedColumns: string[]; sourceRows: number; importedRows: number } | null {
  const templateSheets = sheets
    .map((s) => ({ sheet: s, templateId: matchEbaTemplateId(s.name) }))
    .filter((x): x is { sheet: ParsedSheet; templateId: string } => x.templateId !== null);

  if (templateSheets.length === 0) return null;

  const reg = normalize({});
  const unmappedTables: Record<string, Row[]> = {};
  const mappedColumns: Record<string, string> = {};
  const unmappedColumns: string[] = [];
  let sourceRows = 0;
  let importedRows = 0;

  // Optional parameters sheet
  const paramSheet = sheets.find((s) => /^parameters$/i.test(s.name.trim()));
  if (paramSheet && paramSheet.rows.length > 1) {
    for (const r of paramSheet.rows.slice(1)) {
      if (r[0] && r[1] !== undefined) reg.parameters[r[0].trim()] = r[1].trim();
    }
  }

  for (const { sheet, templateId } of templateSheets) {
    const schema = schemas[templateId];
    if (sheet.rows.length === 0) continue;

    // Scan top 6 rows for the best header row matching schema columns or fields
    let headerIdx = -1;
    let bestMatches = 0;
    let colToField: (string | null)[] = [];

    for (let rIdx = 0; rIdx < Math.min(6, sheet.rows.length); rIdx++) {
      const candidate = sheet.rows[rIdx];
      const map: (string | null)[] = candidate.map((cell) => {
        const raw = cell.trim();
        const lower = raw.toLowerCase();
        const byCol = schema.columns.find((c) => c.column.toLowerCase() === lower);
        if (byCol) return byCol.field;
        const byField = schema.columns.find((c) => c.field.toLowerCase() === lower);
        if (byField) return byField.field;
        const norm = normHeaderKey(raw);
        const alias = HEADER_ALIASES[norm];
        if (alias && schema.columns.some((c) => c.field === alias)) return alias;
        return null;
      });
      const matches = map.filter(Boolean).length;
      if (matches > bestMatches) {
        bestMatches = matches;
        headerIdx = rIdx;
        colToField = map;
      }
    }

    if (headerIdx < 0 || bestMatches < Math.min(2, schema.columns.length)) {
      findings.push({
        kind: "warning",
        sheet: sheet.name,
        message: `Sheet "${sheet.name}" did not match EBA 4.0 ${templateId} column headers; rows preserved as unmapped.`,
      });
      unmappedTables[templateId] = sheet.rows.slice(1).map((r) =>
        Object.fromEntries(r.map((v, i) => [`col_${i + 1}`, v])),
      );
      continue;
    }

    // Record mapped/unmapped columns
    sheet.rows[headerIdx].forEach((h, i) => {
      if (!h.trim()) return;
      if (colToField[i]) mappedColumns[`${templateId}.${h.trim()}`] = colToField[i]!;
      else unmappedColumns.push(`${sheet.name}:${h.trim()}`);
    });

    const dataRows = sheet.rows.slice(headerIdx + 1);
    sourceRows += dataRows.length;

    for (const vals of dataRows) {
      const row: Row = {};
      for (let i = 0; i < colToField.length; i++) {
        const field = colToField[i];
        if (!field) continue;
        let v = (vals[i] ?? "").trim();
        if (templateId === "b_06.01" && (field === "rto" || field === "rpo") && /^\d+$/.test(v)) {
          // EBA template stores whole hours -> internal minutes
          v = String(Number(v) * 60);
        }
        row[field] = v;
      }
      if (Object.values(row).some((v) => v !== "")) {
        reg.tables[templateId].push(row);
        importedRows++;
      }
    }
  }

  // Infer missing parameters from b_01.01 / b_01.02 if parameters sheet absent
  const root = reg.tables[ids[0]][0];
  if (root) {
    if (!reg.parameters.entityID && root.entityLei) {
      const scope = reg.tables[ids[1]].length > 1 ? "CON" : "IND";
      reg.parameters.entityID = `rs:${root.entityLei}.${scope}`;
      findings.push({
        kind: "inferred_assumption",
        message: `Inferred parameters.entityID as "${reg.parameters.entityID}" from b_01.01.`,
      });
    }
    if (!reg.parameters.refPeriod && root.refPeriod) {
      reg.parameters.refPeriod = root.refPeriod;
    }
    if (!reg.parameters.baseCurrency) {
      const ccy = reg.tables[ids[1]][0]?.currency?.slice(7) || "EUR";
      reg.parameters.baseCurrency = `iso4217:${ccy}`;
    }
    if (!reg.parameters.decimalsMonetary) reg.parameters.decimalsMonetary = "0";
  }

  return {
    register: normalize(reg),
    unmappedTables,
    matchedSheets: templateSheets.map((x) => x.sheet.name),
    mappedColumns,
    unmappedColumns,
    sourceRows,
    importedRows,
  };
}

// ---------------------------------------------------------------------------
// Mode B: Messy Vendor / ICT Contract Table Normalizer
// ---------------------------------------------------------------------------

function buildRegisterFromMessyRows(
  rawRows: Record<string, string>[],
  sheetName: string,
  findings: IntakeFinding[],
  ambiguities: AmbiguityItem[],
): { register: Register; mappedColumns: Record<string, string>; unmappedColumns: string[]; importedRows: number } {
  const r = normalize({});
  const [a, b, , d, e, , g, h, , j, k, l, m, n] = ids.map((id) => r.tables[id]);

  const mappedColumns: Record<string, string> = {};
  const unmappedSet = new Set<string>();
  let importedRows = 0;
  let ambCounter = 0;

  // Track internal provider identity so blank/missing IDs never silently collapse into ""
  const unnamedProviderKeys = new Map<string, string>();
  let unknownProviderSeq = 0;

  for (let rowIdx = 0; rowIdx < rawRows.length; rowIdx++) {
    const item = rawRows[rowIdx];
    const excelRow = rowIdx + 2;
    const v: Record<string, string> = {};

    for (const [rawKey, rawVal] of Object.entries(item)) {
      const nk = normHeaderKey(rawKey);
      const canonical = HEADER_ALIASES[nk];
      if (canonical) {
        mappedColumns[rawKey] = canonical;
        if (!v[canonical]) v[canonical] = String(rawVal ?? "").trim();
      } else if (rawKey.trim()) {
        unmappedSet.add(rawKey.trim());
      }
    }

    const legalName = v.legalName || "";
    const contractRef = v.contractRef || "";
    const rawProviderId = v.providerId || "";
    const entityLei = (v.entityLei || "").replace(/\s+/g, "").toUpperCase();

    if (!entityLei && !rawProviderId && !contractRef && !legalName) {
      findings.push({
        kind: "row_skipped",
        sheet: sheetName,
        row: excelRow,
        message: "Skipped blank or non-contract row.",
      });
      continue;
    }

    importedRows++;

    const country = normalizeCountry(v.country || "");
    const hqCountry = normalizeCountry(v.hqCountry || "");
    const providerType = v.providerType || "eba_CT:x212";

    // Amount & currency
    const amt = normalizeAmount(v.annualExpense || "");
    if (amt.ambiguous) {
      ambiguities.push({
        id: `amb-${++ambCounter}`,
        category: "decimal_format",
        sheet: sheetName,
        row: excelRow,
        field: "annualExpense",
        rawValue: v.annualExpense || "",
        proposedValue: amt.value,
        message: amt.ambiguous,
      });
    }
    const ccyNorm = v.currency
      ? normalizeCurrency(v.currency)
      : { code: amt.extractedCurrency || "" };
    if (ccyNorm.ambiguous) {
      ambiguities.push({
        id: `amb-${++ambCounter}`,
        category: "currency_symbol",
        sheet: sheetName,
        row: excelRow,
        field: "currency",
        rawValue: v.currency || v.annualExpense || "",
        proposedValue: ccyNorm.code,
        message: ccyNorm.ambiguous,
      });
    }
    const currency = ccyNorm.code;

    // Dates
    const refPeriodNorm = normalizeDateValue(v.refPeriod || "");
    const startNorm = normalizeDateValue(v.startDate || "");
    const endNorm = normalizeDateValue(v.endDate || "");
    const auditNorm = normalizeDateValue(v.lastAudit || "");
    for (const [fName, res, rawVal] of [
      ["refPeriod", refPeriodNorm, v.refPeriod],
      ["startDate", startNorm, v.startDate],
      ["endDate", endNorm, v.endDate],
      ["lastAudit", auditNorm, v.lastAudit],
    ] as const) {
      if (res.ambiguous) {
        ambiguities.push({
          id: `amb-${++ambCounter}`,
          category: "date_format",
          sheet: sheetName,
          row: excelRow,
          field: fName,
          rawValue: rawVal || "",
          proposedValue: res.value,
          message: res.ambiguous,
        });
      }
    }

    // Notice period
    const noticeNorm = normalizeNoticeDays(v.noticePeriod || "");
    if (noticeNorm.ambiguous) {
      ambiguities.push({
        id: `amb-${++ambCounter}`,
        category: "notice_period",
        sheet: sheetName,
        row: excelRow,
        field: "noticePeriod",
        rawValue: v.noticePeriod || "",
        proposedValue: noticeNorm.value,
        message: noticeNorm.ambiguous,
      });
    }

    // Service code classification
    let serviceCode = "";
    if (v.serviceCode) {
      const classified = classifyServiceDescription(v.serviceCode);
      if (classified) {
        serviceCode = classified.code;
        if (!classified.explicit) {
          ambiguities.push({
            id: `amb-${++ambCounter}`,
            category: "service_code",
            sheet: sheetName,
            row: excelRow,
            field: "serviceCode",
            rawValue: v.serviceCode,
            proposedValue: classified.code,
            message: classified.rationale,
          });
        }
      } else {
        serviceCode = v.serviceCode;
        ambiguities.push({
          id: `amb-${++ambCounter}`,
          category: "service_code",
          sheet: sheetName,
          row: excelRow,
          field: "serviceCode",
          rawValue: v.serviceCode,
          message: `Could not map "${v.serviceCode}" to an EBA S01–S19 service code. Select the contracted ICT service code.`,
        });
      }
    }

    // Provider identifier classification (respect explicit idType; never write ineligible CRN/VAT into alternateId)
    let providerId = "";
    let idType = v.idType || leiType;
    if (rawProviderId) {
      if (v.idType && Object.values(ID_TYPES).includes(v.idType as any)) {
        providerId = v.idType === ID_TYPES.LEI ? rawProviderId.replace(/\s+/g, "").toUpperCase() : rawProviderId;
        idType = v.idType;
      } else {
        const idClass = classifyRawIdentifier(rawProviderId, hqCountry, providerType);
        if (idClass.detectedType === ID_TYPES.LEI) {
          providerId = idClass.normalized;
          idType = ID_TYPES.LEI;
          if (!idClass.leiValid) {
            ambiguities.push({
              id: `amb-${++ambCounter}`,
              category: "provider_id",
              sheet: sheetName,
              row: excelRow,
              field: "providerId",
              rawValue: rawProviderId,
              message: idClass.note || "Invalid LEI checksum.",
            });
          }
        } else if (idClass.detectedType === ID_TYPES.EUID && idClass.eligibleForLegalPerson) {
          providerId = idClass.normalized;
          idType = ID_TYPES.EUID;
          findings.push({
            kind: "source_evidence_id",
            sheet: sheetName,
            row: excelRow,
            column: "providerId",
            message: idClass.note || `Classified "${rawProviderId}" as candidate EUID.`,
          });
        } else if (idClass.detectedType && !idClass.eligibleForLegalPerson) {
          // Keep VAT/CRN strictly in source evidence (intakeFindings) and assign a distinct placeholder key
          const placeholderKey = unnamedProviderKeys.get(legalName.toLowerCase() || `row-${excelRow}`)
            || `MISSING-ID-${++unknownProviderSeq}`;
          unnamedProviderKeys.set(legalName.toLowerCase() || `row-${excelRow}`, placeholderKey);
          providerId = placeholderKey;
          idType = ID_TYPES.LEI;
          findings.push({
            kind: "source_evidence_id",
            sheet: sheetName,
            row: excelRow,
            column: "providerId",
            message: `Source ID "${rawProviderId}" (${idClass.detectedType}) retained as source evidence only — not written to exported alternateId. Supply LEI or EEA EUID for "${legalName || placeholderKey}".`,
          });
          ambiguities.push({
            id: `amb-${++ambCounter}`,
            category: "provider_id",
            sheet: sheetName,
            row: excelRow,
            field: "providerId",
            rawValue: rawProviderId,
            message: `Provider "${legalName || placeholderKey}" supplied ${idClass.detectedType} ("${rawProviderId}"), which is ineligible for legal-person DORA reporting. Supply LEI or EEA EUID.`,
          });
        } else {
          providerId = idClass.normalized;
          idType = idClass.detectedType || leiType;
        }
      }
    } else {
      const nameKey = legalName.toLowerCase() || `row-${excelRow}`;
      const existingPlaceholder = unnamedProviderKeys.get(nameKey);
      providerId = existingPlaceholder || `MISSING-ID-${++unknownProviderSeq}`;
      unnamedProviderKeys.set(nameKey, providerId);
      idType = ID_TYPES.LEI;
      ambiguities.push({
        id: `amb-${++ambCounter}`,
        category: "provider_id",
        sheet: sheetName,
        row: excelRow,
        field: "providerId",
        rawValue: "",
        message: `Missing LEI/EUID for provider "${legalName || "Row " + excelRow}". Assigned temporary internal key "${providerId}" so distinct providers do not collide.`,
      });
    }

    const effectiveContractRef = contractRef || `CONTRACT-${excelRow}`;
    const functionId = v.functionId || `F${rowIdx + 1}`;
    const link = { contractRef: effectiveContractRef, providerId, idType, serviceCode };

    // b_01.01 & parameters
    if (!a.length && (entityLei || v.entityName || country)) {
      const refPeriod = refPeriodNorm.value;
      a.push({
        entityLei,
        name: v.entityName || "",
        country,
        entityType: v.entityType || "",
        nca: v.nca || (country.startsWith("eba_GA:") ? authorities[country.slice(7)] || "" : ""),
        refPeriod,
      });
      r.parameters = {
        entityID: entityLei ? "rs:" + entityLei + ".IND" : "",
        refPeriod,
        baseCurrency: currency.startsWith("eba_CU:") ? "iso4217:" + currency.slice(7) : "",
        decimalsMonetary: "0",
      };
    }

    // b_01.02
    if (entityLei && !b.some((x) => x.entityLei === entityLei)) {
      const assetsNorm = normalizeAmount(v.totalAssets || "");
      b.push({
        entityLei,
        name: v.entityName || "",
        country,
        entityType: v.entityType || "",
        currency,
        totalAssets: assetsNorm.value,
      });
    }

    // b_05.01 (track distinct contracts per provider to aggregate annualExpense accurately)
    const existingProv = k.find((x) => x.providerId === providerId);
    if (!existingProv) {
      k.push({
        providerId,
        idType,
        legalName,
        latinName: legalName,
        country: hqCountry,
        providerType,
        currency,
        annualExpense: amt.value,
        parentId: v.parentId ? v.parentId.replace(/\s+/g, "").toUpperCase() : "",
        parentType: v.parentId ? ID_TYPES.LEI : "",
      });
    } else if (
      !d.some((x) => x.contractRef === effectiveContractRef) &&
      amt.value &&
      Number.isFinite(Number(amt.value)) &&
      existingProv.currency === currency
    ) {
      const prev = Number.isFinite(Number(existingProv.annualExpense))
        ? Number(existingProv.annualExpense)
        : 0;
      existingProv.annualExpense = String(Number((prev + Number(amt.value)).toFixed(2)));
    }

    // b_02.01
    if (!d.some((x) => x.contractRef === effectiveContractRef)) {
      d.push({
        contractRef: effectiveContractRef,
        arrangementType: v.arrangementType || "eba_CO:x1",
        overarchingRef: v.overarchingRef || "",
        currency,
        annualExpense: amt.value,
      });
    }

    // b_02.02
    const storageBool = normalizeBoolean(v.storage || "");
    e.push({
      ...link,
      entityLei,
      functionId,
      startDate: startNorm.value,
      endDate: endNorm.value,
      noticePeriod: noticeNorm.value,
      providerNotice: normalizeNoticeDays(v.providerNotice || "").value,
      storage: storageBool,
      locationOfDataStorage: normalizeCountry(v.locationOfDataStorage || ""),
      locationOfDataProcessing: normalizeCountry(v.locationOfDataProcessing || ""),
      sensitivity: v.sensitivity || "",
      reliance: v.reliance || "",
    });

    // b_03.01, b_04.01, b_03.02 (inferred assumptions disclosed)
    if (entityLei && !g.some((x) => x.contractRef === effectiveContractRef && x.entityLei === entityLei)) {
      g.push({ contractRef: effectiveContractRef, entityLei, signed: "true" });
      j.push({ contractRef: effectiveContractRef, entityLei, indicator: "eba_ZZ:x839" });
    }
    if (!h.some((x) => x.contractRef === effectiveContractRef && x.providerId === providerId)) {
      h.push({ contractRef: effectiveContractRef, providerId, idType });
    }

    // b_05.02 rank 1
    if (!l.some((x) => x.contractRef === effectiveContractRef && x.serviceCode === serviceCode && x.providerId === providerId)) {
      l.push({ ...link, rank: "1" });
    }

    // Optional rank 2 subcontractor column
    if (v.subcontractorName || v.subcontractorLei) {
      const subRawId = v.subcontractorLei || "";
      const subCountry = normalizeCountry(v.subcontractorCountry || "");
      const subClass = classifyRawIdentifier(subRawId, subCountry, "eba_CT:x212");
      const subId =
        subClass.detectedType === ID_TYPES.LEI || (subClass.detectedType === ID_TYPES.EUID && subClass.eligibleForLegalPerson)
          ? subClass.normalized
          : `MISSING-SUB-${++unknownProviderSeq}`;
      const subIdType =
        subClass.detectedType === ID_TYPES.EUID && subClass.eligibleForLegalPerson
          ? ID_TYPES.EUID
          : ID_TYPES.LEI;
      if (!k.some((x) => x.providerId === subId)) {
        k.push({
          providerId: subId,
          idType: subIdType,
          legalName: v.subcontractorName || subId,
          latinName: v.subcontractorName || subId,
          country: subCountry,
          providerType: "eba_CT:x212",
        });
      }
      l.push({
        contractRef: effectiveContractRef,
        serviceCode,
        providerId: subId,
        idType: subIdType,
        rank: "2",
        recipientId: providerId,
        recipientType: idType,
      });
    }

    // b_06.01
    if (!m.some((x) => x.functionId === functionId)) {
      const rtoNorm = normalizeRecoveryMinutes(v.rto || "");
      const rpoNorm = normalizeRecoveryMinutes(v.rpo || "");
      if (rtoNorm.ambiguous) {
        ambiguities.push({
          id: `amb-${++ambCounter}`,
          category: "rto_rpo_unit",
          sheet: sheetName,
          row: excelRow,
          field: "rto",
          rawValue: v.rto || "",
          proposedValue: rtoNorm.value,
          message: rtoNorm.ambiguous,
        });
      }
      if (rpoNorm.ambiguous) {
        ambiguities.push({
          id: `amb-${++ambCounter}`,
          category: "rto_rpo_unit",
          sheet: sheetName,
          row: excelRow,
          field: "rpo",
          rawValue: v.rpo || "",
          proposedValue: rpoNorm.value,
          message: rpoNorm.ambiguous,
        });
      }
      m.push({
        functionId,
        entityLei,
        name: v.functionName || "",
        activity: v.activity || "",
        criticality: normalizeBoolean(v.criticality || ""),
        rto: rtoNorm.value,
        rpo: rpoNorm.value,
        impact: v.impact || "",
      });
    }

    // Optional b_07.01 exit assessment if any assessment columns supplied
    if (v.exitPlan || v.substitutability || v.lastAudit || v.reintegration) {
      n.push({
        ...link,
        substitutability: v.substitutability || "",
        exitPlan: normalizeBoolean(v.exitPlan || ""),
        lastAudit: auditNorm.value,
        reintegration: v.reintegration || "",
      });
    }
  }

  if (b.length > 1 && r.parameters.entityID) {
    r.parameters.entityID = r.parameters.entityID.replace(".IND", ".CON");
  }
  if (!a.length) {
    ambiguities.push({
      id: `amb-${++ambCounter}`,
      category: "missing_header",
      sheet: sheetName,
      field: "b_01.01",
      rawValue: "",
      message: "Maintaining entity header (entityLei, entityName, country, entityType, refPeriod) was not found in the uploaded file.",
    });
  }
  if (importedRows > 0) {
    findings.push({
      kind: "inferred_assumption",
      sheet: sheetName,
      message: "Standalone contracts (eba_CO:x1), signing parties (b_03.01/b_03.02), and direct rank-1 supply chain links (b_05.02) were inferred from the flat vendor rows. Review before filing.",
    });
  }

  return {
    register: normalize(r),
    mappedColumns,
    unmappedColumns: [...unmappedSet],
    importedRows,
  };
}

// ---------------------------------------------------------------------------
// Tolerant CSV / TSV Byte Decoder (Strict UTF-8 -> Windows-1252 Fallback)
// ---------------------------------------------------------------------------

function decodeTolerantText(
  bytes: Uint8Array,
  findings: IntakeFinding[],
): string {
  let slice = bytes;
  if (slice[0] === 0xef && slice[1] === 0xbb && slice[2] === 0xbf) {
    findings.push({
      kind: "bom_stripped",
      message: "Stripped Excel UTF-8 BOM (EF BB BF) during intake. Exported EBA submission CSVs will be clean UTF-8 without BOM.",
    });
    slice = slice.subarray(3);
  }
  try {
    return new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(slice);
  } catch {
    findings.push({
      kind: "encoding_fallback",
      message: "Input contained non-UTF-8 bytes; decoded using Windows-1252 fallback. Verify accented characters in legal names.",
    });
    return new TextDecoder("windows-1252", { fatal: false, ignoreBOM: true }).decode(slice);
  }
}

function detectCsvDelimiter(text: string): { delimiter: string; body: string } {
  let body = text;
  const sepMatch = /^sep=(.)\r?\n/i.exec(body);
  if (sepMatch) {
    return { delimiter: sepMatch[1], body: body.slice(sepMatch[0].length) };
  }
  const sampleLines = body.split(/\r?\n/).filter((l) => l.trim()).slice(0, 5);
  const candidates = [",", ";", "\t"];
  let best = ",";
  let bestScore = -1;
  for (const delim of candidates) {
    const counts = sampleLines.map((line) => {
      let count = 0;
      let inQuotes = false;
      for (let i = 0; i < line.length; i++) {
        if (line[i] === '"') inQuotes = !inQuotes;
        else if (!inQuotes && line[i] === delim) count++;
      }
      return count;
    });
    if (counts[0] > 0 && counts.every((c) => c === counts[0])) {
      if (counts[0] > bestScore) {
        bestScore = counts[0];
        best = delim;
      }
    } else if (counts[0] > bestScore && bestScore <= 0) {
      bestScore = counts[0];
      best = delim;
    }
  }
  return { delimiter: best, body };
}

function isZipMagic(bytes: Uint8Array): boolean {
  return bytes.byteLength >= 4 && bytes[0] === 0x50 && bytes[1] === 0x4b && bytes[2] === 0x03 && bytes[3] === 0x04;
}

// ---------------------------------------------------------------------------
// Main Unified Entrypoint: ingestFile()
// ---------------------------------------------------------------------------

export async function ingestFile(
  bytes: Uint8Array,
  filename: string,
): Promise<RegisterSnapshot> {
  const sourceDigest = hash(bytes);
  const lowerName = filename.toLowerCase();
  const findings: IntakeFinding[] = [];
  const unresolvedDecisions: AmbiguityItem[] = [];

  if (/\.(xls|xlsb|xlsm)$/i.test(lowerName)) {
    throw new XlsxSecurityError(
      `Unsupported Excel format (${lowerName.slice(lowerName.lastIndexOf("."))}). Save as standard .xlsx or UTF-8 .csv.`,
    );
  }

  // 1. Detect ZIP-based formats (.xlsx vs EBA xBRL-CSV .zip)
  if (isZipMagic(bytes)) {
    if (lowerName.endsWith(".xlsx")) {
      const wb = await parseXlsx(bytes);
      for (const w of wb.warnings) {
        findings.push({ kind: "warning", message: w });
      }
      for (const s of wb.sheets) {
        if (s.formulaCacheCount > 0) {
          findings.push({
            kind: "cached_formula",
            sheet: s.name,
            message: `Read ${s.formulaCacheCount} cached formula value(s) from "${s.name}". Recalculate in Excel if inputs changed.`,
          });
        }
        if (s.missingFormulaCacheCount > 0) {
          findings.push({
            kind: "cached_formula",
            sheet: s.name,
            message: `${s.missingFormulaCacheCount} formula cell(s) in "${s.name}" had no cached value and were left blank.`,
          });
        }
        if (s.errorCellCount > 0) {
          findings.push({
            kind: "error_cell",
            sheet: s.name,
            message: `${s.errorCellCount} Excel error cell(s) (#N/A, #REF!, etc.) found in "${s.name}".`,
          });
        }
      }

      // Mode A: EBA 15-template workbook
      const ebaImport = tryImportEbaWorkbook(wb.sheets, findings);
      if (ebaImport) {
        const verification = verify(ebaImport.register);
        const registerDigest = canonicalRegisterDigest(ebaImport.register);
        return {
          revision: 1,
          sourceKind: "xlsx",
          sourceFilename: filename,
          sourceDigest,
          registerDigest,
          reportingProfile: REPORTING_PROFILE,
          register: ebaImport.register,
          archiveFindings: [],
          unmappedTables: Object.keys(ebaImport.unmappedTables).length
            ? ebaImport.unmappedTables
            : undefined,
          intakeReport: {
            sourceKind: "xlsx",
            sourceFilename: filename,
            sourceDigest,
            registerDigest,
            detectedMode: "eba_multi_template_xlsx",
            sheetsProcessed: ebaImport.matchedSheets,
            sourceRowCount: ebaImport.sourceRows,
            importedRowCount: ebaImport.importedRows,
            mappedColumns: ebaImport.mappedColumns,
            unmappedColumns: ebaImport.unmappedColumns,
            findings,
            unresolvedDecisions,
          },
          verification,
        };
      }

      // Mode B: Messy vendor/ICT contract spreadsheet — score sheets by recognized headers
      const candidateSheets = wb.sheets.filter((s) => s.rows.length >= 2);
      if (candidateSheets.length === 0) {
        throw new Error("Workbook contains no populated data rows.");
      }
      let targetSheet = candidateSheets[0];
      let headerIdx = 0;
      let bestSheetScore = -1;
      for (const s of candidateSheets) {
        for (let i = 0; i < Math.min(5, s.rows.length); i++) {
          const score =
            s.rows[i].filter((cell) => !!HEADER_ALIASES[normHeaderKey(cell)]).length +
            (s.hidden ? 0 : 0.5);
          if (score > bestSheetScore) {
            bestSheetScore = score;
            targetSheet = s;
            headerIdx = i;
          }
        }
      }
      const headers = targetSheet.rows[headerIdx];
      const dataRows = targetSheet.rows.slice(headerIdx + 1).map((vals) => {
        const obj: Record<string, string> = {};
        headers.forEach((h, i) => {
          if (h.trim()) obj[h.trim()] = vals[i] ?? "";
        });
        return obj;
      });

      const messy = buildRegisterFromMessyRows(
        dataRows,
        targetSheet.name,
        findings,
        unresolvedDecisions,
      );
      const verification = verify(messy.register);
      const registerDigest = canonicalRegisterDigest(messy.register);
      return {
        revision: 1,
        sourceKind: "xlsx",
        sourceFilename: filename,
        sourceDigest,
        registerDigest,
        reportingProfile: REPORTING_PROFILE,
        register: messy.register,
        archiveFindings: [],
        intakeReport: {
          sourceKind: "xlsx",
          sourceFilename: filename,
          sourceDigest,
          registerDigest,
          detectedMode: "messy_vendor_xlsx",
          sheetsProcessed: [targetSheet.name],
          sourceRowCount: dataRows.length,
          importedRowCount: messy.importedRows,
          mappedColumns: messy.mappedColumns,
          unmappedColumns: messy.unmappedColumns,
          findings,
          unresolvedDecisions,
        },
        verification,
      };
    }

    // EBA xBRL-CSV ZIP archive — preserve ALL archiveProblems directly from validateZip()
    const zipResult = validateZip(bytes, filename);
    const registerDigest = canonicalRegisterDigest(zipResult.register);
    const archiveFindings = zipResult.archiveProblems ?? [];
    return {
      revision: 1,
      sourceKind: "zip",
      sourceFilename: filename,
      sourceDigest,
      registerDigest,
      reportingProfile: REPORTING_PROFILE,
      register: zipResult.register,
      archiveFindings,
      unmappedTables: zipResult.unmappedTables,
      intakeReport: {
        sourceKind: "zip",
        sourceFilename: filename,
        sourceDigest,
        registerDigest,
        detectedMode:
          "feedbackArchive" in zipResult && zipResult.feedbackArchive
            ? "eba_feedback_archive"
            : "eba_xbrl_csv_zip",
        sheetsProcessed: ids.filter((id) => zipResult.register.tables[id].length > 0),
        sourceRowCount: ids.reduce((s, id) => s + zipResult.register.tables[id].length, 0),
        importedRowCount: ids.reduce((s, id) => s + zipResult.register.tables[id].length, 0),
        mappedColumns: {},
        unmappedColumns: [],
        findings,
        unresolvedDecisions,
      },
      verification:
        "feedbackArchive" in zipResult && zipResult.feedbackArchive
          ? zipResult
          : verify(zipResult.register, archiveFindings),
    };
  }

  // 2. JSON or Tolerant CSV/TSV
  const text = decodeTolerantText(bytes, findings);
  const trimmed = text.trim();

  if (trimmed.startsWith("{") || trimmed.startsWith("[")) {
    const parsed = JSON.parse(trimmed);
    if (parsed && !Array.isArray(parsed) && (parsed.tables || parsed.templates || parsed[ids[0]])) {
      const register = normalize(parsed);
      const verification = verify(register);
      const registerDigest = canonicalRegisterDigest(register);
      return {
        revision: 1,
        sourceKind: "json",
        sourceFilename: filename,
        sourceDigest,
        registerDigest,
        reportingProfile: REPORTING_PROFILE,
        register,
        archiveFindings: [],
        intakeReport: {
          sourceKind: "json",
          sourceFilename: filename,
          sourceDigest,
          registerDigest,
          detectedMode: "register_json",
          sheetsProcessed: ids.filter((id) => register.tables[id].length > 0),
          sourceRowCount: ids.reduce((s, id) => s + register.tables[id].length, 0),
          importedRowCount: ids.reduce((s, id) => s + register.tables[id].length, 0),
          mappedColumns: {},
          unmappedColumns: [],
          findings,
          unresolvedDecisions,
        },
        verification,
      };
    }
    const rowArray: Record<string, string>[] = Array.isArray(parsed) ? parsed : [parsed];
    const messy = buildRegisterFromMessyRows(rowArray, "JSON", findings, unresolvedDecisions);
    const verification = verify(messy.register);
    const registerDigest = canonicalRegisterDigest(messy.register);
    return {
      revision: 1,
      sourceKind: "json",
      sourceFilename: filename,
      sourceDigest,
      registerDigest,
      reportingProfile: REPORTING_PROFILE,
      register: messy.register,
      archiveFindings: [],
      intakeReport: {
        sourceKind: "json",
        sourceFilename: filename,
        sourceDigest,
        registerDigest,
        detectedMode: "messy_vendor_json",
        sheetsProcessed: ["JSON"],
        sourceRowCount: rowArray.length,
        importedRowCount: messy.importedRows,
        mappedColumns: messy.mappedColumns,
        unmappedColumns: messy.unmappedColumns,
        findings,
        unresolvedDecisions,
      },
      verification,
    };
  }

  // Tolerant CSV / TSV
  const { delimiter, body } = detectCsvDelimiter(text);
  const rows = parse(body, {
    columns: true,
    delimiter,
    trim: true,
    skip_empty_lines: true,
    relax_column_count: true,
    relax_quotes: true,
  }) as Record<string, string>[];

  if (!rows.length) {
    throw new Error("No tabular rows detected in uploaded CSV/TSV file.");
  }

  const messy = buildRegisterFromMessyRows(rows, filename || "CSV", findings, unresolvedDecisions);
  const verification = verify(messy.register);
  const registerDigest = canonicalRegisterDigest(messy.register);
  return {
    revision: 1,
    sourceKind: "csv",
    sourceFilename: filename,
    sourceDigest,
    registerDigest,
    reportingProfile: REPORTING_PROFILE,
    register: messy.register,
    archiveFindings: [],
    intakeReport: {
      sourceKind: "csv",
      sourceFilename: filename,
      sourceDigest,
      registerDigest,
      detectedMode: delimiter === ";" ? "messy_csv_semicolon" : delimiter === "\t" ? "messy_tsv" : "messy_csv",
      sheetsProcessed: [filename || "CSV"],
      sourceRowCount: rows.length,
      importedRowCount: messy.importedRows,
      mappedColumns: messy.mappedColumns,
      unmappedColumns: messy.unmappedColumns,
      findings,
      unresolvedDecisions,
    },
    verification,
  };
}
