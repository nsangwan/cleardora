import { OPS_APP, runStage } from "./opsTelemetry";
import { ids, type Register } from "./templates";
import { rules, type Issue } from "./verifier";

declare global {
  interface Env {
    OPS_EVAL_INGEST_TOKEN?: string;
  }
}

type Outcome = {
  valid?: boolean;
  passed?: number;
  checks?: { id: string; status: string }[];
  warnings?: Issue[];
  errors?: Issue[];
  status?: number;
  format?: boolean;
  expectedCheckDigits?: string | null;
  manifest?: { bytes: number };
};

const redacted = "[REDACTED]";
export function scrub(text: string) {
  // Drop oversized strings whole so a truncated credential cannot escape detection.
  if (text.length > 2048) return "[omitted]";
  // Decode ASCII escapes before matching, including mixed literal/encoded addresses.
  return text
    .replace(/%([0-7][a-f0-9])/gi, (_, hex) =>
      String.fromCharCode(parseInt(hex, 16)),
    )
    .replace(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi, redacted)
    .replace(/\+?\(?\d(?:[().\s-]*\d){6,}/g, redacted)
    .replace(
      /(?:api[-_ ]?key|password|passwd|secret|token|cookie|authorization|private[-_ ]?key|license[-_ ]?key)["']?\s*[:=][\s\S]*|-----BEGIN [^-]*PRIVATE KEY-----[\s\S]*/gi,
      redacted,
    )
    .replace(/\b(?:Bearer|Basic)\s+[^\s"',;]+/gi, redacted)
    .replace(
      /(?:sk[-_]|pk_|whsec_|gh[pousr]_|github_pat_|apify_api_|polar_|AKIA|AIza|xox[baprs]-|eyJ)[a-z0-9_.~-]+/gi,
      redacted,
    )
    .replace(/\b[a-f0-9]{32,}\b/gi, redacted);
}

// Only project known templates and rules. The summary size is independent of
// register size, and verifier messages and fixes can echo arbitrary cell text.
function summarizeInput(input: Register | { lei: string }) {
  if ("lei" in input) return { hasLei: input.lei.length > 0 };
  return {
    schemaVersion: "4.0",
    rowCounts: Object.fromEntries(
      ids.map((id) => [id, input.tables[id]?.length ?? 0]),
    ),
  };
}

function summarizeIssues(issues: Issue[] = []) {
  const counts = new Map<string, number>();
  for (const { id } of issues) counts.set(id, (counts.get(id) ?? 0) + 1);
  return rules
    .filter((rule) => counts.has(rule.id))
    .map(({ id, ebaRuleRef }) => ({ id, ebaRuleRef, count: counts.get(id) }));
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
  const isSample =
    "lei" in input
      ? /^\s*990000DORATEST/i.test(input.lei)
      : input.tables[ids[0]]?.[0]?.entityLei?.startsWith("990000DORATEST");
  if (isSample) return;
  const durationMs = Date.now() - started;
  // Yield before scrubbing so even local serialization stays off the response path.
  async function send() {
    await new Promise((resolve) => setTimeout(resolve, 0));
    const summary = summarizeInput(input);
    const {
      valid,
      passed,
      checks,
      format,
      expectedCheckDigits,
      status,
      manifest,
    } = result;
    const payload = {
      app: OPS_APP,
      route: new URL(req.url).pathname,
      runId: crypto.randomUUID(),
      inputPayload: tool
        ? { tool, arguments: "lei" in input ? summary : { register: summary } }
        : summary,
      outputPayload: {
        valid,
        passed,
        checks: checks?.flatMap((check) => {
          const rule = rules.find((rule) => rule.id === check.id);
          return rule && ["pass", "warning", "error"].includes(check.status)
            ? [
                {
                  id: rule.id,
                  ebaRuleRef: rule.ebaRuleRef,
                  status: check.status,
                },
              ]
            : [];
        }),
        format,
        expectedCheckDigits:
          expectedCheckDigits && /^\d{2}$/.test(expectedCheckDigits)
            ? expectedCheckDigits
            : undefined,
        status,
        zipBytes: manifest?.bytes,
      },
      warnings: summarizeIssues(result.warnings),
      errors: summarizeIssues(result.errors),
      durationMs,
      ts: new Date(started).toISOString(),
    };
    const body = JSON.stringify(payload, function (key, value) {
      // Generated UUIDs and timestamps can resemble phone numbers.
      if (this === payload && (key === "runId" || key === "ts")) return value;
      return typeof value === "string" ? scrub(value) : value;
    });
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
