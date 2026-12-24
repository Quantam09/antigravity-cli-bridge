import type {
  AgentActivityEvent,
  AgentProviderConfig,
  BridgeConfig,
  RunAgentRequest,
  RunAgentResult,
  TokenUsage,
} from "../types.js";
import { composePrompt, extractTextContent, safeJsonParse, spawnCli } from "./runner.js";

function truncatePreview(text: string, maxLen = 220): string {
  const oneLine = text.replace(/\r?\n/g, " ↵ ").replace(/\s+/g, " ").trim();
  if (oneLine.length <= maxLen) return oneLine;
  return oneLine.slice(0, maxLen - 1) + "…";
}

function summarizeToolArgs(rawArgs: unknown): string {
  if (typeof rawArgs === "string") {
    try {
      const parsed = JSON.parse(rawArgs) as Record<string, unknown>;
      return summarizeToolArgs(parsed);
    } catch {
      return truncatePreview(rawArgs, 120);
    }
  }
  if (rawArgs && typeof rawArgs === "object") {
    const obj = rawArgs as Record<string, unknown>;
    const priorityKeys = ["path", "file_path", "filePath", "command", "cmd", "pattern", "query", "url", "glob"];
    for (const k of priorityKeys) {
      if (typeof obj[k] === "string" && obj[k]) {
        return `${k}=${truncatePreview(obj[k] as string, 100)}`;
      }
    }
    const keys = Object.keys(obj);
    if (keys.length === 0) return "";
    return truncatePreview(
      keys
        .slice(0, 3)
        .map((k) => `${k}=${typeof obj[k] === "string" ? obj[k] : JSON.stringify(obj[k])}`)
        .join(", "),
      120,
    );
  }
  return "";
}

function extractThinkingContent(obj: Record<string, unknown>): string[] {
  const thoughts: string[] = [];
  if (typeof obj.reasoning_content === "string" && obj.reasoning_content.trim()) {
    thoughts.push(obj.reasoning_content.trim());
  }
  if (typeof obj.thinking === "string" && obj.thinking.trim()) {
    thoughts.push(obj.thinking.trim());
  }
  if (Array.isArray(obj.content)) {
    for (const block of obj.content) {
      if (block && typeof block === "object") {
        const b = block as Record<string, unknown>;
        const t = typeof b.type === "string" ? b.type.toLowerCase() : "";
        if (t === "think" || t === "thinking" || t === "reasoning") {
          const txt =
            typeof b.think === "string"
              ? b.think
              : typeof b.thinking === "string"
                ? b.thinking
                : typeof b.text === "string"
                  ? b.text
                  : "";
          if (txt.trim()) thoughts.push(txt.trim());
        }
      }
    }
  }
  return thoughts;
}

/**
 * Adapter for Moonshot AI Kimi Code CLI (`kimi`).
 *
 * Uses `kimi -p ... --output-format stream-json` for non-interactive runs
 * and `--session <id>` for resuming prior sessions.
 * Captures assistant replies, tool_calls, tool results, thinking/reasoning,
 * and session metadata as live behind-the-scenes activity events.
 */
export async function runKimi(
  req: RunAgentRequest,
  provider: AgentProviderConfig,
  config: BridgeConfig,
): Promise<RunAgentResult> {
  const effectiveContext =
    req.permissionMode === "read-only"
      ? [
          req.systemContext?.trim(),
          "READ-ONLY MODE: Inspect files and answer only. Do not create, modify, or delete any files or run mutating commands.",
        ]
          .filter(Boolean)
          .join("\n\n")
      : req.systemContext;
  const fullPrompt = composePrompt(req.prompt, effectiveContext);
  const args: string[] = ["-p", fullPrompt, "--output-format", "stream-json"];

  if (req.providerSessionId) {
    args.push("--session", req.providerSessionId);
  }

  const model = req.model ?? provider.defaultModel;
  if (model) {
    args.push("--model", model);
  }

  if (provider.extraArgs?.length) {
    args.push(...provider.extraArgs);
  }

  let sessionId = req.providerSessionId;
  const assistantChunks: string[] = [];
  const events: AgentActivityEvent[] = [];
  const toolNamesById = new Map<string, string>();
  let finalResult: string | undefined;
  let errorMsg: string | undefined;
  let usage: TokenUsage | undefined;

  const emit = (partial: Omit<AgentActivityEvent, "timestamp" | "agent">) => {
    const ev: AgentActivityEvent = {
      timestamp: new Date().toISOString(),
      agent: req.agent,
      ...partial,
    };
    events.push(ev);
    req.onEvent?.(ev);
  };

  const out = await spawnCli({
    command: provider.command,
    args,
    cwd: req.cwd,
    env: provider.env,
    timeoutSeconds: req.timeoutSeconds,
    maxRecursionDepth: config.maxRecursionDepth,
    targetAgent: req.agent,
    callerAgent: req.callerAgent,
    onStdoutLine: (line) => {
      const obj = safeJsonParse(line);
      if (!obj) return;

      if (typeof obj.session_id === "string" && obj.session_id) {
        sessionId = obj.session_id;
      } else if (typeof obj.sessionId === "string" && obj.sessionId) {
        sessionId = obj.sessionId;
      }

      const role = typeof obj.role === "string" ? obj.role : "";
      const eventType =
        typeof obj.type === "string"
          ? obj.type
          : typeof obj.event === "string"
            ? obj.event
            : "";

      if (role === "meta") {
        if (eventType === "system.version" && typeof obj.version === "string") {
          emit({ kind: "meta", summary: `Kimi CLI v${obj.version}${model ? ` (${model})` : ""}` });
        } else if (eventType === "session.resume_hint" && typeof obj.session_id === "string") {
          emit({ kind: "meta", summary: `Kimi session ${obj.session_id}` });
        }
        return;
      }

      // Capture thinking / reasoning blocks if present
      for (const thought of extractThinkingContent(obj)) {
        emit({
          kind: "thinking",
          summary: truncatePreview(thought, 180),
          detail: thought.length > 180 ? thought.slice(0, 1200) : undefined,
        });
      }

      // Capture assistant tool_calls (Kimi Code 2.x OpenAI-style function calls)
      if (role === "assistant" && Array.isArray(obj.tool_calls)) {
        for (const tc of obj.tool_calls) {
          if (!tc || typeof tc !== "object") continue;
          const call = tc as Record<string, unknown>;
          const id = typeof call.id === "string" ? call.id : undefined;
          const fn = call.function && typeof call.function === "object"
            ? (call.function as Record<string, unknown>)
            : undefined;
          const name =
            (fn && typeof fn.name === "string" ? fn.name : undefined) ??
            (typeof call.name === "string" ? call.name : "tool");
          const rawArgs = fn ? fn.arguments : call.arguments;
          if (id) toolNamesById.set(id, name);
          const argSummary = summarizeToolArgs(rawArgs);
          emit({
            kind: "tool_call",
            toolName: name,
            toolCallId: id,
            summary: argSummary ? `${name}(${argSummary})` : `${name}()`,
            detail: typeof rawArgs === "string" ? rawArgs.slice(0, 600) : undefined,
          });
        }
      }

      // Capture tool results
      if (role === "tool") {
        const callId = typeof obj.tool_call_id === "string" ? obj.tool_call_id : undefined;
        const toolName = (callId ? toolNamesById.get(callId) : undefined) ?? "tool";
        const contentStr = extractTextContent(obj.content);
        const lineCount = contentStr ? contentStr.split(/\r?\n/).length : 0;
        const preview = contentStr ? truncatePreview(contentStr, 180) : "(empty)";
        emit({
          kind: "tool_result",
          toolName,
          toolCallId: callId,
          summary: `${toolName} -> ${lineCount} line(s): ${preview}`,
          detail: contentStr.length > 180 ? contentStr.slice(0, 800) : undefined,
        });
        return;
      }

      if (role === "assistant" && obj.content !== undefined) {
        const text = extractTextContent(obj.content);
        if (text) {
          assistantChunks.push(text);
          req.onDelta?.(text);
          emit({
            kind: "message",
            summary: truncatePreview(text, 180),
          });
        }
      } else if (eventType === "assistant" && obj.message && typeof obj.message === "object") {
        const msg = obj.message as Record<string, unknown>;
        const text = extractTextContent(msg.content);
        if (text) {
          assistantChunks.push(text);
          req.onDelta?.(text);
          emit({ kind: "message", summary: truncatePreview(text, 180) });
        }
      } else if (eventType === "text_delta" && typeof obj.text === "string") {
        assistantChunks.push(obj.text);
        req.onDelta?.(obj.text);
      } else if (eventType === "result") {
        const payload =
          obj.result && typeof obj.result === "object"
            ? (obj.result as Record<string, unknown>)
            : obj;
        if (typeof payload.session_id === "string" && payload.session_id) {
          sessionId = payload.session_id;
        }
        if (typeof payload.response === "string") {
          finalResult = payload.response;
        } else if (typeof payload.result === "string") {
          finalResult = payload.result;
        } else if (payload.content !== undefined) {
          const text = extractTextContent(payload.content);
          if (text) finalResult = text;
        }
        if (typeof payload.error === "string" && payload.error) {
          errorMsg = payload.error;
        }
      } else if (eventType === "error") {
        if (typeof obj.error === "string") {
          errorMsg = obj.error;
        } else if (typeof obj.message === "string") {
          errorMsg = obj.message;
        }
        if (errorMsg) {
          emit({ kind: "error", summary: errorMsg });
        }
      }

      if (obj.usage && typeof obj.usage === "object") {
        const u = obj.usage as Record<string, unknown>;
        usage = {
          inputTokens: typeof u.input_tokens === "number" ? u.input_tokens : undefined,
          outputTokens: typeof u.output_tokens === "number" ? u.output_tokens : undefined,
          totalTokens: typeof u.total_tokens === "number" ? u.total_tokens : undefined,
        };
      }
    },
    onStderrLine: (line) => req.onDiagnostic?.(line),
  });

  const response = (
    finalResult !== undefined && finalResult !== ""
      ? finalResult
      : assistantChunks.length > 0
        ? assistantChunks.join("\n")
        : out.stdout
  ).trim();

  const ok = !out.spawnError && !out.timedOut && out.exitCode === 0 && !errorMsg;

  let error = out.spawnError || errorMsg;
  if (!error && out.timedOut) {
    error = `Kimi CLI timed out after ${req.timeoutSeconds}s`;
  } else if (!error && !ok) {
    error = out.stderr.trim() || `Kimi CLI exited with code ${out.exitCode}`;
  }

  return {
    agent: req.agent,
    ok,
    response,
    providerSessionId: sessionId,
    exitCode: out.exitCode,
    durationMs: out.durationMs,
    usage,
    error,
    stderr: out.stderr.trim() || undefined,
    commandExecuted: [provider.command, ...args],
    events,
  };
}
