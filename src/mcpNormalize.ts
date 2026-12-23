import { ids, schemas } from "./templates";

const MAX_UNWRAP_DEPTH = 4;
const MAX_JSON_STRING_LENGTH = 4 * 1024 * 1024;
const MAX_KEYS_PER_OBJECT = 500;
const MAX_ROWS_PER_TABLE = 10_000;
const FORBIDDEN_KEYS = new Set(["__proto__", "constructor", "prototype"]);
const WRAPPER_KEYS = [
  "register",
  "payload",
  "data",
  "roi",
  "input",
  "arguments",
  "registerOfInformation",
  "register_of_information",
] as const;
const CONTRACT_TABLE_ALIASES = new Set([
  "contract",
  "ictcontract",
  "ictcontractualarrangements",
  "contracts",
  "ictcontracts",
  "contractualarrangements",
  "contractualarrangement",
  "arrangements",
]);
const SERVICE_TABLE_ALIASES = new Set([
  "serviceline",
  "servicelines",
  "contractservices",
  "contractservicelines",
  "contractualservices",
  "contractualservicelines",
  "ictservices",
  "ictservicelines",
  "contractualarrangementsspecific",
  "services",
]);
function isArrangementTable(id: string) {
  return id === "b_02.01" || id === "b_02.02";
}
const PARAM_CONTAINER_KEYS = [
  "parameters",
  "params",
  "reportingParams",
  "reporting_params",
  "reportingParameters",
  "reporting_parameters",
] as const;

const PARAM_ALIASES: Record<string, readonly string[]> = {
  entityID: [
    "entityID",
    "entityId",
    "entity_id",
    "reportingEntityLEI",
    "reportingEntityLei",
    "reporting_entity_lei",
    "reportingEntityID",
    "reportingEntityId",
    "reporting_entity_id",
    "entityLei",
    "entity_lei",
    "lei",
  ],
  refPeriod: [
    "refPeriod",
    "ref_period",
    "referencePeriod",
    "reference_period",
    "referenceDate",
    "reference_date",
    "reportingDate",
    "reporting_date",
    "period",
  ],
  baseCurrency: [
    "baseCurrency",
    "base_currency",
    "reportingCurrency",
    "reporting_currency",
    "currency",
  ],
  decimalsMonetary: ["decimalsMonetary", "decimals_monetary"],
  decimalsInteger: ["decimalsInteger", "decimals_integer"],
};

const ID_SET = new Set(ids);
const DATE_FIELD_RE = /Date$|^lastAudit$|^lastUpdate$|^refPeriod$/;
const LEI_FIELD_RE = /Lei$/;
const ISO_MIDNIGHT_RE =
  /^(\d{4}-\d{2}-\d{2})T00:00:00(?:\.0+)?(?:Z|[+-]00:00)?$/i;

function isPlainObject(v: unknown): v is Record<string, unknown> {
  if (typeof v !== "object" || v === null || Array.isArray(v)) return false;
  const proto = Object.getPrototypeOf(v);
  return proto === Object.prototype || proto === null;
}

function getOwn(obj: Record<string, unknown>, key: string): unknown {
  if (FORBIDDEN_KEYS.has(key) || !Object.hasOwn(obj, key)) return undefined;
  return obj[key];
}

function exceedsKeyCap(obj: Record<string, unknown>): boolean {
  return Object.keys(obj).length > MAX_KEYS_PER_OBJECT;
}

export function canonicalTableId(
  key: string,
): { id: string; priority: number } | null {
  if (FORBIDDEN_KEYS.has(key)) return null;
  const trimmed = key.trim();
  const lower = trimmed.toLowerCase();
  if (!lower || FORBIDDEN_KEYS.has(lower)) return null;
  if (ID_SET.has(lower)) {
    return { id: lower, priority: key === lower ? 3 : 2 };
  }
  const m = lower.match(/^b[_-]?(\d{2})[._-]?(\d{2})$/);
  if (m) {
    const candidate = `b_${m[1]}.${m[2]}`;
    if (ID_SET.has(candidate)) {
      return { id: candidate, priority: 2 };
    }
  }
  const alias = lower.replace(/[_ -]/g, "");
  if (CONTRACT_TABLE_ALIASES.has(alias)) {
    return { id: "b_02.01", priority: 1 };
  }
  if (SERVICE_TABLE_ALIASES.has(alias)) return { id: "b_02.02", priority: 1 };
  return null;
}

// Only unwrap explicit containers. A mixed row/container must never lose fields.
function arrangementRows(value: unknown): unknown {
  let rows = value;
  for (let depth = 0; ; depth++) {
    if (typeof rows === "string") {
      if (depth >= MAX_UNWRAP_DEPTH) return INVALID_ROW;
      const decoded = unwrapJson(rows, 1);
      if (decoded === rows) return rows;
      rows = decoded;
      continue;
    }
    if (!isPlainObject(rows)) return rows ?? [];
    if (exceedsKeyCap(rows)) return INVALID_ROW;
    const keys = Object.keys(rows);
    const wrapper = keys.find((key) =>
      ["rows", "items", "records", "data"].includes(key),
    );
    if (!wrapper) return keys.length ? [rows] : [];
    if (depth >= MAX_UNWRAP_DEPTH || keys.length !== 1) return INVALID_ROW;
    rows = getOwn(rows, wrapper);
  }
}

function hasRowData(id: string, row: unknown): boolean {
  return (
    isPlainObject(row) &&
    schemas[id].columns.some(({ field }) => {
      const value = getOwn(row, field);
      return typeof value === "string" && value.trim() !== "";
    })
  );
}

function isEmptyTableValue(value: unknown): boolean {
  if (value === undefined || value === null) return true;
  const unwrapped = unwrapJson(value, 2);
  return Array.isArray(unwrapped) && unwrapped.length === 0;
}

export function unwrapJson(
  value: unknown,
  maxDepth = MAX_UNWRAP_DEPTH,
): unknown {
  let current = value;
  for (let depth = 0; depth < maxDepth; depth++) {
    if (typeof current !== "string") break;
    if (current.length > MAX_JSON_STRING_LENGTH) break;
    const trimmed = current.trim();
    if (!trimmed) break;
    const first = trimmed[0];
    if (first !== "{" && first !== "[" && first !== '"') break;
    try {
      const parsed = JSON.parse(trimmed);
      if (parsed === current) break;
      current = parsed;
    } catch {
      break;
    }
  }
  return current;
}

function hasRegisterTables(obj: Record<string, unknown>): boolean {
  if (
    getOwn(obj, "tables") !== undefined ||
    getOwn(obj, "templates") !== undefined
  )
    return true;
  for (const key of Object.keys(obj)) {
    const match = canonicalTableId(key);
    if (match && !isArrangementTable(match.id)) return true;
  }
  return false;
}

function toSnakeCase(camel: string): string {
  return camel.replace(/[A-Z]/g, (c) => "_" + c.toLowerCase());
}

const ROW_ALIASES: Record<string, Map<string, string>> = Object.fromEntries(
  ids.map((id) => [
    id,
    new Map(
      schemas[id].columns.flatMap(({ field }) => [
        [toSnakeCase(field), field] as const,
        [field.toLowerCase(), field] as const,
      ]),
    ),
  ]),
);

function normalizeIsoDate(raw: string): string {
  const trimmed = raw.trim();
  const match = trimmed.match(ISO_MIDNIGHT_RE);
  return match ? match[1] : trimmed;
}

function normalizeTableCurrency(raw: string): string {
  const trimmed = raw.trim();
  const m = trimmed.match(/^eba_cu:([a-z]{3})$/i);
  return m ? "eba_CU:" + m[1].toUpperCase() : trimmed;
}

const INVALID_ROW = Symbol("INVALID_ROW");

function normalizeRow(id: string, rawRow: unknown): unknown {
  const unwrapped = unwrapJson(rawRow, 2);
  if (!isPlainObject(unwrapped)) return unwrapped;
  if (exceedsKeyCap(unwrapped)) return INVALID_ROW;

  const aliases = ROW_ALIASES[id];
  const out: Record<string, unknown> = {};

  // Reject ambiguous input instead of choosing a value by JSON key order.
  for (const key of Object.keys(unwrapped)) {
    const lower = key.toLowerCase();
    if (FORBIDDEN_KEYS.has(key) || FORBIDDEN_KEYS.has(lower)) continue;
    const canonical = aliases.get(lower) ?? key;
    if (Object.hasOwn(out, canonical) && out[canonical] !== unwrapped[key])
      return INVALID_ROW;
    out[canonical] = unwrapped[key];
  }

  for (const { column, field } of schemas[id].columns) {
    if (
      Object.hasOwn(out, field) &&
      Object.hasOwn(out, column) &&
      out[field] !== out[column]
    )
      return INVALID_ROW;
    const rawVal = Object.hasOwn(out, field)
      ? out[field]
      : Object.hasOwn(out, column)
        ? out[column]
        : undefined;
    if (rawVal === undefined || rawVal === null) continue;
    if (typeof rawVal === "object") return INVALID_ROW;
    let str = String(rawVal);

    if (DATE_FIELD_RE.test(field)) {
      str = normalizeIsoDate(str);
    } else if (LEI_FIELD_RE.test(field)) {
      str = str.trim().toUpperCase();
    } else if (field === "currency") {
      str = normalizeTableCurrency(str);
    } else if (
      field === "country" ||
      field === "locationOfDataStorage" ||
      field === "locationOfDataProcessing" ||
      field === "serviceCountry" ||
      field === "governingCountry"
    ) {
      const m = str.trim().match(/^eba_ga:([a-z]{2})$/i);
      if (m) str = "eba_GA:" + m[1].toUpperCase();
    }

    out[field] = str;
  }

  return out;
}

function extractParams(
  sources: Record<string, unknown>[],
  isConsolidated: boolean,
): Record<string, string> | null {
  const result: Record<string, string> = {};
  for (const [canonical, aliases] of Object.entries(PARAM_ALIASES)) {
    for (const src of sources) {
      for (const alias of aliases) {
        const v = getOwn(src, alias);
        if (v == null) continue;
        if (typeof v === "object") return null;
        let value = String(v).trim();
        if (!value) continue;
        if (canonical === "entityID")
          value = normalizeEntityId(value, isConsolidated);
        if (canonical === "refPeriod") value = normalizeIsoDate(value);
        if (canonical === "baseCurrency") value = normalizeBaseCurrency(value);
        if (result[canonical] !== undefined && result[canonical] !== value)
          return null;
        result[canonical] = value;
      }
    }
  }
  return result;
}

function normalizeEntityId(raw: string, isConsolidated: boolean): string {
  const trimmed = raw.trim();
  if (!trimmed) return "";
  const full = trimmed.match(/^rs:([a-z0-9]{20})\.(ind|con)$/i);
  if (full) return `rs:${full[1].toUpperCase()}.${full[2].toUpperCase()}`;
  const noPrefix = trimmed.match(/^([a-z0-9]{20})\.(ind|con)$/i);
  if (noPrefix)
    return `rs:${noPrefix[1].toUpperCase()}.${noPrefix[2].toUpperCase()}`;
  const bareLei = trimmed.match(/^(?:rs:)?([a-z0-9]{20})$/i);
  if (bareLei)
    return `rs:${bareLei[1].toUpperCase()}.${isConsolidated ? "CON" : "IND"}`;
  return trimmed;
}

function normalizeBaseCurrency(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) return "";
  const iso = trimmed.match(/^iso4217:([a-z]{3})$/i);
  if (iso) return "iso4217:" + iso[1].toUpperCase();
  const eba = trimmed.match(/^eba_cu:([a-z]{3})$/i);
  if (eba) return "iso4217:" + eba[1].toUpperCase();
  const bare = trimmed.match(/^([a-z]{3})$/i);
  if (bare) return "iso4217:" + bare[1].toUpperCase();
  return trimmed;
}

function deriveUnambiguousCurrency(b0102Rows: unknown[]): string {
  const found = new Set<string>();
  for (const r of b0102Rows) {
    if (!isPlainObject(r)) continue;
    const raw = String(r.currency ?? r.c0100 ?? "").trim();
    if (!raw) continue;
    const m = raw.match(/^(?:eba_cu:|iso4217:)?([a-z]{3})$/i);
    if (m) found.add(m[1].toUpperCase());
  }
  return found.size === 1 ? "iso4217:" + [...found][0] : "";
}

function unwrapForKey(
  args: Record<string, unknown>,
  keys: readonly string[],
): unknown {
  let current: unknown = args;
  for (let depth = 0; depth < MAX_UNWRAP_DEPTH; depth++) {
    current = unwrapJson(current);
    if (!isPlainObject(current) || exceedsKeyCap(current)) return undefined;
    for (const k of keys) {
      const v = getOwn(current, k);
      if (v !== undefined) return v;
    }
    let next: unknown;
    for (const wk of WRAPPER_KEYS) {
      const v = getOwn(current, wk);
      if (v !== undefined && v !== null) {
        next = v;
        break;
      }
    }
    if (next === undefined) return undefined;
    current = next;
  }
  return undefined;
}

export function normalizeMcpArguments(
  rawArgs: unknown,
): Record<string, unknown> | null {
  const unwrapped = unwrapJson(rawArgs);
  if (!isPlainObject(unwrapped) || exceedsKeyCap(unwrapped)) return null;
  return unwrapped;
}

export function normalizeMcpTemplateArg(
  args: Record<string, unknown>,
): string | null {
  const raw = unwrapForKey(args, [
    "template",
    "templateId",
    "template_id",
    "id",
  ]);
  if (typeof raw !== "string") return null;
  const matched = canonicalTableId(raw);
  return matched && matched.priority >= 2 ? matched.id : null;
}

export function normalizeMcpLeiArg(
  args: Record<string, unknown>,
): string | null {
  const raw = unwrapForKey(args, ["lei", "entityLei", "entity_lei", "LEI"]);
  if (typeof raw !== "string") return null;
  return raw.trim() ? raw : null;
}

export function normalizeMcpRegisterArgs(args: Record<string, unknown>) {
  // Preserve table selection precedence, but check parameters in every wrapper.
  const envelopes: Record<string, unknown>[] = [];
  const parents = new Map<Record<string, unknown>, Record<string, unknown>>();
  function visit(
    envelope: unknown,
    depth: number,
  ): Record<string, unknown> | null {
    if (
      depth > MAX_UNWRAP_DEPTH ||
      !isPlainObject(envelope) ||
      exceedsKeyCap(envelope)
    )
      return null;
    envelopes.push(envelope);
    let selected: Record<string, unknown> | undefined;
    for (const key of WRAPPER_KEYS) {
      const raw = getOwn(envelope, key);
      if (raw == null) continue;
      const child = unwrapJson(raw);
      const nested = visit(child, depth + 1);
      if (!nested || !isPlainObject(child)) return null;
      parents.set(child, envelope);
      selected ??= nested;
    }
    return depth > 0 && hasRegisterTables(envelope)
      ? envelope
      : (selected ?? envelope);
  }
  const current = visit(args, 0);
  if (!current) return null;

  // Build normalized tables map (case-insensitive table IDs, DORA aliases, unwrapped JSON, single-object contracts)
  const rawTablesField =
    getOwn(current, "tables") ?? getOwn(current, "templates");
  const rawTablesCandidate = unwrapJson(rawTablesField);
  if (rawTablesField !== undefined && !isPlainObject(rawTablesCandidate)) {
    return null;
  }
  const tableSource = isPlainObject(rawTablesCandidate)
    ? rawTablesCandidate
    : current;

  const tablesByCanonical = new Map<
    string,
    { value: unknown; priority: number }
  >();
  const collectTables = (
    src: Record<string, unknown>,
    onlyFillEmpty: boolean,
    arrangementsOnly = false,
  ): boolean => {
    if (exceedsKeyCap(src)) return false;
    for (const key of Object.keys(src)) {
      const match = canonicalTableId(key);
      if (!match || (arrangementsOnly && !isArrangementTable(match.id)))
        continue;
      const rawVal = isArrangementTable(match.id)
        ? arrangementRows(src[key])
        : src[key];
      if (rawVal === INVALID_ROW) return false;
      const existing = tablesByCanonical.get(match.id);
      if (!existing) {
        tablesByCanonical.set(match.id, {
          value: rawVal,
          priority: match.priority,
        });
        continue;
      }
      const existingEmpty = isEmptyTableValue(existing.value);
      const nextEmpty = isEmptyTableValue(rawVal);
      // Never hide a supplied contract or service set behind another alias.
      if (isArrangementTable(match.id) && !existingEmpty && !nextEmpty)
        return false;
      if (onlyFillEmpty) {
        if (existingEmpty && !nextEmpty) {
          tablesByCanonical.set(match.id, {
            value: rawVal,
            priority: match.priority,
          });
        }
        continue;
      }
      if (
        (existingEmpty && !nextEmpty) ||
        (match.priority > existing.priority && (!nextEmpty || existingEmpty))
      ) {
        tablesByCanonical.set(match.id, {
          value: rawVal,
          priority: match.priority,
        });
      }
    }
    return true;
  };

  if (!collectTables(tableSource, false)) return null;
  if (tableSource !== current && !collectTables(current, true)) return null;
  if (args !== current && args !== tableSource && !collectTables(args, true)) {
    return null;
  }

  // Only inherit aliases on the selected path, never from sibling registers.
  for (
    let envelope = parents.get(current);
    envelope && envelope !== args;
    envelope = parents.get(envelope)
  ) {
    if (!collectTables(envelope, true, true)) return null;
  }

  const tables: Record<string, unknown> = {};
  const nestedLines: unknown[] = [];
  for (const id of ids) {
    const entry = tablesByCanonical.get(id);
    if (id === "b_02.02" && nestedLines.length) {
      if (entry && !isEmptyTableValue(entry.value)) return null;
      tables[id] = nestedLines;
      continue;
    }
    if (!entry) {
      tables[id] = [];
      continue;
    }
    const rawRows = isArrangementTable(id)
      ? entry.value
      : unwrapJson(entry.value);
    if (!Array.isArray(rawRows)) {
      // Preserve invalid non-array table so normalize() rejects it cleanly
      tables[id] = rawRows;
      continue;
    }
    if (rawRows.length > MAX_ROWS_PER_TABLE) return null;
    const normalizedRows: unknown[] = [];
    for (const r of rawRows) {
      const normalized = normalizeRow(id, r);
      if (normalized === INVALID_ROW) return null;
      if (isArrangementTable(id) && !isPlainObject(normalized)) return null;
      if (id === "b_02.01" && isPlainObject(normalized)) {
        let found = false;
        for (const key of Object.keys(normalized)) {
          if (canonicalTableId(key)?.id !== "b_02.02") continue;
          const lines = arrangementRows(normalized[key]);
          delete normalized[key];
          if (
            !Array.isArray(lines) ||
            nestedLines.length + lines.length > MAX_ROWS_PER_TABLE
          )
            return null;
          if (!lines.length) continue;
          if (found) return null;
          found = true;
          for (const line of lines) {
            const row = normalizeRow("b_02.02", line);
            if (
              !isPlainObject(row) ||
              (hasRowData("b_02.02", row) &&
                getOwn(row, "contractRef") !==
                  getOwn(normalized, "contractRef"))
            )
              return null;
            nestedLines.push(row);
          }
        }
      }
      normalizedRows.push(normalized);
    }
    tables[id] = normalizedRows;
  }

  const paramSources: Record<string, unknown>[] = [];
  for (const envelope of envelopes) {
    for (const key of PARAM_CONTAINER_KEYS) {
      const candidate = unwrapJson(getOwn(envelope, key));
      if (candidate == null) continue;
      if (!isPlainObject(candidate) || exceedsKeyCap(candidate)) return null;
      paramSources.push(candidate);
    }
  }

  const b0101 = Array.isArray(tables["b_01.01"]) ? tables["b_01.01"] : [];
  const b0102 = Array.isArray(tables["b_01.02"]) ? tables["b_01.02"] : [];
  const rootRow = isPlainObject(b0101[0]) ? b0101[0] : null;
  const isConsolidated = b0102.length > 1;
  const params = extractParams([...paramSources, ...envelopes], isConsolidated);
  if (!params) return null;

  const rootLei = rootRow
    ? String(rootRow.entityLei ?? rootRow.c0010 ?? "")
        .trim()
        .toUpperCase()
    : "";
  const rootRefPeriod = rootRow
    ? normalizeIsoDate(String(rootRow.refPeriod ?? rootRow.c0060 ?? ""))
    : "";

  let entityID = params.entityID ?? "";
  if (!entityID && /^[A-Z0-9]{18}\d\d$/.test(rootLei)) {
    entityID = `rs:${rootLei}.${isConsolidated ? "CON" : "IND"}`;
  }

  const refPeriod = params.refPeriod ?? rootRefPeriod;

  // Vice versa: if b_01.01[0] exists and omitted entityLei or refPeriod, derive from parameters
  if (rootRow && b0101.length === 1) {
    if (!rootLei) {
      const m = entityID.match(/^rs:([A-Z0-9]{18}\d\d)\.(IND|CON)$/);
      if (m) rootRow.entityLei = m[1];
    }
    if (!rootRefPeriod && refPeriod) {
      rootRow.refPeriod = refPeriod;
    }
  }

  const baseCurrency = params.baseCurrency ?? deriveUnambiguousCurrency(b0102);

  const hasAnyTableData = b0101.length > 0 || b0102.length > 0;
  const decimalsMonetary =
    params.decimalsMonetary ?? (hasAnyTableData ? "0" : "");
  const decimalsInteger = params.decimalsInteger ?? "0";

  const missingRules = [];
  if (
    !rootRow?.entityLei ||
    !entityID ||
    !refPeriod ||
    (!baseCurrency && !b0102.some((row) => isPlainObject(row) && row.currency))
  )
    missingRules.push({ id: "DORA-03" });
  // Count only supplied EBA fields. Partial rows still face the full verifier.
  for (const [id, rule] of [
    ["b_02.01", "DORA-15"],
    ["b_02.02", "DORA-16"],
  ]) {
    const rows = tables[id];
    if (!Array.isArray(rows) || !rows.some((row) => hasRowData(id, row)))
      missingRules.push({ id: rule });
  }

  return {
    missingRules,
    register: {
      parameters: {
        entityID,
        refPeriod,
        baseCurrency,
        decimalsMonetary,
        decimalsInteger,
      },
      tables,
    },
  };
}
