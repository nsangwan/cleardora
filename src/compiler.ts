import { zipSync, strToU8 } from "fflate";
import { createHash } from "node:crypto";
import { Buffer } from "node:buffer";
import { ids, schemas, normalize, type Register } from "./templates";
export const hash = (v: string | Uint8Array) =>
  createHash("sha256").update(v).digest("hex");
export const reportPackage = {
    documentInfo: { documentType: "https://xbrl.org/report-package/2023" },
  },
  report = {
    documentInfo: {
      documentType: "https://xbrl.org/2021/xbrl-csv",
      extends: [
        "http://www.eba.europa.eu/eu/fr/xbrl/crr/fws/dora/4.0/mod/dora.json",
      ],
    },
  };
export const csv = (rows: string[][]) =>
  rows
    .map((row) =>
      row
        .map((v) =>
          /[",\r\n]/.test(v) ? '"' + v.replaceAll('"', '""') + '"' : v,
        )
        .join(","),
    )
    .join("\r\n") + "\r\n";
export function compile(input: Register, now = new Date()) {
  const { tables, parameters: p } = normalize(input);
  const filename =
    [
      p.entityID.slice(3),
      tables[ids[0]][0].country.slice(7),
      "DORA010000_DORA",
      p.refPeriod,
      now.toISOString().replace(/\D/g, ""),
    ].join("_") + ".zip";
  const filingIndicators = csv([
    ["templateID", "reported"],
    ...ids.map((id) => [id.toUpperCase(), String(tables[id].length > 0)]),
  ]);
  const files: Record<string, Uint8Array> = {
    "META-INF/reportPackage.json": strToU8(JSON.stringify(reportPackage)),
    "reports/report.json": strToU8(JSON.stringify(report)),
    "reports/parameters.csv": strToU8(
      csv([["name", "value"], ...Object.entries(p)]),
    ),
    "reports/FilingIndicators.csv": strToU8(filingIndicators),
  };
  for (const id of ids) {
    const cols = schemas[id].columns;
    files["reports/" + id + ".csv"] = strToU8(
      csv([
        cols.map((c) => c.column),
        ...tables[id].map((r) =>
          cols.map((c) =>
            ["rto", "rpo"].includes(c.field)
              ? String(Math.ceil(Number(r[c.field]) / 60))
              : r[c.field],
          ),
        ),
      ]),
    );
  }
  const bytes = zipSync(files, { level: 6 });
  return {
    filename,
    sha256: hash(bytes),
    base64: Buffer.from(bytes).toString("base64"),
    manifest: {
      reportPackage,
      report,
      filingIndicators,
      files: Object.keys(files),
      bytes: bytes.length,
    },
  };
}
