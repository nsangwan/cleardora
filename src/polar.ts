import { hash } from "./compiler";
const limit = 256 * 1024;
const encoder = new TextEncoder();
const events = new Set([
  "benefit_grant.created",
  "benefit_grant.updated",
  "benefit_grant.cycled",
  "benefit_grant.revoked",
]);

function reply(status: number) {
  return new Response(null, {
    status,
    headers: {
      "Cache-Control": "no-store",
      ...(status === 405 ? { Allow: "POST" } : {}),
    },
  });
}

async function readBody(req: Request) {
  if (Number(req.headers.get("content-length")) > limit) return reply(413);
  const reader = req.body?.getReader();
  if (!reader) return new Uint8Array();
  const bytes = new Uint8Array(limit);
  let size = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (size + value.length > limit) {
        void reader.cancel().catch(() => {});
        return reply(413);
      }
      bytes.set(value, size);
      size += value.length;
    }
    return bytes.subarray(0, size);
  } catch {
    return reply(400);
  } finally {
    reader.releaseLock();
  }
}

async function verified(headers: Headers, body: Uint8Array, secret?: string) {
  const id = headers.get("webhook-id");
  const ts = headers.get("webhook-timestamp");
  const signatures = headers.get("webhook-signature");
  const key = secret?.trim();
  if (
    !key ||
    !id ||
    !/^[\w-]{1,128}$/.test(id) ||
    !ts ||
    !/^\d+$/.test(ts) ||
    Math.abs(Math.floor(Date.now() / 1000) - Number(ts)) > 300 ||
    !signatures ||
    signatures.length > 1024
  )
    return false;
  try {
    const keys = [encoder.encode(key)];
    if (key.startsWith("whsec_")) {
      // Current Standard Webhooks keys are decoded. Legacy Polar endpoints
      // used the entire prefixed string as UTF-8 instead.
      const decoded = Uint8Array.from(atob(key.slice(6)), (c) =>
        c.charCodeAt(0),
      );
      if (!decoded.length) return false;
      keys.unshift(decoded);
    }
    const candidates = signatures
      .split(/\s+/)
      .filter((sig) => /^v1,[A-Za-z0-9+/]{43}=$/.test(sig))
      .map((sig) => encoder.encode(sig.slice(3)));
    if (!candidates.length) return false;
    const prefix = encoder.encode(`${id}.${ts}.`);
    const message = new Uint8Array(prefix.length + body.length);
    message.set(prefix);
    message.set(body, prefix.length);
    for (const raw of keys) {
      const hmac = await crypto.subtle.importKey(
        "raw",
        raw,
        { name: "HMAC", hash: "SHA-256" },
        false,
        ["sign"],
      );
      const mac = await crypto.subtle.sign("HMAC", hmac, message);
      const expected = encoder.encode(
        btoa(String.fromCharCode(...new Uint8Array(mac))),
      );
      if (
        candidates.some((sig) => crypto.subtle.timingSafeEqual(expected, sig))
      )
        return true;
    }
    return false;
  } catch {
    return false;
  }
}

function eventNanoseconds(timestamp: unknown): bigint | null {
  if (typeof timestamp !== "string") return null;
  const match =
    /^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2})(?:\.(\d{1,9}))?(Z|[+-]\d{2}:?\d{2})$/i.exec(
      timestamp,
    );
  if (!match) return null;
  // Parse only whole seconds so Date cannot truncate the fractional part.
  const milliseconds = Date.parse(match[1] + match[3]);
  if (!Number.isFinite(milliseconds)) return null;
  return (
    BigInt(milliseconds) * 1_000_000n + BigInt((match[2] ?? "").padEnd(9, "0"))
  );
}

export async function polarWebhook(
  req: Request,
  env: Env & { POLAR_WEBHOOK_SECRET?: string; POLAR_BENEFIT_ID?: string },
) {
  if (req.method !== "POST") return reply(405);
  const bytes = await readBody(req);
  if (bytes instanceof Response) return bytes;
  if (!(await verified(req.headers, bytes, env.POLAR_WEBHOOK_SECRET)))
    return reply(401);

  let event;
  try {
    event = JSON.parse(
      new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes),
    );
  } catch {
    return reply(400);
  }
  if (typeof event?.type !== "string") return reply(400);
  if (!events.has(event.type)) return reply(200);
  const { data, timestamp } = event;
  if (!env.POLAR_BENEFIT_ID) return reply(503);
  if (typeof data?.benefit_id !== "string") return reply(400);
  if (data.benefit_id !== env.POLAR_BENEFIT_ID) return reply(200);
  const at = eventNanoseconds(timestamp);
  if (
    at === null ||
    typeof data.id !== "string" ||
    !/^[\w-]{1,128}$/.test(data.id) ||
    typeof data.is_granted !== "boolean" ||
    typeof data.is_revoked !== "boolean"
  )
    return reply(400);
  const granted =
    event.type !== "benefit_grant.revoked" &&
    data.is_granted &&
    !data.is_revoked;
  try {
    await env.DORA_DO.getByName("polar:" + hash(data.id)).recordGrant(
      at.toString(),
      granted,
    );
    return reply(200);
  } catch {
    return reply(503);
  }
}
