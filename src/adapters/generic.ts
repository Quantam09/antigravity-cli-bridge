import type {
  AgentProviderConfig,
  BridgeConfig,
  RunAgentRequest,
  RunAgentResult,
} from "../types.js";
import { composePrompt, safeJsonParse, spawnCli } from "./runner.js";

/**
 * Generic adapter for any user-configured CLI agent defined in agy-bridge.config.json
 * (e.g., gemini, opencode, aider, or custom wrapper scripts).
 */
export async function runGeneric(
  req: RunAgentRequest,
  provider: AgentProviderConfig,
  config: BridgeConfig,
): Promise<RunAgentResult> {
  const fullPrompt = composePrompt(req.prompt, req.systemContext);
  const args: string[] = [];

  const promptFlag = provider.promptFlag ?? "-p";
  if (promptFlag) {
    args.push(promptFlag, fullPrompt);
  } else {
    args.push(fullPrompt);
  }

  if (req.providerSessionId && provider.resumeFlag) {
    args.push(provider.resumeFlag, req.providerSessionId);
  }

  const model = req.model ?? provider.defaultModel;
  if (model) {
    args.push("--model", model);
  }

  if (req.permissionMode === "write" && provider.writeArgs?.length) {
    args.push(...provider.writeArgs);
  } else if (req.permissionMode === "read-only" && provider.readOnlyArgs?.length) {
    args.push(...provider.readOnlyArgs);
  }

  if (provider.extraArgs?.length) {
    args.push(...provider.extraArgs);
  }

  let detectedSessionId = req.providerSessionId;
  let parsedResponse: string | undefined;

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
      if (obj) {
        if (typeof obj.session_id === "string") detectedSessionId = obj.session_id;
        else if (typeof obj.conversation_id === "string") detectedSessionId = obj.conversation_id;
        else if (typeof obj.thread_id === "string") detectedSessionId = obj.thread_id;

        if (typeof obj.response === "string") parsedResponse = obj.response;
        else if (typeof obj.result === "string") parsedResponse = obj.result;
      } else if (line) {
        req.onDelta?.(line + "\n");
      }
    },
    onStderrLine: (line) => req.onDiagnostic?.(line),
  });

  const response = (parsedResponse ?? out.stdout).trim();
  const ok = !out.spawnError && !out.timedOut && out.exitCode === 0;

  let error = out.spawnError;
  if (!error && out.timedOut) {
    error = `CLI "${req.agent}" timed out after ${req.timeoutSeconds}s`;
  } else if (!error && !ok) {
    error = out.stderr.trim() || `CLI "${req.agent}" exited with code ${out.exitCode}`;
  }

  return {
    agent: req.agent,
    ok,
    response,
    providerSessionId: detectedSessionId,
    exitCode: out.exitCode,
    durationMs: out.durationMs,
    error,
    stderr: out.stderr.trim() || undefined,
    commandExecuted: [provider.command, ...args],
  };
}
