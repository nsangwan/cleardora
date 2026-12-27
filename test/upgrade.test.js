import { afterEach, expect, it, vi } from "vitest";
import { exports } from "cloudflare:workers";

afterEach(() => {
  vi.unstubAllGlobals();
  vi.resetModules();
});

it("leaves checkout counts to redirects and marks internal checkout links", async () => {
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
  const link = { pathname: "/checkout/pro", search: "" };
  const click = () =>
    listeners.forEach((fn) => fn({ target: { closest: () => link } }));
  click();
  expect(link.search).toBe("");
  navigator.webdriver = true;
  click();
  expect(link.search).toBe("?internal=1");
  shared("upgrade_click");
  shared("pageview");
  await vi.waitFor(() => expect(post).toHaveBeenCalledTimes(1));
  navigator.userAgent = "Mozilla/5.0 Selenium";
  shared("pageview");
  shared("sample_run");
  await vi.waitFor(() => expect(post).toHaveBeenCalledTimes(2));
  expect(JSON.parse(post.mock.calls[1][1].body).stage).toBe("sample_run");
  expect(post.mock.calls[0][0]).toBe(beaconUrl);
  expect(JSON.parse(post.mock.calls[0][1].body)).toEqual({ stage: "pageview" });
});

it("puts the annual pass and one collapsed feedback form before the upload and examples", async () => {
  const html = await (
    await exports.default.fetch("https://cleardora.pistacks.com/")
  ).text();
  expect(html.match(/id="price-feedback"/g)).toHaveLength(1);
  expect(html).toMatch(
    /checkout\/filing-pass" data-upgrade-cta="hero"[^>]+>[^<]+\$199 once[^<]*<\/a>[\s\S]*?<details class="price-feedback">[\s\S]*?id="drop"[\s\S]*?class="examples"/,
  );
});

it("offers both passes and Wise B2B invoice in the result panel after verification and compilation", async () => {
  const html = await (
    await exports.default.fetch("https://cleardora.pistacks.com/")
  ).text();
  expect(html).toContain(
    'href="https://cleardora.pistacks.com/checkout/filing-pass" data-upgrade-cta="post_run_filing"',
  );
  expect(html).toContain("2027 Filing Pass · $199 once");
  expect(html).toContain("Advisor / Group · $499 once");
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
  vi.stubGlobal("window", { addEventListener() {} });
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
    proUpgrade: { url: "https://cleardora.pistacks.com/checkout/filing-pass" },
  };
  vi.stubGlobal("fetch", async (path) =>
    Response.json(
      path.includes("/api/v1/config")
        ? {
            ok: true,
            polarCheckoutUrl:
              "https://cleardora.pistacks.com/checkout/filing-pass",
            checkout: {
              filingPass: "https://cleardora.pistacks.com/checkout/filing-pass",
            },
            currencies: ["EUR", "GBP", "USD", "CAD"],
          }
        : path.includes("sample")
          ? register
          : path.endsWith("compile")
            ? { ...result, downloadUrl: "/file.zip", base64: "UEs=" }
            : result,
    ),
  );
  await import("../public/app.js");
  expect(node("checkout-success-banner").hidden).toBe(false);
  await vi.waitFor(() => expect(node("offer").hidden).toBe(false));
  expect(node("upgrade").href).toBe(
    "https://cleardora.pistacks.com/checkout/filing-pass",
  );
  expect(node("upgrade").dataset.upgradeCta).toBe("post_run_filing");
  node("offer").hidden = true;
  await node("compile").onclick({ preventDefault() {} });
  expect(node("offer").hidden).toBe(false);
  expect(node("upgrade").dataset.upgradeCta).toBe("post_export_filing");
  expect(node("pitch").textContent).toContain("ZIP built");
});
