import { describe, expect, it } from "vitest";
import { env, exports } from "cloudflare:workers";
import { runInDurableObject } from "cloudflare:test";
import { createHmac, randomBytes } from "node:crypto";
import { polarWebhook } from "../src/polar";
import { hash } from "../src/compiler";

const url = "https://cleardora.pistacks.com/api/webhooks/polar";
const key = randomBytes(32);
const bindings = {
  ...env,
  POLAR_WEBHOOK_SECRET: "whsec_" + key.toString("base64"),
  POLAR_BENEFIT_ID: "benefit",
};
function signed(body: string, offset = 0, sent = body) {
  const ts = Math.floor(Date.now() / 1000) + offset;
  const mac = createHmac("sha256", key)
    .update("delivery." + ts + "." + body)
    .digest("base64");
  return new Request(url, {
    method: "POST",
    body: sent,
    headers: {
      "webhook-id": "delivery",
      "webhook-timestamp": String(ts),
      "webhook-signature": "v1,invalid v1," + mac,
    },
  });
}
describe("Polar webhook", () => {
  it("serves health and restricts webhook methods", async () => {
    expect((await exports.default.fetch(new URL("/health", url))).status).toBe(
      200,
    );
    for (const method of ["GET", "HEAD"]) {
      const res = await exports.default.fetch(url, { method });
      expect(res.status).toBe(405);
      expect(res.headers.get("Allow")).toBe("POST");
    }
  });
  it("rejects unsigned, unconfigured, altered and expired requests", async () => {
    expect(
      (await exports.default.fetch(url, { method: "POST", body: "{}" })).status,
    ).toBe(401);
    expect((await polarWebhook(signed("{}"), env)).status).toBe(401);
    for (const req of [
      signed("{}", 0, "{} "),
      signed("{}", -301),
      signed("{}", 310),
    ])
      expect((await polarWebhook(req, bindings)).status).toBe(401);
  });
  it("bounds streamed bytes before authentication", async () => {
    const bytes = new Uint8Array(256 * 1024 + 1);
    const body = new ReadableStream<Uint8Array>({
      start(c) {
        c.enqueue(bytes.slice(0, -1));
        c.enqueue(bytes.slice(-1));
        c.close();
      },
    });
    expect(
      (await polarWebhook(new Request(url, { method: "POST", body }), bindings))
        .status,
    ).toBe(413);
    expect(
      (await exports.default.fetch(url, { method: "POST", body: bytes }))
        .status,
    ).toBe(413);
  });
  function grantFixture() {
    const id = crypto.randomUUID();
    const stub = env.DORA_DO.getByName("polar:" + hash(id));
    const read = () =>
      runInDurableObject(stub, (_, state) =>
        state.storage.sql
          .exec<{ v: string }>("SELECT v FROM state WHERE k='grant'")
          .toArray()
          .map((row) => JSON.parse(row.v)),
      );
    const send = async (
      active: boolean,
      benefit = "benefit",
      timestamp = active ? "2026-01-01T00:00:00Z" : "2026-01-02T00:00:00Z",
    ) => {
      const event = {
        type: active ? "benefit_grant.created" : "benefit_grant.revoked",
        timestamp,
        data: {
          id,
          benefit_id: benefit,
          is_granted: active,
          is_revoked: !active,
          label: "€",
        },
      };
      expect(
        (
          await polarWebhook(
            signed(JSON.stringify(event, null, 2) + "\n"),
            bindings,
          )
        ).status,
      ).toBe(200);
    };
    return { read, send, stub };
  }

  it("orders new events against legacy millisecond records", async () => {
    const { read, send, stub } = grantFixture();
    const at = Date.parse("2026-01-01T00:00:00.001Z");
    await runInDurableObject(stub, (_, state) => {
      state.storage.sql.exec(
        "INSERT INTO state VALUES('grant', ?)",
        JSON.stringify({ at, granted: false }),
      );
    });
    await send(true, "benefit", "2026-01-01T00:00:00.000999999Z");
    expect(await read()).toMatchObject([{ granted: false }]);
    await send(true, "benefit", "2026-01-01T00:00:00.001000001Z");
    expect(await read()).toMatchObject([{ granted: true }]);
  });

  it.each([
    ["000900Z", "000100Z", true],
    ["000000002Z", "000000001Z", true],
    ["000100Z", "000100000+00:00", false],
    ["000100Z", "000100001Z", false],
  ] as const)(
    "orders grant %s and revocation %s in either delivery order",
    async (grant, revoke, expected) => {
      for (const first of [true, false]) {
        const { read, send } = grantFixture();
        for (const active of [first, !first]) {
          await send(
            active,
            "benefit",
            "2026-01-01T00:00:00." + (active ? grant : revoke),
          );
        }
        expect(await read()).toMatchObject([{ granted: expected }]);
      }
    },
  );

  it("authenticates exact UTF-8 bytes and persists only matching grants with replay protection", async () => {
    const { read, send } = grantFixture();
    await send(true, "other");
    expect(await read()).toEqual([]);
    await send(true);
    expect(await read()).toMatchObject([{ granted: true }]);
    await send(false);
    await send(false);
    await send(true);
    expect(await read()).toMatchObject([{ granted: false }]);
  });
});
