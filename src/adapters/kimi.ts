import type {
  AgentProviderConfig,
  BridgeConfig,
  RunAgentRequest,
  RunAgentResult,
  TokenUsage,
} from "../types.js";
import { composePrompt, extractTextContent, safeJsonParse, spawnCli } from "./runner.js";

/**
 * Adapter for Moonshot AI Kimi Code CLI (`kimi`).
 *
 * Uses `kimi -p ... --output-format stream-json` for non-interactive runs
 * and `--session <id>` for resuming prior sessions.
 * Handles both plain string content and typed content-block arrays.
 */
export async function runKimi(
  req: RunAgentRequest,
  provider: AgentProviderConfig,
  config: BridgeConfig,
): Promise<RunAgentResult> {
  const fullPrompt = composePrompt(req.prompt, req.systemContext);
  const args: string[] = ["-p", fullPrompt, "--output-format", "stream-json"];

  if (req.providerSessionId) {
    args.push("--session", req.providerSessionId);
  }

  const model = req.model ?? provider.defaultModel;
  if (model) {
    args.push("--model", model);
  }

  if (req.permissionMode === "write") {
    args.push("--yolo");
  } else {
    args.push("--plan");
  }

  if (provider.extraArgs?.length) {
    args.push(...provider.extraArgs);
  }

  let sessionId = req.providerSessionId;
  const assistantChunks: string[] = [];
  let finalResult: string | undefined;
  let errorMsg: string | undefined;
  let usage: TokenUsage | undefined;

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

      if (role === "assistant" && obj.content !== undefined) {
        const text = extractTextContent(obj.content);
        if (text) {
          assistantChunks.push(text);
          req.onDelta?.(text);
        }
      } else if (eventType === "assistant" && obj.message && typeof obj.message === "object") {
        const msg = obj.message as Record<string, unknown>;
        const text = extractTextContent(msg.content);
        if (text) {
          assistantChunks.push(text);
          req.onDelta?.(text);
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
  };
}
