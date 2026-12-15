import { Buffer } from "node:buffer";
import { unzipSync, zipSync } from "fflate";
import { compile } from "./compiler";
import { computeValidLei } from "./lei";
import {
  ids,
  leiType,
  yes,
  no,
  normalize,
  type Row,
  type Register,
} from "./templates";
const lei = (n: number) =>
  computeValidLei("990000DORATEST" + String(n).padStart(4, "0"));
export const authorities: Row = {
  DE: "BaFin",
  NL: "DNB",
  IE: "CBI",
  LU: "CSSF",
  FR: "ACPR",
  AT: "FMA",
  BE: "NBB",
  BG: "BNB",
  CY: "CBC",
  CZ: "CNB",
  DK: "Finanstilsynet",
  EE: "FI",
  ES: "BdE",
  FI: "FIN-FSA",
  GR: "BoG",
  HR: "HNB",
  HU: "MNB",
  IT: "BdI",
  LT: "LB",
  LV: "LB",
  MT: "MFSA",
  PL: "KNF",
  PT: "BdP",
  RO: "BNR",
  SE: "FI",
  SI: "BS",
  SK: "NBS",
  IS: "CBI",
  LI: "FMA",
  NO: "Finanstilsynet",
};
export function sample(index = 0, cc = index === 1 ? "NL" : "DE"): Register {
  const group = index === 1,
    entityLei = lei(group ? 2 : 1),
    country = "eba_GA:" + cc,
    currency = "eba_CU:EUR",
    refPeriod = "2026-12-31",
    idType = leiType;
  const r = normalize({
    parameters: {
      entityID: "rs:" + entityLei + (group ? ".CON" : ".IND"),
      refPeriod,
      baseCurrency: "iso4217:EUR",
      decimalsMonetary: "0",
    },
  });
  const [a, b, c, d, e, f, g, h, , j, k, l, m, n] = ids.map(
    (id) => r.tables[id],
  );
  const entity = {
    entityLei,
    country,
    name: group
      ? "Amsterdam Digital Custody BV"
      : cc === "IE"
        ? "Dublin Payments Ltd"
        : cc === "LU"
          ? "Lux Payments SA"
          : ((
              {
                FR: "Paris Paiements SAS",
                AT: "Wien Zahlungsdienste GmbH",
                BE: "Brussels Payments SA",
              } as Row
            )[cc] ?? "Berlin Payments GmbH"),
    entityType: group ? "eba_CT:x303" : "eba_CT:x300",
  };
  a.push({ ...entity, nca: authorities[cc], refPeriod });
  b.push({
    ...entity,
    hierarchy: group ? "eba_RP:x53" : "eba_RP:x21",
    parentLei: entityLei,
    lastUpdate: refPeriod,
    inclusionDate: "2024-01-01",
    currency,
    totalAssets: "48000000",
  });
  if (group) {
    b.push({
      ...b[0],
      entityLei: lei(3),
      country: "eba_GA:DE",
      name: "Rhein Digital GmbH",
      hierarchy: "eba_RP:x56",
    });
    c.push({
      branchId: "BR01",
      headOfficeLei: lei(3),
      name: "Brussels",
      country: "eba_GA:BE",
    });
    f.push({ contractRef: "ICT-2", linkedRef: "ICT-1", linked: "true" });
  }
  for (const [i, legalName] of [
    "AWS Frankfurt Cloud",
    "Stripe Payment Switch",
    "Okta IAM",
    "Main Data Centre GmbH",
  ].entries()) {
    const providerId = lei(10 + i),
      contractRef = "ICT-" + (i + 1),
      serviceCode = "eba_TA:S" + ["06", "12", "16"][i],
      functionId = "F" + (i + 1),
      annualExpense = ["42000", "38000", "20000", "0"][i];
    k.push({
      providerId,
      idType,
      legalName,
      latinName: legalName,
      providerType: "eba_CT:x212",
      country: "eba_GA:" + ["DE", "IE", "US", "DE"][i],
      currency,
      annualExpense,
      parentId: providerId,
      parentType: idType,
    });
    if (i === 3) break;
    const link = { contractRef, providerId, idType, serviceCode },
      receiver = {
        contractRef,
        entityLei: group && i === 1 ? lei(3) : entityLei,
      };
    d.push({
      contractRef,
      arrangementType: "eba_CO:x" + (group && i < 2 ? i + 2 : 1),
      overarchingRef: group && i === 1 ? "ICT-1" : "",
      currency,
      annualExpense,
    });
    e.push({
      ...link,
      ...receiver,
      functionId,
      startDate: "2025-01-01",
      endDate: "2028-12-31",
      noticePeriod: "90",
      providerNotice: "90",
      governingCountry: country,
      serviceCountry: country,
      storage: yes,
      locationOfDataStorage: "eba_GA:DE",
      locationOfDataProcessing: "eba_GA:IE",
      sensitivity: "eba_ZZ:x792",
      reliance: "eba_ZZ:x796",
    });
    g.push({ ...receiver, signed: "true" });
    h.push({ contractRef, providerId, idType });
    j.push({ ...receiver, indicator: "eba_ZZ:x839" });
    l.push({ ...link, rank: "1" });
    m.push({
      entityLei: receiver.entityLei,
      functionId,
      activity: group ? "eba_TA:x228" : "eba_TA:x222",
      name: ["Transaction ledger", "Settlement", "Staff access"][i],
      criticality: i < 2 ? yes : no,
      reason: i < 2 ? "Client funds" : "Manual fallback",
      assessmentDate: "2026-09-01",
      rto: "60",
      rpo: "10",
      impact: "eba_ZZ:x793",
    });
    n.push({
      ...link,
      substitutability: "eba_ZZ:x961",
      lastAudit: "2026-08-01",
      exitPlan: yes,
      reintegration: "eba_ZZ:x798",
      impact: "eba_ZZ:x792",
      alternatives: yes,
      alternativeNames: "EU standby provider",
    });
  }
  if (group) k.pop();
  else
    l.push({
      ...l[0],
      rank: "2",
      recipientId: lei(10),
      recipientType: idType,
      providerId: lei(13),
    });
  if (index === 3) {
    k[3].alternateId = lei(14).slice(0, -2) + "00";
    k[3].alternateType = idType;
    l[3].rank = "3";
  }
  if (index === 2) {
    a[0].entityLei = entityLei.slice(0, -2) + "00";
    a[0].country = "DE";
    l[3].rank = "3";
    n.shift();
    e[0].endDate = "2024-02-01";
  }
  return normalize(r);
}

// Damage only empty templates so both faults can be corrected without losing rows.
export function sampleZip(fixed: boolean) {
  const { filename, base64 } = compile(sample());
  if (fixed) return { filename, base64 };
  const files = unzipSync(Buffer.from(base64, "base64"));
  delete files["reports/b_01.03.csv"];
  const path = "reports/b_02.03.csv";
  files[path] = new Uint8Array([239, 187, 191, ...files[path]]);
  return { filename, base64: Buffer.from(zipSync(files)).toString("base64") };
}
