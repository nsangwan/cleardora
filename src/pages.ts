import {
  BILLING_CURRENCIES,
  FILING_URL,
  ADVISOR_URL,
} from "./upgrade";

export const base = "https://cleardora.pistacks.com";
const localPages: Record<string, { title: string; cc: string; intro: string }> =
  {
    "/acpr-france-dora-xbrl-csv": {
      title: "ACPR OneGate France DORA RoI xBRL-CSV ZIP validator",
      cc: "FR",
      intro:
        "Review the 31 December 2026 French sample or upload your OneGate ZIP. Check the FR filename, filing indicators and headers for empty tables before submission to ACPR.",
    },
    "/fma-austria-dora-register": {
      title:
        "FMA Austria Incoming Platform DORA Register of Information checker",
      cc: "AT",
      intro:
        "Review a Vienna payment institution’s 31 December 2026 Informationsregister. Match ICT contracts to critical functions and trace subcontractor ranks before preparing your FMA Incoming Platform upload.",
    },
    "/fsma-belgium-dora-roi": {
      title: "FSMA / NBB Belgium DORA RoI & LEI MOD 97-10 validator",
      cc: "BE",
      intro:
        "Check Belgian entity and provider LEIs against MOD 97-10. The 31 December 2026 Brussels example uses NBB. Confirm your supervisor and filing channel before submitting to FSMA or NBB.",
    },
  };
const advisory = "/b2b-advisory-api";
export const routes: Record<string, string> = {
  "/": "EU DORA Register of Information Checker & xBRL-CSV Builder",
  "/dora-xbrl-csv-validator": "Free EBA 4.0 xBRL-CSV ZIP & CSV Validator",
  "/bafin-mvp-dora-roi-validator": "BaFin MVP DORA RoI Checker & ZIP Builder",
  "/dnb-mydnb-dora-xbrl-csv": "DNB MyDNB DORA Register ZIP Builder",
  "/cbi-ireland-dora-register": "Central Bank of Ireland DORA RoI Validator",
  "/cssf-luxembourg-dora-roi": "CSSF Luxembourg DORA xBRL-CSV Builder",
  "/lei-mod97-checksum-validator": "ISO 17442 LEI MOD 97-10 Validator",
  ...Object.fromEntries(
    Object.entries(localPages).map(([path, config]) => [path, config.title]),
  ),
  [advisory]: "White-label DORA REST API & MCP for EU advisory teams",
  "/pricing": "Pricing",
  "/docs": "Documentation",
  "/privacy": "Privacy",
  "/security": "Security and data handling",
  "/terms": "Terms of use",
};
export function badge(period: string | null) {
  return `<svg xmlns="http://www.w3.org/2000/svg" width="359" height="26" role="img" aria-label="DORA RoI EBA 4.0"><rect width="359" height="26" rx="5" fill="#0f2942"/><rect x="135" width="120" height="26" fill="${period ? "#165b33" : "#596979"}"/><g font-family="Verdana,sans-serif" font-size="12" text-anchor="middle" fill="white" y="17"><text x="67" y="17">DORA RoI EBA 4.0</text><text x="195" y="17">${period ? "30/30 Verified" : "Unverified"}</text><text x="306" y="17">${period || "—"}</text></g></svg>`;
}
const supplier = `<form id="supplier" class="panel"><h2>ICT provider details</h2><p>Review before submitting. This link can be used once.</p>${Object.entries(
  {
    legalName: "Legal name",
    lei: "Provider LEI",
    parentLei: "Ultimate parent LEI (optional)",
    country: "HQ country",
    locationOfDataStorage: "Storage country",
    locationOfDataProcessing: "Processing country",
  },
)
  .map(
    ([name, label]) =>
      `<label>${label}<input name="${name}" ${name === "parentLei" ? "" : "required"} placeholder="${name === "country" || name.startsWith("location") ? "eba_GA:DE" : ""}"></label>`,
  )
  .join(
    "",
  )}<output id="checksum"></output><label>Rank 2 subcontractors, one per line<textarea name="sub" placeholder="Legal name | LEI | eba_GA:IE"></textarea></label><button>Submit details</button><output id="notice"></output></form>`;
function wiseInvoicePanel(open = false) {
  const options = BILLING_CURRENCIES.map(
    (ccy) => `<option value="${ccy}">${ccy}</option>`,
  ).join("");
  return `<details id="wise-invoice-panel" class="wise-panel"${open ? " open" : ""}><summary id="wise-invoice-toggle" data-upgrade-cta="wise_invoice_toggle" data-upgrade-tier="wise_invoice">Need a Wise B2B invoice? Request billing in EUR, GBP, USD or CAD</summary><form id="wise-invoice-form" class="wise-form"><p>We issue a Wise Business invoice payable by SEPA, Faster Payments, ACH or EFT within one business day.</p><div class="wise-row"><label>Work email<input id="lead-email" name="email" type="email" required autocomplete="email" placeholder="compliance@entity.eu"></label><label>Entity or advisory firm<input id="lead-company" name="company" type="text" required maxlength="120" autocomplete="organization" placeholder="Acme Financial Services GmbH"></label></div><div class="wise-row"><label>Plan<select id="lead-plan" name="plan"><option value="filing">2027 Filing Pass · $199</option><option value="group">Advisor / Group · $499</option><option value="pro">Pro subscription</option><option value="advisory">Multi-entity advisory</option><option value="enterprise">Enterprise · custom</option></select></label><label>Billing currency<select id="lead-currency" name="currency">${options}</select></label></div><label>Notes (optional)<textarea id="lead-notes" name="notes" rows="2" maxlength="1000" placeholder="Entity count, NCA portal (BaFin, CSSF, CBI, ACPR), or billing contact"></textarea></label><input type="text" name="website" tabindex="-1" autocomplete="off" aria-hidden="true" class="hp-field"><div class="wise-actions"><button type="submit" id="lead-submit">Request Wise invoice</button><output id="lead-status" role="status" aria-live="polite"></output></div></form></details>`;
}
const specimenCard = `<aside class="specimen" aria-label="EBA DORA Framework 4.0 NCA Portal Rejection Specimen">
<div class="specimen-bar"><span class="specimen-code">SUPERVISORY DOSSIER · EBA DORA 4.0 RoI</span><span class="specimen-stamp">3 NCA PORTAL BLOCKS</span></div>
<div class="specimen-body">
<div class="spec-item spec-crimson"><div class="spec-head"><span class="spec-rule">EBA-808 · reports/b_01.03.csv</span><span class="spec-tag tag-crimson">EMPTY TABLE OMITTED</span></div><p>Unpopulated branch table deleted from ZIP — BaFin MVP, ACPR OneGate, and CSSF reject archives missing header-only CSVs.</p></div>
<div class="spec-item spec-crimson"><div class="spec-head"><span class="spec-rule">EBA-330 / DORA-01 · reports/b_02.03.csv</span><span class="spec-tag tag-crimson">UTF-8 BOM (EF BB BF)</span></div><p>Spreadsheet export prepended a 3-byte BOM that corrupts column <code>c0010</code> and fails xBRL-CSV ingestion.</p></div>
<div class="spec-item spec-brass"><div class="spec-head"><span class="spec-rule">DORA-10 &amp; DORA-22 · b_05.01 / b_05.02</span><span class="spec-tag tag-brass">LEI &amp; RANK-3 ORPHAN</span></div><p>ICT provider LEI fails ISO 17442 MOD 97-10 (<code>…00</code>) and Rank 3 subcontractor lacks a Rank 2 recipient link.</p></div>
</div>
<div class="specimen-foot"><span>15 EBA 4.0 Templates</span><span>Zero-Retention Pre-Flight (&lt;1s)</span></div>
</aside>`;
const priceFeedback = `<details class="price-feedback">
<summary>Need a lower price? Tell us what's fair.</summary>
<form id="price-feedback" aria-label="Price feedback" method="post" action="/api/price-feedback">
<label for="price-email">Email</label>
<input id="price-email" type="email" name="email" autocomplete="email" maxlength="254" pattern=".+@.+[.].+" required>
<label for="price-note">What would you pay, or what was missing? (optional)</label>
<input id="price-note" name="note" maxlength="1000">
<button type="submit">Send feedback</button>
</form>
<output id="price-status" role="status"></output>
</details>`;

export function page(path: string, live: boolean, invoiceOnly = false) {
  const portal = path === "/supplier",
    title = routes[path] || "Secure supplier intake",
    local = localPages[path],
    sampleLei = path.startsWith("/lei-") || local?.cc === "BE",
    checkoutUrl = FILING_URL;
  const filing = invoiceOnly ? "#wise-invoice-panel" : FILING_URL;
  const advisor = invoiceOnly ? "#wise-invoice-panel" : ADVISOR_URL;
  const passLinks = `<div class="pass-links"><a class="primary-pass" referrerpolicy="origin" href="${filing}" data-upgrade-cta="hero" data-upgrade-tier="pass199">2027 Filing Pass · $199 once for 1 LEI ↗</a><a class="advisor-pass" referrerpolicy="origin" href="${advisor}" data-upgrade-tier="advisor499">Advisor / Group · $499 once ↗</a></div>`;
  const checkoutBanner = portal
    ? ""
    : `<section id="checkout-success-banner" class="banner-success" role="status" aria-live="polite" hidden><div><strong>Activate your ClearDORA license</strong><p id="payment-status">Checking for payment confirmation from Polar…</p><a href="/pricing#receipt">Recover a Polar receipt</a> · <a href="/pricing#wise-invoice-panel">Wise B2B invoice</a><p>${path === "/pricing" ? "Check your Polar receipt email for your license key and enter it in the Polar license form below to unlock ZIP exports." : 'Check your Polar receipt email for your license key, then enter it on <a href="/pricing#license">Pricing</a> to unlock ZIP exports.'}</p></div><button type="button" id="checkout-success-dismiss" class="secondary">Dismiss</button></section>`;
  const info: Record<string, string> = {
    [advisory]: `<section class="panel"><h2>Prepare 10–100 financial entity filings for Q1 2027</h2><p>EU DORA law firms, Big-4 advisory teams and RegTechs can embed ClearDORA checks in a client portal and keep their own review and sign-off process.</p><ol><li>Send each client register to <code>POST /api/validate</code> or call <code>validate_dora_roi</code> via <code>/mcp</code>. Route errors by template, row and field.</li><li>Collect missing ICT details with zero-login supplier links. Keep independent clients separate and consolidate entities within each reporting group.</li><li>After review, use <code>POST /api/compile</code> or <code>compile_dora_xbrl_csv</code> to build a 15-template ZIP. Return the package and SHA-256 digest to the client for filing.</li></ol><a href="/docs">Explore the REST and MCP tools →</a></section>
<div class="grid"><section class="panel"><h2>Advisor / Group Pass</h2><p>Unlimited exports for up to 10 LEIs for 12 months. No auto-renewal.</p><a referrerpolicy="origin" href="${advisor}" data-upgrade-cta="advisory" data-upgrade-tier="advisor499">Get the $499 pass →</a></section><section class="panel"><h2>Multi-entity advisory license</h2><p>Discuss white-label use, client volumes and access for your practice. Include your expected filing count and integration needs.</p><a href="mailto:hello@pistacks.com?subject=ClearDORA%20advisory%20license">Contact the advisory team →</a></section></div>`,
    "/pricing": `<div class="grid plans"><section class="panel featured"><small>1 LEI</small><h2>One-Time Filing Pass</h2><p class="amount">$199 <span>one-time</span></p><p>For one reporting entity. Unlimited EBA 4.0 validations and xBRL-CSV ZIP exports for 12 months. No auto-renewal.</p>${invoiceOnly ? "<p>Card checkout is unavailable. Request a Wise B2B invoice below.</p>" : `<a class="primary-pass" referrerpolicy="origin" href="${filing}" data-upgrade-cta="pricing" data-upgrade-tier="pass199">Get the $199 Filing Pass ↗</a>`}${priceFeedback}</section>
<section class="panel"><small>UP TO 10 LEIs</small><h2>Advisor / Group Pass</h2><p class="amount">$499 <span>one-time</span></p><p>For groups and client filings. Unlimited EBA 4.0 validations and xBRL-CSV ZIP exports for 12 months. No auto-renewal.</p><a class="advisor-pass" referrerpolicy="origin" href="${advisor}" data-upgrade-tier="advisor499">Get the $499 Advisor Pass ↗</a></section></div>
<section class="panel"><h2 id="receipt">Already purchased?</h2>
<p>Use the order ID from your Polar receipt to check payment. <a href="https://polar.sh/pistack/portal">Recover your license in the Polar customer portal</a> using your purchase email.</p>
<form id="receipt-form" method="post" action="/api/v1/receipt"><label>Polar order ID<input name="orderId" required maxlength="36" autocomplete="off"></label><button>Check receipt</button><output role="status" id="receipt-status"></output></form><form id="license"><label>Polar license<input type="password" required></label><button>Validate license</button><output id="notice"></output></form>${wiseInvoicePanel(invoiceOnly)}</section>`,
    "/docs": `<section class="panel"><h2>Prepare a register</h2><p>Load a fictional sample to inspect the JSON. Replace all sample values before use. Import one service per row with the <a href="/template.csv">CSV template</a>. The importer assumes standalone contracts, direct providers and signing parties. Review these assumptions and add assessments in JSON. AI results require human review.</p><h3>Reporting profile</h3><p>The 30 ClearDORA checks cover selected requirements. A green result means no blocking findings in this profile. Checks on structured input assume standard package formatting. Dates use YYYY-MM-DD. Enter RTO and RPO in minutes. Exports round positive targets up to whole hours and preserve zero for undefined targets. ZIP imports convert hours to minutes. Compare spend in one currency. Sample service assignments are illustrative. Confirm service classifications, recovery units, supervisor and deadlines independently.</p><p>Exports use DORA010000, decimalsMonetary 0 and root-level META-INF and reports. The <a href="https://www.eba.europa.eu/activities/direct-supervision-and-oversight/digital-operational-resilience-act/preparation-dora-application">EBA sample</a> uses DORA010100, a wrapper directory and different precision. Check your portal before filing. The importer accepts eba_ZZ:S01–S19 and emits eba_TA codes. Use published branch and criticality members.</p><h3>API and MCP</h3><p>GET /api/sample returns the JSON for POST /api/validate and /api/compile. POST ZIP bytes to /api/validate-zip?filename=… . Connect your MCP client to https://cleardora.pistacks.com/mcp with optional Bearer license. <a href="/.well-known/mcp.json">Tool schemas</a></p></section>`,
    "/terms":
      '<section class="panel">Use authorized data only. You are responsible for checking accuracy, taxonomy and local portal requirements. ClearDORA does not file reports or provide legal advice. Pro activation is by agreement. Contact hello@pistacks.com.</section>',
    "/security": `<article class="panel security">
<h2>Checking a register</h2>
<p>Cloudflare processes uploads and pasted data. Standalone validation does not create a workspace. When you open the Filing Engineer, ClearDORA issues an authenticated, cookie-bound session that keeps your normalized register, revision history, and chat messages until you click Start fresh. Optional GLEIF lookups send only an LEI or legal entity name to the public GLEIF directory — never contract values or descriptions.</p>
<h2>ZIP files and sharing</h2>
<p>Browser exports and default API exports create a ZIP scheduled for deletion after 24 hours. Send the same Bearer license used for compilation when fetching the ZIP link. For an inline ZIP only, send <code>store: false</code> alongside <code>register</code> to <code>POST /api/compile</code>. This skips the download link and public badge.</p>
<p>Publishing a badge makes the reporting period visible by LEI. Single-use supplier links expire after seven days. The workspace keeps the register and answers until replacement or deletion. Contact <a href="mailto:hello@pistacks.com">hello@pistacks.com</a> for deletion.</p>
<h2>Access and billing</h2>
<p>This browser keeps your workspace key and license in session storage. Polar handles checkout and validates licenses. Pass exports reserve the reporting entities on first use. We retain order-specific LEI hashes to enforce the limit. We check signed billing events and retain order and access records to handle refunds and prevent duplicate counts. Wise B2B invoices are arranged by email.</p>
<h2>Requests and usage</h2>
<p>Checklist and invoice requests go to our team inbox. The checklist event contains no email or register data. Checkout exit feedback sends only a preset reason. Price feedback includes your email and any note you add. Usage limits use hashed network or license identifiers. Analytics and error reporting receive usage events and diagnostics.</p>
<a href="/">Back to the verifier →</a></article>`,
    "/privacy":
      '<section class="panel">We retain order-specific hashes of reporting LEIs on pass exports. Cloudflare processes registers and stores compiled ZIPs for 24 hours by default. Package downloads require the original license. We retain hashed checkout references for seven days and use hashed order and checkout IDs to check payment status. Opening the Filing Engineer creates a cookie-authenticated session that stores your register and chat history until you click Start fresh or request deletion. Optional GLEIF lookups query the public GLEIF API using only an LEI or legal name. Supplier invitations save the register and supplier answers until replaced or deleted, and links expire after seven days. The workspace key and license stay in this browser session. Polar validates configured licenses. Usage limits use hashed network or license identifiers. Analytics and error services receive events and rule messages. Optional badges publicly associate an LEI with a self-submitted preflight result. Contact hello@pistacks.com for deletion.</section>',
  };
  const heading =
    path === "/"
      ? "Check your DORA Register of Information before filing."
      : title;
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${title} | ClearDORA</title><meta name="description" content="${title}. Check 15 RoI templates, verify LEIs and prepare an EBA 4.0 xBRL-CSV ZIP.">${portal ? '<meta name="robots" content="noindex,nofollow">' : '<link rel="canonical" href="' + base + path + '">'}<link rel="icon" href="/favicon.png"><link rel="stylesheet" href="/style.css"><script defer src="/metrics.js"></script>${live ? '<script defer src="https://ops.pistacks.com/beacon.js" data-app="cleardora"></script>' : ""}<script defer src="/app.js"></script></head><body><header class="site-header"><nav><a class="brand" href="/"><img src="/logo.png" width="32" height="32" alt=""><span class="brand-copy"><span class="brand-name">ClearDORA</span><span class="brand-sub">EU DORA Register Check</span></span></a>${portal ? "" : '<a href="/">Check register</a><a href="/lei-mod97-checksum-validator">LEI check</a><a href="/docs">Docs</a><a href="/pricing">Pricing</a>'}</nav></header><main>${checkoutBanner}${
    portal
      ? ""
      : `<section class="panel exit" id="checkout-exit" hidden>
<h2>What stopped you at checkout?</h2>
<p>Checkout canceled. <a href="/pricing">Try again</a> · <a href="/pricing#wise-invoice-panel">Request a Wise B2B invoice</a> · <a href="/pricing#receipt">Recover a receipt</a></p>
<div class="choices"><button data-reason="price">Price</button><button data-reason="approval">Need team approval</button><button data-reason="feature">Missing feature</button><button data-reason="testing">Just testing</button><button id="skip-exit">Skip</button></div>
<output role="status"></output></section>`
  }<div class="hero"><div><small>EU DORA REGISTER OF INFORMATION · PRE-FILING CHECK</small><h1>${heading}</h1>${path === "/" ? `<p>Drop your register spreadsheet, CSV, or xBRL-CSV ZIP to catch missing tables, invalid vendor LEIs, and incomplete subcontractor links free.</p>
<details class="pricing-preview"><summary>Need to export the 15-template filing ZIP? One-time pass from $199</summary>
<a class="primary-pass" referrerpolicy="origin" href="${filing}" data-upgrade-cta="hero" data-upgrade-tier="pass199">Get the annual Filing Pass · $199 once ↗</a>
${priceFeedback}
<div class="terms">1 LEI · 12 months of exports · No auto-renewal</div>
</details>` : path === "/pricing" ? '<p><a href="/#drop">Check your ZIP or spreadsheet free →</a> Pay only when you export the filing ZIP.</p>' : portal || info[path] ? "" : `<p>${local ? local.intro : "Drop your register workbook, CSV, or xBRL-CSV ZIP to check all 15 templates, vendor LEIs, and subcontractor chains free before submitting to your national supervisor."}</p>
${sampleLei ? `<label for="lei">Quick single-LEI check</label><input id="lei" maxlength="20" placeholder="Paste a 20-character LEI" data-sample><output id="checksum" aria-live="polite"></output>` : `<details class="lei-drawer"><summary>Check a single 20-character LEI without uploading</summary><label for="lei">20-character LEI</label><input id="lei" maxlength="20" placeholder="Paste a 20-character LEI"><output id="checksum" aria-live="polite"></output></details>`}
<details class="pricing-preview"><summary>Need to export the 15-template filing ZIP? One-time pass from $199</summary><a id="jump" class="jump" href="#drop">Check your ZIP or spreadsheet free ↓</a>${passLinks}${priceFeedback}<div class="terms">1 LEI ($199) or up to 10 LEIs ($499 Advisor) · 12 months of exports · No auto-renewal</div></details>`}</div></div>
${
  portal
    ? supplier
    : info[path] ||
      `<div class="workspace-stack">
<section class="panel intake-panel">
<div class="tabs"><button id="uploadTab" aria-pressed="true">Upload file</button><button id="pasteTab">Paste from Excel / CSV / JSON</button><button id="vendorTab">Request vendor details</button></div>
<div id="upload"><label id="drop"><svg width="28" height="28" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6"><path d="M12 16V3m-6 6 6-6 6 6M4 14v5q0 2 2 2h12q2 0 2-2v-5"/></svg><b>Drop your register here or <u>choose a file</u></b>Excel (.xlsx), CSV, TSV, xBRL-CSV ZIP, or JSON · up to 8 MB<input type="file" accept=".xlsx,.csv,.tsv,.zip,.json" id="file"></label></div>
<div id="paste" hidden><textarea id="editor" aria-label="Paste rows from Excel, CSV, or register JSON" placeholder="Paste rows copied from Excel or Google Sheets, contract CSV, or register JSON…" spellcheck="false"></textarea><label><input id="ai" type="checkbox"> Extract from unstructured vendor contract text</label><button id="run">Check pasted register →</button></div>
<div id="vendor" hidden><label>Contract and service<select id="service"></select></label><button id="invite">Create private single-use vendor link</button><input aria-label="Invitation URL" readonly id="link" hidden><button id="refresh" class="secondary">Load vendor answers</button></div>
<div class="intake-sample-row">
  <button type="button" id="trySampleBtn" class="secondary">Try sample register</button>
  <details class="sample-picker">
    <summary>Other country or error samples &amp; CSV template</summary>
    <label for="preset">Sample scenario</label>
    <select id="preset" data-default="${local?.cc ?? (path.startsWith("/dnb") ? "1" : path.startsWith("/cbi") ? "IE" : path.startsWith("/cssf") ? "LU" : "0")}"><option value="0">Berlin Payment Institution · DE</option><option value="1">Amsterdam MiCA CASP · NL group</option><option value="3">Broken LEI and rank chain</option><option value="2">Broken spreadsheet draft</option><option value="zip">Empty header and BOM · ZIP</option><option value="IE">Dublin Payments · IE</option><option value="LU">Luxembourg Payments · LU</option><option value="FR">Paris Paiements · FR</option><option value="AT">Wien Zahlungsdienste · AT</option><option value="BE">Brussels Payments · BE</option></select>
    <a href="/template.csv" download>↓ Download CSV template</a>
  </details>
</div>
<output id="notice" role="status"></output></section>
<section class="panel result" id="resultPane" hidden><div class="between"><h2>Verification results</h2><div class="result-head-actions"><button type="button" id="openChat" class="secondary chat-toggle-btn">Ask Filing Engineer</button><small id="source">SAMPLE</small></div></div><div id="summary" aria-live="polite"></div><div id="intakeSummary" class="intake-box" hidden></div><div id="issues"></div><button id="repair" hidden>Fix missing header &amp; encoding and recheck</button>
<div class="primary-export-row"><button id="compile" disabled>↓ Build xBRL-CSV Filing ZIP</button><button type="button" id="dlWorkbook" class="secondary">↓ Readiness Workbook (Excel)</button></div>
<div id="download"></div>
<details class="more-deliverables" id="deliverables" hidden><summary>Vendor follow-up drafts, printable review record &amp; public badge option</summary><div class="deliverables-sub"><button type="button" id="dlChasePack" class="secondary">↓ Vendor Follow-Up Drafts</button><button type="button" id="dlReviewRecord" class="secondary">↓ Printable Pre-Filing Review Record</button></div><label><input type="checkbox" id="publish"> Publish a public LEI verification badge on export</label></details>
<div class="upsell" id="offer" hidden><p id="pitch"></p><p>Use your license as an API key. Each reporting LEI counts once, on first export.</p><div class="upsell-actions"><a id="upgrade" referrerpolicy="origin" href="${checkoutUrl}" data-upgrade-cta="post_run_filing" data-upgrade-tier="pass199">2027 Filing Pass · $199 once for 1 LEI ↗</a><a referrerpolicy="origin" href="${advisor}" data-upgrade-tier="advisor499">Advisor / Group · $499 once ↗</a><a href="/pricing#license">Activate a license</a><span class="upsell-note">Instant Polar license key by email, or request a Wise B2B invoice below.</span></div>${wiseInvoicePanel()}</div>
<details class="checks-drawer"><summary>All 30 checks and reporting scope</summary><p id="baseline"></p><div id="checks"></div></details></section></div>
${
  path === "/"
    ? `<details class="examples-drawer"><summary>Test a specific filing error scenario or request the 30-rule email checklist</summary><div class="examples" role="group" aria-label="Run a live example">
<button data-example="1">Valid multi-entity financial group<span>15 templates · ready to export</span></button>
<button data-example="3">Broken LEI &amp; subcontractor chain<span>Invalid LEI check digits &amp; missing vendor links</span></button>
<button data-example="zip">Missing empty-table CSV &amp; encoding issue<span>Auto-fix archive headers and recheck</span></button>
</div>
<div class="panel proof" style="margin-top:12px;">
<div><h2>30 checks across all 15 DORA templates</h2>
<p>Covers vendor LEI check digits, required empty-table headers, spreadsheet encoding cleanup, contract links, and subcontractor chains. <a href="/security">How we handle your data →</a></p></div>
<form id="checklist" method="post" action="/api/v1/email-capture">
<h2>Email me the 30-check preflight list</h2>
<label for="checklist-email">Work email</label><div class="capture-row"><input id="checklist-email" type="email" autocomplete="email" maxlength="254" required><button>Send checklist</button></div><output role="status"></output>
</form></div></details>`
    : ""
}
<section id="chatPanel" class="panel chat-panel" hidden><div id="dora-chat-mount"></div></section>`
}
<footer>ClearDORA by <a href="https://hub.pistacks.com">PiStacks</a> · <a href="/pricing">Pricing</a> · <a href="/docs">Docs</a> · <a href="/security">Security</a> · <a href="/privacy">Privacy</a> · <a href="/terms">Terms</a><details class="footer-more"><summary>National portal checkers &amp; data handling</summary><p>Pre-filing technical verification and xBRL-CSV packaging only (not legal advice; confirm supervisor rules before filing). Uploaded files are not stored by standalone checks; anonymized run summaries may be retained up to 30 days.</p><div class="footer-links">${Object.entries(
    routes,
  )
    .slice(1)
    .map(([p, t]) => '<a href="' + p + '">' + t + "</a>")
    .join(
      "",
    )}</div></details></footer></main></body></html>`;
}
