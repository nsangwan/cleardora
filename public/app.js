const $ = (id) => document.getElementById(id),
  notice = (s) => ($("notice").textContent = s);
function isInternal() {
  if (
    navigator.webdriver ||
    new URLSearchParams(location.search).get("internal") === "1"
  )
    return true;
  try {
    return localStorage.getItem("pistack_internal") === "1";
  } catch {
    return false;
  }
}
const BILLING_CURRENCIES = ["EUR", "GBP", "USD", "CAD"];
document.addEventListener(
  "click",
  (event) => {
    if (!isInternal()) return;
    const link = event.target?.closest?.("a[href]");
    if (
      link &&
      /^\/(?:api\/)?checkout\/(?:pro|filing-pass|advisor-pass)$/.test(
        link.pathname,
      )
    )
      link.search = "?internal=1";
  },
  true,
);
const checkoutQuery = new URLSearchParams(location.search);
const canceled = ["cancel", "canceled", "cancelled"].includes(checkoutQuery.get("checkout"));
async function checkReceipt(payload, output, retries = 0) {
  try {
    const { status } = await api("v1/receipt", payload);
    if (status === "pending" && retries && !$("checkout-success-banner").hidden) {
      setTimeout(() => checkReceipt(payload, output, retries - 1), 3000);
      return;
    }
    output.textContent = status === "paid"
      ? "Payment confirmed. Enter your Polar license to activate exports."
      : status === "refunded"
        ? "This payment was refunded."
        : "Payment not confirmed yet. Check your receipt or contact hello@pistacks.com before paying again.";
  } catch (error) {
    output.textContent = error.message || "Check your receipt in the Polar customer portal.";
  }
}
if ($("receipt-form")) $("receipt-form").onsubmit = (event) => {
  event.preventDefault();
  const output = $("receipt-status");
  output.textContent = "Checking receipt…";
  checkReceipt({ orderId: event.target.elements.orderId.value.trim() }, output);
};
if ($("checkout-success-banner")) {
  const banner = $("checkout-success-banner");
  const dismiss = $("checkout-success-dismiss");
  if (dismiss) dismiss.onclick = () => (banner.hidden = true);
  if (
    !canceled && (checkoutQuery.get("checkout") === "success" || checkoutQuery.has("checkout_id"))
  ) {
    banner.hidden = false;
    const checkoutId = checkoutQuery.get("checkout_id");
    checkReceipt(checkoutId ? { checkoutId } : {}, $("payment-status"), 5);
  }
}
let configLoaded = false;
function hydrateConversionConfig() {
  if (configLoaded || typeof fetch !== "function") return;
  configLoaded = true;
  Promise.resolve(fetch("/api/v1/config"))
    .then((resp) => (resp && resp.ok ? resp.json() : null))
    .then((cfg) => {
      if (!cfg) return;
      const currencyEl = $("lead-currency");
      if (
        currencyEl &&
        Array.isArray(cfg.currencies) &&
        cfg.currencies.length > 0 &&
        typeof currencyEl.replaceChildren === "function"
      ) {
        const current = currencyEl.value;
        currencyEl.replaceChildren(
          ...cfg.currencies.map((ccy) => new Option(ccy, ccy)),
        );
        if (cfg.currencies.includes(current)) currencyEl.value = current;
      }
    })
    .catch(() => {});
}
if ($("wise-invoice-form")) {
  const openInvoice = () => {
    if (location.hash === "#wise-invoice-panel") $("wise-invoice-panel").open = true;
  };
  openInvoice();
  window.addEventListener("hashchange", openInvoice);
  const leadForm = $("wise-invoice-form");
  const leadStatus = $("lead-status");
  const leadSubmit = $("lead-submit");
  if (!$("preset")) hydrateConversionConfig();
  leadForm.onsubmit = async (ev) => {
    ev.preventDefault();
    if (leadSubmit?.disabled) return;
    if (leadSubmit) leadSubmit.disabled = true;
    if (leadStatus) leadStatus.textContent = "Sending invoice request…";
    try {
      const fd = new FormData(leadForm);
      const headers = { "Content-Type": "application/json" };
      if (isInternal()) headers["X-PiStack-Internal"] = "1";
      const resp = await fetch("/api/v1/lead", {
        method: "POST",
        headers,
        body: JSON.stringify({
          email: String(fd.get("email") || "").trim(),
          company: String(fd.get("company") || "").trim(),
          plan: String(fd.get("plan") || "filing"),
          currency: String(fd.get("currency") || "EUR"),
          notes: String(fd.get("notes") || "").trim(),
          website: String(fd.get("website") || ""),
        }),
      });
      const data = await resp.json().catch(() => ({}));
      if (resp.ok && data.ok) {
        if (data.delivered && typeof leadForm.reset === "function")
          leadForm.reset();
        if (leadStatus)
          leadStatus.textContent =
            data.nextSteps || "Invoice request received.";
        return;
      }
      if (leadStatus) {
        leadStatus.textContent =
          data.error || "Could not submit invoice request. Check your entries.";
        if (data.mailtoHref) {
          leadStatus.append(" ");
          const a = document.createElement("a");
          a.href = data.mailtoHref;
          a.textContent = "Open pre-filled email to nitin@pistacks.com";
          leadStatus.append(a);
        }
      }
    } catch {
      if (leadStatus)
        leadStatus.textContent =
          "Network error sending request. Email nitin@pistacks.com directly.";
    } finally {
      if (leadSubmit) leadSubmit.disabled = false;
    }
  };
}
async function api(path, body, headers = {}) {
  if (isInternal()) headers["X-PiStack-Internal"] = "1";
  if (path !== "v1/receipt" && sessionStorage.license && !location.pathname.startsWith("/supplier/"))
    headers.Authorization = "Bearer " + sessionStorage.license;
  const response = await fetch(
    "/api/" + path,
    body === undefined
      ? { headers }
      : {
          method: "POST",
          headers: { "Content-Type": "application/json", ...headers },
          body: body instanceof File ? body : JSON.stringify(body),
        },
  );
  const data = await response.json();
  if (data?.error && !data.checks) throw Error(data.error);
  return data;
}
function action(id, fn, current = () => 0) {
  $(id).onclick = async (ev) => {
    ev.preventDefault();
    const started = current();
    $(id).disabled = true;
    notice("Working…");
    try {
      await fn();
      if (started === current() && $("notice").textContent === "Working…") notice("");
    } catch (e) {
      if (started === current()) notice(e.message);
    } finally {
      if (started === current()) $(id).disabled = false;
    }
  };
}
function checksum(input) {
  input.oninput = async (event) => {
    const lei = input.value.trim(),
      r = await api(
        "lei",
        { lei },
        event && lei.length === 20 && $("lei") ? {} : { "x-preview": "1" },
      );
    if (input.value.trim() === lei)
      $("checksum").textContent = r.valid
        ? "✓ Valid MOD 97-10 checksum"
        : r.expectedCheckDigits
          ? "Expected check digits " + r.expectedCheckDigits
          : "Enter 20 uppercase characters.";
  };
}
if ($("supplier")) {
  const form = $("supplier");
  checksum(form.elements.lei);
  form.onsubmit = async (ev) => {
    ev.preventDefault();
    const data = Object.fromEntries(new FormData(form));
    data.subcontractors = data.sub.trim()
      ? data.sub
          .trim()
          .split("\n")
          .map((s) => {
            const [legalName, lei, country] = s.split("|").map((v) => v.trim());
            return { legalName, lei, country };
          })
      : [];
    try {
      await api("v1" + location.pathname, data);
      form.textContent = "Details submitted. This link is now locked.";
    } catch (e) {
      notice(e.message);
    }
  };
}
if ($("license"))
  $("license").onsubmit = async (ev) => {
    ev.preventDefault();
    sessionStorage.license = ev.target.querySelector("input").value.trim();
    try {
      if ((await api("license", {})).pro)
        return notice("License active for this session.");
      delete sessionStorage.license;
      notice("License unavailable. Contact hello@pistacks.com for activation.");
    } catch (e) {
      notice(e.message);
    }
  };
if ($("preset")) {
  let register,
    isSample = true,
    mode = "upload",
    zip = null,
    archiveFindings = [],
    sourceFilename = "",
    sourceKind = "sample",
    sourceDigest = "",
    unresolvedCount = 0,
    workspaceRevision = 0,
    chatLoaded = false,
    sequence = 0;

  function revealResults() {
    if ($("resultPane")) $("resultPane").hidden = false;
  }
  if (!canceled && (checkoutQuery.get("checkout") === "success" || checkoutQuery.has("checkout_id"))) {
    revealResults();
  }

  function loadChatBundle() {
    if ($("chatPanel")) $("chatPanel").hidden = false;
    if (chatLoaded) {
      if (typeof window !== "undefined") {
        window.dispatchEvent(new CustomEvent("cleardora:open-chat"));
      }
      syncActiveRegisterToChat(false);
      return;
    }
    chatLoaded = true;
    const script = document.createElement("script");
    script.type = "module";
    script.src = "/dora-chat.js";
    document.head.appendChild(script);
  }

  function syncActiveRegisterToChat(replace = false) {
    if (!register || !chatLoaded || typeof window === "undefined") return;
    if ($("chatPanel")?.hidden) return;
    window.dispatchEvent(
      new CustomEvent("cleardora:sync-register", {
        detail: {
          register,
          sourceFilename,
          sourceKind,
          sourceDigest,
          archiveFindings,
          unresolvedCount,
          expectedRevision: replace ? undefined : workspaceRevision || undefined,
          replace,
        },
      }),
    );
  }

  if (typeof window !== "undefined") {
    window.addEventListener("cleardora:chat-ready", () => {
      if (register && !$("chatPanel")?.hidden) {
        syncActiveRegisterToChat(false);
      }
    });

    window.addEventListener("cleardora:revision-synced", (ev) => {
      if (ev.detail?.revision) workspaceRevision = ev.detail.revision;
    });

    window.addEventListener("cleardora:workspace-reset", () => {
      sequence++;
      register = null;
      zip = null;
      archiveFindings = [];
      sourceFilename = "";
      sourceKind = "none";
      sourceDigest = "";
      unresolvedCount = 0;
      workspaceRevision = 0;
      isSample = false;
      $("editor").value = "";
      $("summary").replaceChildren();
      $("issues").replaceChildren();
      $("download").replaceChildren();
      renderIntakeSummary(null);
      $("compile").disabled = true;
      if ($("deliverables")) $("deliverables").hidden = true;
      if ($("chatPanel")) $("chatPanel").hidden = true;
      notice("Workspace cleared. Upload a file or choose a sample to start again.");
    });

    window.addEventListener("cleardora:register-updated", (ev) => {
      const detail = ev.detail;
      if (!detail?.register || !detail?.verification) return;
      sequence++;
      register = detail.register;
      workspaceRevision = detail.revision ?? workspaceRevision;
      isSample = false;
      // Clear original ZIP blob so re-running verification does not reload pre-proposal archive
      zip = null;
      show(detail.verification, true);
      notice("Proposal applied — register re-verified.");
    });
  }

  if ($("openChat")) {
    $("openChat").onclick = () => {
      const panel = $("chatPanel");
      if (!panel) return;
      if (panel.hidden) {
        loadChatBundle();
        panel.scrollIntoView({ behavior: "smooth", block: "nearest" });
      } else {
        panel.hidden = true;
      }
    };
  }

  function renderIntakeSummary(intake) {
    const box = $("intakeSummary");
    if (!box) return;
    if (!intake) {
      box.hidden = true;
      box.replaceChildren();
      return;
    }
    box.hidden = false;
    const mappedCount = Object.keys(intake.mappedColumns || {}).length;
    const ambCount = (intake.unresolvedDecisions || []).length;
    const findCount = (intake.findings || []).length;
    const parts = [
      `Imported ${intake.importedRowCount}/${intake.sourceRowCount} row(s) from ${intake.sourceFilename}`,
      mappedCount ? `${mappedCount} columns mapped` : "",
      ambCount ? `${ambCount} item(s) need review` : "",
      findCount ? `${findCount} intake note(s)` : "",
    ].filter(Boolean);
    box.replaceChildren();
    const strong = document.createElement("strong");
    strong.textContent = parts.join(" · ");
    box.append(strong);
    const items = [
      ...(intake.unresolvedDecisions || []).slice(0, 4).map((a) => a.message),
      ...(intake.findings || []).slice(0, 3).map((f) => f.message),
    ];
    if (items.length) {
      const ul = document.createElement("ul");
      for (const msg of items) {
        const li = document.createElement("li");
        li.textContent = msg;
        ul.append(li);
      }
      box.append(ul);
    }
  }
  function tab(id) {
    mode = id;
    for (const pane of ["upload", "paste", "vendor"]) {
      $(pane).hidden = pane !== id;
      $(pane + "Tab").setAttribute("aria-pressed", String(pane === id));
    }
  }
  for (const id of ["upload", "paste", "vendor"])
    $(id + "Tab").onclick = () => tab(id);
  if ($("lei")) checksum($("lei"));
  if ($("jump")) $("jump").onclick = () => tab("upload");
  const examples = document.querySelectorAll("[data-example]");
  function highlight(value) {
    for (const button of examples)
      button.setAttribute(
        "aria-pressed",
        String(button.dataset.example === value),
      );
  }
  function dirty(preserveArchive = true) {
    highlight("");
    $("repair").hidden = true;
    $("offer").hidden = true;
    sequence++;
    isSample = false;
    zip = null;
    if (!preserveArchive) {
      archiveFindings = [];
      sourceFilename = "";
      sourceDigest = "";
      unresolvedCount = 0;
    }
    renderIntakeSummary(null);
    $("compile").disabled = true;
    $("download").replaceChildren();
    $("source").textContent = "EDITED";
    notice("Run verification to update results.");
  }
  $("editor").oninput = () => dirty(true);
  function show(r, skipSync = false) {
    const t = register.tables,
      lines = t["b_02.02"],
      entities = t["b_01.02"].length,
      contracts = t["b_02.01"].length;
    $("editor").value = JSON.stringify(register, null, 2);
    $("service").replaceChildren(
      ...lines.map(
        (v, i) => new Option(v.contractRef + " · " + v.serviceCode, i),
      ),
    );
    $("source").textContent = isSample ? "SAMPLE" : zip ? "ZIP" : sourceKind === "xlsx" ? "XLSX" : "REGISTER";
    const errTotal = r.totalErrors ?? r.errors.length;
    const warnTotal = r.totalWarnings ?? r.warnings.length;
    $("summary").innerHTML =
      '<div class="score ' +
      (r.valid ? "" : "bad") +
      '"><b>' +
      r.passed +
      "/30</b><div><strong>" +
      (r.valid ? "Preparation checks passed" : "Corrections needed") +
      "</strong>" +
      errTotal +
      " errors · " +
      warnTotal +
      (warnTotal === 1 ? " warning" : " warnings") +
      (r.truncated ? " · showing first " + r.returnedFindings : "") +
      "</div></div>";
    for (const [name, val] of [
      ["Reporting date", register.parameters.refPeriod],
      ["Entities in scope", entities],
      ["ICT contracts", contracts],
    ]) {
      const div = document.createElement("div"),
        b = document.createElement("b");
      div.className = "stat";
      div.textContent = name;
      b.textContent = val || "—";
      div.append(b);
      $("summary").append(div);
    }
    $("issues").replaceChildren();
    for (const v of [...r.errors, ...r.warnings]) {
      const el = document.createElement("div");
      el.className = "problem " + (v.severity === "warning" ? "warn" : "");
      el.textContent = [
        v.id,
        v.ebaRuleRef,
        v.template,
        v.row ? "row " + v.row : "",
        v.field,
        v.message,
        v.fix,
      ]
        .filter(Boolean)
        .join(" · ");
      $("issues").append(el);
    }
    $("compile").disabled = !r.valid;
    if ($("deliverables")) $("deliverables").hidden = false;
    $("download").replaceChildren();
    if (!skipSync) syncActiveRegisterToChat(false);
    $("baseline").textContent = r.baseline;
    $("checks").replaceChildren(
      ...r.checks.map((x) => {
        const el = document.createElement("div");
        el.className = "stat";
        el.textContent = x.id + " · " + x.ebaRuleRef + " · " + x.status;
        return el;
      }),
    );
    offer(
      r,
      r.error ||
        (entities > 1
          ? "Use the Advisor / Group Pass for up to 10 reporting LEIs."
          : r.valid
            ? "Preflight passed. Choose a pass to export."
            : "Resolve the errors above before exporting."),
    );
    notice("");
  }
  function offer(r, context, cta = "post_run_filing") {
    const plan = r.proUpgrade;
    $("offer").hidden = !plan;
    if (!plan) return;
    hydrateConversionConfig();
    $("upgrade").href = plan.url;
    if ($("upgrade").dataset) $("upgrade").dataset.upgradeCta = cta;
    $("pitch").textContent = context;
  }
  async function check(preview = false) {
    const sampleHeaders = preview
      ? { "x-sample": "1", "x-preview": "1" }
      : { "x-sample": "1" };
    const seq = ++sequence;
    $("compile").disabled = true;
    const r = zip
      ? await api(
          "validate-zip?filename=" +
            encodeURIComponent(zip.name ?? zip.filename),
          zip,
          isSample ? sampleHeaders : { "Content-Type": "application/zip" },
        )
      : !isSample
        ? await api("extract", {
            text: $("editor").value,
            ai: $("ai").checked,
            archiveFindings,
          })
        : await api("validate", register, sampleHeaders);
    if (seq !== sequence) return;
    if (r.register) register = r.register;
    show(r);
  }
  async function preset(fixed = false, preview = false) {
    const value = $("preset").value,
      seq = ++sequence;
    $("compile").disabled = true;
    $("repair").hidden = true;
    $("offer").hidden = true;
    $("download").replaceChildren();
    archiveFindings = [];
    sourceFilename = "";
    sourceKind = "sample";
    sourceDigest = "";
    unresolvedCount = 0;
    renderIntakeSummary(null);
    highlight(value);
    const archive = value === "zip";
    const path = archive
      ? "sample-zip?fixed=" + Number(fixed)
      : /^[A-Z]{2}$/.test(value)
        ? "sample?cc=" + value
        : "sample?index=" + value;
    const data = await api(path);
    if (seq !== sequence) return;
    isSample = true;
    zip = archive ? data : null;
    if (!archive) register = data;
    $("file").value = "";
    await check(preview);
    if (seq + 1 !== sequence) return;
    $("repair").hidden = !archive || fixed;
    if ($("lei")?.hasAttribute("data-sample")) {
      $("lei").value = register.tables["b_01.01"][0].entityLei;
      $("lei").oninput();
    }
  }
  $("preset").value = $("preset").dataset.default;
  $("preset").onchange = () => {
    revealResults();
    return preset().catch((e) => notice(e.message));
  };
  if ($("trySampleBtn")) {
    $("trySampleBtn").onclick = () => {
      revealResults();
      return preset().then(() => {
        $("resultPane")?.scrollIntoView?.({ behavior: "smooth", block: "nearest" });
      }).catch((e) => notice(e.message));
    };
  }
  for (const button of examples)
    button.onclick = async () => {
      revealResults();
      $("preset").value = button.dataset.example;
      await $("preset").onchange();
      $("resultPane")?.scrollIntoView?.({ behavior: "smooth", block: "nearest" });
    };
  action("repair", () => preset(true));
  // Restore an authenticated workspace register before falling back to sample
  (async () => {
    const initSeq = sequence;
    try {
      if (typeof window !== "undefined" && typeof fetch === "function") {
        const resp = await fetch("/api/agent/register");
        if (seqChanged(initSeq)) return;
        if (resp && resp.ok) {
          const saved = await resp.json();
          if (seqChanged(initSeq)) return;
          if (saved?.hasRegister && saved.register && saved.verification) {
            register = saved.register;
            workspaceRevision = saved.revision || 1;
            isSample = saved.sourceKind === "sample";
            sourceFilename = saved.sourceFilename || "";
            sourceKind = saved.sourceKind || "json";
            sourceDigest = saved.sourceDigest || "";
            archiveFindings = saved.archiveFindings || [];
            revealResults();
            show(saved.verification, true);
            return;
          }
        }
      }
    } catch {
      // Fall back to sample below
    }
    if (!seqChanged(initSeq)) {
      preset(false, true).catch((e) => notice(e.message));
    }
  })();
  function seqChanged(s) {
    return s !== sequence;
  }

  $("file").onchange = async (ev) => {
    // Snapshot FileList synchronously before any async work
    const files = Array.from(ev.target.files || []);
    const file = files[0];
    if (!file) return;
    dirty(false);
    revealResults();
    const seq = ++sequence;
    notice(`Importing ${file.name}…`);
    try {
      if (file.size > 8388608) throw Error("Maximum 8 MiB");
      const fd = new FormData();
      fd.append("file", file, file.name);
      const headers = {};
      if (isInternal()) headers["X-PiStack-Internal"] = "1";
      if (sessionStorage.license)
        headers.Authorization = "Bearer " + sessionStorage.license;
      const resp = await fetch("/api/ingest", {
        method: "POST",
        headers,
        body: fd,
      });
      const r = await resp.json();
      if (seq !== sequence) return;
      if (!resp.ok || (r?.error && !r.checks))
        throw Error(r?.error || "Could not import file.");
      register = r.register;
      archiveFindings = r.archiveFindings || [];
      sourceFilename = file.name;
      sourceKind = r.intakeReport?.sourceKind || "csv";
      sourceDigest = r.sourceDigest || "";
      unresolvedCount = (r.intakeReport?.unresolvedDecisions || []).length;
      isSample = false;
      zip = /\.zip$/i.test(file.name) ? file : null;
      renderIntakeSummary(r.intakeReport);
      show(r, true);
      if (chatLoaded && !$("chatPanel")?.hidden) {
        syncActiveRegisterToChat(true);
      }
    } catch (e) {
      if (seq === sequence) notice(e.message);
    }
  };

  async function downloadDeliverable(endpoint, fallbackName) {
    if (!register) return;
    notice("Generating deliverable…");
    try {
      const headers = { "Content-Type": "application/json" };
      if (isInternal()) headers["X-PiStack-Internal"] = "1";
      if (sessionStorage.license) headers.Authorization = "Bearer " + sessionStorage.license;
      const resp = await fetch("/api/deliverables/" + endpoint, {
        method: "POST",
        headers,
        body: JSON.stringify({
          register,
          archiveFindings,
          meta: { sourceFilename, sourceDigest, revision: workspaceRevision || 1 },
        }),
      });
      if (resp.status === 402) {
        const denied = await resp.json();
        offer(denied, denied.error);
        return notice(denied.error);
      }
      if (!resp.ok) throw Error((await resp.json()).error || "Could not generate deliverable.");
      const blob = await resp.blob();
      const cd = resp.headers.get("content-disposition") || "";
      const match = /filename="([^"]+)"/.exec(cd);
      const fname = match ? match[1] : fallbackName;
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = fname;
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 10000);
      notice(`Downloaded ${fname}`);
    } catch (e) {
      notice(e.message);
    }
  }
  if ($("dlWorkbook"))
    $("dlWorkbook").onclick = () =>
      downloadDeliverable("workbook", "ClearDORA-Readiness-Workbook.xlsx");
  if ($("dlChasePack"))
    $("dlChasePack").onclick = () =>
      downloadDeliverable("chase-pack", "ClearDORA-Vendor-Chase-Pack.md");
  if ($("dlReviewRecord"))
    $("dlReviewRecord").onclick = () =>
      downloadDeliverable("review-record", "ClearDORA-PreFiling-Review-Record.html");
  action("run", () => { revealResults(); return check(); }, () => sequence);
  action(
    "compile",
    async () => {
      const seq = sequence;
      const r = await api(
        "compile",
        { register, publishBadge: $("publish").checked },
        isSample ? { "x-sample": "1" } : {},
      );
      if (seq !== sequence) return;
      if (!r.downloadUrl) {
        show(r);
        return notice(r.error || "Correct the register before compiling.");
      }
      offer(
        r,
        "ZIP built. Get unlimited exports for recurring filings.",
        "post_export_filing",
      );
      const a = document.createElement("a");
      // Anchor navigation cannot attach the Bearer header required by /api/package.
      const bytes = Uint8Array.from(atob(r.base64), c => c.charCodeAt(0));
      const zipUrl = URL.createObjectURL(new Blob([bytes], { type: "application/zip" }));
      a.href = zipUrl;
      setTimeout(() => URL.revokeObjectURL(zipUrl), 86400000);
      a.download = r.filename;
      a.textContent = "↓ Download filing ZIP again";
      const det = document.createElement("details");
      const sum = document.createElement("summary");
      sum.textContent = "Package verification code";
      const code = document.createElement("code");
      code.textContent = r.sha256 || "";
      det.append(sum);
      det.append(code);
      $("download").replaceChildren(a, det);
      a.click();
      if (r.demo) notice("Sample ZIP exported. No pass LEIs were reserved.");
    },
    () => sequence,
  );
  const owner = () =>
    sessionStorage.owner ? { "x-workspace": sessionStorage.owner } : {};
  action("invite", async () => {
    const line = register.tables["b_02.02"][$("service").value];
    if (!line) throw Error("Select a verified service line.");
    const r = await api(
      "invite",
      {
        register,
        contractRef: line.contractRef,
        serviceCode: line.serviceCode,
      },
      owner(),
    );
    sessionStorage.owner = r.owner;
    $("link").hidden = false;
    $("link").value = r.url;
    $("link").select();
    notice("Copy this private link. It expires in seven days.");
  });
  action("refresh", async () => {
    if (!sessionStorage.owner) throw Error("Create a link first.");
    const r = await api("workspace", undefined, owner());
    dirty();
    $("editor").value = JSON.stringify(r);
    await check();
  });
}

async function sendFeedback(path, data) {
  const headers = { "Content-Type": "application/json" };
  if (isInternal()) headers["X-PiStack-Internal"] = "1";
  const response = await fetch("/api/v1/" + path, {
    method: "POST",
    headers,
    body: JSON.stringify(data),
  });
  const result = await response.json();
  if (!response.ok || !result.ok)
    throw Error(result.error || "Please try again.");
  return result;
}

if ($("checklist")) {
  const form = $("checklist");
  const button = form.querySelector("button");
  const status = form.querySelector("output");
  form.onsubmit = async (event) => {
    event.preventDefault();
    if (button.disabled) return;
    button.disabled = true;
    status.textContent = "Requesting…";
    try {
      const result = await sendFeedback("email-capture", {
        email: $("checklist-email").value.trim(),
        consent: true,
      });
      form.reset();
      form.querySelector(".capture-row").hidden = true;
      form.querySelector("label").hidden = true;
      status.textContent = result.dryRun
        ? "Test only. No email sent."
        : "Request received. Our team will reply by email.";
    } catch (error) {
      button.disabled = false;
      status.textContent = error.message;
    }
  };
}

if (
  $("checkout-exit") &&
  canceled
) {
  const panel = $("checkout-exit");
  const choices = panel.querySelector(".choices");
  const status = panel.querySelector("output");
  panel.hidden = false;
  function clearCancellation() {
    const url = new URL(location.href);
    url.searchParams.delete("checkout");
    history.replaceState(history.state, "", url);
  }
  $("skip-exit").onclick = () => {
    panel.hidden = true;
    clearCancellation();
  };
  choices.onclick = async (event) => {
    const reason = event.target.dataset.reason;
    if (!reason || event.target.disabled) return;
    const buttons = choices.querySelectorAll("button");
    buttons.forEach((button) => (button.disabled = true));
    status.textContent = "Sending…";
    try {
      const result = await sendFeedback("checkout-exit", { reason });
      choices.hidden = true;
      panel.querySelector("h2").hidden = true;
      status.textContent = result.dryRun
        ? "Test only. No feedback sent."
        : "Thanks for the feedback.";
      clearCancellation();
    } catch (error) {
      buttons.forEach((button) => (button.disabled = false));
      status.textContent = error.message;
    }
  };
}

const priceForm = $("price-feedback");
if (priceForm) {
  priceForm.onsubmit = async (event) => {
    event.preventDefault();
    const button = priceForm.querySelector("button");
    if (button.disabled) return;
    const status = $("price-status");
    button.disabled = true;
    status.textContent = "Sending feedback…";
    try {
      const response = await fetch("/api/price-feedback", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(Object.fromEntries(new FormData(priceForm))),
      });
      const result = await response.json();
      if (response.ok && result.ok) {
        priceForm.reset();
        priceForm.hidden = true;
        status.textContent = "Thank you. We received your feedback.";
      } else {
        status.textContent = result.error || "Please try again.";
      }
    } catch {
      status.textContent = "We couldn’t send your feedback. Please try again.";
    } finally {
      button.disabled = false;
    }
  };
}
