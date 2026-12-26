import React, { useEffect, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import { useAgent } from "agents/react";
import { useAgentChat } from "@cloudflare/ai-chat/react";

interface FieldChange {
  template: string;
  row: number;
  field: string;
  before: string;
  after: string;
}

interface ProposalSummary {
  id: string;
  baseRevision: number;
  title: string;
  rationale: string;
  totalChanges: number;
  changes: FieldChange[];
  beforeErrors: number;
  afterErrors: number;
  introducedWarnings: number;
  status: "pending" | "applied" | "dismissed" | "stale";
  appliedRevision?: number;
}

interface DoraAgentUiState {
  revision: number;
  hasRegister: boolean;
  sourceKind: string;
  sourceFilename: string;
  registerDigest: string;
  reportingProfile: string;
  passed: number;
  totalErrors: number;
  totalWarnings: number;
  truncated: boolean;
  entityCount: number;
  contractCount: number;
  providerCount: number;
  unresolvedCount: number;
  pendingProposals: ProposalSummary[];
}

const TOOL_LABELS: Record<string, string> = {
  inspect_register_gaps: "Inspecting register rules & gaps",
  lookup_gleif_lei: "Checking GLEIF LEI registry",
  classify_eba_service: "Classifying EBA ICT service code",
  propose_register_fix: "Preparing change proposal",
};

const QUICK_PROMPTS = [
  "Diagnose blocking errors & list required evidence",
  "Check which providers are missing valid LEIs",
  "Map free-text ICT services to EBA S01–S19 codes",
  "Summarize critical function and exit-plan gaps",
];

function DoraChatInner({
  sessionId,
  onResetSession,
}: {
  sessionId: string;
  onResetSession: () => void;
}) {
  const [agentState, setAgentState] = useState<DoraAgentUiState | null>(null);
  const [input, setInput] = useState("");
  const [busyProposalId, setBusyProposalId] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string>("");
  const [connected, setConnected] = useState(false);
  const messagesEndRef = useRef<HTMLDivElement | null>(null);

  const agent = useAgent<DoraAgentUiState>({
    agent: "dora-agent",
    name: sessionId,
    onStateUpdate: (nextState) => {
      setAgentState(nextState);
    },
    onOpen: () => setConnected(true),
    onClose: () => setConnected(false),
  });

  const { messages, sendMessage, status, stop, clearHistory, error } =
    useAgentChat({ agent });

  const isStreaming = status === "submitted" || status === "streaming";

  useEffect(() => {
    messagesEndRef.current?.scrollIntoView({ behavior: "smooth", block: "nearest" });
  }, [messages.length, isStreaming, agentState?.pendingProposals?.length]);

  // Listen for register sync events from the main host page
  useEffect(() => {
    const handler = async (ev: Event) => {
      const detail = (ev as CustomEvent).detail;
      if (!detail?.register) return;
      try {
        const res = (await agent.call("syncRegister", [
          {
            register: detail.register,
            sourceFilename: detail.sourceFilename ?? "",
            sourceKind: detail.sourceKind ?? "json",
            sourceDigest: detail.sourceDigest ?? "",
            archiveFindings: detail.archiveFindings ?? [],
            unresolvedCount: detail.unresolvedCount ?? 0,
            expectedRevision: detail.expectedRevision,
            replace: detail.replace ?? false,
          },
        ])) as { conflict?: boolean; error?: string; revision?: number };
        if (res?.conflict) {
          setActionError(res.error || "Workspace revision conflict. Reload to sync.");
        } else if (res?.revision) {
          window.dispatchEvent(
            new CustomEvent("cleardora:revision-synced", {
              detail: { revision: res.revision },
            }),
          );
        }
      } catch (err) {
        setActionError(err instanceof Error ? err.message : "Could not sync register.");
      }
    };
    window.addEventListener("cleardora:sync-register", handler);
    // Notify host page that chat is ready to receive the active register
    window.dispatchEvent(new CustomEvent("cleardora:chat-ready"));
    return () => window.removeEventListener("cleardora:sync-register", handler);
  }, [agent]);

  async function handleSend(textToSend?: string) {
    const content = (textToSend ?? input).trim();
    if (!content || isStreaming) return;
    setActionError("");
    if (!textToSend) setInput("");
    try {
      await sendMessage({
        role: "user",
        parts: [{ type: "text", text: content }],
      });
    } catch (err) {
      setActionError(err instanceof Error ? err.message : "Could not send message.");
    }
  }

  async function handleApplyProposal(proposalId: string) {
    setBusyProposalId(proposalId);
    setActionError("");
    try {
      const res = (await agent.call("applyProposal", [proposalId])) as {
        register: unknown;
        verification: unknown;
        revision: number;
      };
      if (res?.register && res?.verification) {
        window.dispatchEvent(
          new CustomEvent("cleardora:register-updated", { detail: res }),
        );
      }
    } catch (err) {
      setActionError(err instanceof Error ? err.message : "Could not apply proposal.");
    } finally {
      setBusyProposalId(null);
    }
  }

  async function handleDismissProposal(proposalId: string) {
    setBusyProposalId(proposalId);
    setActionError("");
    try {
      await agent.call("dismissProposal", [proposalId]);
    } catch (err) {
      setActionError(err instanceof Error ? err.message : "Could not dismiss proposal.");
    } finally {
      setBusyProposalId(null);
    }
  }

  async function handleDeleteWorkspace() {
    setActionError("");
    try {
      const resp = await fetch("/api/agent/session", { method: "DELETE" });
      if (!resp.ok) {
        const body = await resp.json().catch(() => ({}));
        throw new Error((body as any).error || "Could not delete workspace.");
      }
      clearHistory();
      setAgentState(null);
      window.dispatchEvent(new CustomEvent("cleardora:workspace-reset"));
      onResetSession();
    } catch (err) {
      setActionError(err instanceof Error ? err.message : "Could not reset workspace.");
    }
  }

  const activeProposals = (agentState?.pendingProposals ?? []).filter(
    (p) => p.status === "pending" || p.status === "applied",
  );

  return (
    <div className="cd-chat-shell" role="region" aria-label="DORA Filing Engineer">
      <div className="cd-chat-header">
        <div>
          <strong>Filing Engineer</strong>
          <span className="cd-chat-meta">
            {connected ? "Connected" : "Connecting…"}
            {agentState?.hasRegister
              ? ` · ${agentState.passed}/30 checks · ${agentState.totalErrors} errors · rev ${agentState.revision}`
              : " · Load a file or sample to start"}
          </span>
        </div>
        <div className="cd-chat-header-actions">
          <button
            type="button"
            className="secondary cd-chat-btn-sm"
            onClick={handleDeleteWorkspace}
            title="Clear chat history and delete saved session register"
          >
            Start fresh
          </button>
        </div>
      </div>

      <div className="cd-chat-notice">
        Changes are previewed first and applied only when you click Confirm &amp; Apply. Optional LEI lookups query the public GLEIF directory by LEI or legal name only.
      </div>

      <div className="cd-chat-messages" aria-live="polite">
        {messages.length === 0 && (
          <div className="cd-chat-empty">
            <p>
              Ask about any blocking DORA rule, missing provider LEI, service code mapping, or critical function gap.
            </p>
            <div className="cd-chat-chips">
              {QUICK_PROMPTS.map((prompt) => (
                <button
                  key={prompt}
                  type="button"
                  className="secondary cd-chat-chip"
                  disabled={isStreaming}
                  onClick={() => handleSend(prompt)}
                >
                  {prompt}
                </button>
              ))}
            </div>
          </div>
        )}

        {messages.map((msg) => {
          const isUser = msg.role === "user";
          return (
            <div
              key={msg.id}
              className={`cd-chat-msg ${isUser ? "cd-chat-msg-user" : "cd-chat-msg-assistant"}`}
            >
              <div className="cd-chat-role">{isUser ? "You" : "Filing Engineer"}</div>
              <div className="cd-chat-parts">
                {(msg.parts ?? []).map((part: any, idx: number) => {
                  if (part.type === "text" && part.text) {
                    return (
                      <div key={idx} className="cd-chat-text">
                        {part.text}
                      </div>
                    );
                  }
                  if (
                    typeof part.type === "string" &&
                    (part.type.startsWith("tool-") || part.type === "dynamic-tool")
                  ) {
                    const toolName =
                      part.toolName || part.type.replace(/^tool-/, "");
                    const done =
                      part.state === "output-available" ||
                      part.state === "result" ||
                      part.output !== undefined;
                    return (
                      <details key={idx} className="cd-tool-card">
                        <summary>
                          <span className={`cd-tool-dot ${done ? "done" : "running"}`} />
                          {TOOL_LABELS[toolName] || toolName}
                          <span className="cd-tool-state">
                            {done ? "Done" : "Running…"}
                          </span>
                        </summary>
                        {part.output !== undefined && (
                          <pre className="cd-tool-out">
                            {JSON.stringify(part.output, null, 2).slice(0, 1200)}
                          </pre>
                        )}
                      </details>
                    );
                  }
                  return null;
                })}
              </div>
            </div>
          );
        })}

        {isStreaming && (
          <div className="cd-chat-typing" role="status">
            <span className="cd-typing-dots" aria-hidden="true">
              <span>•</span>
              <span>•</span>
              <span>•</span>
            </span>
            Analyzing register and drafting response…
          </div>
        )}

        {activeProposals.length > 0 && (
          <div className="cd-proposals">
            {activeProposals.map((prop) => (
              <div
                key={prop.id}
                className={`cd-proposal-card cd-proposal-${prop.status}`}
              >
                <div className="cd-proposal-head">
                  <strong>{prop.title}</strong>
                  <span className="cd-proposal-delta">
                    {prop.beforeErrors} → {prop.afterErrors} errors
                  </span>
                </div>
                <p className="cd-proposal-rationale">{prop.rationale}</p>
                <details className="cd-proposal-diff" open={prop.status === "pending"}>
                  <summary>
                    Preview all {prop.totalChanges ?? prop.changes.length} field change(s)
                  </summary>
                  <ul>
                    {prop.changes.map((ch, i) => (
                      <li key={i}>
                        <code>
                          {ch.template} row {ch.row} · {ch.field}
                        </code>
                        : <span className="cd-before">{ch.before || "(empty)"}</span> →{" "}
                        <span className="cd-after">{ch.after}</span>
                      </li>
                    ))}
                  </ul>
                </details>
                {prop.status === "pending" ? (
                  <div className="cd-proposal-actions">
                    <button
                      type="button"
                      disabled={busyProposalId === prop.id}
                      onClick={() => handleApplyProposal(prop.id)}
                    >
                      {busyProposalId === prop.id ? "Applying…" : "Confirm & Apply"}
                    </button>
                    <button
                      type="button"
                      className="secondary"
                      disabled={busyProposalId === prop.id}
                      onClick={() => handleDismissProposal(prop.id)}
                    >
                      Dismiss
                    </button>
                  </div>
                ) : (
                  <div className="cd-proposal-applied">
                    Applied at revision {prop.appliedRevision}
                  </div>
                )}
              </div>
            ))}
          </div>
        )}

        <div ref={messagesEndRef} />
      </div>

      {(actionError || error) && (
        <div className="cd-chat-error" role="alert">
          {actionError || error?.message || "Connection error."}
        </div>
      )}

      <form
        className="cd-chat-form"
        onSubmit={(e) => {
          e.preventDefault();
          handleSend();
        }}
      >
        <input
          type="text"
          value={input}
          onChange={(e) => setInput(e.target.value)}
          placeholder="Ask to diagnose errors, verify LEIs, map S01–S19 codes, or propose fixes…"
          aria-label="Message Filing Engineer"
          disabled={isStreaming}
          maxLength={2000}
        />
        {isStreaming ? (
          <button type="button" className="secondary cd-stop-btn" onClick={() => stop()}>
            Stop
          </button>
        ) : (
          <button type="submit" disabled={!input.trim()}>
            Send
          </button>
        )}
      </form>
    </div>
  );
}

function DoraChatRoot() {
  const [sessionId, setSessionId] = useState<string | null>(null);
  const [bootError, setBootError] = useState<string>("");

  async function initSession() {
    setBootError("");
    try {
      const resp = await fetch("/api/agent/session", { method: "POST" });
      const data = (await resp.json()) as { sessionId?: string; error?: string };
      if (!resp.ok || !data.sessionId) {
        throw new Error(data.error || "Could not start Filing Engineer session.");
      }
      setSessionId(data.sessionId);
    } catch (err) {
      setBootError(err instanceof Error ? err.message : "Session error.");
    }
  }

  useEffect(() => {
    initSession();
    const onReopen = () => {
      setSessionId((cur) => {
        if (!cur) initSession();
        return cur;
      });
    };
    window.addEventListener("cleardora:open-chat", onReopen);
    return () => window.removeEventListener("cleardora:open-chat", onReopen);
  }, []);

  if (bootError) {
    return (
      <div className="cd-chat-error" role="alert">
        {bootError}{" "}
        <button type="button" className="secondary" onClick={initSession}>
          Retry
        </button>
      </div>
    );
  }
  if (!sessionId) {
    return <div className="cd-chat-typing">Starting Filing Engineer session…</div>;
  }
  return (
    <DoraChatInner
      key={sessionId}
      sessionId={sessionId}
      onResetSession={() => {
        setSessionId(null);
      }}
    />
  );
}

export function mountDoraChat(container: HTMLElement) {
  createRoot(container).render(<DoraChatRoot />);
}

const rootEl = document.getElementById("dora-chat-mount");
if (rootEl) {
  mountDoraChat(rootEl);
}
