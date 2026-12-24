import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { AgentProviderConfig, BridgeConfig, PermissionMode } from "./types.js";

export const AGENT_ALIASES: Record<string, string> = {
  agy: "antigravity",
  antigravity: "antigravity",
  "antigravity-cli": "antigravity",
  codex: "codex",
  openai: "codex",
  "codex-cli": "codex",
  claude: "claude",
  "claude-code": "claude",
  anthropic: "claude",
  kimi: "kimi",
  "kimi-cli": "kimi",
  "kimi-code": "kimi",
  moonshot: "kimi",
};

export function normalizeAgentName(name: string): string {
  const cleaned = name.trim().toLowerCase();
  return AGENT_ALIASES[cleaned] ?? cleaned;
}

export function getDefaultAgents(): Record<string, AgentProviderConfig> {
  return {
    antigravity: {
      command: process.env.AGY_BIN || "agy",
      adapter: "antigravity",
    },
    codex: {
      command: process.env.CODEX_BIN || "codex",
      adapter: "codex",
    },
    claude: {
      command: process.env.CLAUDE_BIN || "claude",
      adapter: "claude",
    },
    kimi: {
      command: process.env.KIMI_BIN || "kimi",
      adapter: "kimi",
    },
  };
}

export function getDefaultDataDir(): string {
  if (process.env.AGY_BRIDGE_DATA_DIR) {
    return path.resolve(process.env.AGY_BRIDGE_DATA_DIR);
  }
  return path.join(os.homedir(), ".agy-bridge");
}

function readJsonIfExists(filePath: string): Record<string, unknown> | undefined {
  if (!fs.existsSync(filePath)) return undefined;
  try {
    const raw = fs.readFileSync(filePath, "utf8");
    return JSON.parse(raw) as Record<string, unknown>;
  } catch (err) {
    process.stderr.write(
      `[agy-bridge] Warning: failed to parse config at ${filePath}: ${
        err instanceof Error ? err.message : String(err)
      }\n`,
    );
    return undefined;
  }
}

export function loadConfig(cwd: string = process.cwd()): BridgeConfig {
  const defaultDataDir = getDefaultDataDir();
  const globalConfigPath = path.join(defaultDataDir, "config.json");
  const localConfigPath = path.join(cwd, "agy-bridge.config.json");
  const explicitConfigPath = process.env.AGY_BRIDGE_CONFIG
    ? path.resolve(process.env.AGY_BRIDGE_CONFIG)
    : undefined;

  const layers = [
    readJsonIfExists(globalConfigPath),
    readJsonIfExists(localConfigPath),
    explicitConfigPath ? readJsonIfExists(explicitConfigPath) : undefined,
  ].filter((x): x is Record<string, unknown> => Boolean(x));

  const agents: Record<string, AgentProviderConfig> = getDefaultAgents();
  let dataDir = defaultDataDir;
  let defaultPermissionMode: PermissionMode =
    process.env.AGY_BRIDGE_PERMISSION_MODE === "read-only" ? "read-only" : "write";
  let defaultTimeoutSeconds = Number(process.env.AGY_BRIDGE_TIMEOUT_SECONDS || "300");
  let maxRecursionDepth = Number(process.env.AGY_BRIDGE_MAX_DEPTH || "3");

  for (const layer of layers) {
    if (typeof layer.dataDir === "string" && layer.dataDir.trim()) {
      dataDir = path.resolve(layer.dataDir);
    }
    if (layer.defaultPermissionMode === "write" || layer.defaultPermissionMode === "read-only") {
      defaultPermissionMode = layer.defaultPermissionMode;
    }
    if (typeof layer.defaultTimeoutSeconds === "number" && layer.defaultTimeoutSeconds > 0) {
      defaultTimeoutSeconds = layer.defaultTimeoutSeconds;
    }
    if (typeof layer.maxRecursionDepth === "number" && layer.maxRecursionDepth >= 1) {
      maxRecursionDepth = layer.maxRecursionDepth;
    }
    if (layer.agents && typeof layer.agents === "object") {
      for (const [rawKey, rawVal] of Object.entries(
        layer.agents as Record<string, Partial<AgentProviderConfig>>,
      )) {
        const key = normalizeAgentName(rawKey);
        const existing = agents[key];
        agents[key] = {
          ...(existing ?? { command: rawKey, adapter: "generic" }),
          ...rawVal,
          env: {
            ...(existing?.env ?? {}),
            ...(rawVal.env ?? {}),
          },
        };
      }
    }
  }

  return {
    dataDir,
    defaultPermissionMode,
    defaultTimeoutSeconds: Number.isFinite(defaultTimeoutSeconds) && defaultTimeoutSeconds > 0
      ? defaultTimeoutSeconds
      : 300,
    maxRecursionDepth: Number.isFinite(maxRecursionDepth) && maxRecursionDepth >= 1
      ? maxRecursionDepth
      : 3,
    agents,
  };
}
