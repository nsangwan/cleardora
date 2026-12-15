export type Row = Record<string, string>;
export type Register = { parameters: Row; tables: Record<string, Row[]> };
export const ids =
  "b_01.01 b_01.02 b_01.03 b_02.01 b_02.02 b_02.03 b_03.01 b_03.02 b_03.03 b_04.01 b_05.01 b_05.02 b_06.01 b_07.01 b_99.01".split(
    " ",
  );
export const leiType = "eba_qCO:qx2000",
  yes = "eba_BT:x28",
  no = "eba_BT:x29";
const fields = [
  "entityLei name country entityType nca refPeriod",
  "entityLei name country entityType hierarchy parentLei lastUpdate inclusionDate deletionDate currency totalAssets",
  "branchId headOfficeLei name country",
  "contractRef arrangementType overarchingRef currency annualExpense",
  "contractRef entityLei providerId idType functionId serviceCode startDate endDate termination noticePeriod providerNotice governingCountry serviceCountry storage locationOfDataStorage locationOfDataProcessing sensitivity reliance",
  "contractRef linkedRef linked",
  "contractRef entityLei signed",
  "contractRef providerId idType",
  "contractRef entityLei signed",
  "contractRef entityLei indicator branchId",
  "providerId idType alternateId alternateType legalName latinName providerType country currency annualExpense parentId parentType",
  "contractRef serviceCode providerId idType rank recipientId recipientType",
  "functionId activity name entityLei criticality reason assessmentDate rto rpo impact",
  "contractRef providerId idType serviceCode substitutability reason lastAudit exitPlan reintegration impact alternatives alternativeNames",
  "code description " +
    Array.from({ length: 17 }, (_, i) => "definition" + (i + 3)).join(" "),
];
const keys = [1, 1, 1, 1, 6, 2, 2, 2, 2, 4, 1, 4, 1, 4, 1];
export const domains: Row = {
  country: "eba_GA:",
  currency: "eba_CU:",
  entityType: "eba_CT:",
  providerType: "eba_CT:",
  idType: "eba_qCO:",
  serviceCode: "eba_TA:S01–S19 (eba_ZZ:S01–S19 accepted)",
  arrangementType: "eba_CO:",
  storage: "eba_BT:",
  exitPlan: "eba_BT:",
  criticality: "eba_BT:",
  indicator: "eba_ZZ:",
  activity: "eba_TA:",
  impact: "eba_ZZ:",
  sensitivity: "eba_ZZ:",
  substitutability: "eba_ZZ:",
  reintegration: "eba_ZZ:",
  locationOfDataStorage: "eba_GA:",
  locationOfDataProcessing: "eba_GA:",
  serviceCountry: "eba_GA:",
  governingCountry: "eba_GA:",
  hierarchy: "eba_RP:",
  termination: "eba_CO:",
  alternatives: "eba_BT:",
  reliance: "eba_ZZ:",
  parentType: "eba_qCO:",
  alternateType: "eba_qCO:",
  recipientType: "eba_qCO:",
};
const foreign: Row = {
  contractRef: ids[3],
  overarchingRef: ids[3],
  linkedRef: ids[3],
  entityLei: ids[1],
  headOfficeLei: ids[1],
  parentLei: ids[1],
  providerId: ids[10],
  parentId: ids[10],
  recipientId: ids[10],
  functionId: ids[12],
  branchId: ids[2],
};
export const schemas = Object.fromEntries(
  ids.map((id, i) => {
    const names = fields[i].split(" ");
    return [
      id,
      {
        id,
        primaryKey: names.slice(0, keys[i]),
        columns: names.map((field, j) => ({
          column:
            i === 8 && j === 2
              ? "c0031"
              : "c" + String((j + 1) * 10).padStart(4, "0"),
          field,
          ...(["rto", "rpo"].includes(field)
            ? { inputUnit: "minutes", csvUnit: "hours" }
            : {}),
          domain: domains[field],
          foreignKey:
            foreign[field] === id &&
            !["parentLei", "overarchingRef", "parentId"].includes(field)
              ? undefined
              : foreign[field],
        })),
      },
    ];
  }),
);
export function normalize(raw: any): Register {
  const tables: Register["tables"] = {};
  for (const id of ids) {
    const rows = (raw.tables ?? raw.templates ?? raw)[id] ?? [];
    if (!Array.isArray(rows)) throw TypeError("Invalid table");
    tables[id] = rows.map((r) => {
      const row: Row = {};
      for (const { column, field } of schemas[id].columns)
        row[field] = String(r[field] ?? r[column] ?? "");
      row.serviceCode !== undefined &&
        (row.serviceCode = row.serviceCode.replace(/^eba_ZZ:S/, "eba_TA:S"));
      if (row.indicator === yes || row.indicator === no)
        row.indicator = row.indicator === yes ? "eba_ZZ:x838" : "eba_ZZ:x839";
      if (row.criticality?.match(/^eba_ZZ:x2[89]$/))
        row.criticality = row.criticality.replace("ZZ", "BT");
      return row;
    });
  }
  const parameters: Row = {};
  for (const k of [
    "entityID",
    "refPeriod",
    "baseCurrency",
    "decimalsMonetary",
    "decimalsInteger",
  ])
    parameters[k] = String(
      raw.parameters?.[k] ?? (k === "decimalsInteger" ? "0" : ""),
    );
  return { tables, parameters };
}
