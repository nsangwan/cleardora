import { ids, schemas } from "./templates";

const MAX_UNWRAP_DEPTH = 4;
const MAX_JSON_STRING_LENGTH = 4 * 1024 * 1024;
const FORBIDDEN_KEYS = new Set(["__proto__", "constructor", "prototype"]);
const WRAPPER_KEYS = ["register", "payload", "data", "roi", "input"] as const;
const PARAM_CONTAINER_KEYS = [
  "parameters",
  "params",
  "reportingParameters",
  "reporting_parameters",
] as const;

const PARAM_ALIASES: Record<string, readonly string[]> = {
  entityID: [
    "entityID",
    "entityId",
    "entity_id",
    "reportingEntityId",
    "reporting_entity_id",
    "entityLei",
    "entity_lei",
    "lei",
  ],
  refPeriod: [
    "refPeriod",
    "ref_period",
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

const ALL_PARAM_KEYS = new Set(Object.values(PARAM_ALIASES).flat());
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

export function unwrapJson(value: unknown, maxDepth = MAX_UNWRAP_DEPTH): unknown {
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

function hasRegisterShape(obj: Record<string, unknown>): boolean {
  if (
    getOwn(obj, "tables") !== undefined ||
    getOwn(obj, "templates") !== undefined
  )
    return true;
  for (const key of PARAM_CONTAINER_KEYS) {
    if (getOwn(obj, key) !== undefined) return true;
  }
  for (const key of Object.keys(obj)) {
    if (ID_SET.has(key.trim().toLowerCase())) return true;
  }
  return false;
}

function toSnakeCase(camel: string): string {
  return camel.replace(/[A-Z]/g, (c) => "_" + c.toLowerCase());
}

const SCHEMA_SNAKE_MAPS: Record<string, Map<string, string>> =
  Object.fromEntries(
    ids.map((id) => [
      id,
      new Map(
        schemas[id].columns.map(({ field }) => [toSnakeCase(field), field]),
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

function normalizeRow(id: string, rawRow: unknown): unknown {
  const unwrapped = unwrapJson(rawRow, 2);
  if (!isPlainObject(unwrapped)) return unwrapped;

  const snakeMap = SCHEMA_SNAKE_MAPS[id];
  const out: Record<string, unknown> = {};

  // First map snake_case aliases so explicit canonical/column keys take precedence
  for (const key of Object.keys(unwrapped)) {
    const lower = key.toLowerCase();
    if (FORBIDDEN_KEYS.has(key) || FORBIDDEN_KEYS.has(lower)) continue;
    const val = unwrapped[key];
    const canonical = snakeMap.get(lower);
    if (canonical && !Object.hasOwn(out, canonical)) {
      out[canonical] = val;
    }
  }
  for (const key of Object.keys(unwrapped)) {
    if (FORBIDDEN_KEYS.has(key)) continue;
    out[key] = unwrapped[key];
  }

  for (const { column, field } of schemas[id].columns) {
    const rawVal = Object.hasOwn(out, field)
      ? out[field]
      : Object.hasOwn(out, column)
        ? out[column]
        : undefined;
    if (rawVal === undefined || rawVal === null) continue;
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

function extractRawParams(
  sources: Record<string, unknown>[],
): Record<string, string> {
  const result: Record<string, string> = {};
  for (const [canonical, aliases] of Object.entries(PARAM_ALIASES)) {
    for (const src of sources) {
      let found: unknown;
      for (const alias of aliases) {
        const v = getOwn(src, alias);
        if (v !== undefined && v !== null && String(v).trim() !== "") {
          found = v;
          break;
        }
      }
      if (found !== undefined) {
        result[canonical] = String(found).trim();
        break;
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

export function normalizeMcpArguments(rawArgs: unknown): Record<string, unknown> | null {
  const unwrapped = unwrapJson(rawArgs);
  return isPlainObject(unwrapped) ? unwrapped : null;
}

export function normalizeMcpTemplateArg(args: Record<string, unknown>): string | null {
  const raw =
    getOwn(args, "template") ??
    getOwn(args, "templateId") ??
    getOwn(args, "template_id") ??
    getOwn(args, "id");
  if (typeof raw !== "string") return null;
  const normalized = raw.trim().toLowerCase();
  return ID_SET.has(normalized) ? normalized : null;
}

export function normalizeMcpLeiArg(args: Record<string, unknown>): string | null {
  const raw =
    getOwn(args, "lei") ??
    getOwn(args, "entityLei") ??
    getOwn(args, "entity_lei") ??
    getOwn(args, "LEI");
  if (typeof raw !== "string") return null;
  return raw.trim();
}

export function normalizeMcpRegisterArgs(
  args: Record<string, unknown>,
): Record<string, unknown> | null {
  // Collect parameter sources from outer args before unwrapping
  const outerParamContainers: Record<string, unknown>[] = [];
  for (const key of PARAM_CONTAINER_KEYS) {
    const candidate = unwrapJson(getOwn(args, key));
    if (isPlainObject(candidate)) outerParamContainers.push(candidate);
  }
  const outerDirectParams: Record<string, unknown> = {};
  for (const key of Object.keys(args)) {
    if (ALL_PARAM_KEYS.has(key) && !FORBIDDEN_KEYS.has(key)) {
      outerDirectParams[key] = args[key];
    }
  }

  // Locate the register object, unwrapping nested wrapper envelopes safely
  let current: unknown = args;
  let foundWrapper = false;
  for (let depth = 0; depth < MAX_UNWRAP_DEPTH; depth++) {
    current = unwrapJson(current);
    if (!isPlainObject(current)) return null;

    if (depth > 0 && hasRegisterShape(current)) break;

    let next: unknown;
    for (const wk of WRAPPER_KEYS) {
      const v = getOwn(current, wk);
      if (v !== undefined && v !== null) {
        next = v;
        foundWrapper = true;
        break;
      }
    }
    if (next !== undefined) {
      current = next;
      continue;
    }

    if (hasRegisterShape(current)) break;
    return null;
  }

  current = unwrapJson(current);
  if (!isPlainObject(current)) return null;
  const stillWrapped = WRAPPER_KEYS.some(
    (wk) => getOwn(current as Record<string, unknown>, wk) !== undefined,
  );
  if (stillWrapped && !hasRegisterShape(current)) return null;
  if (!foundWrapper && !hasRegisterShape(current)) return null;

  // Build normalized tables map (case-insensitive table IDs, unwrapped arrays)
  const rawTablesField =
    getOwn(current, "tables") ?? getOwn(current, "templates");
  const rawTablesCandidate = unwrapJson(rawTablesField);
  if (rawTablesField !== undefined && !isPlainObject(rawTablesCandidate)) {
    return null;
  }
  const tableSource = isPlainObject(rawTablesCandidate)
    ? rawTablesCandidate
    : current;

  const tablesByLower = new Map<string, unknown>();
  for (const key of Object.keys(tableSource)) {
    if (FORBIDDEN_KEYS.has(key)) continue;
    const lower = key.trim().toLowerCase();
    if (!ID_SET.has(lower)) continue;
    // Prefer exact canonical lowercase key if both exist
    if (!tablesByLower.has(lower) || key === lower) {
      tablesByLower.set(lower, tableSource[key]);
    }
  }

  const tables: Record<string, unknown> = {};
  for (const id of ids) {
    if (!tablesByLower.has(id)) {
      tables[id] = [];
      continue;
    }
    const rawRows = unwrapJson(tablesByLower.get(id), 2);
    if (!Array.isArray(rawRows)) {
      // Preserve invalid non-array table so normalize() rejects it cleanly
      tables[id] = rawRows;
      continue;
    }
    tables[id] = rawRows.map((r) => normalizeRow(id, r));
  }

  // Extract parameters in priority order:
  // 1. register.parameters / params / reportingParameters
  // 2. outer args.parameters / params / reportingParameters
  // 3. direct parameter fields on register
  // 4. direct parameter fields on outer args
  const paramSources: Record<string, unknown>[] = [];
  for (const key of PARAM_CONTAINER_KEYS) {
    const candidate = unwrapJson(getOwn(current, key));
    if (isPlainObject(candidate)) paramSources.push(candidate);
  }
  paramSources.push(...outerParamContainers);
  paramSources.push(current);
  if (Object.keys(outerDirectParams).length > 0) {
    paramSources.push(outerDirectParams);
  }

  const rawParams = extractRawParams(paramSources);

  const b0101 = Array.isArray(tables["b_01.01"]) ? tables["b_01.01"] : [];
  const b0102 = Array.isArray(tables["b_01.02"]) ? tables["b_01.02"] : [];
  const rootRow = isPlainObject(b0101[0]) ? b0101[0] : null;
  const isConsolidated = b0102.length > 1;

  const rootLei = rootRow
    ? String(rootRow.entityLei ?? rootRow.c0010 ?? "").trim().toUpperCase()
    : "";
  const rootRefPeriod = rootRow
    ? normalizeIsoDate(String(rootRow.refPeriod ?? rootRow.c0060 ?? ""))
    : "";

  let entityID = rawParams.entityID
    ? normalizeEntityId(rawParams.entityID, isConsolidated)
    : "";
  if (!entityID && /^[A-Z0-9]{18}\d\d$/.test(rootLei)) {
    entityID = `rs:${rootLei}.${isConsolidated ? "CON" : "IND"}`;
  }

  let refPeriod = rawParams.refPeriod
    ? normalizeIsoDate(rawParams.refPeriod)
    : "";
  if (!refPeriod && rootRefPeriod) {
    refPeriod = rootRefPeriod;
  }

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

  let baseCurrency = rawParams.baseCurrency
    ? normalizeBaseCurrency(rawParams.baseCurrency)
    : "";
  if (!baseCurrency) {
    baseCurrency = deriveUnambiguousCurrency(b0102);
  }

  const hasAnyTableData = b0101.length > 0 || b0102.length > 0;
  const decimalsMonetary =
    rawParams.decimalsMonetary !== undefined
      ? rawParams.decimalsMonetary
      : hasAnyTableData
        ? "0"
        : "";
  const decimalsInteger =
    rawParams.decimalsInteger !== undefined ? rawParams.decimalsInteger : "0";

  return {
    parameters: {
      entityID,
      refPeriod,
      baseCurrency,
      decimalsMonetary,
      decimalsInteger,
    },
    tables,
  };
}
