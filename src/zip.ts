import { unzipSync } from "fflate";
import { parse } from "csv-parse/sync";
import { ids, schemas, normalize, type Row } from "./templates";
import { issue, verify, date, type Issue } from "./verifier";
import { reportPackage, report } from "./compiler";
export function decode(b: Uint8Array) {
  if (b[0] === 239 && b[1] === 187 && b[2] === 191) throw Error("BOM");
  return new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(b);
}
export const encodingIssue = (file: string) =>
  issue(
    1,
    file,
    "encoding",
    "File contains a BOM or invalid UTF-8.",
    "Save as UTF-8 without BOM.",
  );
export function validateZip(bytes: Uint8Array, filename: string) {
  const problems: Issue[] = [];
  const r = normalize({});
  const result = () => ({ register: r, ...verify(r, problems) });
  let files: Record<string, Uint8Array> = {};
  try {
    let size = 0,
      count = 0;
    const names = new Set<string>();
    if (bytes[0] === 239) problems.push(encodingIssue("ZIP"));
    const raw = unzipSync(bytes, {
      filter: (f) => {
        if (
          ++count > 64 ||
          (size += f.originalSize) > 8 * 1024 * 1024 ||
          names.has(f.name) ||
          f.name.includes("..") ||
          f.name.includes("\\")
        )
          throw Error();
        names.add(f.name);
        return !f.name.endsWith("/");
      },
    });
    const prefix =
      Object.keys(raw)
        .find((x) => x.endsWith("META-INF/reportPackage.json"))
        ?.split("META-INF/")[0] ?? "";
    for (const [name, b] of Object.entries(raw)) {
      if (!name.startsWith(prefix)) throw Error();
      files[name.slice(prefix.length)] = b;
    }
  } catch {
    problems.push(
      issue(
        2,
        "ZIP",
        "archive",
        "Invalid, duplicate or oversized archive.",
        "Upload one ZIP with at most 64 entries and 8 MiB uncompressed.",
      ),
    );
    return result();
  }
  const read = (path: string) => {
    if (!files[path]) return "";
    try {
      return decode(files[path]);
    } catch {
      problems.push(encodingIssue(path));
      return "";
    }
  };
  try {
    const a = JSON.parse(read("META-INF/reportPackage.json")).documentInfo,
      b = JSON.parse(read("reports/report.json")).documentInfo;
    if (
      a.documentType !== reportPackage.documentInfo.documentType ||
      b.documentType !== report.documentInfo.documentType ||
      !Array.isArray(b.extends) ||
      !b.extends.includes(report.documentInfo.extends[0])
    )
      throw Error();
  } catch {
    problems.push(
      issue(
        2,
        "ZIP",
        "documentInfo",
        "Missing or incorrect package metadata.",
        "Restore reportPackage.json and report.json with the 4.0 dora.json entry point.",
      ),
    );
  }
  function rows(name: string, cols: string[], num: number) {
    try {
      const before = problems.length;
      const content = read("reports/" + name + ".csv");
      if (problems.length !== before) return [];
      const [head, ...body] = parse(content) as string[][];
      if (
        !head ||
        head.length !== cols.length ||
        !cols.every((k) => head.includes(k))
      )
        throw Error();
      return body.map(
        (values) =>
          Object.fromEntries(head.map((k, i) => [k, values[i]])) as Row,
      );
    } catch {
      problems.push(
        issue(
          num,
          name,
          "header",
          "Missing file, invalid CSV or incorrect header in " + name + ".",
          "Restore the exact header even for an empty table. Keep RFC 4180 rows aligned.",
        ),
      );
      if (num === 4 && files["reports/" + name + ".csv"])
        problems.push(
          issue(
            6,
            name,
            "columns",
            "Invalid CSV alignment.",
            "Check quoting and column count.",
          ),
        );
      return [];
    }
  }
  const params = rows("parameters", ["name", "value"], 3);
  r.parameters = Object.fromEntries(params.map((x) => [x.name, x.value]));
  if (new Set(params.map((x) => x.name)).size !== params.length)
    problems.push(
      issue(
        3,
        "parameters",
        "name",
        "Duplicate parameter.",
        "Keep one value per name.",
      ),
    );
  const fi = rows("FilingIndicators", ["templateID", "reported"], 4);
  for (const id of ids) {
    r.tables[id] = rows(
      id,
      schemas[id].columns.map((c) => c.column),
      4,
    );
    if (
      fi.length !== 15 ||
      !fi.some(
        (x) =>
          x.templateID === id.toUpperCase() &&
          x.reported === String(!!r.tables[id].length),
      )
    )
      problems.push(
        issue(
          4,
          id,
          "reported",
          "Missing or inconsistent filing indicator for " + id + ".",
          "List every template once and report true only for populated tables.",
        ),
      );
  }
  r.tables = normalize(r).tables;
  for (const fn of r.tables[ids[12]])
    for (const field of ["rto", "rpo"])
      if (/^\d+$/.test(fn[field])) fn[field] = String(Number(fn[field]) * 60);
  const stamp = filename.slice(-21, -4);
  if (
    !/^\d{17}$/.test(stamp) ||
    !date(
      stamp.slice(0, 4) + "-" + stamp.slice(4, 6) + "-" + stamp.slice(6, 8),
    ) ||
    +stamp.slice(8, 10) > 23 ||
    +stamp.slice(10, 12) > 59 ||
    +stamp.slice(12, 14) > 59 ||
    filename !==
      [
        r.parameters.entityID?.slice(3),
        r.tables[ids[0]][0]?.country.slice(7),
        "DORA010000_DORA",
        r.parameters.refPeriod,
        stamp,
      ].join("_") +
        ".zip" ||
    Object.keys(files).some(
      (n) => /^reports\/b_/i.test(n) && n !== n.toLowerCase(),
    )
  )
    problems.push(
      issue(
        5,
        "ZIP",
        "filename",
        "Package or template filename does not match the reporting profile.",
        "Use LEI.scope_CC_DORA010000_DORA_date_timestamp.zip and lowercase table names.",
      ),
    );
  return result();
}
