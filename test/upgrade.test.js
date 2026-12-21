import { afterEach, expect, it, vi } from "vitest";
import { exports } from "cloudflare:workers";

afterEach(() => {
  vi.unstubAllGlobals();
  vi.resetModules();
});

it("sends one /api/v1/intent call per delegated click, suppresses duplicate beacon, and preserves standalone shared events", async () => {
  const listeners = [];
  const post = vi.fn(async () => Response.json({ ok: true }));
  vi.stubGlobal("fetch", post);
  vi.stubGlobal("navigator", {});
  vi.stubGlobal("location", new URL("https://cleardora.pistacks.com/docs"));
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
  const beaconUrl = "https://ops.pistacks.com/v1/beacon";
  function shared(stage) {
    navigator.sendBeacon(
      beaconUrl,
      new Blob([JSON.stringify({ stage })], { type: "application/json" }),
    );
  }
  function click(
    selector,
    dataset = {},
    href = "",
    overlap = true,
    extra = {},
  ) {
    const target = {
      closest: (query) =>
        query.split(", ").includes(selector)
          ? {
              dataset,
              getAttribute: () => href,
              textContent: "Upgrade",
              ...extra,
            }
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
    { upgradeCta: "post_run_pro", upgradeTier: "pro" },
    "https://buy.polar.sh/test",
  );
  click("[data-upgrade-cta]", {}, "/checkout/pro", true, {
    pathname: "/checkout/pro",
  });
  click("[data-ops-upgrade]", { opsUpgrade: "legacy" });
  click(".upgrade", {}, "", false);
  click('a[href*="/pricing"]', {}, "/pricing");
  // Closing an already-open Wise <details> summary should not emit an intent or beacon
  click(
    "[data-upgrade-cta]",
    { upgradeCta: "wise_invoice_toggle", upgradeTier: "wise_invoice" },
    "",
    true,
    { tagName: "SUMMARY", parentElement: { open: true } },
  );
  navigator.webdriver = true;
  click('a[href*="buy.polar.sh"]', {}, "https://buy.polar.sh/test");
  click("unrelated", {}, "", false);
  shared("upgrade_click");
  shared("pageview");

  await vi.waitFor(() => expect(post).toHaveBeenCalledTimes(7));

  const intentCalls = post.mock.calls.filter(([ep]) => ep === "/api/v1/intent");
  const beaconCalls = post.mock.calls.filter(([ep]) => ep === beaconUrl);
  expect(intentCalls).toHaveLength(5);
  expect(beaconCalls).toHaveLength(2);

  expect(
    intentCalls.map(([, options]) => ({
      body: JSON.parse(options.body),
      internal: options.headers["X-PiStack-Internal"] === "1",
      keepalive: options.keepalive,
    })),
  ).toEqual([
    {
      body: { action: "upgrade_click", tier: "pro", source: "post_run_pro" },
      internal: false,
      keepalive: true,
    },
    {
      body: { action: "upgrade_click", tier: "pro", source: "legacy" },
      internal: false,
      keepalive: true,
    },
    {
      body: { action: "upgrade_click", tier: "pro", source: "Upgrade" },
      internal: false,
      keepalive: true,
    },
    {
      body: { action: "upgrade_click", tier: "pro", source: "/pricing" },
      internal: false,
      keepalive: true,
    },
    {
      body: {
        action: "upgrade_click",
        tier: "pro",
        source: "https://buy.polar.sh/test",
      },
      internal: true,
      keepalive: true,
    },
  ]);

  expect(beaconCalls.map(([, options]) => JSON.parse(options.body))).toEqual([
    { stage: "upgrade_click" },
    { stage: "pageview" },
  ]);
});

it("offers Polar Pro and Wise B2B invoice in the result panel after verification and compilation", async () => {
  const html = await (
    await exports.default.fetch("https://cleardora.pistacks.com/")
  ).text();
  expect(html).toContain(
    'href="https://cleardora.pistacks.com/checkout/pro" data-upgrade-cta="post_run_pro"',
  );
  expect(html).toContain("Upgrade to Pro · $149/mo");
  expect(html).toContain("multi-entity xBRL-CSV ZIPs for NCA filing");
  expect(html).toContain("API key");
  expect(html).toContain('id="checkout-success-banner"');
  expect(html).toContain('id="wise-invoice-form"');
  const nodes = {};
  const node = (id) =>
    (nodes[id] ??= {
      dataset: { default: "0" },
      append() {},
      replaceChildren() {},
      click() {},
    });
  vi.stubGlobal(
    "location",
    new URL("https://cleardora.pistacks.com/?checkout=success"),
  );
  vi.stubGlobal("document", {
    addEventListener() {},
    querySelectorAll: () => [],
    createElement: () => node("div"),
    getElementById: (id) =>
      ["supplier", "license", "lei", "checklist", "checkout-exit"].includes(id)
        ? null
        : node(id),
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
    proUpgrade: { url: "https://cleardora.pistacks.com/checkout/pro" },
  };
  vi.stubGlobal("fetch", async (path) =>
    Response.json(
      path.includes("/api/v1/config")
        ? {
            ok: true,
            polarCheckoutUrl: "https://cleardora.pistacks.com/checkout/pro",
            checkout: { pro: "https://cleardora.pistacks.com/checkout/pro" },
            currencies: ["EUR", "GBP", "USD", "CAD"],
          }
        : path.includes("sample")
          ? register
          : path.endsWith("compile")
            ? { ...result, downloadUrl: "/file.zip" }
            : result,
    ),
  );
  await import("../public/app.js");
  expect(node("checkout-success-banner").hidden).toBe(false);
  await vi.waitFor(() => expect(node("offer").hidden).toBe(false));
  expect(node("upgrade").href).toBe(
    "https://cleardora.pistacks.com/checkout/pro",
  );
  expect(node("upgrade").dataset.upgradeCta).toBe("post_run_pro");
  node("offer").hidden = true;
  await node("compile").onclick({ preventDefault() {} });
  expect(node("offer").hidden).toBe(false);
  expect(node("upgrade").dataset.upgradeCta).toBe("post_export_pro");
  expect(node("pitch").textContent).toContain("ZIP built");
});
