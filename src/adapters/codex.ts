import type {
  AgentProviderConfig,
  BridgeConfig,
  RunAgentRequest,
  RunAgentResult,
  TokenUsage,
} from "../types.js";
import { composePrompt, extractTextContent, safeJsonParse, spawnCli } from "./runner.js";

/**
 * Adapter for OpenAI Codex CLI (`codex`).
 *
 * Uses `codex exec --json` for new turns and `codex exec ... resume <sessionId>`
 * to continue an existing thread.
 */
export async function runCodex(
  req: RunAgentRequest,
  provider: AgentProviderConfig,
  config: BridgeConfig,
): Promise<RunAgentResult> {
  const fullPrompt = composePrompt(req.prompt, req.systemContext);
  const args: string[] = ["exec", "--json", "--skip-git-repo-check", "-C", req.cwd];

  if (req.permissionMode === "write") {
    args.push("--full-auto");
  } else {
    args.push("--sandbox", "read-only");
  }

  const model = req.model ?? provider.defaultModel;
  if (model) {
    args.push("-m", model);
  }

  if (provider.extraArgs?.length) {
    args.push(...provider.extraArgs);
  }

  if (req.providerSessionId) {
    args.push("resume", req.providerSessionId, fullPrompt);
  } else {
    args.push(fullPrompt);
  }

  let threadId = req.providerSessionId;
  const messages: string[] = [];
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

      const eventType = typeof obj.type === "string" ? obj.type : "";

      if (eventType === "thread.started") {
        if (typeof obj.thread_id === "string" && obj.thread_id) {
          threadId = obj.thread_id;
        } else if (typeof obj.session_id === "string" && obj.session_id) {
          threadId = obj.session_id;
        }
      } else if (eventType === "item.completed" && obj.item && typeof obj.item === "object") {
        const item = obj.item as Record<string, unknown>;
        const itemType = typeof item.type === "string" ? item.type : "";
        if (itemType === "agent_message" || itemType === "message") {
          const text =
            typeof item.text === "string"
              ? item.text
              : extractTextContent(item.content);
          if (text) {
            messages.push(text);
            req.onDelta?.(text);
          }
        }
      } else if (eventType === "turn.completed" && obj.usage && typeof obj.usage === "object") {
        const u = obj.usage as Record<string, unknown>;
        const input = typeof u.input_tokens === "number" ? u.input_tokens : undefined;
        const output = typeof u.output_tokens === "number" ? u.output_tokens : undefined;
        usage = {
          inputTokens: input,
          outputTokens: output,
          cacheReadTokens:
            typeof u.cached_input_tokens === "number" ? u.cached_input_tokens : undefined,
          totalTokens:
            typeof u.total_tokens === "number"
              ? u.total_tokens
              : input !== undefined && output !== undefined
                ? input + output
                : undefined,
        };
      } else if (eventType === "turn.failed" || eventType === "error") {
        if (typeof obj.message === "string") {
          errorMsg = obj.message;
        } else if (obj.error && typeof obj.error === "object") {
          const e = obj.error as Record<string, unknown>;
          if (typeof e.message === "string") errorMsg = e.message;
        }
      }
    },
    onStderrLine: (line) => req.onDiagnostic?.(line),
  });

  const response = (messages.length > 0 ? messages.join("\n\n") : out.stdout).trim();
  const ok = !out.spawnError && !out.timedOut && out.exitCode === 0 && !errorMsg;

  let error = out.spawnError || errorMsg;
  if (!error && out.timedOut) {
    error = `Codex CLI timed out after ${req.timeoutSeconds}s`;
  } else if (!error && !ok) {
    error = out.stderr.trim() || `Codex CLI exited with code ${out.exitCode}`;
  }

  return {
    agent: req.agent,
    ok,
    response,
    providerSessionId: threadId,
    exitCode: out.exitCode,
    durationMs: out.durationMs,
    usage,
    error,
    stderr: out.stderr.trim() || undefined,
    commandExecuted: [provider.command, ...args],
  };
}
