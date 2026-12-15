import { parse } from "csv-parse/sync";
import { normalize, ids, leiType, type Row } from "./templates";
import { authorities } from "./samples";
const prefix = (v: string, domain: string) =>
  v && !v.includes(":") ? domain + v.toUpperCase() : v;
export function extract(text: string) {
  if (text.startsWith("\uFEFF")) throw Error("BOM");
  const raw = /^\s*[\[{]/.test(text) ? JSON.parse(text) : null;
  if (raw && (raw.tables || raw.templates || raw[ids[0]]))
    return normalize(raw);
  const head = text.split(/\r?\n/)[0];
  if (!raw && !/[,;\t]/.test(head)) return null;
  const rows: Row[] = raw
    ? Array.isArray(raw)
      ? raw
      : [raw]
    : parse(text, {
        columns: true,
        delimiter: head.includes(";") ? ";" : head.includes("\t") ? "\t" : ",",
        trim: true,
        skip_empty_lines: true,
      });
  const r = normalize({}),
    [a, b, , d, e, , g, h, , j, k, l, m] = ids.map((id) => r.tables[id]);
  for (const item of rows) {
    const v = Object.fromEntries(
      Object.entries(item).map(([k, value]) => [
        k.toLowerCase().replace(/[^a-z]/g, ""),
        String(value).trim(),
      ]),
    );
    const entityLei = v.entitylei || "",
      contractRef = v.contractref || v.contract || "",
      country = prefix(v.country || "", "eba_GA:"),
      currency = prefix(v.currency || "", "eba_CU:"),
      refPeriod = v.refperiod || "",
      providerId = v.providerid || v.providerlei || v.vendorlei || "",
      idType = v.idtype || leiType,
      serviceCode = prefix(v.servicecode || v.service || "", "eba_TA:"),
      functionId = v.functionid || "",
      link = { contractRef, providerId, idType, serviceCode };
    if (!entityLei && !providerId && !contractRef) return null;
    if (!a.length) {
      a.push({
        entityLei,
        name: v.entityname,
        country,
        entityType: v.entitytype,
        nca: v.nca || authorities[country.slice(7)],
        refPeriod,
      });
      r.parameters = {
        entityID: "rs:" + entityLei + ".IND",
        refPeriod,
        baseCurrency: "iso4217:" + currency.slice(7),
        decimalsMonetary: "0",
      };
    }
    if (!b.some((x) => x.entityLei === entityLei))
      b.push({
        entityLei,
        name: v.entityname,
        country,
        entityType: v.entitytype,
        currency,
        totalAssets: v.totalassets,
      });
    if (!k.some((x) => x.providerId === providerId))
      k.push({
        providerId,
        idType,
        legalName: v.legalname || v.vendor || v.provider,
        country: prefix(v.hqcountry || "", "eba_GA:"),
        providerType: v.providertype || "eba_CT:x212",
      });
    if (!d.some((x) => x.contractRef === contractRef))
      d.push({
        contractRef,
        arrangementType: v.arrangementtype || "eba_CO:x1",
        currency,
        annualExpense: v.annualexpense,
      });
    e.push({
      ...link,
      entityLei,
      functionId,
      startDate: v.startdate,
      endDate: v.enddate,
      noticePeriod: v.noticeperiod,
      storage: v.storage,
      locationOfDataStorage: prefix(v.locationofdatastorage || "", "eba_GA:"),
      locationOfDataProcessing: prefix(
        v.locationofdataprocessing || "",
        "eba_GA:",
      ),
    });
    if (
      !g.some((x) => x.contractRef === contractRef && x.entityLei === entityLei)
    ) {
      g.push({ contractRef, entityLei, signed: "true" });
      j.push({ contractRef, entityLei, indicator: "eba_ZZ:x839" });
    }
    if (
      !h.some(
        (x) => x.contractRef === contractRef && x.providerId === providerId,
      )
    )
      h.push({ contractRef, providerId, idType });
    l.push({ ...link, rank: "1" });
    if (!m.some((x) => x.functionId === functionId))
      m.push({
        functionId,
        entityLei,
        name: v.functionname,
        activity: v.activity,
        criticality: v.criticality,
        rto: v.rto,
        rpo: v.rpo,
        impact: v.impact,
      });
  }
  if (b.length > 1)
    r.parameters.entityID = r.parameters.entityID.replace(".IND", ".CON");
  return normalize(r);
}
