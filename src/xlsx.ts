import { zipSync, strToU8 } from "fflate";

export const XLSX_LIMITS = {
  maxFileBytes: 8 * 1024 * 1024,
  maxEntries: 256,
  maxTotalInflatedBytes: 32 * 1024 * 1024,
  maxPartInflatedBytes: 12 * 1024 * 1024,
  maxCompressionRatio: 100,
  maxWorksheets: 32,
  maxCells: 150_000,
  maxRows: 25_000,
  maxColumns: 256,
  maxXmlNodes: 300_000,
  maxCellChars: 32_767,
  maxXmlDepth: 64,
} as const;

export interface ParsedCell {
  value: string;
  rawType: "string" | "number" | "boolean" | "date" | "error" | "empty";
  cachedFormula?: boolean;
  missingFormulaCache?: boolean;
  errorCode?: string;
}

export interface ParsedSheet {
  name: string;
  hidden: boolean;
  rows: string[][];
  cells: ParsedCell[][];
  formulaCacheCount: number;
  missingFormulaCacheCount: number;
  errorCellCount: number;
}

export interface ParsedWorkbook {
  date1904: boolean;
  sheets: ParsedSheet[];
  warnings: string[];
}

export class XlsxSecurityError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "XlsxSecurityError";
  }
}

interface ZipEntryMeta {
  name: string;
  method: number;
  compressedSize: number;
  uncompressedSize: number;
  localHeaderOffset: number;
  flags: number;
}

function canonicalZipPath(raw: string): string {
  if (!raw || raw.includes("\\") || raw.includes("\0")) {
    throw new XlsxSecurityError("Invalid ZIP entry path.");
  }
  const parts = raw.replace(/^\/+/, "").split("/");
  const clean: string[] = [];
  for (const p of parts) {
    if (!p || p === ".") continue;
    if (p === ".." || p === "__proto__" || p === "constructor" || p === "prototype") {
      throw new XlsxSecurityError("Unsafe ZIP entry path traversal.");
    }
    clean.push(p);
  }
  return clean.join("/");
}

function readU16(b: Uint8Array, off: number): number {
  return b[off] | (b[off + 1] << 8);
}

function readU32(b: Uint8Array, off: number): number {
  return (
    (b[off] |
      (b[off + 1] << 8) |
      (b[off + 2] << 16) |
      (b[off + 3] << 24)) >>>
    0
  );
}

/**
 * Parses ZIP Central Directory without inflating any entry.
 */
function parseZipDirectory(bytes: Uint8Array): ZipEntryMeta[] {
  if (bytes.byteLength > XLSX_LIMITS.maxFileBytes) {
    throw new XlsxSecurityError("Workbook exceeds 8 MiB file limit.");
  }
  if (bytes.byteLength < 22) {
    throw new XlsxSecurityError("Truncated or invalid ZIP/XLSX archive.");
  }
  // Locate End of Central Directory (0x06054b50)
  const minPos = Math.max(0, bytes.byteLength - 65557);
  let eocd = -1;
  for (let i = bytes.byteLength - 22; i >= minPos; i--) {
    if (readU32(bytes, i) === 0x06054b50) {
      eocd = i;
      break;
    }
  }
  if (eocd < 0) throw new XlsxSecurityError("Invalid XLSX archive: missing ZIP directory.");

  const entryCount = readU16(bytes, eocd + 10);
  const cdSize = readU32(bytes, eocd + 12);
  const cdOffset = readU32(bytes, eocd + 16);

  if (entryCount > XLSX_LIMITS.maxEntries) {
    throw new XlsxSecurityError(`Workbook exceeds maximum ${XLSX_LIMITS.maxEntries} archive entries.`);
  }
  if (cdOffset + cdSize > bytes.byteLength) {
    throw new XlsxSecurityError("Corrupted ZIP Central Directory.");
  }

  const entries: ZipEntryMeta[] = [];
  const seen = new Set<string>();
  const decoder = new TextDecoder("utf-8", { fatal: false, ignoreBOM: true });
  let pos = cdOffset;

  for (let i = 0; i < entryCount; i++) {
    if (pos + 46 > bytes.byteLength || readU32(bytes, pos) !== 0x02014b50) {
      throw new XlsxSecurityError("Corrupted ZIP Central Directory entry.");
    }
    const flags = readU16(bytes, pos + 8);
    const method = readU16(bytes, pos + 10);
    const compressedSize = readU32(bytes, pos + 20);
    const uncompressedSize = readU32(bytes, pos + 24);
    const nameLen = readU16(bytes, pos + 28);
    const extraLen = readU16(bytes, pos + 30);
    const commentLen = readU16(bytes, pos + 32);
    const localHeaderOffset = readU32(bytes, pos + 42);
    const nameEnd = pos + 46 + nameLen;
    if (nameEnd > bytes.byteLength) {
      throw new XlsxSecurityError("Truncated ZIP entry filename.");
    }
    const rawName = decoder.decode(bytes.subarray(pos + 46, nameEnd));
    pos = nameEnd + extraLen + commentLen;

    if (rawName.endsWith("/")) continue;
    const name = canonicalZipPath(rawName);
    if (seen.has(name)) {
      throw new XlsxSecurityError(`Duplicate ZIP entry: ${name}`);
    }
    seen.add(name);

    if (flags & 0x1) {
      throw new XlsxSecurityError("Encrypted workbooks are not supported.");
    }
    if (method !== 0 && method !== 8) {
      throw new XlsxSecurityError(`Unsupported ZIP compression method (${method}).`);
    }
    if (/\.bin$/i.test(name) && /vbaProject/i.test(name)) {
      throw new XlsxSecurityError("Macro-enabled workbooks (.xlsm) are not supported.");
    }
    if (uncompressedSize > XLSX_LIMITS.maxPartInflatedBytes) {
      throw new XlsxSecurityError(`Workbook part ${name} exceeds 12 MiB limit.`);
    }
    if (
      method === 8 &&
      compressedSize > 0 &&
      uncompressedSize / compressedSize > XLSX_LIMITS.maxCompressionRatio &&
      uncompressedSize > 256 * 1024
    ) {
      throw new XlsxSecurityError("Workbook rejected: suspicious compression ratio.");
    }

    entries.push({
      name,
      method,
      compressedSize,
      uncompressedSize,
      localHeaderOffset,
      flags,
    });
  }
  return entries;
}

/**
 * Inflates a single raw-deflate payload using Web Streams DecompressionStream
 * with strict per-chunk byte-budget enforcement BEFORE accumulating past limit.
 */
async function boundedInflateRaw(
  compressed: Uint8Array,
  maxBytes: number,
): Promise<Uint8Array> {
  const ds = new DecompressionStream("deflate-raw");
  const writer = ds.writable.getWriter();
  const reader = ds.readable.getReader();

  const writePromise = (async () => {
    try {
      const sliceSize = 16 * 1024;
      for (let off = 0; off < compressed.byteLength; off += sliceSize) {
        await writer.write(compressed.subarray(off, Math.min(off + sliceSize, compressed.byteLength)));
      }
      await writer.close();
    } catch {
      // Reader may abort early when budget is exceeded
    }
  })();

  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      if (total + value.byteLength > maxBytes) {
        await reader.cancel("Inflated byte budget exceeded").catch(() => {});
        throw new XlsxSecurityError("Workbook exceeds decompressed byte limit.");
      }
      chunks.push(value);
      total += value.byteLength;
    }
  } finally {
    reader.releaseLock();
    await writePromise.catch(() => {});
  }

  const out = new Uint8Array(total);
  let pos = 0;
  for (const c of chunks) {
    out.set(c, pos);
    pos += c.byteLength;
  }
  return out;
}

async function extractZipParts(bytes: Uint8Array): Promise<Map<string, Uint8Array>> {
  const entries = parseZipDirectory(bytes);
  const parts = new Map<string, Uint8Array>();
  let cumulativeInflated = 0;

  for (const entry of entries) {
    // Only inflate XML/rels parts we actually need for OOXML reading
    if (!/\.(xml|rels)$/i.test(entry.name)) continue;

    const lho = entry.localHeaderOffset;
    if (lho + 30 > bytes.byteLength || readU32(bytes, lho) !== 0x04034b50) {
      throw new XlsxSecurityError("Corrupted ZIP local header.");
    }
    const nameLen = readU16(bytes, lho + 26);
    const extraLen = readU16(bytes, lho + 28);
    const dataStart = lho + 30 + nameLen + extraLen;
    const dataEnd = dataStart + entry.compressedSize;
    if (dataEnd > bytes.byteLength) {
      throw new XlsxSecurityError("Truncated ZIP entry payload.");
    }

    const remaining = XLSX_LIMITS.maxTotalInflatedBytes - cumulativeInflated;
    const budget = Math.min(XLSX_LIMITS.maxPartInflatedBytes, remaining);
    if (budget <= 0) {
      throw new XlsxSecurityError("Workbook exceeds 32 MiB cumulative decompressed limit.");
    }

    const payload = bytes.subarray(dataStart, dataEnd);
    let inflated: Uint8Array;
    if (entry.method === 0) {
      if (payload.byteLength > budget) {
        throw new XlsxSecurityError("Workbook exceeds decompressed byte limit.");
      }
      inflated = payload;
    } else {
      inflated = await boundedInflateRaw(payload, budget);
    }
    cumulativeInflated += inflated.byteLength;
    parts.set(entry.name, inflated);
  }
  return parts;
}

// ---------------------------------------------------------------------------
// Minimal, Non-Regex, DTD-Safe Streaming XML Tokenizer
// ---------------------------------------------------------------------------

interface XmlNode {
  tag: string; // local name without namespace prefix
  attrs: Record<string, string>;
  children: XmlNode[];
  text: string;
}

function decodeXmlEntities(s: string): string {
  if (!s.includes("&")) return s;
  return s.replace(/&(#x[0-9a-fA-F]+|#[0-9]+|amp|lt|gt|quot|apos);/g, (_, ref: string) => {
    if (ref === "amp") return "&";
    if (ref === "lt") return "<";
    if (ref === "gt") return ">";
    if (ref === "quot") return '"';
    if (ref === "apos") return "'";
    if (ref.startsWith("#x") || ref.startsWith("#X")) {
      const cp = parseInt(ref.slice(2), 16);
      return Number.isFinite(cp) ? String.fromCodePoint(cp) : "";
    }
    if (ref.startsWith("#")) {
      const cp = parseInt(ref.slice(1), 10);
      return Number.isFinite(cp) ? String.fromCodePoint(cp) : "";
    }
    return "";
  });
}

function localName(rawTag: string): string {
  const idx = rawTag.indexOf(":");
  return idx >= 0 ? rawTag.slice(idx + 1) : rawTag;
}

function parseXml(xml: string): XmlNode {
  if (xml.includes("<!DOCTYPE") || xml.includes("<!ENTITY")) {
    throw new XlsxSecurityError("XML DTD/ENTITY declarations are forbidden.");
  }
  const root: XmlNode = { tag: "#root", attrs: {}, children: [], text: "" };
  const stack: XmlNode[] = [root];
  const len = xml.length;
  let i = 0;
  let nodeCount = 0;

  while (i < len) {
    const lt = xml.indexOf("<", i);
    if (lt < 0) {
      if (stack.length > 1) stack[stack.length - 1].text += decodeXmlEntities(xml.slice(i));
      break;
    }
    if (lt > i && stack.length > 1) {
      stack[stack.length - 1].text += decodeXmlEntities(xml.slice(i, lt));
    }
    if (xml.startsWith("<!--", lt)) {
      const end = xml.indexOf("-->", lt + 4);
      if (end < 0) throw new XlsxSecurityError("Unterminated XML comment.");
      i = end + 3;
      continue;
    }
    if (xml.startsWith("<![CDATA[", lt)) {
      const end = xml.indexOf("]]>", lt + 9);
      if (end < 0) throw new XlsxSecurityError("Unterminated XML CDATA.");
      if (stack.length > 1) stack[stack.length - 1].text += xml.slice(lt + 9, end);
      i = end + 3;
      continue;
    }
    if (xml.startsWith("<?", lt)) {
      const end = xml.indexOf("?>", lt + 2);
      if (end < 0) throw new XlsxSecurityError("Unterminated XML declaration.");
      i = end + 2;
      continue;
    }
    if (xml.startsWith("</", lt)) {
      const gt = xml.indexOf(">", lt + 2);
      if (gt < 0) throw new XlsxSecurityError("Unterminated XML closing tag.");
      const closeName = localName(xml.slice(lt + 2, gt).trim());
      if (stack.length <= 1 || stack[stack.length - 1].tag !== closeName) {
        throw new XlsxSecurityError(`Mismatched XML closing tag </${closeName}>.`);
      }
      stack.pop();
      i = gt + 1;
      continue;
    }

    // Opening tag: scan attributes safely with guaranteed forward progress
    let j = lt + 1;
    while (j < len && !/[\s/>]/.test(xml[j])) j++;
    const rawTag = xml.slice(lt + 1, j);
    if (!rawTag) throw new XlsxSecurityError("Empty XML tag name.");
    const attrs: Record<string, string> = {};
    let selfClosing = false;

    while (j < len) {
      while (j < len && /\s/.test(xml[j])) j++;
      if (j >= len) throw new XlsxSecurityError("Unterminated XML tag.");
      if (xml[j] === ">") {
        j++;
        break;
      }
      if (xml[j] === "/" && xml[j + 1] === ">") {
        selfClosing = true;
        j += 2;
        break;
      }
      const attrStart = j;
      while (j < len && !/[\s=/>]/.test(xml[j])) j++;
      if (j === attrStart) {
        throw new XlsxSecurityError("Malformed XML attribute.");
      }
      const attrName = localName(xml.slice(attrStart, j));
      while (j < len && /\s/.test(xml[j])) j++;
      if (xml[j] !== "=") {
        throw new XlsxSecurityError(`Malformed XML attribute "${attrName}" (missing '=').`);
      }
      j++;
      while (j < len && /\s/.test(xml[j])) j++;
      const quote = xml[j];
      if (quote !== '"' && quote !== "'") {
        throw new XlsxSecurityError(`Malformed XML attribute "${attrName}" (unquoted value).`);
      }
      j++;
      const valStart = j;
      const valEnd = xml.indexOf(quote, j);
      if (valEnd < 0) throw new XlsxSecurityError("Unterminated XML attribute value.");
      attrs[attrName] = decodeXmlEntities(xml.slice(valStart, valEnd));
      j = valEnd + 1;
    }

    if (++nodeCount > XLSX_LIMITS.maxXmlNodes) {
      throw new XlsxSecurityError(`Workbook XML exceeds maximum ${XLSX_LIMITS.maxXmlNodes} nodes.`);
    }
    const node: XmlNode = { tag: localName(rawTag), attrs, children: [], text: "" };
    stack[stack.length - 1].children.push(node);
    if (!selfClosing) {
      if (stack.length >= XLSX_LIMITS.maxXmlDepth) {
        throw new XlsxSecurityError("XML nesting depth limit exceeded.");
      }
      stack.push(node);
    }
    i = j;
  }
  if (stack.length !== 1) {
    throw new XlsxSecurityError("Unclosed XML element.");
  }
  return root;
}

function findChild(node: XmlNode, tag: string): XmlNode | undefined {
  return node.children.find((c) => c.tag === tag);
}

function findChildren(node: XmlNode, tag: string): XmlNode[] {
  return node.children.filter((c) => c.tag === tag);
}

function extractRichText(node: XmlNode): string {
  // Concatenate <t> directly or <r><t>, explicitly skipping <rPh> phonetic runs
  let out = "";
  for (const child of node.children) {
    if (child.tag === "t") {
      out += child.text;
    } else if (child.tag === "r") {
      const t = findChild(child, "t");
      if (t) out += t.text;
    }
  }
  return out;
}

function colLettersToIndex(letters: string): number {
  let idx = 0;
  for (let i = 0; i < letters.length; i++) {
    idx = idx * 26 + (letters.charCodeAt(i) - 64);
  }
  return idx - 1;
}

function parseCellRef(ref: string): { row: number; col: number } | null {
  const m = /^([A-Z]{1,3})(\d+)$/.exec(ref.toUpperCase());
  if (!m) return null;
  return { row: Number(m[2]) - 1, col: colLettersToIndex(m[1]) };
}

const BUILTIN_DATE_FMT_IDS = new Set([14, 15, 16, 17, 22, 27, 30, 36, 45, 46, 47, 50, 57]);

function isDateNumFmtCode(code: string): boolean {
  const cleaned = code.replace(/"[^"]*"/g, "").replace(/\[[^\]]*\]/g, "");
  return /[ymd]/i.test(cleaned) && !/[#0?%]/.test(cleaned.replace(/\.0+/g, ""));
}

function excelSerialToIsoDate(serial: number, date1904: boolean): string | null {
  if (!Number.isFinite(serial) || serial < 0 || serial > 2958465) return null;
  const days = Math.floor(serial);
  if (!date1904 && days === 60) {
    // Excel's fictional 1900-02-29 bug
    return null;
  }
  const epochMs = date1904
    ? Date.UTC(1904, 0, 1)
    : Date.UTC(1899, 11, 31) - (days > 60 ? 86400000 : 0);
  const d = new Date(epochMs + days * 86400000);
  if (Number.isNaN(d.getTime())) return null;
  return d.toISOString().slice(0, 10);
}

/**
 * Reads an OOXML .xlsx workbook into normalized sheet arrays with strict security bounds.
 */
export async function parseXlsx(bytes: Uint8Array): Promise<ParsedWorkbook> {
  const parts = await extractZipParts(bytes);
  const decoder = new TextDecoder("utf-8", { fatal: false, ignoreBOM: true });
  const warnings: string[] = [];

  const workbookBytes = parts.get("xl/workbook.xml");
  if (!workbookBytes) {
    throw new XlsxSecurityError("Invalid .xlsx file: missing xl/workbook.xml.");
  }

  const wbRoot = parseXml(decoder.decode(workbookBytes));
  const workbookEl = findChild(wbRoot, "workbook");
  if (!workbookEl) throw new XlsxSecurityError("Malformed xl/workbook.xml.");

  const wbPr = findChild(workbookEl, "workbookPr");
  const date1904 = wbPr?.attrs.date1904 === "1" || wbPr?.attrs.date1904 === "true";

  // Resolve relationships from xl/_rels/workbook.xml.rels
  const relsMap = new Map<string, string>();
  const relsBytes = parts.get("xl/_rels/workbook.xml.rels");
  if (relsBytes) {
    const relsRoot = parseXml(decoder.decode(relsBytes));
    const relsEl = findChild(relsRoot, "Relationships");
    if (relsEl) {
      for (const rel of findChildren(relsEl, "Relationship")) {
        if (rel.attrs.TargetMode === "External") continue;
        const id = rel.attrs.Id;
        const target = rel.attrs.Target;
        if (id && target) {
          const normalized = target.startsWith("/")
            ? canonicalZipPath(target)
            : canonicalZipPath("xl/" + target);
          relsMap.set(id, normalized);
        }
      }
    }
  }

  // Parse shared strings
  const sharedStrings: string[] = [];
  const sstBytes = parts.get("xl/sharedStrings.xml");
  if (sstBytes) {
    const sstRoot = parseXml(decoder.decode(sstBytes));
    const sstEl = findChild(sstRoot, "sst");
    if (sstEl) {
      for (const si of findChildren(sstEl, "si")) {
        sharedStrings.push(extractRichText(si).slice(0, XLSX_LIMITS.maxCellChars));
      }
    }
  }

  // Parse date style indices from xl/styles.xml
  const dateStyleIndices = new Set<number>();
  const stylesBytes = parts.get("xl/styles.xml");
  if (stylesBytes) {
    const styleRoot = parseXml(decoder.decode(stylesBytes));
    const ssEl = findChild(styleRoot, "styleSheet");
    if (ssEl) {
      const customFmts = new Map<number, string>();
      const numFmts = findChild(ssEl, "numFmts");
      if (numFmts) {
        for (const nf of findChildren(numFmts, "numFmt")) {
          const id = Number(nf.attrs.numFmtId);
          if (Number.isFinite(id) && nf.attrs.formatCode) {
            customFmts.set(id, nf.attrs.formatCode);
          }
        }
      }
      const cellXfs = findChild(ssEl, "cellXfs");
      if (cellXfs) {
        findChildren(cellXfs, "xf").forEach((xf, idx) => {
          const fmtId = Number(xf.attrs.numFmtId);
          if (
            BUILTIN_DATE_FMT_IDS.has(fmtId) ||
            (customFmts.has(fmtId) && isDateNumFmtCode(customFmts.get(fmtId)!))
          ) {
            dateStyleIndices.add(idx);
          }
        });
      }
    }
  }

  const sheetsEl = findChild(workbookEl, "sheets");
  const sheetNodes = sheetsEl ? findChildren(sheetsEl, "sheet") : [];
  if (sheetNodes.length > XLSX_LIMITS.maxWorksheets) {
    throw new XlsxSecurityError(`Workbook exceeds maximum ${XLSX_LIMITS.maxWorksheets} worksheets.`);
  }

  const sheets: ParsedSheet[] = [];
  let totalCells = 0;

  for (let sIdx = 0; sIdx < sheetNodes.length; sIdx++) {
    const sn = sheetNodes[sIdx];
    const name = sn.attrs.name || `Sheet${sIdx + 1}`;
    const hidden = sn.attrs.state === "hidden" || sn.attrs.state === "veryHidden";
    const rId = sn.attrs.id;
    const targetPath = (rId && relsMap.get(rId)) || `xl/worksheets/sheet${sIdx + 1}.xml`;
    const sheetBytes = parts.get(targetPath);
    if (!sheetBytes) {
      warnings.push(`Worksheet "${name}" target (${targetPath}) could not be loaded.`);
      continue;
    }

    const sheetRoot = parseXml(decoder.decode(sheetBytes));
    const wsEl = findChild(sheetRoot, "worksheet");
    const sheetData = wsEl ? findChild(wsEl, "sheetData") : undefined;
    const rowNodes = sheetData ? findChildren(sheetData, "row") : [];
    if (rowNodes.length > XLSX_LIMITS.maxRows) {
      throw new XlsxSecurityError(`Worksheet "${name}" exceeds maximum ${XLSX_LIMITS.maxRows} rows.`);
    }

    const rows: string[][] = [];
    const cells: ParsedCell[][] = [];
    let formulaCacheCount = 0;
    let missingFormulaCacheCount = 0;
    let errorCellCount = 0;

    for (const rowNode of rowNodes) {
      const cellNodes = findChildren(rowNode, "c");
      if (cellNodes.length === 0) continue;

      const rowVals: string[] = [];
      const rowCells: ParsedCell[] = [];
      let nextCol = 0;

      for (const c of cellNodes) {
        const parsedRef = c.attrs.r ? parseCellRef(c.attrs.r) : null;
        const colIdx = parsedRef ? parsedRef.col : nextCol;
        if (colIdx < 0 || colIdx >= XLSX_LIMITS.maxColumns) {
          throw new XlsxSecurityError(
            `Worksheet "${name}" cell column exceeds maximum ${XLSX_LIMITS.maxColumns} columns.`,
          );
        }
        nextCol = colIdx + 1;

        while (rowVals.length < colIdx) {
          if (++totalCells > XLSX_LIMITS.maxCells) {
            throw new XlsxSecurityError(`Workbook exceeds maximum ${XLSX_LIMITS.maxCells} cells.`);
          }
          rowVals.push("");
          rowCells.push({ value: "", rawType: "empty" });
        }
        if (++totalCells > XLSX_LIMITS.maxCells) {
          throw new XlsxSecurityError(`Workbook exceeds maximum ${XLSX_LIMITS.maxCells} cells.`);
        }

        const t = c.attrs.t || "";
        const styleIdx = c.attrs.s !== undefined ? Number(c.attrs.s) : -1;
        const fNode = findChild(c, "f");
        const vNode = findChild(c, "v");
        const isNode = findChild(c, "is");
        const hasFormula = !!fNode;

        let cell: ParsedCell = { value: "", rawType: "empty" };

        if (t === "s") {
          const idx = Number(vNode?.text ?? "");
          const val = Number.isInteger(idx) && idx >= 0 && idx < sharedStrings.length
            ? sharedStrings[idx]
            : "";
          cell = { value: val, rawType: "string" };
        } else if (t === "inlineStr") {
          const val = isNode ? extractRichText(isNode).slice(0, XLSX_LIMITS.maxCellChars) : "";
          cell = { value: val, rawType: "string" };
        } else if (t === "str") {
          const val = (vNode?.text ?? "").slice(0, XLSX_LIMITS.maxCellChars);
          cell = { value: val, rawType: "string" };
        } else if (t === "b") {
          cell = { value: vNode?.text === "1" ? "true" : "false", rawType: "boolean" };
        } else if (t === "e") {
          errorCellCount++;
          const code = vNode?.text ?? "#ERR!";
          cell = { value: "", rawType: "error", errorCode: code };
        } else if (t === "d") {
          const val = (vNode?.text ?? "").slice(0, 10);
          cell = { value: val, rawType: "date" };
        } else if (vNode && vNode.text !== "") {
          const num = Number(vNode.text);
          if (styleIdx >= 0 && dateStyleIndices.has(styleIdx) && Number.isFinite(num)) {
            const iso = excelSerialToIsoDate(num, date1904);
            if (iso) {
              cell = { value: iso, rawType: "date" };
            } else {
              warnings.push(`Worksheet "${name}" cell ${c.attrs.r || ""} has invalid Excel date serial (${vNode.text}).`);
              cell = { value: vNode.text, rawType: "number" };
            }
          } else {
            cell = { value: vNode.text.slice(0, XLSX_LIMITS.maxCellChars), rawType: "number" };
          }
        }

        if (hasFormula) {
          if (vNode && vNode.text !== "") {
            cell.cachedFormula = true;
            formulaCacheCount++;
          } else {
            cell.missingFormulaCache = true;
            missingFormulaCacheCount++;
          }
        }

        rowVals[colIdx] = cell.value;
        rowCells[colIdx] = cell;
      }

      if (rowVals.some((v) => v.trim() !== "")) {
        rows.push(rowVals);
        cells.push(rowCells);
      }
    }

    if (hidden) {
      warnings.push(`Worksheet "${name}" is hidden in the source workbook.`);
    }

    sheets.push({
      name,
      hidden,
      rows,
      cells,
      formulaCacheCount,
      missingFormulaCacheCount,
      errorCellCount,
    });
  }

  return { date1904, sheets, warnings };
}

// ---------------------------------------------------------------------------
// Standards-Compliant, Injection-Safe OOXML .xlsx Writer
// ---------------------------------------------------------------------------

export type XlsxWriteCell =
  | string
  | number
  | {
      type: "formula";
      /** Invariant English Excel formula WITHOUT leading '=' */
      formula: string;
      /** Cached numeric or string result */
      cached?: number | string;
      style?: number;
    }
  | {
      type: "number";
      value: number;
      style?: number;
    }
  | {
      type: "string";
      value: string;
      style?: number;
    };

export interface XlsxWriteSheet {
  name: string;
  headers: string[];
  rows: XlsxWriteCell[][];
  colWidths?: number[];
}

function xmlEscape(s: string): string {
  return s
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

function indexToColLetters(idx: number): string {
  let n = idx + 1;
  let out = "";
  while (n > 0) {
    const rem = (n - 1) % 26;
    out = String.fromCharCode(65 + rem) + out;
    n = Math.floor((n - 1) / 26);
  }
  return out;
}

function sanitizeSheetName(raw: string, used: Set<string>): string {
  let base = raw.replace(/[\\/?*[\]:]/g, " ").trim().slice(0, 31) || "Sheet";
  let name = base;
  let i = 2;
  while (used.has(name.toLowerCase())) {
    const suffix = ` ${i++}`;
    name = base.slice(0, 31 - suffix.length) + suffix;
  }
  used.add(name.toLowerCase());
  return name;
}

export function quoteSheetRef(sheetName: string): string {
  return "'" + sheetName.replace(/'/g, "''") + "'";
}

/**
 * Generates a real OOXML .xlsx workbook with:
 * - Explicit inline strings for all untrusted text (neutralizing formula injection)
 * - Whitelisted formulas without leading '=', with cached <v> values and fullCalcOnLoad="1"
 * - Styles: 0=default, 1=header bold navy fill, 2=currency/number (#,##0.00), 3=percent (0.0%), 4=integer (#,##0)
 */
export function buildXlsx(sheets: XlsxWriteSheet[]): Uint8Array {
  const usedNames = new Set<string>();
  const cleanSheets = sheets.map((s) => ({
    ...s,
    name: sanitizeSheetName(s.name, usedNames),
  }));

  const files: Record<string, Uint8Array> = {};

  files["[Content_Types].xml"] = strToU8(
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
      `<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">` +
      `<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>` +
      `<Default Extension="xml" ContentType="application/xml"/>` +
      `<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>` +
      `<Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>` +
      cleanSheets
        .map(
          (_, i) =>
            `<Override PartName="/xl/worksheets/sheet${i + 1}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>`,
        )
        .join("") +
      `</Types>`,
  );

  files["_rels/.rels"] = strToU8(
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
      `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">` +
      `<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/>` +
      `</Relationships>`,
  );

  files["xl/workbook.xml"] = strToU8(
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
      `<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">` +
      `<sheets>` +
      cleanSheets
        .map(
          (s, i) =>
            `<sheet name="${xmlEscape(s.name)}" sheetId="${i + 1}" r:id="rId${i + 1}"/>`,
        )
        .join("") +
      `</sheets>` +
      `<calcPr calcId="191029" fullCalcOnLoad="1"/>` +
      `</workbook>`,
  );

  files["xl/_rels/workbook.xml.rels"] = strToU8(
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
      `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">` +
      cleanSheets
        .map(
          (_, i) =>
            `<Relationship Id="rId${i + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet${i + 1}.xml"/>`,
        )
        .join("") +
      `<Relationship Id="rId${cleanSheets.length + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>` +
      `</Relationships>`,
  );

  files["xl/styles.xml"] = strToU8(
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
      `<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">` +
      `<fonts count="2">` +
      `<font><sz val="11"/><name val="Calibri"/></font>` +
      `<font><b/><sz val="11"/><color rgb="FFFFFFFF"/><name val="Calibri"/></font>` +
      `</fonts>` +
      `<fills count="3">` +
      `<fill><patternFill patternType="none"/></fill>` +
      `<fill><patternFill patternType="gray125"/></fill>` +
      `<fill><patternFill patternType="solid"><fgColor rgb="FF0F2942"/></patternFill></fill>` +
      `</fills>` +
      `<borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders>` +
      `<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>` +
      `<cellXfs count="5">` +
      `<xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/>` +
      `<xf numFmtId="0" fontId="1" fillId="2" borderId="0" xfId="0" applyFont="1" applyFill="1"/>` +
      `<xf numFmtId="4" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/>` +
      `<xf numFmtId="10" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/>` +
      `<xf numFmtId="3" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/>` +
      `</cellXfs>` +
      `</styleSheet>`,
  );

  cleanSheets.forEach((sheet, sIdx) => {
    const colsXml = sheet.colWidths?.length
      ? `<cols>` +
        sheet.colWidths
          .map(
            (w, idx) =>
              `<col min="${idx + 1}" max="${idx + 1}" width="${w}" customWidth="1"/>`,
          )
          .join("") +
        `</cols>`
      : "";

    const renderCell = (colIdx: number, rowNum: number, cell: XlsxWriteCell): string => {
      const ref = `${indexToColLetters(colIdx)}${rowNum}`;
      if (typeof cell === "number") {
        if (!Number.isFinite(cell)) {
          return `<c r="${ref}" t="inlineStr"><is><t></t></is></c>`;
        }
        return `<c r="${ref}"><v>${cell}</v></c>`;
      }
      if (typeof cell === "string") {
        // Explicit inlineStr guarantees Excel/LibreOffice/Numbers NEVER evaluate untrusted text as a formula
        return `<c r="${ref}" t="inlineStr"><is><t xml:space="preserve">${xmlEscape(cell)}</t></is></c>`;
      }
      const styleAttr = cell.style !== undefined ? ` s="${cell.style}"` : "";
      if (cell.type === "string") {
        return `<c r="${ref}"${styleAttr} t="inlineStr"><is><t xml:space="preserve">${xmlEscape(cell.value)}</t></is></c>`;
      }
      if (cell.type === "number") {
        if (!Number.isFinite(cell.value)) {
          return `<c r="${ref}"${styleAttr} t="inlineStr"><is><t></t></is></c>`;
        }
        return `<c r="${ref}"${styleAttr}><v>${cell.value}</v></c>`;
      }
      // Formula cell: strip accidental leading '=' and escape XML
      const expr = cell.formula.replace(/^=+/, "");
      const cached =
        cell.cached !== undefined
          ? typeof cell.cached === "number"
            ? `<v>${cell.cached}</v>`
            : `<v>${xmlEscape(cell.cached)}</v>`
          : "";
      const typeAttr = typeof cell.cached === "string" ? ` t="str"` : "";
      return `<c r="${ref}"${styleAttr}${typeAttr}><f>${xmlEscape(expr)}</f>${cached}</c>`;
    };

    const rowXmls: string[] = [];
    // Header row (row 1)
    rowXmls.push(
      `<row r="1">` +
        sheet.headers
          .map((h, cIdx) =>
            renderCell(cIdx, 1, { type: "string", value: h, style: 1 }),
          )
          .join("") +
        `</row>`,
    );

    sheet.rows.forEach((r, rIdx) => {
      const rowNum = rIdx + 2;
      rowXmls.push(
        `<row r="${rowNum}">` +
          r.map((c, cIdx) => renderCell(cIdx, rowNum, c)).join("") +
          `</row>`,
      );
    });

    const xml =
      `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
      `<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">` +
      `<sheetViews><sheetView workbookViewId="0"><pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/></sheetView></sheetViews>` +
      colsXml +
      `<sheetData>${rowXmls.join("")}</sheetData>` +
      `</worksheet>`;

    files[`xl/worksheets/sheet${sIdx + 1}.xml`] = strToU8(xml);
  });

  return zipSync(files, { level: 6 });
}
