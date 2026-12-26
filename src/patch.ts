import { ids, schemas, normalize, leiType, yes, no, type Register, type Row } from "./templates";
import { verify, type Issue } from "./verifier";
import { authorities } from "./samples";
import { ID_TYPES, isKnownIdType } from "./identifiers";
import { normalizeCountry, normalizeCurrency } from "./ingest";

export type PatchOperation =
  | {
      op: "update_maintaining_entity";
      entityLei?: string;
      name?: string;
      country?: string;
      entityType?: string;
      nca?: string;
      refPeriod?: string;
      totalAssets?: string;
      currency?: string;
    }
  | {
      op: "update_provider_identity";
      currentProviderId: string;
      newProviderId: string;
      newIdType?: string;
      legalName?: string;
      country?: string;
      providerType?: string;
    }
  | {
      op: "map_service_code";
      contractRef: string;
      currentServiceCode: string;
      newServiceCode: string;
      providerId?: string;
    }
  | {
      op: "update_contract_terms";
      contractRef: string;
      serviceCode?: string;
      annualExpense?: string;
      currency?: string;
      startDate?: string;
      endDate?: string;
      noticePeriodDays?: number;
      storage?: boolean;
      locationOfDataStorage?: string;
      locationOfDataProcessing?: string;
    }
  | {
      op: "upsert_critical_assessment";
      contractRef: string;
      providerId: string;
      serviceCode: string;
      functionId?: string;
      criticality?: boolean;
      rtoMinutes?: number;
      rpoMinutes?: number;
      substitutability?: string;
      exitPlan?: boolean;
      lastAudit?: string;
      reintegration?: string;
      impact?: string;
    }
  | {
      op: "repair_supply_chain";
      contractRef: string;
      serviceCode: string;
      providerId: string;
      rank: number;
      recipientId?: string;
      recipientType?: string;
    };

export interface FieldChange {
  template: string;
  row: number;
  field: string;
  before: string;
  after: string;
}

export interface PatchSimulation {
  register: Register;
  changes: FieldChange[];
  beforeErrors: number;
  afterErrors: number;
  beforeWarnings: number;
  afterWarnings: number;
  introducedWarnings: number;
  conflict?: string;
}

function checkPrimaryKeyCollisions(register: Register): string | null {
  for (const id of ids) {
    const seen = new Set<string>();
    const pkFields = schemas[id].primaryKey;
    for (const row of register.tables[id]) {
      const pk = JSON.stringify(pkFields.map((f) => row[f] ?? ""));
      if (seen.has(pk)) {
        return `Primary key collision in ${id} for (${pkFields.map((f) => `${f}=${row[f]}`).join(", ")}). Explicit merge required.`;
      }
      seen.add(pk);
    }
  }
  return null;
}

function diffRegisters(before: Register, after: Register): FieldChange[] {
  const changes: FieldChange[] = [];
  for (const k of Object.keys(after.parameters)) {
    const bVal = before.parameters[k] ?? "";
    const aVal = after.parameters[k] ?? "";
    if (bVal !== aVal) {
      changes.push({ template: "parameters.csv", row: 1, field: k, before: bVal, after: aVal });
    }
  }
  for (const tid of ids) {
    const bRows = before.tables[tid];
    const aRows = after.tables[tid];
    const maxLen = Math.max(bRows.length, aRows.length);
    for (let i = 0; i < maxLen; i++) {
      const bRow = bRows[i] ?? {};
      const aRow = aRows[i] ?? {};
      for (const { field } of schemas[tid].columns) {
        const bv = bRow[field] ?? "";
        const av = aRow[field] ?? "";
        if (bv !== av) {
          changes.push({ template: tid, row: i + 1, field, before: bv, after: av });
        }
      }
    }
  }
  return changes;
}

/**
 * Deterministically applies PatchOperations onto a deep clone of `input`,
 * preserving archiveFindings when computing before/after verification counts.
 */
export function simulatePatch(
  input: Register,
  operations: PatchOperation[],
  archiveFindings: Issue[] = [],
): PatchSimulation {
  const baseline = normalize(input);
  const beforeVerify = verify(baseline, archiveFindings);
  const next: Register = normalize(JSON.parse(JSON.stringify(baseline)));
  let explicitConflict: string | undefined;

  for (const op of operations) {
    if (op.op === "update_maintaining_entity") {
      const b0101 = next.tables["b_01.01"];
      const b0102 = next.tables["b_01.02"];
      const oldLei = b0101[0]?.entityLei || "";
      const newLei = op.entityLei ? op.entityLei.trim().toUpperCase() : oldLei;

      // Independently check if target LEI already exists in b_01.02 (both orderings!)
      if (op.entityLei && newLei !== oldLei && b0102.some((r) => r.entityLei === newLei)) {
        explicitConflict = `Entity LEI ${newLei} already exists in b_01.02. Explicit merge required.`;
        break;
      }

      const country = op.country ? normalizeCountry(op.country) : b0101[0]?.country || "";
      const nca =
        op.nca !== undefined
          ? op.nca
          : op.country && country.startsWith("eba_GA:")
            ? authorities[country.slice(7)] || ""
            : b0101[0]?.nca || "";
      const refPeriod = op.refPeriod ?? b0101[0]?.refPeriod ?? next.parameters.refPeriod ?? "";

      if (!b0101.length) {
        b0101.push({
          entityLei: newLei,
          name: op.name ?? "",
          country,
          entityType: op.entityType ?? "",
          nca,
          refPeriod,
        });
      } else {
        if (op.entityLei) b0101[0].entityLei = newLei;
        if (op.name !== undefined) b0101[0].name = op.name;
        if (op.country) b0101[0].country = country;
        if (op.entityType !== undefined) b0101[0].entityType = op.entityType;
        if (op.nca !== undefined || op.country) b0101[0].nca = nca;
        if (op.refPeriod !== undefined) b0101[0].refPeriod = refPeriod;
      }

      // Resolve maintaining entity in b_01.02 strictly by oldLei (never matching newLei)
      const entRowIdx = oldLei ? b0102.findIndex((r) => r.entityLei === oldLei) : -1;
      const ccy = op.currency
        ? normalizeCurrency(op.currency).code
        : entRowIdx >= 0
          ? b0102[entRowIdx].currency
          : "";

      if (entRowIdx < 0 && newLei) {
        // Insert with ONLY explicitly provided facts (never fabricating totalAssets/entityType/hierarchy)
        b0102.push({
          entityLei: newLei,
          name: op.name ?? b0101[0].name ?? "",
          country,
          entityType: op.entityType ?? b0101[0].entityType ?? "",
          hierarchy: "",
          parentLei: "",
          lastUpdate: "",
          inclusionDate: "",
          deletionDate: "",
          currency: ccy,
          totalAssets: op.totalAssets ?? "",
        });
      } else if (entRowIdx >= 0) {
        if (op.entityLei) b0102[entRowIdx].entityLei = newLei;
        if (op.name !== undefined) b0102[entRowIdx].name = op.name;
        if (op.country) b0102[entRowIdx].country = country;
        if (op.entityType !== undefined) b0102[entRowIdx].entityType = op.entityType;
        if (op.totalAssets !== undefined) b0102[entRowIdx].totalAssets = op.totalAssets;
        if (op.currency) b0102[entRowIdx].currency = ccy;
      }

      // Compute scope AFTER final entity set is known
      const scope = b0102.length > 1 ? "CON" : "IND";
      if (newLei) next.parameters.entityID = `rs:${newLei}.${scope}`;
      if (refPeriod) next.parameters.refPeriod = refPeriod;
      if (ccy.startsWith("eba_CU:")) next.parameters.baseCurrency = "iso4217:" + ccy.slice(7);
      if (next.parameters.decimalsMonetary !== "0") next.parameters.decimalsMonetary = "0";

      // Only propagate when oldLei was non-empty (never filling unrelated blank refs)
      if (op.entityLei && oldLei && oldLei !== newLei) {
        for (const [tid, field] of [
          ["b_01.02", "parentLei"],
          ["b_01.03", "headOfficeLei"],
          ["b_02.02", "entityLei"],
          ["b_03.01", "entityLei"],
          ["b_03.03", "entityLei"],
          ["b_04.01", "entityLei"],
          ["b_06.01", "entityLei"],
        ] as const) {
          for (const r of next.tables[tid]) {
            if (r[field] === oldLei) r[field] = newLei;
          }
        }
      }
    } else if (op.op === "update_provider_identity") {
      const oldId = op.currentProviderId.trim();
      const newId = op.newProviderId.trim();
      const newType = op.newIdType && isKnownIdType(op.newIdType) ? op.newIdType : leiType;
      const newCountry = op.country ? normalizeCountry(op.country) : undefined;

      for (const r of next.tables["b_05.01"]) {
        if (r.providerId === oldId) {
          r.providerId = newId;
          r.idType = newType;
          if (op.legalName !== undefined) {
            r.legalName = op.legalName;
            r.latinName = op.legalName;
          }
          if (newCountry) r.country = newCountry;
          if (op.providerType) r.providerType = op.providerType;
        }
        if (r.parentId === oldId) {
          r.parentId = newId;
          r.parentType = newType;
        }
      }

      for (const tid of ["b_02.02", "b_03.02", "b_05.02", "b_07.01"] as const) {
        for (const r of next.tables[tid]) {
          if (r.providerId === oldId) {
            r.providerId = newId;
            r.idType = newType;
          }
          if (tid === "b_05.02" && r.recipientId === oldId) {
            r.recipientId = newId;
            r.recipientType = newType;
          }
        }
      }
    } else if (op.op === "map_service_code") {
      const code = op.newServiceCode.startsWith("eba_TA:")
        ? op.newServiceCode
        : "eba_TA:" + op.newServiceCode.replace(/^eba_ZZ:/, "").toUpperCase();

      // Update b_02.02 and b_07.01 for matching contract/service/(optional provider)
      for (const tid of ["b_02.02", "b_07.01"] as const) {
        for (const r of next.tables[tid]) {
          if (
            r.contractRef === op.contractRef &&
            r.serviceCode === op.currentServiceCode &&
            (!op.providerId || r.providerId === op.providerId)
          ) {
            r.serviceCode = code;
          }
        }
      }

      // For b_05.02, if providerId is specified, update ONLY that provider's supply-chain subtree!
      const chainRows = next.tables["b_05.02"].filter(
        (r) => r.contractRef === op.contractRef && r.serviceCode === op.currentServiceCode,
      );
      if (!op.providerId) {
        for (const r of chainRows) r.serviceCode = code;
      } else {
        const affected = new Set<string>([op.providerId]);
        let added = true;
        while (added) {
          added = false;
          for (const r of chainRows) {
            if (r.recipientId && affected.has(r.recipientId) && !affected.has(r.providerId)) {
              affected.add(r.providerId);
              added = true;
            }
          }
        }
        for (const r of chainRows) {
          if (affected.has(r.providerId)) r.serviceCode = code;
        }
      }
    } else if (op.op === "update_contract_terms") {
      for (const r of next.tables["b_02.01"]) {
        if (r.contractRef === op.contractRef) {
          if (op.annualExpense !== undefined) r.annualExpense = String(op.annualExpense);
          if (op.currency) r.currency = normalizeCurrency(op.currency).code;
        }
      }
      for (const r of next.tables["b_02.02"]) {
        if (
          r.contractRef === op.contractRef &&
          (!op.serviceCode || r.serviceCode === op.serviceCode)
        ) {
          if (op.startDate) r.startDate = op.startDate;
          if (op.endDate) r.endDate = op.endDate;
          if (op.noticePeriodDays !== undefined)
            r.noticePeriod = String(Math.round(op.noticePeriodDays));
          if (op.storage !== undefined) r.storage = op.storage ? yes : no;
          if (op.locationOfDataStorage)
            r.locationOfDataStorage = normalizeCountry(op.locationOfDataStorage);
          if (op.locationOfDataProcessing)
            r.locationOfDataProcessing = normalizeCountry(op.locationOfDataProcessing);
        }
      }
    } else if (op.op === "upsert_critical_assessment") {
      const line = next.tables["b_02.02"].find(
        (r) =>
          r.contractRef === op.contractRef &&
          r.providerId === op.providerId &&
          r.serviceCode === op.serviceCode,
      );
      const idType = line?.idType || ID_TYPES.LEI;
      const fnId = op.functionId || line?.functionId || "";

      if (fnId) {
        const fn = next.tables["b_06.01"].find((f) => f.functionId === fnId);
        if (fn) {
          if (op.criticality !== undefined) fn.criticality = op.criticality ? yes : no;
          if (op.rtoMinutes !== undefined) fn.rto = String(Math.round(op.rtoMinutes));
          if (op.rpoMinutes !== undefined) fn.rpo = String(Math.round(op.rpoMinutes));
          if (op.impact) fn.impact = op.impact;
        }
      }

      const existing = next.tables["b_07.01"].find(
        (a) =>
          a.contractRef === op.contractRef &&
          a.providerId === op.providerId &&
          a.serviceCode === op.serviceCode,
      );
      if (existing) {
        if (op.substitutability !== undefined) existing.substitutability = op.substitutability;
        if (op.exitPlan !== undefined) existing.exitPlan = op.exitPlan ? yes : no;
        if (op.lastAudit !== undefined) existing.lastAudit = op.lastAudit;
        if (op.reintegration !== undefined) existing.reintegration = op.reintegration;
        if (op.impact !== undefined) existing.impact = op.impact;
      } else {
        // NEVER fabricate affirmative exitPlan / substitutability / reintegration / impact when omitted!
        next.tables["b_07.01"].push({
          contractRef: op.contractRef,
          providerId: op.providerId,
          idType,
          serviceCode: op.serviceCode,
          substitutability: op.substitutability ?? "",
          reason: "",
          lastAudit: op.lastAudit ?? "",
          exitPlan: op.exitPlan === undefined ? "" : op.exitPlan ? yes : no,
          reintegration: op.reintegration ?? "",
          impact: op.impact ?? "",
          alternatives: "",
          alternativeNames: "",
        });
      }
    } else if (op.op === "repair_supply_chain") {
      const providerRow = next.tables["b_05.01"].find((p) => p.providerId === op.providerId);
      const idType = providerRow?.idType || ID_TYPES.LEI;
      const existing = next.tables["b_05.02"].find(
        (x) =>
          x.contractRef === op.contractRef &&
          x.serviceCode === op.serviceCode &&
          x.providerId === op.providerId,
      );
      const rankStr = String(op.rank);
      const recId = op.rank === 1 ? "" : op.recipientId || "";
      const recType = op.rank === 1 ? "" : op.recipientType || ID_TYPES.LEI;
      if (existing) {
        existing.rank = rankStr;
        existing.recipientId = recId;
        existing.recipientType = recType;
      } else {
        next.tables["b_05.02"].push({
          contractRef: op.contractRef,
          serviceCode: op.serviceCode,
          providerId: op.providerId,
          idType,
          rank: rankStr,
          recipientId: recId,
          recipientType: recType,
        });
      }
    }
  }

  const normalizedNext = normalize(next);
  const conflict = explicitConflict ?? checkPrimaryKeyCollisions(normalizedNext) ?? undefined;
  const changes = diffRegisters(baseline, normalizedNext);
  const afterVerify = verify(normalizedNext, archiveFindings);

  return {
    register: normalizedNext,
    changes,
    beforeErrors: beforeVerify.totalErrors,
    afterErrors: afterVerify.totalErrors,
    beforeWarnings: beforeVerify.totalWarnings,
    afterWarnings: afterVerify.totalWarnings,
    introducedWarnings: Math.max(0, afterVerify.totalWarnings - beforeVerify.totalWarnings),
    conflict,
  };
}
