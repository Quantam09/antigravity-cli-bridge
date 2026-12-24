import fs from "node:fs";
import os from "node:os";
import path from "node:path";

export interface SetupGuide {
  agent: string;
  title: string;
  cliCommand?: string;
  configPath: string;
  snippet: string;
  notes: string;
}

export function getBridgeExecutableCommand(distCliPath: string): {
  command: string;
  args: string[];
} {
  return {
    command: process.execPath,
    args: [distCliPath, "mcp"],
  };
}

export function buildSetupGuides(distCliPath: string): SetupGuide[] {
  const { command, args } = getBridgeExecutableCommand(distCliPath);

  return [
    {
      agent: "antigravity",
      title: "Antigravity CLI (agy)",
      configPath: path.join(os.homedir(), ".gemini", "antigravity-cli", "settings.json"),
      snippet: JSON.stringify(
        {
          mcpServers: {
            "cli-bridge": {
              command,
              args,
            },
          },
        },
        null,
        2,
      ),
      notes:
        "Add under mcpServers in ~/.gemini/antigravity-cli/settings.json (or configure via /mcp inside agy).",
    },
    {
      agent: "claude",
      title: "Claude Code CLI (claude)",
      cliCommand: `claude mcp add cli-bridge -- ${command} ${args.join(" ")}`,
      configPath: ".mcp.json",
      snippet: JSON.stringify(
        {
          mcpServers: {
            "cli-bridge": {
              command,
              args,
            },
          },
        },
        null,
        2,
      ),
      notes: "Run the claude mcp add command above, or add to project .mcp.json.",
    },
    {
      agent: "codex",
      title: "OpenAI Codex CLI (codex)",
      cliCommand: `codex mcp add cli-bridge -- ${command} ${args.join(" ")}`,
      configPath: path.join(os.homedir(), ".codex", "config.toml"),
      snippet: `[mcp_servers.cli-bridge]\ncommand = ${JSON.stringify(command)}\nargs = ${JSON.stringify(args)}`,
      notes: "Run codex mcp add above, or append the TOML block to ~/.codex/config.toml.",
    },
    {
      agent: "kimi",
      title: "Kimi Code CLI (kimi)",
      cliCommand: `kimi mcp add cli-bridge -- ${command} ${args.join(" ")}`,
      configPath: path.join(os.homedir(), ".kimi-code", "mcp.json"),
      snippet: JSON.stringify(
        {
          mcpServers: {
            "cli-bridge": {
              command,
              args,
            },
          },
        },
        null,
        2,
      ),
      notes: "Run kimi mcp add above, or add to ~/.kimi-code/mcp.json (or project .kimi-code/mcp.json).",
    },
  ];
}

/**
 * Safely merges the `cli-bridge` MCP server entry into a JSON config file
 * (used by Antigravity CLI, Claude Code .mcp.json, and Kimi Code mcp.json).
 */
export function writeJsonMcpConfig(
  configPath: string,
  distCliPath: string,
): { configPath: string; created: boolean } {
  const { command, args } = getBridgeExecutableCommand(distCliPath);
  const created = !fs.existsSync(configPath);
  let data: Record<string, unknown> = {};

  if (!created) {
    const raw = fs.readFileSync(configPath, "utf8");
    data = raw.trim() ? (JSON.parse(raw) as Record<string, unknown>) : {};
  }

  const existingServers =
    data.mcpServers && typeof data.mcpServers === "object"
      ? (data.mcpServers as Record<string, unknown>)
      : {};

  data.mcpServers = {
    ...existingServers,
    "cli-bridge": {
      command,
      args,
    },
  };

  fs.mkdirSync(path.dirname(configPath), { recursive: true });
  fs.writeFileSync(configPath, JSON.stringify(data, null, 2) + "\n", "utf8");
  return { configPath, created };
}
