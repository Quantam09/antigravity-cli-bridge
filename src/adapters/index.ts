import { normalizeAgentName } from "../config.js";
import type {
  AgentHealthStatus,
  BridgeConfig,
  RunAgentRequest,
  RunAgentResult,
} from "../types.js";
import { runAntigravity } from "./antigravity.js";
import { runClaude } from "./claude.js";
import { runCodex } from "./codex.js";
import { runGeneric } from "./generic.js";
import { runKimi } from "./kimi.js";
import { checkAgentHealth } from "./runner.js";

export async function runAgent(
  req: RunAgentRequest,
  config: BridgeConfig,
): Promise<RunAgentResult> {
  const canonicalName = normalizeAgentName(req.agent);
  const provider = config.agents[canonicalName];

  if (!provider) {
    const known = Object.keys(config.agents).join(", ");
    return {
      agent: canonicalName,
      ok: false,
      response: "",
      exitCode: 1,
      durationMs: 0,
      error: `Unknown agent "${req.agent}". Configured agents: ${known}`,
      commandExecuted: [],
    };
  }

  const normalizedReq: RunAgentRequest = {
    ...req,
    agent: canonicalName,
  };

  const adapterKind = provider.adapter ?? canonicalName;

  switch (adapterKind) {
    case "antigravity":
      return runAntigravity(normalizedReq, provider, config);
    case "codex":
      return runCodex(normalizedReq, provider, config);
    case "claude":
      return runClaude(normalizedReq, provider, config);
    case "kimi":
      return runKimi(normalizedReq, provider, config);
    default:
      return runGeneric(normalizedReq, provider, config);
  }
}

export async function checkAllAgentsHealth(config: BridgeConfig): Promise<AgentHealthStatus[]> {
  const entries = Object.entries(config.agents);
  return Promise.all(
    entries.map(([name, provider]) => checkAgentHealth(name, provider, config)),
  );
}
