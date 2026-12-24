import type {
  AgentProviderConfig,
  BridgeConfig,
  RunAgentRequest,
  RunAgentResult,
  TokenUsage,
} from "../types.js";
import { composePrompt, extractTextContent, safeJsonParse, spawnCli } from "./runner.js";

/**
 * Adapter for Anthropic Claude Code CLI (`claude`).
 *
 * Uses `claude -p ... --output-format stream-json --verbose`
 * and resumes sessions via `--resume <session_id>`.
 */
export async function runClaude(
  req: RunAgentRequest,
  provider: AgentProviderConfig,
  config: BridgeConfig,
): Promise<RunAgentResult> {
  const fullPrompt = composePrompt(req.prompt, req.systemContext);
  const args: string[] = ["-p", fullPrompt, "--output-format", "stream-json", "--verbose"];

  if (req.providerSessionId) {
    args.push("--resume", req.providerSessionId);
  }

  const model = req.model ?? provider.defaultModel;
  if (model) {
    args.push("--model", model);
  }

  if (req.permissionMode === "write") {
    args.push("--permission-mode", "bypassPermissions");
  } else {
    args.push("--permission-mode", "plan");
  }

  if (provider.extraArgs?.length) {
    args.push(...provider.extraArgs);
  }

  let sessionId = req.providerSessionId;
  const assistantChunks: string[] = [];
  let finalResult: string | undefined;
  let isError = false;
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
      }

      const eventType = typeof obj.type === "string" ? obj.type : "";

      if (eventType === "assistant" && obj.message && typeof obj.message === "object") {
        const msg = obj.message as Record<string, unknown>;
        const text = extractTextContent(msg.content);
        if (text) {
          assistantChunks.push(text);
          req.onDelta?.(text);
        }
      } else if (eventType === "stream_event" && obj.event && typeof obj.event === "object") {
        const ev = obj.event as Record<string, unknown>;
        if (ev.delta && typeof ev.delta === "object") {
          const delta = ev.delta as Record<string, unknown>;
          if (typeof delta.text === "string" && delta.text) {
            assistantChunks.push(delta.text);
            req.onDelta?.(delta.text);
          }
        }
      } else if (eventType === "result") {
        if (typeof obj.result === "string") {
          finalResult = obj.result;
        }
        if (obj.is_error === true) {
          isError = true;
          errorMsg =
            typeof obj.result === "string" && obj.result
              ? obj.result
              : typeof obj.error === "string"
                ? obj.error
                : "Claude Code reported an error result";
        }
        const costUsd =
          typeof obj.total_cost_usd === "number" ? obj.total_cost_usd : undefined;
        if (obj.usage && typeof obj.usage === "object") {
          const u = obj.usage as Record<string, unknown>;
          const input = typeof u.input_tokens === "number" ? u.input_tokens : undefined;
          const output = typeof u.output_tokens === "number" ? u.output_tokens : undefined;
          usage = {
            inputTokens: input,
            outputTokens: output,
            cacheReadTokens:
              typeof u.cache_read_input_tokens === "number"
                ? u.cache_read_input_tokens
                : undefined,
            totalTokens:
              input !== undefined && output !== undefined ? input + output : undefined,
            costUsd,
          };
        } else if (costUsd !== undefined) {
          usage = { costUsd };
        }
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

  const ok = !out.spawnError && !out.timedOut && out.exitCode === 0 && !isError;

  let error = out.spawnError || errorMsg;
  if (!error && out.timedOut) {
    error = `Claude Code CLI timed out after ${req.timeoutSeconds}s`;
  } else if (!error && !ok) {
    error = out.stderr.trim() || `Claude Code CLI exited with code ${out.exitCode}`;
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
