import { isTestRuntime } from "./telemetryRuntime";
export const OPS_INGEST_URL = "https://ops.pistacks.com/v1/ingest";
export const OPS_APP = "cleardora";
export const SENTRY_DSN =
  "https://705b84095337618d7c57a44ad84a72b5@o4511750465650688.ingest.de.sentry.io/4512603742666832";

// Match pistack-ops hygiene.ts. Never forward a client-supplied object.
const mcpClients = new Set([
  "claude",
  "claude-ai",
  "claude-desktop",
  "claude-code",
  "claude-vscode",
  "chatgpt",
  "codex",
  "codex-mcp-client",
  "cursor",
  "vscode",
  "cline",
  "windsurf",
  "gemini-cli",
  "mcp-inspector",
  "inspector",
  "mcp-remote",
]);

export function mcpClientName(value: unknown) {
  const name =
    typeof value === "string" && value.length <= 64
      ? value.trim().toLowerCase()
      : "";
  return mcpClients.has(name) ? name : "unknown";
}

export type OpsEventPayload =
  | {
      app: string;
      kind: "funnel";
      stage: "mcp_call";
      route: string;
      toolName: string;
      clientInfo: { name: string };
    }
  | {
      app: string;
      kind: "error";
      route: string;
      errorName: string;
      message: string;
      stack?: string;
    }
  | {
      app: string;
      kind: "funnel";
      stage:
        | "pageview"
        | "sample_run"
        | "real_run"
        | "own_data_success"
        | "upgrade_click"
        | "export_attempt"
        | "export"
        | "email_capture"
        | "lead_intent";
      route: string;
      context?: string;
      ipHash?: string;
    }
  | {
      app: string;
      kind: "friction";
      route: string;
      category:
        | "verifier_fail"
        | "user_report"
        | "client_friction"
        | "checkout_exit_reason";
      rule: string;
      message: string;
      context?: string;
    };

export interface SentryStackFrame {
  filename: string;
  function?: string;
  lineno?: number;
  colno?: number;
  in_app?: boolean;
}

export function sanitizeOpsMessage(raw: string, maxLen = 240): string {
  return String(raw || "")
    .replace(/\b(?:Bearer\s+)[A-Za-z0-9._-]+/gi, "[redacted_key]")
    .replace(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi, "[email]")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, maxLen);
}

export function parseSentryDsn(
  dsn: string,
): { dsn: string; endpoint: string } | null {
  if (!dsn) return null;
  try {
    const u = new URL(dsn);
    const publicKey = u.username;
    const projectId = u.pathname.replace(/^\/+/, "").trim();
    if (!publicKey || !u.host || !projectId) return null;
    return {
      dsn,
      endpoint: `${u.protocol}//${u.host}/api/${projectId}/envelope/?sentry_key=${encodeURIComponent(publicKey)}&sentry_version=7`,
    };
  } catch {
    return null;
  }
}

export function parseStackFrames(stack?: string): SentryStackFrame[] {
  if (!stack) return [];
  const frames: SentryStackFrame[] = [];
  for (const rawLine of stack.split("\n")) {
    const line = rawLine.trim();
    const m1 = /^at\s+(.+?)\s+\((.+):(\d+):(\d+)\)$/.exec(line);
    if (m1) {
      frames.push({
        function: m1[1],
        filename: m1[2],
        lineno: Number(m1[3]),
        colno: Number(m1[4]),
        in_app: !m1[2].includes("node_modules"),
      });
      continue;
    }
    const m2 = /^at\s+(.+):(\d+):(\d+)$/.exec(line);
    if (m2) {
      frames.push({
        function: "<anonymous>",
        filename: m2[1],
        lineno: Number(m2[2]),
        colno: Number(m2[3]),
        in_app: !m2[1].includes("node_modules"),
      });
    }
  }
  return frames.reverse();
}

function sanitizeRequestUrl(rawUrl: string): string {
  try {
    const u = new URL(rawUrl);
    return `${u.origin}${u.pathname}`;
  } catch {
    return rawUrl.slice(0, 200);
  }
}

async function reportSentryEvent(
  event: OpsEventPayload,
  request?: Request,
  dsnOverride?: string,
): Promise<void> {
  if (event.kind !== "error" && event.kind !== "friction") return;
  const parsed = parseSentryDsn(dsnOverride ?? SENTRY_DSN);
  if (!parsed) return;

  const eventId = crypto.randomUUID().replace(/-/g, "");
  const nowIso = new Date().toISOString();
  const ua = request?.headers.get("user-agent");

  const basePayload: Record<string, unknown> = {
    event_id: eventId,
    timestamp: nowIso,
    platform: "javascript",
    environment: "production",
    server_name: "cleardora.pistacks.com",
    transaction: event.route,
    sdk: { name: "cleardora.workers.envelope", version: "1.0.0" },
    ...(request
      ? {
          request: {
            url: sanitizeRequestUrl(request.url),
            method: request.method,
            ...(ua ? { headers: { "User-Agent": ua } } : {}),
          },
        }
      : {}),
  };

  let sentryEvent: Record<string, unknown>;
  if (event.kind === "error") {
    const frames = parseStackFrames(event.stack);
    sentryEvent = {
      ...basePayload,
      level: "error",
      tags: {
        app: event.app,
        route: event.route,
        kind: "error",
      },
      exception: {
        values: [
          {
            type: event.errorName || "Error",
            value: event.message,
            ...(frames.length > 0 ? { stacktrace: { frames } } : {}),
          },
        ],
      },
    };
  } else {
    sentryEvent = {
      ...basePayload,
      level: "warning",
      message: {
        formatted: `[${event.app}] ${event.rule}: ${event.message}`,
      },
      fingerprint: [event.app, event.category, event.rule],
      tags: {
        app: event.app,
        rule: event.rule,
        category: event.category,
        route: event.route,
      },
      ...(event.context ? { extra: { context: event.context } } : {}),
    };
  }

  const envelopeHeader = JSON.stringify({
    event_id: eventId,
    sent_at: nowIso,
    dsn: parsed.dsn,
    sdk: { name: "cleardora.workers.envelope", version: "1.0.0" },
  });
  const itemHeader = JSON.stringify({ type: "event" });
  const envelopeBody = `${envelopeHeader}\n${itemHeader}\n${JSON.stringify(sentryEvent)}`;

  await fetch(parsed.endpoint, {
    method: "POST",
    headers: { "Content-Type": "application/x-sentry-envelope" },
    body: envelopeBody,
  }).catch(() => {});
}

export function runStage(request: Request) {
  if (skipTelemetry(request) || request.headers.get("x-preview") === "1")
    return null;
  return request.headers.get("x-sample") === "1" ? "sample_run" : "real_run";
}

export function browserAgent(ua: string) {
  return (
    /^Mozilla\/5\.0 /i.test(ua) &&
    !/bot|crawl|spider|slurp|preview|prefetch|prerender|qa-audit|playwright|puppeteer|selenium|phantomjs|python-requests|httpie|headless|curl|wget|python-urllib|pistackverifier|lighthouse|gtmetrix|facebookexternalhit/i.test(
      ua,
    )
  );
}

export function skipTelemetry(request: Request) {
  const url = new URL(request.url);
  return (
    // Wrangler can rewrite a local HTTP preview to the first custom domain.
    url.protocol !== "https:" ||
    ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname) ||
    synthetic(request)
  );
}

export function synthetic(request: Request) {
  const url = new URL(request.url);
  return (
    request.headers.has("x-vitest") ||
    request.headers.has("x-ops-capture") ||
    request.headers.get("x-pistack-internal") === "1" ||
    request.headers.get("x-synthetic") === "1" ||
    url.searchParams.get("internal") === "1"
  );
}

export function shouldSkipOpsFetch(request?: Request): boolean {
  if (request && skipTelemetry(request)) {
    return true;
  }
  if (isTestRuntime()) return true;
  if (
    !request ||
    !["cleardora.pistacks.com", "dora.pistacks.com"].includes(
      new URL(request.url).host,
    )
  )
    return true;
  return false;
}

export type PaidMetadata = { order_id: string; totalAmountCents: number };

// Only the billing alarm sends verified purchases. Never forward webhook headers.
export async function sendPaid({
  order_id,
  totalAmountCents,
}: PaidMetadata): Promise<boolean> {
  if (
    isTestRuntime() ||
    !Number.isSafeInteger(totalAmountCents) ||
    totalAmountCents <= 0 ||
    !order_id
  )
    return false;
  try {
    const response = await fetch(OPS_INGEST_URL, {
      method: "POST",
      redirect: "manual",
      signal: AbortSignal.timeout(5000),
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        app: OPS_APP,
        kind: "funnel",
        stage: "checkout_paid",
        metadata: { order_id, totalAmountCents },
        route: "/api/webhooks/polar",
        isBot: false,
      }),
    });
    return response.ok;
  } catch {
    return false;
  }
}

export async function reportOps(
  event: OpsEventPayload,
  request?: Request,
): Promise<void> {
  if (shouldSkipOpsFetch(request)) return;
  try {
    const headers: Record<string, string> = {
      "Content-Type": "application/json",
    };
    const feedback =
      (event.kind === "friction" &&
        event.category === "checkout_exit_reason") ||
      (event.kind === "funnel" && event.stage === "email_capture");
    const ua = request?.headers.get("user-agent") || "";
    // Ops treats an absent UA as a bot. Keep only the class for opt-in events.
    if (feedback) {
      headers["User-Agent"] = browserAgent(ua)
        ? "Mozilla/5.0"
        : "ClearDORA-Bot";
    } else if (event.kind === "funnel" && event.stage === "mcp_call") {
      // Preserve Ops bot classification without sending a raw client identifier.
      const bot =
        ua.trim().length < 8 ||
        /bot|crawl|spider|slurp|bingpreview|headless|curl|wget|python-urllib|pistackverifier|lighthouse|gtmetrix|facebookexternalhit/i.test(
          ua,
        );
      headers["User-Agent"] = bot ? "ClearDORA-Bot" : "ClearDORA-MCP";
    } else if (ua) headers["User-Agent"] = ua;
    const opsTask = fetch(OPS_INGEST_URL, {
      method: "POST",
      headers,
      body: JSON.stringify(event),
    }).catch(() => {});

    if (feedback) {
      await opsTask;
      return;
    }
    const sentryTask = reportSentryEvent(event, request).catch(() => {});
    await Promise.allSettled([opsTask, sentryTask]);
  } catch {
    // Telemetry must never disrupt request handling
  }
}

export function emitOps(
  ctx: Pick<ExecutionContext, "waitUntil"> | undefined,
  request: Request | undefined,
  event: OpsEventPayload,
): void {
  const promise = reportOps(event, request).catch(() => {});
  if (ctx && typeof ctx.waitUntil === "function") {
    try {
      ctx.waitUntil(promise);
    } catch {
      // Ignore synthetic test execution contexts
    }
  }
}
