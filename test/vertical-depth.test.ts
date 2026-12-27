import worker from "../src/index";
import { createExecutionContext } from "cloudflare:test";
import { describe, it, expect } from "vitest";
import { env, exports } from "cloudflare:workers";
import { zipSync, strToU8, unzipSync } from "fflate";
import { buildXlsx, parseXlsx, XlsxSecurityError } from "../src/xlsx";
import { ingestFile, canonicalRegisterDigest } from "../src/ingest";
import { verify } from "../src/verifier";
import { sample, sampleZip } from "../src/samples";
import { computeValidLei } from "../src/lei";
import { simulatePatch } from "../src/patch";
import {
  buildReadinessWorkbook,
  buildEvidenceChasePack,
  buildInternalReviewRecord,
} from "../src/deliverables";
import { ID_TYPES } from "../src/identifiers";
import { yes, normalize } from "../src/templates";

const ORIGIN = "https://cleardora.pistacks.com";

describe("Pillar 1: EBA identifier eligibility & messy real-world ingestion", () => {
  it("rejects EU legal-person VAT-only provider and keeps VAT out of exported alternateId", async () => {
    const entityLei = computeValidLei("990000DORATEST0101");
    const csv = [
      "Entity LEI;Financial Entity;Country;Entity Type;Reference Date;Total Assets;Contract ID;Vendor Name;VAT Number;HQ Country;Annual Spend;ICT Service Description;Start Date;End Date;Notice Days",
      `${entityLei};Munich FinTech GmbH;Germany;eba_CT:x300;31.12.2026;50.000.000,00;MSA-001;Acme Cloud GmbH;DE123456789;Deutschland;€ 42.000,50;AWS Frankfurt Cloud Infrastructure;01.01.2025;31.12.2028;90 days`,
    ].join("\r\n");
    const bomBytes = new Uint8Array([0xef, 0xbb, 0xbf, ...new TextEncoder().encode(csv)]);
    const snap = await ingestFile(bomBytes, "vendors-de.csv");

    expect(snap.intakeReport.findings.some((f) => f.kind === "bom_stripped")).toBe(true);
    expect(snap.intakeReport.findings.some((f) => f.kind === "source_evidence_id")).toBe(true);
    // VAT must NEVER be written into exported alternateId
    const prov = snap.register.tables["b_05.01"][0];
    expect(prov.alternateId).toBe("");
    expect(prov.alternateType).toBe("");
    // Must fail filing-ready status (DORA-09/21)
    expect(snap.verification.valid).toBe(false);
    // Amount, country, date, service code normalized cleanly
    expect(snap.register.tables["b_02.01"][0].annualExpense).toBe("42000.50");
    expect(snap.register.tables["b_02.01"][0].currency).toBe("eba_CU:EUR");
    expect(snap.register.tables["b_01.01"][0].country).toBe("eba_GA:DE");
    expect(snap.register.tables["b_02.02"][0].serviceCode).toBe("eba_TA:S17");
    expect(snap.register.tables["b_02.02"][0].startDate).toBe("2025-01-01");
    expect(snap.register.tables["b_02.02"][0].noticePeriod).toBe("90");
  });

  it("accepts valid EEA EUID (qx2002) for EU legal person and does NOT generate missing-LEI chase email", () => {
    const reg = sample(0, "DE");
    const oldId = reg.tables["b_05.01"][0].providerId;
    const euid = "DEK1101R.HRB123456";
    const sim = simulatePatch(reg, [
      {
        op: "update_provider_identity",
        currentProviderId: oldId,
        newProviderId: euid,
        newIdType: ID_TYPES.EUID,
      },
    ]);
    const v = verify(sim.register);
    expect(v.valid).toBe(true);
    expect(v.passed).toBe(30);

    const chase = buildEvidenceChasePack(sim.register, v);
    const leiChaseForEuid = chase.requests.filter(
      (r) => r.providerId === euid && r.sourceRule.includes("DORA-21"),
    );
    expect(leiChaseForEuid).toHaveLength(0);
  });

  it("rejects EUID for non-EEA legal-person ICT provider (US requires LEI)", () => {
    const reg = sample(0, "DE");
    // Provider index 2 in sample(0) is US ("Okta IAM")
    const usProv = reg.tables["b_05.01"].find((p) => p.country === "eba_GA:US")!;
    const sim = simulatePatch(reg, [
      {
        op: "update_provider_identity",
        currentProviderId: usProv.providerId,
        newProviderId: "USDE01.123456",
        newIdType: ID_TYPES.EUID,
      },
    ]);
    const v = verify(sim.register);
    expect(v.valid).toBe(false);
    expect(v.errors.some((e) => e.id === "DORA-21" && e.message.includes("Non-EEA"))).toBe(true);
  });

  it("ingests messy .xlsx vendor workbook with distinct non-colliding missing-ID providers and flags ambiguous slash dates", async () => {
    const xlsxBytes = buildXlsx([
      {
        name: "ICT Vendors 2026",
        headers: [
          "Contract ID",
          "Vendor Name",
          "LEI",
          "HQ Country",
          "Annual Spend",
          "Currency",
          "Service Description",
          "Start Date",
          "End Date",
        ],
        rows: [
          ["CTR-100", "Alpha Hosting GmbH", "", "Germany", "125000", "EUR", "Colocation Data Centre", "03/04/2025", "31/12/2027"],
          ["CTR-101", "Beta Payments SAS", "", "France", "85000", "EUR", "Stripe Payment Gateway", "01/01/2025", "31/12/2027"],
        ],
      },
    ]);

    const snap = await ingestFile(xlsxBytes, "messy-vendors.xlsx");
    expect(snap.intakeReport.detectedMode).toBe("messy_vendor_xlsx");
    expect(snap.register.tables["b_05.01"]).toHaveLength(2);
    // Two unnamed-ID providers MUST NOT collapse into ""
    expect(snap.register.tables["b_05.01"][0].providerId).not.toBe(
      snap.register.tables["b_05.01"][1].providerId,
    );
    expect(snap.register.tables["b_02.02"][0].serviceCode).toBe("eba_TA:S07");
    expect(snap.register.tables["b_02.02"][1].serviceCode).toBe("eba_TA:S19");
    expect(snap.intakeReport.unresolvedDecisions.some((a) => a.category === "date_format")).toBe(true);
  });

  it("rejects hostile .xlsx inputs (macro .xlsm, XML DTD/ENTITY, path traversal)", async () => {
    await expect(ingestFile(new Uint8Array([0x50, 0x4b, 0x03, 0x04]), "macros.xlsm")).rejects.toThrow(
      XlsxSecurityError,
    );

    const dtdZip = zipSync({
      "xl/workbook.xml": strToU8('<!DOCTYPE foo [<!ENTITY xxe "boom">]><workbook/>'),
    });
    await expect(parseXlsx(dtdZip)).rejects.toThrow(/DTD|ENTITY/i);

    const travZip = zipSync({
      "../evil.xml": strToU8("<a/>"),
      "xl/workbook.xml": strToU8("<workbook/>"),
    });
    await expect(parseXlsx(travZip)).rejects.toThrow(/traversal/i);
  });

  it("handles POST /api/ingest with multipart FormData .xlsx upload", async () => {
    const xlsxBytes = buildXlsx([
      {
        name: "Contracts",
        headers: ["Contract Ref", "Vendor Name", "HQ Country", "Annual Expense", "Currency", "Service"],
        rows: [["C-1", "Nordic Cloud AB", "Sweden", "50000", "EUR", "AWS IaaS"]],
      },
    ]);
    const fd = new FormData();
    fd.append(
      "file",
      new Blob([xlsxBytes], {
        type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
      }),
      "nordic.xlsx",
    );
    const resp = await exports.default.fetch(`${ORIGIN}/api/ingest`, {
      method: "POST",
      headers: { Origin: ORIGIN, "X-PiStack-Internal": "1" },
      body: fd,
    });
    expect(resp.status).toBe(200);
    const body = (await resp.json()) as any;
    expect(body.intakeReport.sourceKind).toBe("xlsx");
    expect(body.register.tables["b_05.01"][0].country).toBe("eba_GA:SE");
    expect(body.register.tables["b_02.02"][0].serviceCode).toBe("eba_TA:S17");
  });
});

describe("Pillar 2: Agent auth, isolation, bounded state & atomic cross-table patches", () => {
  it("blocks unauthorized, cross-origin, and non-dora-agent /agents/* routes", async () => {
    // Attempt to reach DORA_DO via /agents/*
    const r1 = await exports.default.fetch(`${ORIGIN}/agents/dora-workspace-do/test-id`, {
      headers: { Origin: ORIGIN },
    });
    expect(r1.status).toBe(403);

    // Valid session ID syntax but missing cookie
    const fakeId = "a".repeat(48);
    const r2 = await exports.default.fetch(`${ORIGIN}/agents/dora-agent/${fakeId}`, {
      headers: { Origin: ORIGIN },
    });
    expect(r2.status).toBe(401);

    // Cross-origin request
    const r3 = await exports.default.fetch(`${ORIGIN}/agents/dora-agent/${fakeId}`, {
      headers: { Origin: "https://evil.example" },
    });
    expect(r3.status).toBe(403);
  });

  it("issues signed HttpOnly session cookie, persists register across reload, and wipes on DELETE", async () => {
    const sResp = await exports.default.fetch(`${ORIGIN}/api/agent/session`, {
      method: "POST",
      headers: { Origin: ORIGIN },
    });
    expect(sResp.status).toBe(200);
    const cookie = sResp.headers.get("set-cookie") || "";
    expect(cookie).toContain("__Host-cd_agent_sess=");
    expect(cookie).toContain("HttpOnly");
    expect(cookie).toContain("SameSite=Strict");
    const { sessionId } = (await sResp.json()) as { sessionId: string };
    expect(sessionId).toMatch(/^[a-f0-9]{48}$/);

    // Sync register via DO RPC & check GET /api/agent/register restores it
    const stub = env.DORA_AGENT.getByName(sessionId);
    const reg = sample(0, "DE");
    const synced = await stub.syncRegister({
      register: reg,
      sourceFilename: "berlin.xlsx",
      sourceKind: "xlsx",
      replace: true,
    });
    expect(synced.revision).toBe(1);

    // Optimistic concurrency: stale expectedRevision must return conflict
    const staleRes = await stub.syncRegister({
      register: reg,
      expectedRevision: 0,
      replace: false,
    });
    expect("conflict" in staleRes && staleRes.conflict).toBe(true);

    const cookiePair = cookie.split(";")[0];
    const restoreResp = await exports.default.fetch(`${ORIGIN}/api/agent/register`, {
      headers: { Cookie: cookiePair },
    });
    expect(restoreResp.status).toBe(200);
    const restored = (await restoreResp.json()) as any;
    expect(restored.hasRegister).toBe(true);
    expect(restored.revision).toBe(1);
    expect(restored.registerDigest).toBe(canonicalRegisterDigest(reg));

    // Delete workspace
    const delResp = await exports.default.fetch(`${ORIGIN}/api/agent/session`, {
      method: "DELETE",
      headers: { Origin: ORIGIN, Cookie: cookiePair },
    });
    expect(delResp.status).toBe(200);
    expect(delResp.headers.get("set-cookie")).toContain("Max-Age=0");
    const afterDel = await stub.getRegister();
    expect(afterDel).toBeNull();
  });

  it("preserves archive failures (DORA-05) even after an unrelated register edit", async () => {
    const { base64 } = sampleZip(true);
    const zipBytes = Uint8Array.from(atob(base64), (c) => c.charCodeAt(0));
    const snap = await ingestFile(zipBytes, "WRONG_FILENAME.zip");
    expect(snap.archiveFindings.some((f) => f.id === "DORA-05")).toBe(true);
    expect(snap.verification.valid).toBe(false);

    // Edit an unrelated field via simulatePatch — DORA-05 MUST persist!
    const sim = simulatePatch(
      snap.register,
      [
        {
          op: "update_contract_terms",
          contractRef: "ICT-1",
          noticePeriodDays: 120,
        },
      ],
      snap.archiveFindings,
    );
    expect(sim.afterErrors).toBeGreaterThanOrEqual(1);
    const reVerified = verify(sim.register, snap.archiveFindings);
    expect(reVerified.errors.some((e) => e.id === "DORA-05")).toBe(true);
  });

  it("detects PK collisions on provider identity merge", () => {
    const reg = sample(0, "DE");
    const p0 = reg.tables["b_05.01"][0].providerId;
    const p1 = reg.tables["b_05.01"][1].providerId;
    const sim = simulatePatch(reg, [
      {
        op: "update_provider_identity",
        currentProviderId: p0,
        newProviderId: p1,
      },
    ]);
    expect(sim.conflict).toMatch(/Primary key collision/i);
  });
});

describe("Pillar 3: Injection-safe, financially accurate deliverables", () => {
  it("neutralizes spreadsheet formula injection, avoids contract spend double-counting, and handles >500 contracts & findings", async () => {
    const reg = sample(0, "DE");
    // Inject formula-like text into provider legalName
    reg.tables["b_05.01"][0].legalName = "=CMD|' /C calc'!A0";
    // Add a second service line on ICT-1 so ICT-1 has 2 service lines (must NOT double-count 42000!)
    reg.tables["b_02.02"].push({
      ...reg.tables["b_02.02"][0],
      serviceCode: "eba_TA:S18",
    });

    const wbBytes = buildReadinessWorkbook(reg);
    const files = unzipSync(wbBytes);
    const contractsXml = new TextDecoder().decode(files["xl/worksheets/sheet4.xml"]);
    const execXml = new TextDecoder().decode(files["xl/worksheets/sheet1.xml"]);

    // Untrusted formula text MUST be emitted as inlineStr, NEVER <f>
    expect(contractsXml).toContain('t="inlineStr"><is><t xml:space="preserve">=CMD|');
    expect(contractsXml).not.toContain("<f>=CMD");
    // Executive Summary uses exact 30-row Rule Matrix COUNTIF
    expect(execXml).toContain("30-COUNTIF(&apos;Rule Matrix&apos;!D2:D31,&quot;error&quot;)");
    // Unique contract spend total: 42000 + 38000 + 20000 = 100000 (not 142000!)
    expect(execXml).toContain("<v>100000</v>");

    // >500 contracts & >500 findings regression test
    const big = normalize(JSON.parse(JSON.stringify(sample(0, "DE"))));
    for (let i = 4; i <= 520; i++) {
      big.tables["b_02.01"].push({
        contractRef: `ICT-${i}`,
        arrangementType: "eba_CO:x1",
        overarchingRef: "",
        currency: "eba_CU:EUR",
        annualExpense: "1000",
      });
    }
    const bigV = verify(big);
    expect(bigV.totalErrors).toBeGreaterThan(500);
    expect(bigV.truncated).toBe(true);
    const bigWb = buildReadinessWorkbook(big, bigV);
    const bigExecXml = new TextDecoder().decode(unzipSync(bigWb)["xl/worksheets/sheet1.xml"]);
    // Dynamically sized range E2:E521 (NOT hardcoded E2:E501!)
    expect(bigExecXml).toContain("SUM(&apos;ICT Contracts&apos;!E2:E521)");
    expect(bigExecXml).toContain("COUNTA(&apos;ICT Contracts&apos;!A2:A521)");
  });

  it("breaks down mixed-currency contracts via SUMIF instead of summing across currencies", () => {
    const reg = sample(0, "DE");
    reg.tables["b_02.01"][1].currency = "eba_CU:USD";
    const wbBytes = buildReadinessWorkbook(reg);
    const execXml = new TextDecoder().decode(unzipSync(wbBytes)["xl/worksheets/sheet1.xml"]);
    expect(execXml).toContain("Mixed currencies");
    expect(execXml).toContain("SUMIF(&apos;ICT Contracts&apos;!F2:F4,&quot;EUR&quot;");
    expect(execXml).toContain("SUMIF(&apos;ICT Contracts&apos;!F2:F4,&quot;USD&quot;");
  });

  it("generates XSS-safe Pre-Filing Readiness & Internal Review Record with 3 digests and restrictive CSP", async () => {
    const reg = sample(0, "DE");
    reg.tables["b_01.01"][0].name = '<img src=x onerror=alert("xss")> Bank AG';
    const resp = await worker.fetch(new Request(`${ORIGIN}/api/deliverables/review-record`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Origin: ORIGIN, Authorization: "Bearer unit-key" },
      body: JSON.stringify({
        register: reg,
        meta: { sourceDigest: "abc123", packageDigest: "def456" },
      }),
    }), { ...env, PRO_KEY: "unit-key" }, createExecutionContext());
    expect(resp.status).toBe(200);
    expect(resp.headers.get("content-security-policy")).toBe(
      "default-src 'none'; style-src 'unsafe-inline'",
    );
    const html = await resp.text();
    expect(html).toContain("DORA Register Pre-Filing Readiness &amp; Internal Review Record");
    expect(html).not.toContain("<script");
    expect(html).not.toContain("<img src=x");
    expect(html).toContain("&lt;img src=x onerror=alert(&quot;xss&quot;)&gt; Bank AG");
    expect(html).toContain("abc123");
    expect(html).toContain("def456");
  });

  it("separates internal owner actions from external vendor chase emails and respects 9999-12-31 audit sentinel", () => {
    const reg = sample(0, "DE");
    // Remove b_07.01 for ICT-1 (critical function) -> internal owner action
    reg.tables["b_07.01"] = reg.tables["b_07.01"].filter((a) => a.contractRef !== "ICT-1");
    // Set 9999-12-31 sentinel on ICT-2 -> should NOT trigger overdue audit warning
    const ass2 = reg.tables["b_07.01"].find((a) => a.contractRef === "ICT-2")!;
    ass2.lastAudit = "9999-12-31";
    const v = verify(reg);
    expect(v.warnings.some((w) => w.id === "DORA-26")).toBe(false);

    const pack = buildEvidenceChasePack(reg, v);
    expect(pack.requests.some((r) => r.party === "internal" && r.contractRefs.includes("ICT-1"))).toBe(true);
    expect(pack.markdown).toContain("## Internal Entity Owner Actions");
  });
});

describe("Codex R1 regression suite: routed history, provenance, patching, identifiers & chunking", () => {
  it("routes authenticated /agents/dora-agent/:id/get-messages cleanly (HTTP 200, mutable headers)", async () => {
    const sResp = await exports.default.fetch(`${ORIGIN}/api/agent/session`, {
      method: "POST",
      headers: { Origin: ORIGIN },
    });
    const cookiePair = (sResp.headers.get("set-cookie") || "").split(";")[0];
    const { sessionId } = (await sResp.json()) as { sessionId: string };

    const histResp = await exports.default.fetch(
      `${ORIGIN}/agents/dora-agent/${sessionId}/get-messages`,
      { headers: { Origin: ORIGIN, Cookie: cookiePair } },
    );
    expect(histResp.status).toBe(200);
    expect(histResp.headers.get("x-content-type-options")).toBe("nosniff");
    const msgs = await histResp.json();
    expect(Array.isArray(msgs)).toBe(true);
  });

  it("treats identical register sync as idempotent (no revision bump) and preserves Unicode across base64 chunking", async () => {
    const sessionId = "b".repeat(48);
    const stub = env.DORA_AGENT.getByName(sessionId);
    const reg = sample(0, "DE");
    reg.tables["b_05.01"][0].legalName = "München Cloud GmbH — 東京 🇪🇺";
    const expectedDigest = canonicalRegisterDigest(reg);

    const r1 = await stub.syncRegister({ register: reg, replace: true });
    expect("revision" in r1 && r1.revision).toBe(1);

    const r2 = await stub.syncRegister({ register: reg, replace: false });
    expect("revision" in r2 && r2.revision).toBe(1);
    expect("idempotent" in r2 && r2.idempotent).toBe(true);

    const loaded = await stub.getRegister();
    expect(loaded?.registerDigest).toBe(expectedDigest);
    expect(loaded?.register.tables["b_05.01"][0].legalName).toBe("München Cloud GmbH — 東京 🇪🇺");
  });

  it("preserves duplicate ZIP parameter DORA-03 through ingestFile and retains archiveFindings across /api/extract", async () => {
    const { filename, base64 } = sampleZip(true);
    const files = unzipSync(Uint8Array.from(atob(base64), (c) => c.charCodeAt(0)));
    const origParams = new TextDecoder().decode(files["reports/parameters.csv"]);
    files["reports/parameters.csv"] = strToU8(origParams + "decimalsMonetary,0\r\n");
    const dupZip = zipSync(files);

    const snap = await ingestFile(dupZip, filename);
    expect(snap.archiveFindings.some((f) => f.id === "DORA-03")).toBe(true);
    expect(snap.verification.valid).toBe(false);

    // Re-checking edited register via /api/extract with archiveFindings must keep DORA-03!
    const resp = await exports.default.fetch(`${ORIGIN}/api/extract`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Origin: ORIGIN },
      body: JSON.stringify({
        text: JSON.stringify(snap.register) + "   ",
        archiveFindings: snap.archiveFindings,
      }),
    });
    expect(resp.status).toBe(200);
    const body = (await resp.json()) as any;
    expect(body.valid).toBe(false);
    expect(body.errors.some((e: any) => e.id === "DORA-03")).toBe(true);
  });

  it("does NOT fabricate affirmative exitPlan/substitutability when omitted in upsert_critical_assessment", () => {
    const reg = sample(0, "DE");
    reg.tables["b_07.01"] = [];
    const line = reg.tables["b_02.02"][0];
    const sim = simulatePatch(reg, [
      {
        op: "upsert_critical_assessment",
        contractRef: line.contractRef,
        providerId: line.providerId,
        serviceCode: line.serviceCode,
      },
    ]);
    const created = sim.register.tables["b_07.01"][0];
    expect(created.exitPlan).toBe("");
    expect(created.substitutability).toBe("");
    expect(created.lastAudit).toBe("");
    expect(sim.afterErrors).toBeGreaterThan(0);
  });

  it("rejects maintaining-entity LEI collision in both row orderings and scopes service remap to provider subtree", () => {
    const groupReg = sample(1, "NL");
    const lei0 = groupReg.tables["b_01.02"][0].entityLei;
    const lei1 = groupReg.tables["b_01.02"][1].entityLei;

    // Ordering 1: maintaining entity at index 0, target at index 1
    const sim1 = simulatePatch(groupReg, [{ op: "update_maintaining_entity", entityLei: lei1 }]);
    expect(sim1.conflict).toMatch(/already exists/i);

    // Ordering 2: swap rows so target is at index 0, maintaining entity at index 1
    const swapped = normalize(JSON.parse(JSON.stringify(groupReg)));
    swapped.tables["b_01.02"] = [swapped.tables["b_01.02"][1], swapped.tables["b_01.02"][0]];
    const sim2 = simulatePatch(swapped, [{ op: "update_maintaining_entity", entityLei: lei1 }]);
    expect(sim2.conflict).toMatch(/already exists/i);
    expect(lei0).not.toBe(lei1);

    // Multi-provider service remap must NOT alter unrelated provider's b_05.02 row
    const multi = normalize(JSON.parse(JSON.stringify(sample(0, "DE"))));
    const p0 = multi.tables["b_05.01"][0].providerId;
    const p1 = multi.tables["b_05.01"][1].providerId;
    const sc = multi.tables["b_02.02"][0].serviceCode;
    multi.tables["b_05.02"].push({
      contractRef: "ICT-1",
      serviceCode: sc,
      providerId: p1,
      idType: ID_TYPES.LEI,
      rank: "1",
      recipientId: "",
      recipientType: "",
    });
    const remap = simulatePatch(multi, [
      {
        op: "map_service_code",
        contractRef: "ICT-1",
        currentServiceCode: sc,
        newServiceCode: "eba_TA:S17",
        providerId: p0,
      },
    ]);
    const p1Chain = remap.register.tables["b_05.02"].find(
      (x) => x.contractRef === "ICT-1" && x.providerId === p1,
    );
    expect(p1Chain?.serviceCode).toBe(sc);
  });

  it("preserves explicit Passport idType, aggregates repeated provider contract spend, suppresses incomplete currency total, and discloses >100 omitted findings in review record", async () => {
    const csv = [
      "Contract Ref,Vendor Name,Provider ID,ID Type,Provider Type,HQ Country,Currency,Annual Expense,Service",
      "C-1,Jane Consultant,PASS998877,eba_qCO:qx2005,eba_CT:x213,DE,EUR,30000,S15",
      "C-2,Jane Consultant,PASS998877,eba_qCO:qx2005,eba_CT:x213,DE,EUR,50000,S15",
    ].join("\n");
    const snap = await ingestFile(new TextEncoder().encode(csv), "natural.csv");
    expect(snap.register.tables["b_05.01"][0].idType).toBe(ID_TYPES.PASSPORT);
    expect(snap.register.tables["b_05.01"][0].annualExpense).toBe("80000");

    // Missing currency suppresses consolidated workbook total
    const missingCcy = normalize(JSON.parse(JSON.stringify(sample(0, "DE"))));
    missingCcy.tables["b_02.01"][0].currency = "";
    const wb = buildReadinessWorkbook(missingCcy);
    const execXml = new TextDecoder().decode(unzipSync(wb)["xl/worksheets/sheet1.xml"]);
    expect(execXml).toContain("consolidated total suppressed");

    // Review record with >500 findings explicitly discloses omission count (while 105-finding registers show ALL 105!)
    const big = normalize(JSON.parse(JSON.stringify(sample(0, "DE"))));
    for (let i = 4; i <= 520; i++) {
      big.tables["b_02.01"].push({
        contractRef: `ICT-${i}`,
        arrangementType: "eba_CO:x1",
        overarchingRef: "",
        currency: "eba_CU:EUR",
        annualExpense: "1000",
      });
    }
    const bigV = verify(big);
    const html = buildInternalReviewRecord(big, bigV);
    expect(html).toMatch(/showing first 500, \d+ omitted/);
  });
});
