import { OPS_APP, runStage } from "./opsTelemetry";
import { ids, type Register } from "./templates";

declare global {
  interface Env {
    OPS_EVAL_INGEST_TOKEN?: string;
  }
}

type Outcome = {
  valid?: boolean;
  passed?: number;
  checks?: unknown[];
  warnings?: unknown[];
  errors?: unknown[];
  error?: string;
  status?: number;
  format?: boolean;
  expectedCheckDigits?: string | null;
  manifest?: { bytes: number };
};

const redacted = "[REDACTED]";
function scrub(text: string) {
  // Drop oversized cells whole so a truncated credential cannot escape detection.
  if (text.length > 2048) return "[omitted]";
  return text
    .replace(
      /(?:api[-_ ]?key|password|passwd|secret|token|cookie|authorization|private[-_ ]?key|license[-_ ]?key)["']?\s*[:=][\s\S]*|-----BEGIN [^-]*PRIVATE KEY-----[\s\S]*/gi,
      redacted,
    )
    .replace(/\b(?:Bearer|Basic)\s+[^\s"',;]+/gi, redacted)
    .replace(
      /(?:sk[-_]|pk_|whsec_|gh[pousr]_|github_pat_|apify_api_|polar_|AKIA|AIza|xox[baprs]-|eyJ)[a-z0-9_.~-]+/gi,
      redacted,
    )
    .replace(/\b[a-f0-9]{32,}\b/gi, redacted)
    .replace(/(?:\d[\s-]*){12,}\d/g, redacted);
}

// Only walk normalized tables and verifier output. Cap work before serialization.
function bounded(value: unknown, limit: number) {
  let remaining = limit;
  function visit(item: unknown): unknown {
    if (remaining <= 0) return "[omitted]";
    remaining -= 8;
    if (typeof item === "string") {
      const clean = scrub(item);
      remaining -= clean.length;
      return clean;
    }
    if (typeof item === "number" && Math.abs(item) >= 1e12) return redacted;
    if (Array.isArray(item)) {
      const out = [];
      for (const entry of item) {
        if (remaining <= 0) break;
        out.push(visit(entry));
      }
      return out;
    }
    if (!item || typeof item !== "object") return item;
    const out: Record<string, unknown> = Object.create(null);
    for (const [key, entry] of Object.entries(item)) {
      if (remaining <= 0) break;
      remaining -= key.length;
      out[scrub(key)] =
        /secret|token|password|authorization|cookie|api[-_ ]?key|cardNumber|^pan$/i.test(
          key,
        )
          ? redacted
          : visit(entry);
    }
    return out;
  }
  const result = visit(value);
  const bytes = new TextEncoder().encode(JSON.stringify(result));
  if (remaining > 0 && bytes.length <= limit) return result;
  const summary = {
    truncated: true,
    preview: new TextDecoder().decode(bytes.subarray(0, limit / 2 - 64)),
  };
  return Array.isArray(value) ? [summary] : summary;
}

export function captureRun(
  ctx: ExecutionContext,
  req: Request,
  env: Env,
  started: number,
  input: Register | { lei: string },
  result: Outcome,
  tool?: string,
) {
  const token = env.OPS_EVAL_INGEST_TOKEN?.trim();
  if (!token || !ctx?.waitUntil || runStage(req) !== "real_run") return;
  const entity =
    "lei" in input ? input.lei : input.tables[ids[0]]?.[0]?.entityLei;
  if (entity?.startsWith("990000DORATEST")) return;
  const durationMs = Date.now() - started;
  // Yield before scrubbing so even local serialization stays off the response path.
  async function send() {
    await new Promise((resolve) => setTimeout(resolve, 0));
    const {
      valid,
      passed,
      checks,
      format,
      expectedCheckDigits,
      status,
      error,
      manifest,
    } = result;
    const payload = {
      app: OPS_APP,
      route: new URL(req.url).pathname,
      runId: crypto.randomUUID(),
      inputPayload: bounded(
        tool
          ? { tool, arguments: "lei" in input ? input : { register: input } }
          : input,
        36000,
      ),
      outputPayload: bounded(
        {
          valid,
          passed,
          checks,
          format,
          expectedCheckDigits,
          status,
          error,
          zipBytes: manifest?.bytes,
        },
        10000,
      ),
      warnings: bounded(result.warnings ?? [], 8000),
      errors: bounded(result.errors ?? [], 8000),
      durationMs,
      ts: new Date(started).toISOString(),
    };
    const body = JSON.stringify(payload);
    if (new TextEncoder().encode(body).length >= 65536) return;
    await fetch("https://ops.pistacks.com/v1/evals/real-runs", {
      method: "POST",
      redirect: "manual",
      signal: AbortSignal.timeout(5000),
      headers: {
        Authorization: "Bearer " + token,
        "Content-Type": "application/json",
      },
      body,
    });
  }
  try {
    ctx.waitUntil(send().catch(() => {}));
  } catch {
    // A closing execution context must not turn a completed run into an error.
  }
}
