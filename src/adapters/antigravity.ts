import type {
  AgentActivityEvent,
  AgentProviderConfig,
  BridgeConfig,
  RunAgentRequest,
  RunAgentResult,
  TokenUsage,
} from "../types.js";
import { composePrompt, safeJsonParse, spawnCli } from "./runner.js";

/**
 * Adapter for Google Antigravity CLI (`agy`).
 *
 * Uses headless print mode (`agy -p ... --output-format stream-json`)
 * and resumes conversations via `--conversation <conversation_id>`.
 */
export async function runAntigravity(
  req: RunAgentRequest,
  provider: AgentProviderConfig,
  config: BridgeConfig,
): Promise<RunAgentResult> {
  const fullPrompt = composePrompt(req.prompt, req.systemContext);
  const args: string[] = ["-p", fullPrompt, "--output-format", "stream-json"];

  if (req.providerSessionId) {
    args.push("--conversation", req.providerSessionId);
  }
  const model = req.model ?? provider.defaultModel;
  if (model) {
    args.push("--model", model);
  }
  if (req.effort) {
    args.push("--effort", req.effort);
  }
  if (req.permissionMode === "write") {
    args.push("--dangerously-skip-permissions");
  } else {
    args.push("--sandbox");
  }
  if (req.timeoutSeconds > 0) {
    args.push("--print-timeout", `${req.timeoutSeconds}s`);
  }
  if (provider.extraArgs?.length) {
    args.push(...provider.extraArgs);
  }

  let conversationId = req.providerSessionId;
  let streamedText = "";
  const events: AgentActivityEvent[] = [];
  let finalResponse: string | undefined;
  let finalStatus: string | undefined;
  let finalError: string | undefined;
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

      if (typeof obj.conversation_id === "string" && obj.conversation_id) {
        conversationId = obj.conversation_id;
      }

      if (obj.event === "step_update" && obj.step_update && typeof obj.step_update === "object") {
        const step = obj.step_update as Record<string, unknown>;
        if (typeof step.conversation_id === "string" && step.conversation_id) {
          conversationId = step.conversation_id;
        }
        if (step.step_type === "agent_response" && typeof step.text_delta === "string") {
          streamedText += step.text_delta;
          req.onDelta?.(step.text_delta);
        } else if (typeof step.step_type === "string" && step.step_type !== "agent_response") {
          const summary =
            typeof step.summary === "string"
              ? step.summary
              : typeof step.tool_name === "string"
                ? step.tool_name
                : step.step_type;
          emit({ kind: "tool_call", toolName: String(step.tool_name ?? step.step_type), summary });
        }
      } else if (obj.event === "result" && obj.result && typeof obj.result === "object") {
        const res = obj.result as Record<string, unknown>;
        if (typeof res.conversation_id === "string" && res.conversation_id) {
          conversationId = res.conversation_id;
        }
        if (typeof res.response === "string") {
          finalResponse = res.response;
        }
        if (typeof res.status === "string") {
          finalStatus = res.status;
        }
        if (typeof res.error === "string" && res.error) {
          finalError = res.error;
        }
        if (res.usage && typeof res.usage === "object") {
          const u = res.usage as Record<string, unknown>;
          usage = {
            inputTokens: typeof u.input_tokens === "number" ? u.input_tokens : undefined,
            outputTokens: typeof u.output_tokens === "number" ? u.output_tokens : undefined,
            thinkingTokens: typeof u.thinking_tokens === "number" ? u.thinking_tokens : undefined,
            cacheReadTokens:
              typeof u.cache_read_tokens === "number" ? u.cache_read_tokens : undefined,
            totalTokens: typeof u.total_tokens === "number" ? u.total_tokens : undefined,
          };
        }
      } else if (typeof obj.response === "string" && typeof obj.status === "string") {
        // Fallback for single JSON envelope (`--output-format json`)
        finalResponse = obj.response;
        finalStatus = obj.status;
        if (typeof obj.error === "string") finalError = obj.error;
      }
    },
    onStderrLine: (line) => req.onDiagnostic?.(line),
  });

  const response = (finalResponse ?? streamedText ?? out.stdout).trim();
  const ok =
    !out.spawnError &&
    !out.timedOut &&
    out.exitCode === 0 &&
    (!finalStatus || finalStatus === "SUCCESS") &&
    !finalError;

  let error = out.spawnError || finalError;
  if (!error && out.timedOut) {
    error = `Antigravity CLI timed out after ${req.timeoutSeconds}s`;
  } else if (!error && !ok) {
    error = out.stderr.trim() || `Antigravity CLI exited with code ${out.exitCode}`;
  }

  return {
    agent: req.agent,
    ok,
    response,
    providerSessionId: conversationId,
    exitCode: out.exitCode,
    durationMs: out.durationMs,
    usage,
    error,
    stderr: out.stderr.trim() || undefined,
    commandExecuted: [provider.command, ...args],
    events,
  };
}
