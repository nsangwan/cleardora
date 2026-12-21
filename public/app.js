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
    const link = event.target?.closest?.(
      '[data-upgrade-cta], [data-ops-upgrade], .upgrade, a[href*="buy.polar.sh"], a[href*="/pricing"]',
    );
    if (!link) return;
    event.clearDoraUpgradeSent = true;
    // Checkout GETs record their own event, including when JavaScript is off.
    if (
      link.pathname === "/checkout/pro" ||
      link.pathname === "/api/checkout/pro"
    ) {
      if (isInternal()) link.search = "?internal=1";
      return;
    }
    if (link.tagName === "SUMMARY" && link.parentElement?.open) return;
    const source = (
      link.dataset?.upgradeCta ||
      link.dataset?.opsUpgrade ||
      link.getAttribute?.("href") ||
      link.textContent?.trim() ||
      "upgrade"
    ).slice(0, 80);
    const tier = link.dataset?.upgradeTier || "pro";
    const payload = { action: "upgrade_click", tier, source };
    const currency = $("lead-currency")?.value;
    if (currency && BILLING_CURRENCIES.includes(currency))
      payload.currency = currency;
    const headers = { "Content-Type": "application/json" };
    if (isInternal()) headers["X-PiStack-Internal"] = "1";
    fetch("/api/v1/intent", {
      method: "POST",
      headers,
      body: JSON.stringify(payload),
      keepalive: true,
    }).catch(() => {});
  },
  true,
);
if ($("checkout-success-banner")) {
  const banner = $("checkout-success-banner");
  const dismiss = $("checkout-success-dismiss");
  if (dismiss) dismiss.onclick = () => (banner.hidden = true);
  if (
    typeof location !== "undefined" &&
    new URLSearchParams(location.search).get("checkout") === "success"
  ) {
    banner.hidden = false;
    $("license")?.querySelector?.("input")?.focus?.();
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
      const checkoutUrl = cfg.checkout?.pro || cfg.polarCheckoutUrl;
      if ($("upgrade") && typeof checkoutUrl === "string")
        $("upgrade").href = checkoutUrl;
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
  if (location.hash === "#wise-invoice-panel")
    $("wise-invoice-panel").open = true;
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
          plan: String(fd.get("plan") || "pro"),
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
  if (sessionStorage.license && !location.pathname.startsWith("/supplier/"))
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
      if ($("notice").textContent === "Working…") notice("");
    } catch (e) {
      notice(e.message);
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
        return notice("Pro active for this session.");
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
    sequence = 0;
  function tab(id) {
    mode = id;
    for (const pane of ["upload", "paste", "vendor"]) {
      $(pane).hidden = pane !== id;
      $(pane + "Tab").setAttribute("aria-pressed", String(pane === id));
    }
  }
  for (const id of ["upload", "paste", "vendor"])
    $(id + "Tab").onclick = () => tab(id);
  const examples = document.querySelectorAll("[data-example]");
  function highlight(value) {
    for (const button of examples)
      button.setAttribute(
        "aria-pressed",
        String(button.dataset.example === value),
      );
  }
  function dirty() {
    highlight("");
    $("repair").hidden = true;
    $("offer").hidden = true;
    sequence++;
    isSample = false;
    zip = null;
    $("compile").disabled = true;
    $("download").replaceChildren();
    $("source").textContent = "EDITED";
    notice("Run verification to update results.");
  }
  $("editor").oninput = dirty;
  function show(r) {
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
    $("source").textContent = isSample ? "SAMPLE" : zip ? "ZIP" : "REGISTER";
    $("summary").innerHTML =
      '<div class="score ' +
      (r.valid ? "" : "bad") +
      '"><b>' +
      r.passed +
      "/30</b><div><strong>" +
      (r.valid ? "Preflight passed" : "Corrections needed") +
      "</strong>" +
      r.errors.length +
      " errors · " +
      r.warnings.length +
      (r.warnings.length === 1 ? " warning" : " warnings") +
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
    $("download").replaceChildren();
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
        (entities > 1 || contracts > 10
          ? "Pro is required to export this register."
          : r.valid
            ? "Preflight passed. Free includes two ZIP builds per month."
            : "Resolve the errors above before exporting."),
    );
    notice("");
  }
  function offer(r, context, cta = "post_run_pro") {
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
        ? await api("extract", { text: $("editor").value, ai: $("ai").checked })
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
    if ($("lei")) {
      checksum($("lei"));
      $("lei").value = register.tables["b_01.01"][0].entityLei;
      $("lei").oninput();
    }
  }
  $("preset").value = $("preset").dataset.default;
  $("preset").onchange = () => preset().catch((e) => notice(e.message));
  for (const button of examples)
    button.onclick = async () => {
      $("preset").value = button.dataset.example;
      await $("preset").onchange();
      if (matchMedia("(max-width: 760px)").matches)
        document.querySelector(".result").scrollIntoView();
    };
  action("repair", () => preset(true));
  preset(false, true).catch((e) => notice(e.message));
  $("file").onchange = async (ev) => {
    const file = ev.target.files[0];
    if (!file) return;
    dirty();
    notice(file.name);
    try {
      if (file.size > 8388608) throw Error("Maximum 8 MiB");
      if (/\.zip$/i.test(file.name)) zip = file;
      else
        $("editor").value = new TextDecoder("utf-8", {
          fatal: true,
          ignoreBOM: true,
        }).decode(await file.arrayBuffer());
      await check();
    } catch (e) {
      notice(e.message);
    }
  };
  action("run", check);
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
        "post_export_pro",
      );
      const a = document.createElement("a");
      a.href = r.downloadUrl;
      a.download = r.filename;
      a.textContent = "Download ZIP again";
      $("download").replaceChildren(a, " · SHA-256 " + r.sha256);
      a.click();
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
  new URLSearchParams(location.search).get("checkout") === "canceled"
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
