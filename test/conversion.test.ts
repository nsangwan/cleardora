import { beforeEach, afterEach, describe, expect, it, vi } from "vitest";
import { env, exports } from "cloudflare:workers";
import * as opsTelemetry from "../src/opsTelemetry";
import {
  handleConfigRequest,
  handleFeedback,
  handleIntentRequest,
  handleLeadRequest,
  resetFallbackRateLimitsForTests,
} from "../src/conversion";

function makeCtx() {
  const tasks: Promise<unknown>[] = [];
  return {
    ctx: {
      waitUntil(promise: Promise<unknown>) {
        tasks.push(promise);
      },
    },
    async flush() {
      await Promise.allSettled(tasks);
    },
  };
}

beforeEach(() => {
  resetFallbackRateLimitsForTests();
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe("GET /api/v1/config", () => {
  it("serves the Filing Pass route through the Worker", async () => {
    const res = await exports.default.fetch(
      "https://dora.pistacks.com/api/v1/config",
    );
    expect(res.status).toBe(200);
    expect((await res.json<any>()).checkout.filingPass).toBe(
      "https://cleardora.pistacks.com/checkout/filing-pass",
    );
  });

  it("returns tracked checkout URL and EU-first Wise currencies", async () => {
    const res = handleConfigRequest(
      new Request("https://dora.pistacks.com/api/v1/config"),
      {
        POLAR_PASS_199_URL: "https://buy.polar.sh/annual",
        POLAR_CHECKOUT_URL: "https://buy.polar.sh/monthly",
      },
    );
    expect(res.status).toBe(200);
    const data = await res.json<any>();
    expect(data.ok).toBe(true);
    expect(data.polarCheckoutUrl).toBe(
      "https://cleardora.pistacks.com/checkout/filing-pass",
    );
    expect(data.checkout.pro).toBe(
      "https://cleardora.pistacks.com/checkout/pro",
    );
    expect(data.currencies).toEqual(["EUR", "GBP", "USD", "CAD"]);
    expect(data.billing).toMatchObject({
      passes: { oneTimeUsd: 199, advisor: { oneTimeUsd: 499 } },
      monthlyUsd: 149,
      currencies: ["EUR", "GBP", "USD", "CAD"],
      wiseInvoiceAvailable: true,
    });
  });

  it("keeps a fallback route but disables Polar for invalid configuration", async () => {
    for (const bad of [
      "",
      "http://buy.polar.sh/polar_cl_insecure",
      "https://evil.example/polar_cl_phish",
      "https://buy.polar.sh/",
      "mailto:hello@pistacks.com",
    ]) {
      const res = handleConfigRequest(
        new Request("https://dora.pistacks.com/api/v1/config"),
        {
          POLAR_PASS_199_URL: bad,
          POLAR_CHECKOUT_URL: "https://buy.polar.sh/monthly",
        },
      );
      expect(res.status).toBe(200);
      const data = await res.json<any>();
      expect(data.polarCheckoutUrl).toBeNull();
      expect(data.checkout.pro).toBe(
        "https://cleardora.pistacks.com/checkout/pro",
      );
      expect(data.currencies).toEqual(["EUR", "GBP", "USD", "CAD"]);
    }
  });

  it("rejects POST on /api/v1/config with 405", async () => {
    const res = await exports.default.fetch(
      "https://dora.pistacks.com/api/v1/config",
      { method: "POST" },
    );
    expect(res.status).toBe(405);
  });
});

describe("POST /api/v1/intent", () => {
  it("accepts legacy intent calls without counting them as checkouts", async () => {
    const emitSpy = vi
      .spyOn(opsTelemetry, "emitOps")
      .mockImplementation(() => {});
    const { ctx } = makeCtx();

    const res = await handleIntentRequest(
      new Request("https://dora.pistacks.com/api/v1/intent", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "CF-Connecting-IP": "198.51.100.10",
        },
        body: JSON.stringify({
          action: "upgrade_click",
          tier: "pro",
          source: "post_run_pro",
          currency: "EUR",
        }),
      }),
      {},
      ctx,
    );
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      ok: true,
      action: "upgrade_click",
      recorded: false,
    });
    const internalRes = await handleIntentRequest(
      new Request("https://dora.pistacks.com/api/v1/intent", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "CF-Connecting-IP": "198.51.100.10",
          "X-PiStack-Internal": "1",
        },
        body: JSON.stringify({
          action: "upgrade_click",
          tier: "pro",
          source: "post_run_pro",
        }),
      }),
      {},
      ctx,
    );
    expect(internalRes.status).toBe(200);
    expect(await internalRes.json()).toEqual({
      ok: true,
      action: "upgrade_click",
      recorded: false,
    });
    expect(emitSpy).not.toHaveBeenCalled();
  });

  it("rejects GET, invalid payloads, and unsupported fields", async () => {
    const getRes = await exports.default.fetch(
      "https://dora.pistacks.com/api/v1/intent",
    );
    expect(getRes.status).toBe(405);

    const badAction = await exports.default.fetch(
      "https://dora.pistacks.com/api/v1/intent",
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "other" }),
      },
    );
    expect(badAction.status).toBe(422);

    const badField = await exports.default.fetch(
      "https://dora.pistacks.com/api/v1/intent",
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "upgrade_click", extra: "nope" }),
      },
    );
    expect(badField.status).toBe(422);
  });
});

describe("POST /api/v1/lead", () => {
  it("delivers Wise B2B invoice email and emits lead_intent only on confirmed delivery", async () => {
    const emitSpy = vi
      .spyOn(opsTelemetry, "emitOps")
      .mockImplementation(() => {});
    const sendSpy = vi.fn(async () => {});
    const { ctx } = makeCtx();

    const res = await handleLeadRequest(
      new Request("https://dora.pistacks.com/api/v1/lead", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "CF-Connecting-IP": "198.51.100.21",
        },
        body: JSON.stringify({
          email: "compliance@rheinbank.de",
          company: "RheinBank AG",
          plan: "pro",
          currency: "EUR",
          notes: "12 entities for BaFin MVP filing",
        }),
      }),
      { INTAKE_EMAIL: { send: sendSpy } },
      ctx,
    );

    expect(res.status).toBe(200);
    const data = await res.json<any>();
    expect(data.ok).toBe(true);
    expect(data.delivered).toBe(true);
    expect(data.currency).toBe("EUR");
    expect(data.plan).toBe("pro");
    expect(data.referenceId).toMatch(/^ref_[a-f0-9]{24}$/);
    expect(data.mailtoHref).toContain("mailto:nitin@pistacks.com?");
    expect(data.nextSteps).toContain("EUR Wise B2B invoice");

    expect(sendSpy).toHaveBeenCalledTimes(1);
    expect(sendSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        from: "intake@pistacks.com",
        to: "nitin.sngwn@gmail.com",
        replyTo: "compliance@rheinbank.de",
      }),
    );

    expect(emitSpy).toHaveBeenCalledTimes(1);
    expect(emitSpy).toHaveBeenCalledWith(
      ctx,
      expect.any(Request),
      expect.objectContaining({
        app: "cleardora",
        kind: "funnel",
        stage: "lead_intent",
        route: "/api/v1/lead",
        context: `pro:EUR:${data.referenceId}`,
      }),
    );
  });

  it("silently returns 200 without email or telemetry when honeypot is tripped", async () => {
    const emitSpy = vi
      .spyOn(opsTelemetry, "emitOps")
      .mockImplementation(() => {});
    const sendSpy = vi.fn(async () => {});
    const { ctx } = makeCtx();

    const res = await handleLeadRequest(
      new Request("https://dora.pistacks.com/api/v1/lead", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "CF-Connecting-IP": "198.51.100.22",
        },
        body: JSON.stringify({
          email: "bot@spam.invalid",
          company: "Spam Bot LLC",
          website: "https://spam.invalid",
        }),
      }),
      { INTAKE_EMAIL: { send: sendSpy } },
      ctx,
    );

    expect(res.status).toBe(200);
    const data = await res.json<any>();
    expect(data.ok).toBe(true);
    expect(data.delivered).toBe(false);
    expect(sendSpy).not.toHaveBeenCalled();
    expect(emitSpy).not.toHaveBeenCalled();
  });

  it("returns 502 and does NOT emit lead_intent when email delivery fails or binding is missing", async () => {
    const emitSpy = vi
      .spyOn(opsTelemetry, "emitOps")
      .mockImplementation(() => {});
    const failingSend = vi.fn(async () => {
      throw new Error("SMTP upstream timeout");
    });
    const { ctx } = makeCtx();

    const res = await handleLeadRequest(
      new Request("https://dora.pistacks.com/api/v1/lead", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "CF-Connecting-IP": "198.51.100.23",
        },
        body: JSON.stringify({
          email: "cfo@luxfund.lu",
          company: "LuxFund SA",
          plan: "advisory",
          currency: "GBP",
        }),
      }),
      { INTAKE_EMAIL: { send: failingSend } },
      ctx,
    );

    expect(res.status).toBe(502);
    const data = await res.json<any>();
    expect(data.ok).toBe(false);
    expect(data.delivered).toBe(false);
    expect(data.mailtoHref).toContain("mailto:nitin@pistacks.com?");
    expect(failingSend).toHaveBeenCalledTimes(1);

    // Only error telemetry is emitted — NEVER lead_intent
    expect(emitSpy).toHaveBeenCalledTimes(1);
    expect(emitSpy).toHaveBeenCalledWith(
      ctx,
      expect.any(Request),
      expect.objectContaining({
        app: "cleardora",
        kind: "error",
        route: "/api/v1/lead",
        errorName: "LeadEmailDeliveryError",
      }),
    );

    // Also verify missing binding returns 502 and never emits lead_intent
    emitSpy.mockClear();
    const missingRes = await handleLeadRequest(
      new Request("https://dora.pistacks.com/api/v1/lead", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "CF-Connecting-IP": "198.51.100.24",
        },
        body: JSON.stringify({
          email: "ops@dublinpay.ie",
          company: "DublinPay Ltd",
          currency: "USD",
        }),
      }),
      {},
      ctx,
    );
    expect(missingRes.status).toBe(502);
    expect(emitSpy).toHaveBeenCalledWith(
      ctx,
      expect.any(Request),
      expect.objectContaining({
        kind: "error",
        errorName: "LeadEmailDeliveryError",
      }),
    );
  });

  it("enforces per-IP rate limiting (5/min) and returns 429 on the 6th request", async () => {
    const sendSpy = vi.fn(async () => {});
    const { ctx } = makeCtx();
    const makeReq = () =>
      new Request("https://dora.pistacks.com/api/v1/lead", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "CF-Connecting-IP": "198.51.100.25",
        },
        body: JSON.stringify({
          email: "rate@testbank.eu",
          company: "TestBank EU",
          currency: "CAD",
        }),
      });

    for (let i = 0; i < 5; i++) {
      const res = await handleLeadRequest(
        makeReq(),
        { INTAKE_EMAIL: { send: sendSpy } },
        ctx,
      );
      expect(res.status).toBe(200);
    }

    const blocked = await handleLeadRequest(
      makeReq(),
      { INTAKE_EMAIL: { send: sendSpy } },
      ctx,
    );
    expect(blocked.status).toBe(429);
    const data = await blocked.json<any>();
    expect(data.ok).toBe(false);
    expect(data.error).toContain("nitin@pistacks.com");
    expect(sendSpy).toHaveBeenCalledTimes(5);
  });

  it("enforces method, content-type, and field validation", async () => {
    const getRes = await exports.default.fetch(
      "https://dora.pistacks.com/api/v1/lead",
    );
    expect(getRes.status).toBe(405);

    const wrongType = await exports.default.fetch(
      "https://dora.pistacks.com/api/v1/lead",
      {
        method: "POST",
        headers: { "Content-Type": "text/plain" },
        body: "hello",
      },
    );
    expect(wrongType.status).toBe(415);

    const badCurrency = await exports.default.fetch(
      "https://dora.pistacks.com/api/v1/lead",
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          email: "a@b.eu",
          company: "Acme EU",
          currency: "JPY",
        }),
      },
    );
    expect(badCurrency.status).toBe(422);
  });
});

describe("Conversion UI markers", () => {
  it("renders ?checkout=success banner and Wise B2B invoice form on validator and pricing", async () => {
    for (const path of ["/", "/pricing"]) {
      const res = await exports.default.fetch(
        "https://dora.pistacks.com" + path,
      );
      expect(res.status).toBe(200);
      const html = await res.text();
      expect(html).toContain('id="checkout-success-banner"');
      expect(html).toContain("Activate your ClearDORA license");
      expect(html).toContain('id="checkout-success-dismiss"');
      expect(html).toContain('id="wise-invoice-panel"');
      expect(html).toContain('id="wise-invoice-form"');
      expect(html).toContain('name="website"');
      expect(html).toContain('<option value="EUR">EUR</option>');
      expect(html).toContain('<option value="GBP">GBP</option>');
      expect(html).toContain('<option value="USD">USD</option>');
      expect(html).toContain('<option value="CAD">CAD</option>');
    }
  });
});

describe("opt-in checklist and checkout feedback", () => {
  const email = "test@example.com";
  const capture = { email, consent: true };
  function setup() {
    const emit = vi.spyOn(opsTelemetry, "emitOps").mockImplementation(() => {});
    const send = vi.fn().mockResolvedValue(undefined);
    const submit = (
      payload: unknown,
      path = "email-capture",
      internal = false,
    ) =>
      handleFeedback(
        new Request("https://unit.test/api/v1/" + path, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            ...(internal ? { "X-PiStack-Internal": "1" } : {}),
          },
          body: JSON.stringify(payload),
        }),
        { INTAKE_EMAIL: { send } as unknown as SendEmail },
        makeCtx().ctx,
      );
    return { send, emit, submit };
  }

  it("counts only accepted requests and keeps the address out of Ops", async () => {
    const { send, emit, submit } = setup();
    send.mockRejectedValueOnce(new Error(email));
    const failed = await submit(capture);
    expect(failed.status).toBe(503);
    expect(await failed.text()).not.toContain(email);
    expect(emit).not.toHaveBeenCalled();
    expect((await submit(capture)).status).toBe(202);
    expect(send).toHaveBeenLastCalledWith(
      expect.objectContaining({ replyTo: email }),
    );
    expect(emit.mock.calls.map((c) => c[2])).toEqual([
      {
        app: "cleardora",
        kind: "funnel",
        stage: "email_capture",
        route: "/api/v1/email-capture",
      },
    ]);
  });

  it("blocks extra fields, missing consent, header injection and oversized payloads", async () => {
    const { send, emit, submit } = setup();
    for (const data of [
      { email },
      { ...capture, consent: false },
      { ...capture, email: email + "\r\nBcc:x@y.com" },
      { ...capture, register: {} },
    ])
      expect((await submit(data)).status).toBe(422);
    expect((await submit("x".repeat(1025))).status).toBe(413);
    expect((await submit(capture)).status).toBe(429);
    expect(send).not.toHaveBeenCalled();
    expect(emit).not.toHaveBeenCalled();
  });

  it("suppresses internal messages and events", async () => {
    const { send, emit, submit } = setup();
    expect(
      await (await submit(capture, "email-capture", true)).json(),
    ).toMatchObject({ dryRun: true });
    await submit({ reason: "price" }, "checkout-exit", true);
    expect(send).not.toHaveBeenCalled();
    expect(emit).not.toHaveBeenCalled();
  });

  it("only records preset friction reasons", async () => {
    const { emit, submit } = setup();
    for (const data of [{ reason: email }, { reason: "price", email }])
      expect((await submit(data, "checkout-exit")).status).toBe(422);
    const reasons = ["price", "approval", "feature", "testing"];
    for (const reason of reasons)
      expect((await submit({ reason }, "checkout-exit")).status).toBe(202);
    expect(emit.mock.calls.map((c) => c[2])).toEqual(
      reasons.map((reason) => ({
        app: "cleardora",
        kind: "friction",
        route: "/api/v1/checkout-exit",
        category: "checkout_exit_reason",
        rule: "checkout_exit_reason:" + reason,
        message: reason,
      })),
    );
  });
});
