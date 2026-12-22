/// <reference types="vite/client" />
import { expect, it } from "vitest";
import { Buffer } from "node:buffer";
import { validateZip } from "../src/zip";

const archives = import.meta.glob<string>("./eba/*.zip", {
  eager: true,
  query: "?url&inline",
  import: "default",
});
function check(pattern: string) {
  const path = Object.keys(archives).find((key) => key.includes(pattern))!;
  const bytes = Buffer.from(archives[path].split(",")[1], "base64");
  const result = validateZip(bytes, path.split("/").pop()!);
  expect(result.valid).toBe(false);
  return result;
}

it("retains EBA dry-run rows separately without treating schema drift as bad CSV", () => {
  const result = check("DORA010000");
  expect(
    result.errors
      .filter((e) => e.id === "DORA-04")
      .map((e) => [e.template, e.field]),
  ).toEqual([
    ["b_03.02", "header"],
    ["b_05.01", "header"],
  ]);
  expect(result.errors.some((e) => e.id === "DORA-06")).toBe(false);
  expect(result.errors.some((e) => e.id === "DORA-02")).toBe(true);
  expect(result.register.tables["b_05.01"]).toEqual([]);
  expect(result.unmappedTables?.["b_05.01"].map((row) => row.c0070)).toEqual([
    "206128.28",
    "507487.96",
  ]);
  expect(result.unmappedTables?.["b_03.02"].map((row) => row.c0045)).toEqual([
    "true",
    "true",
  ]);
});

it("maps shuffled EBA 4.0 columns but still rejects invalid identifiers and precision", () => {
  const result = check("2024-12-31");
  expect(result.errors.map((e) => e.id)).toEqual(
    expect.arrayContaining(["DORA-03", "DORA-09"]),
  );
  expect(result.unmappedTables).toBeUndefined();
  expect(Object.values(result.register.tables).flat()).toHaveLength(29);
  expect(result.register.tables["b_06.01"][0]).toMatchObject({
    functionId: "noxhckao",
    rto: "50700",
    rpo: "48360",
  });
});

it("recognizes the EBA NOK receipt and skips unrelated register checks", () => {
  const result = check("_NOK_");
  expect(result.passed).toBe(0);
  expect(result.errors).toMatchObject([
    { id: "DORA-02", message: expect.stringContaining("feedback archive") },
  ]);
  expect(result.checks.filter((c) => c.status === "skipped")).toHaveLength(29);
});
