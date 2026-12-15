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
document.addEventListener(
  "click",
  (event) => {
    if (location.hostname !== "dora.pistacks.com") return;
    const link = event.target?.closest?.(
      '[data-upgrade-cta], [data-ops-upgrade], .upgrade, a[href*="buy.polar.sh"], a[href*="/pricing"]',
    );
    if (!link) return;
    const context =
      link.dataset.upgradeCta ||
      link.dataset.opsUpgrade ||
      link.getAttribute("href") ||
      link.textContent.trim() ||
      "upgrade";
    const url = "https://ops.pistacks.com/v1/beacon";
    const body = JSON.stringify({
      app: "cleardora",
      kind: "funnel",
      stage: "upgrade_click",
      route: location.pathname,
      context: context.slice(0, 120),
      isInternal: isInternal(),
    });
    if (!navigator.sendBeacon?.(url, body))
      fetch(url, {
        method: "POST",
        body,
        credentials: "omit",
        keepalive: true,
        mode: "no-cors",
      }).catch(() => {});
    event.clearDoraUpgradeSent = true;
  },
  true,
);
async function api(path, body, headers = {}) {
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
  function offer(r, context) {
    const plan = r.proUpgrade;
    $("offer").hidden = !plan;
    if (!plan) return;
    $("upgrade").href = plan.url;
    $("pitch").textContent = context;
  }
  async function check() {
    const seq = ++sequence;
    $("compile").disabled = true;
    const r = zip
      ? await api(
          "validate-zip?filename=" +
            encodeURIComponent(zip.name ?? zip.filename),
          zip,
          isSample
            ? { "x-sample": "1" }
            : { "Content-Type": "application/zip" },
        )
      : !isSample
        ? await api("extract", { text: $("editor").value, ai: $("ai").checked })
        : await api("validate", register, { "x-sample": "1" });
    if (seq !== sequence) return;
    if (r.register) register = r.register;
    show(r);
  }
  async function preset(fixed = false) {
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
    await check();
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
  $("preset").onchange();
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
      offer(r, "ZIP built. Get unlimited exports for recurring filings.");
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
