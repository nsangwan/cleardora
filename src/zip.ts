import { unzipSync } from "fflate";
import { CsvError, parse } from "csv-parse/sync";
import { ids, schemas, normalize, type Row } from "./templates";
import { rules, issue, verify, date, REPORTING_PROFILE, type Issue } from "./verifier";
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
  // Keep incompatible columns out of the 4.0 register and its downstream checks.
  const unmappedTables: Record<string, Row[]> = {};
  const result = () => ({
    register: r,
    archiveProblems: [...problems],
    ...(Object.keys(unmappedTables).length ? { unmappedTables } : {}),
    ...verify(r, problems),
  });
  const files: Record<string, Uint8Array> = Object.create(null);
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
          f.name === "__proto__" ||
          f.name.includes("..") ||
          f.name.includes("\\")
        )
          throw Error();
        names.add(f.name);
        return !f.name.endsWith("/");
      },
    });
    const paths = Object.keys(raw);
    if (
      paths.length === 2 &&
      paths.some(
        (path) =>
          /(^|\/)instance-status\.csv$/.test(path) &&
          Object.hasOwn(
            raw,
            path.replace(/instance-status\.csv$/, "detailed-feedback.csv"),
          ),
      )
    ) {
      const statusFile = paths.find((p) => /(^|\/)instance-status\.csv$/.test(p))!;
      const detailFile = statusFile.replace(/instance-status\.csv$/, "detailed-feedback.csv");
      let nokSummary = "This is a feedback archive, not a register.";
      let nokDetail = "Upload the original xBRL-CSV reporting package.";
      try {
        const statusText = decode(raw[statusFile]);
        const detailText = decode(raw[detailFile]);
        const statusRows = parse(statusText, { relax_column_count: true, skip_empty_lines: true }) as string[][];
        const detailRows = parse(detailText, { relax_column_count: true, skip_empty_lines: true }) as string[][];
        const statusKv = Object.fromEntries(
          statusRows.filter((row) => row.length >= 2).map((row) => [row[0].trim().toLowerCase(), row[1].trim()]),
        );
        const statusVal = statusKv["status"] || statusKv["instance status"] || "NOK";
        const fileVal = statusKv["file name"] || statusKv["filename"] || "";
        const dHead = (detailRows[0] ?? []).map((h) => h.trim().toLowerCase());
        const dRow = detailRows[1] ?? [];
        const codeIdx = dHead.findIndex((h) => h.includes("code") || h.includes("rule") || h.includes("id"));
        const msgIdx = dHead.findIndex((h) => h.includes("message") || h.includes("description") || h.includes("detail") || h.includes("reason"));
        const codeVal = codeIdx >= 0 ? (dRow[codeIdx] ?? "").trim() : "";
        const msgVal = msgIdx >= 0 ? (dRow[msgIdx] ?? "").trim() : dRow.join(" · ").trim();
        const parts = [
          `This is a feedback archive (${statusVal})`,
          codeVal ? `code ${codeVal}` : "",
          msgVal,
          fileVal ? `received file: ${fileVal}` : "",
        ].filter(Boolean);
        if (parts.length > 1) {
          nokSummary = parts.join(" — ");
          nokDetail = "Fix the reported NCA rejection on the original xBRL-CSV reporting package, then re-upload that package.";
        }
      } catch {
        // Keep default feedback archive message if CSV parsing fails
      }
      const fbIssue = issue(2, "ZIP", "documentInfo", nokSummary, nokDetail);
      return {
        register: r,
        archiveProblems: [fbIssue],
        feedbackArchive: true,
        unmappedTables: undefined as Record<string, Row[]> | undefined,
        valid: false,
        passed: 0,
        totalErrors: 1,
        totalWarnings: 0,
        failedRuleIds: ["DORA-02"],
        returnedFindings: 1,
        truncated: false,
        reportingProfile: REPORTING_PROFILE,
        errors: [fbIssue],
        warnings: [],
        checks: rules.map((rule) => ({
          ...rule,
          status: rule.id === "DORA-02" ? "error" : "skipped",
        })),
        baseline: "Register checks skipped for a feedback archive.",
      };
    }
    const prefix =
      paths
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
      const records = () =>
        body.map(
          (values) =>
            Object.fromEntries(head.map((k, i) => [k, values[i]])) as Row,
        );
      if (
        !head ||
        head.length !== cols.length ||
        !cols.every((k) => head.includes(k))
      ) {
        if (
          head &&
          ids.includes(name) &&
          new Set(head).size === head.length &&
          head.every((k) => /^c[0-9]{4}$/.test(k))
        ) {
          problems.push(
            issue(
              4,
              name,
              "header",
              "Incompatible template columns in " +
                name +
                ". Rows excluded from 4.0 validation.",
              "Map the source columns to the 4.0 template before filing.",
            ),
          );
          unmappedTables[name] = records();
          return [];
        }
        throw Error();
      }
      return records();
    } catch (error) {
      problems.push(
        issue(
          num,
          name,
          "header",
          "Missing file, invalid CSV or incorrect header in " + name + ".",
          "Restore the exact header even for an empty table. Keep RFC 4180 rows aligned.",
        ),
      );
      if (num === 4 && error instanceof CsvError)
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
          x.reported === String(!!(unmappedTables[id] ?? r.tables[id]).length),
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
