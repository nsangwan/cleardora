import { afterEach, expect, it, vi } from "vitest";
import { env, exports } from "cloudflare:workers";

afterEach(() => {
  vi.unstubAllGlobals();
  vi.resetModules();
});

it("sends one labeled event per delegated click and preserves standalone shared events", async () => {
  const listeners = [];
  const post = vi.fn(async () => {});
  vi.stubGlobal("fetch", post);
  vi.stubGlobal("navigator", {});
  vi.stubGlobal("location", new URL("https://dora.pistacks.com/docs"));
  vi.stubGlobal("localStorage", { getItem: () => null });
  vi.stubGlobal("document", {
    getElementById: () => null,
    addEventListener(type, listener, capture) {
      expect(type).toBe("click");
      expect(capture).toBe(true);
      listeners.push(listener);
    },
  });
  await import("../public/metrics.js");
  await import("../public/app.js");
  const url = "https://ops.pistacks.com/v1/beacon";
  function shared(stage) {
    navigator.sendBeacon(
      url,
      new Blob([JSON.stringify({ stage })], { type: "application/json" }),
    );
  }
  function click(selector, dataset = {}, href = "", overlap = true) {
    const target = {
      closest: (query) =>
        query.split(", ").includes(selector)
          ? { dataset, getAttribute: () => href, textContent: "Upgrade" }
          : null,
    };
    const event = { target, eventPhase: 1 };
    for (const listener of listeners) listener(event);
    event.eventPhase = 3;
    if (overlap) shared("upgrade_click");
    event.eventPhase = 0;
  }
  click(
    "[data-upgrade-cta]",
    { upgradeCta: "post_run_pro" },
    "https://buy.polar.sh/test",
  );
  click("[data-ops-upgrade]", { opsUpgrade: "legacy" });
  click(".upgrade", {}, "", false);
  click('a[href*="/pricing"]', {}, "/pricing");
  navigator.webdriver = true;
  click('a[href*="buy.polar.sh"]', {}, "https://buy.polar.sh/test");
  click("unrelated", {}, "", false);
  shared("upgrade_click");
  shared("pageview");
  await vi.waitFor(() => expect(post).toHaveBeenCalledTimes(7));
  const bodies = post.mock.calls.map(([endpoint, options]) => {
    expect(endpoint).toBe(url);
    expect(options).toMatchObject({ credentials: "omit", keepalive: true });
    return JSON.parse(options.body);
  });
  expect(bodies).toEqual([
    ...[
      "post_run_pro",
      "legacy",
      "Upgrade",
      "/pricing",
      "https://buy.polar.sh/test",
    ].map((context, index) => ({
      app: "cleardora",
      kind: "funnel",
      stage: "upgrade_click",
      route: "/docs",
      context,
      isInternal: index === 4,
    })),
    { stage: "upgrade_click" },
    { stage: "pageview" },
  ]);
});

it("offers Polar Pro in the result panel after verification and compilation", async () => {
  const html = await (
    await exports.default.fetch("https://dora.pistacks.com/")
  ).text();
  expect(html).toContain(
    'href="' + env.POLAR_CHECKOUT_URL + '" data-upgrade-cta="post_run_pro"',
  );
  expect(html).toContain("Upgrade to Pro · $149/mo");
  expect(html).toContain("multi-entity xBRL-CSV ZIPs for NCA filing");
  expect(html).toContain("API key");
  const nodes = {};
  const node = (id) =>
    (nodes[id] ??= {
      dataset: { default: "0" },
      append() {},
      replaceChildren() {},
      click() {},
    });
  vi.stubGlobal("document", {
    addEventListener() {},
    querySelectorAll: () => [],
    createElement: () => node("div"),
    getElementById: (id) =>
      id === "supplier" || id === "license" || id === "lei" ? null : node(id),
  });
  vi.stubGlobal("sessionStorage", {});
  const register = {
    parameters: {},
    tables: { "b_02.02": [], "b_01.02": [], "b_02.01": [] },
  };
  const result = {
    valid: true,
    errors: [],
    warnings: [],
    checks: [],
    proUpgrade: { url: env.POLAR_CHECKOUT_URL },
  };
  vi.stubGlobal("fetch", async (path) =>
    Response.json(
      path.includes("sample")
        ? register
        : path.endsWith("compile")
          ? { ...result, downloadUrl: "/file.zip" }
          : result,
    ),
  );
  await import("../public/app.js");
  await vi.waitFor(() => expect(node("offer").hidden).toBe(false));
  expect(node("upgrade").href).toBe(env.POLAR_CHECKOUT_URL);
  node("offer").hidden = true;
  await node("compile").onclick({ preventDefault() {} });
  expect(node("offer").hidden).toBe(false);
  expect(node("pitch").textContent).toContain("ZIP built");
});
