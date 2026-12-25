#!/usr/bin/env node
import { Command } from "commander";
import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { BridgeEngine } from "./bridge.js";
import { loadConfig, normalizeAgentName } from "./config.js";
import { startMcpStdioServer } from "./mcp-server.js";
import { buildSetupGuides, writeJsonMcpConfig } from "./setup-guides.js";
import { startStudioServer } from "./studio-server.js";
import type { AgentActivityEvent, CollabMode, PermissionMode } from "./types.js";

const COLORS = {
  reset: "\x1b[0m",
  bold: "\x1b[1m",
  dim: "\x1b[2m",
  cyan: "\x1b[36m",
  green: "\x1b[32m",
  yellow: "\x1b[33m",
  magenta: "\x1b[35m",
  red: "\x1b[31m",
  blue: "\x1b[34m",
};

const AGENT_COLOR_MAP: Record<string, string> = {
  antigravity: COLORS.cyan,
  claude: COLORS.magenta,
  codex: COLORS.green,
  kimi: COLORS.yellow,
};

function colorAgent(agent: string): string {
  const c = AGENT_COLOR_MAP[agent] ?? COLORS.blue;
  return `${COLORS.bold}${c}${agent}${COLORS.reset}`;
}

function formatActivityLine(ev: AgentActivityEvent): string {
  const hhmmss = ev.timestamp ? ev.timestamp.slice(11, 19) : "--:--:--";
  const badges: Record<AgentActivityEvent["kind"], string> = {
    start: `${COLORS.cyan}▶ START${COLORS.reset}`,
    thinking: `${COLORS.magenta}💭 THINK${COLORS.reset}`,
    tool_call: `${COLORS.yellow}🔧 TOOL ${COLORS.reset}`,
    tool_result: `${COLORS.dim}↳ RESULT${COLORS.reset}`,
    message: `${COLORS.blue}💬 REPLY${COLORS.reset}`,
    meta: `${COLORS.dim}• META  ${COLORS.reset}`,
    error: `${COLORS.red}✖ ERROR ${COLORS.reset}`,
    done: `${COLORS.green}✓ DONE  ${COLORS.reset}`,
  };
  const scope = ev.roomId
    ? `${COLORS.dim}[${ev.roomId}${ev.round ? ` r${ev.round}` : ""}]${COLORS.reset} `
    : ev.sessionId
      ? `${COLORS.dim}[${ev.sessionId}]${COLORS.reset} `
      : "";
  return `${COLORS.dim}${hhmmss}${COLORS.reset} ${colorAgent(ev.agent)} ${scope}${badges[ev.kind]}  ${ev.summary}`;
}

function resolveDistCliPath(): string {
  const currentFile = fileURLToPath(import.meta.url);
  return path.resolve(currentFile);
}

const program = new Command();

program
  .name("agy-bridge")
  .description(
    "Bidirectional MCP server & multi-agent orchestrator bridging Antigravity CLI, Codex CLI, Claude Code CLI, and Kimi CLI",
  )
  .version("0.1.0");

// --- mcp ---
program
  .command("mcp")
  .description("Start the MCP server over stdio (for Antigravity, Codex, Claude Code, Kimi)")
  .option("--cwd <dir>", "Base directory for loading local agy-bridge.config.json")
  .action(async (opts: { cwd?: string }) => {
    await startMcpStdioServer(opts.cwd);
  });

// --- ask / delegate ---
program
  .command("ask")
  .alias("delegate")
  .description("Delegate a task to another CLI agent with optional persistent session resume")
  .argument("<agent>", "Target CLI: antigravity (agy), codex, claude, kimi, or custom")
  .argument("<prompt...>", "Prompt text to send")
  .option("-s, --session <id>", "Resume an existing bridge session ID")
  .option("--new-session", "Start a brand-new separate session instead of attaching to the live open pane")
  .option("-m, --model <model>", "Model override for the target CLI")
  .option("--effort <level>", "Reasoning effort (for Antigravity CLI)")
  .option("-C, --cwd <dir>", "Working directory", process.cwd())
  .option("--read-only", "Run in read-only / plan mode instead of default workspace-write")
  .option("-t, --timeout <seconds>", "Timeout in seconds", (v) => Number(v))
  .option("--context <text>", "Extra system context prepended to the prompt")
  .option("--quiet", "Hide live behind-the-scenes tool/thinking events on stderr")
  .option("--json", "Emit machine-readable JSON output")
  .action(
    async (
      agent: string,
      promptParts: string[],
      opts: {
        session?: string;
        newSession?: boolean;
        model?: string;
        effort?: string;
        cwd: string;
        readOnly?: boolean;
        timeout?: number;
        context?: string;
        quiet?: boolean;
        json?: boolean;
      },
    ) => {
      const prompt = promptParts.join(" ");
      const config = loadConfig(opts.cwd);
      const engine = new BridgeEngine(config);
      const permissionMode: PermissionMode = opts.readOnly
        ? "read-only"
        : config.defaultPermissionMode;

      let streamedAny = false;
      let streamedEndsWithNewline = true;
      const { session, result } = await engine.delegate({
        agent,
        prompt,
        sessionId: opts.session,
        newSession: opts.newSession,
        cwd: opts.cwd,
        model: opts.model,
        effort: opts.effort,
        permissionMode,
        timeoutSeconds: opts.timeout,
        systemContext: opts.context,
        onEvent:
          opts.json || opts.quiet
            ? undefined
            : (ev) => {
                if (ev.kind === "message" || ev.kind === "start" || ev.kind === "done") return;
                if (streamedAny && !streamedEndsWithNewline) {
                  process.stdout.write("\n");
                  streamedEndsWithNewline = true;
                }
                process.stderr.write(`${formatActivityLine(ev)}\n`);
              },
        onDelta: opts.json
          ? undefined
          : (chunk) => {
              streamedAny = true;
              streamedEndsWithNewline = chunk.endsWith("\n");
              process.stdout.write(chunk);
            },
      });

      if (opts.json) {
        process.stdout.write(
          JSON.stringify(
            {
              ok: result.ok,
              agent: session.agent,
              sessionId: session.id,
              providerSessionId: session.providerSessionId,
              durationMs: result.durationMs,
              usage: result.usage,
              events: result.events,
              response: result.response,
              error: result.error,
            },
            null,
            2,
          ) + "\n",
        );
      } else {
        if (!streamedAny && result.response) {
          process.stdout.write(result.response + "\n");
        } else if (streamedAny) {
          process.stdout.write("\n");
        }
        if (!result.ok) {
          process.stderr.write(`${COLORS.red}Error:${COLORS.reset} ${result.error}\n`);
        }
        process.stderr.write(
          `${COLORS.dim}[${session.agent}] session=${session.id} (${(
            result.durationMs / 1000
          ).toFixed(1)}s)${COLORS.reset}\n`,
        );
      }

      if (!result.ok) process.exitCode = 1;
    },
  );

// --- collab ---
program
  .command("collab")
  .description("Run a multi-round collaboration, debate, or review between two or more CLIs")
  .argument("[topic...]", "Task, problem, or debate topic (omit when resuming --room)")
  .option(
    "-a, --agents <list>",
    "Comma-separated participating CLIs (e.g. agy,claude or codex,kimi)",
    "antigravity,claude",
  )
  .option("--mode <mode>", "Collaboration mode: collaborate | debate | review", "collaborate")
  .option("-r, --rounds <n>", "Number of rounds", (v) => Number(v), 3)
  .option("--room <id>", "Continue an existing collaboration room ID")
  .option("--follow-up <text>", "Additional guidance when continuing a room")
  .option("-C, --cwd <dir>", "Shared workspace directory", process.cwd())
  .option("--read-only", "Run participants in read-only mode instead of default write access")
  .option("-t, --timeout <seconds>", "Per-turn timeout in seconds", (v) => Number(v))
  .option("--quiet", "Hide live behind-the-scenes tool/thinking events on stderr")
  .option("--json", "Emit machine-readable JSON output")
  .action(
    async (
      topicParts: string[],
      opts: {
        agents: string;
        mode: string;
        rounds: number;
        room?: string;
        followUp?: string;
        cwd: string;
        readOnly?: boolean;
        timeout?: number;
        quiet?: boolean;
        json?: boolean;
      },
    ) => {
      const topic = topicParts.join(" ").trim();
      const participants = opts.agents
        .split(",")
        .map((s) => s.trim())
        .filter(Boolean);
      const mode = (["collaborate", "debate", "review"].includes(opts.mode)
        ? opts.mode
        : "collaborate") as CollabMode;

      const config = loadConfig(opts.cwd);
      const engine = new BridgeEngine(config);
      const permissionMode: PermissionMode = opts.readOnly
        ? "read-only"
        : config.defaultPermissionMode;

      if (!opts.json) {
        process.stderr.write(
          `${COLORS.bold}Starting ${mode}${COLORS.reset} with ${participants
            .map((p) => colorAgent(normalizeAgentName(p)))
            .join(" <-> ")} (${permissionMode}, ${opts.rounds} rounds)\n`,
        );
      }

      const room = await engine.collaborate({
        roomId: opts.room,
        participants: opts.room ? undefined : participants,
        topic: opts.room ? undefined : topic,
        followUp: opts.followUp,
        mode,
        maxRounds: opts.rounds,
        cwd: opts.cwd,
        permissionMode,
        timeoutSeconds: opts.timeout,
        onTurnStart: opts.json
          ? undefined
          : ({ round, maxRounds, agent, role }) => {
              process.stderr.write(
                `\n${COLORS.bold}=== Round ${round}/${maxRounds} · ${colorAgent(
                  agent,
                )} ${COLORS.dim}(${role})${COLORS.reset} ===\n`,
              );
            },
        onEvent:
          opts.json || opts.quiet
            ? undefined
            : (ev) => {
                if (ev.kind === "message" || ev.kind === "start" || ev.kind === "done") return;
                process.stderr.write(`  ${formatActivityLine(ev)}\n`);
              },
        onTurnComplete: opts.json
          ? undefined
          : (msg) => {
              process.stdout.write(msg.content + "\n");
              if (msg.blackboardUpdates?.length) {
                process.stderr.write(
                  `${COLORS.dim}  ↳ Updated blackboard keys: ${msg.blackboardUpdates
                    .map((u) => u.key)
                    .join(", ")}${COLORS.reset}\n`,
                );
              }
              if (msg.signaledDone) {
                process.stderr.write(
                  `${COLORS.green}  ✓ ${msg.agent} signaled completion/consensus${COLORS.reset}\n`,
                );
              }
            },
      });

      if (opts.json) {
        process.stdout.write(JSON.stringify(room, null, 2) + "\n");
      } else {
        process.stderr.write(
          `\n${COLORS.bold}Room ${room.id} finished:${COLORS.reset} ${room.status} — ${room.summary}\n`,
        );
        const bbKeys = Object.keys(room.blackboard);
        if (bbKeys.length > 0) {
          process.stderr.write(
            `${COLORS.dim}Blackboard keys: ${bbKeys.join(", ")} (inspect with: agy-bridge blackboard ${room.id})${COLORS.reset}\n`,
          );
        }
      }

      if (room.status === "error") process.exitCode = 1;
    },
  );

// --- blackboard ---
program
  .command("blackboard")
  .description("Read or update a collaboration room's shared blackboard")
  .argument("<roomId>", "Collaboration room ID")
  .option("--set <key=value>", "Set a blackboard entry")
  .option("--append <key=value>", "Append to a blackboard entry")
  .option("--by <agent>", "Author name for the update", "user")
  .option("--json", "Emit JSON output")
  .action(
    (
      roomId: string,
      opts: { set?: string; append?: string; by: string; json?: boolean },
    ) => {
      const config = loadConfig();
      const engine = new BridgeEngine(config);

      const kv = opts.set ?? opts.append;
      if (kv) {
        const eq = kv.indexOf("=");
        if (eq <= 0) {
          throw new Error('Expected "key=value" format.');
        }
        const key = kv.slice(0, eq).trim();
        const value = kv.slice(eq + 1);
        const entry = engine.updateBlackboard({
          roomId,
          key,
          value,
          append: Boolean(opts.append),
          updatedBy: opts.by,
        });
        process.stdout.write(
          opts.json
            ? JSON.stringify(entry, null, 2) + "\n"
            : `Updated [${entry.key}] in ${roomId}\n`,
        );
        return;
      }

      const bb = engine.readBlackboard(roomId);
      if (opts.json) {
        process.stdout.write(JSON.stringify(bb, null, 2) + "\n");
        return;
      }
      const entries = Object.values(bb);
      if (entries.length === 0) {
        process.stdout.write(`Blackboard for ${roomId} is empty.\n`);
        return;
      }
      for (const e of entries) {
        process.stdout.write(
          `${COLORS.bold}## ${e.key}${COLORS.reset} ${COLORS.dim}(by ${e.updatedBy} @ ${e.updatedAt})${COLORS.reset}\n${e.value}\n\n`,
        );
      }
    },
  );

// --- sessions ---
program
  .command("sessions")
  .description("List, inspect, or delete saved delegation sessions")
  .option("--show <id>", "Show full session JSON/transcript")
  .option("--delete <id>", "Delete a session by ID")
  .option("--json", "Emit JSON output")
  .action((opts: { show?: string; delete?: string; json?: boolean }) => {
    const engine = new BridgeEngine(loadConfig());
    if (opts.delete) {
      const ok = engine.store.deleteSession(opts.delete);
      process.stdout.write(ok ? `Deleted ${opts.delete}\n` : `Not found: ${opts.delete}\n`);
      return;
    }
    if (opts.show) {
      const s = engine.store.getSession(opts.show);
      if (!s) {
        process.stderr.write(`Session not found: ${opts.show}\n`);
        process.exitCode = 1;
        return;
      }
      process.stdout.write(JSON.stringify(s, null, 2) + "\n");
      return;
    }
    const list = engine.store.listSessions();
    if (opts.json) {
      process.stdout.write(JSON.stringify(list, null, 2) + "\n");
      return;
    }
    if (list.length === 0) {
      process.stdout.write("No saved sessions.\n");
      return;
    }
    for (const s of list) {
      process.stdout.write(
        `${s.id}  ${colorAgent(s.agent)}  turns=${s.turns.length}  cwd=${s.cwd}  updated=${s.updatedAt}\n`,
      );
    }
  });

// --- rooms ---
program
  .command("rooms")
  .description("List, inspect, or delete saved multi-agent collaboration rooms")
  .option("--show <id>", "Show full room JSON/transcript")
  .option("--delete <id>", "Delete a room by ID")
  .option("--json", "Emit JSON output")
  .action((opts: { show?: string; delete?: string; json?: boolean }) => {
    const engine = new BridgeEngine(loadConfig());
    if (opts.delete) {
      const ok = engine.store.deleteRoom(opts.delete);
      process.stdout.write(ok ? `Deleted ${opts.delete}\n` : `Not found: ${opts.delete}\n`);
      return;
    }
    if (opts.show) {
      const r = engine.store.getRoom(opts.show);
      if (!r) {
        process.stderr.write(`Room not found: ${opts.show}\n`);
        process.exitCode = 1;
        return;
      }
      process.stdout.write(JSON.stringify(r, null, 2) + "\n");
      return;
    }
    const list = engine.store.listRooms();
    if (opts.json) {
      process.stdout.write(JSON.stringify(list, null, 2) + "\n");
      return;
    }
    if (list.length === 0) {
      process.stdout.write("No collaboration rooms.\n");
      return;
    }
    for (const r of list) {
      process.stdout.write(
        `${r.id}  [${r.status}]  ${r.participants.join(" <-> ")}  rounds=${r.currentRound}  topic=${r.topic.slice(0, 60)}\n`,
      );
    }
  });

// --- trace ---
program
  .command("trace")
  .description("Show behind-the-scenes tool calls, file reads, and thinking steps from recent bridge runs")
  .argument("[id]", "Optional session ID (sess_*) or room ID (room_*)")
  .option("-a, --agent <agent>", "Filter by agent (kimi, codex, antigravity, claude)")
  .option("-n, --limit <n>", "Number of recent events to show", (v) => Number(v), 35)
  .option("--json", "Emit JSON output")
  .action((id: string | undefined, opts: { agent?: string; limit: number; json?: boolean }) => {
    const engine = new BridgeEngine(loadConfig());
    let events: AgentActivityEvent[] = [];

    if (id) {
      if (id.startsWith("room_")) {
        const room = engine.store.getRoom(id);
        if (!room) {
          process.stderr.write(`Room not found: ${id}\n`);
          process.exitCode = 1;
          return;
        }
        events = room.messages.flatMap((m) => m.events ?? []);
      } else {
        const sess = engine.store.getSession(id);
        if (!sess) {
          process.stderr.write(`Session not found: ${id}\n`);
          process.exitCode = 1;
          return;
        }
        events = sess.turns.flatMap((t) => t.events ?? []);
      }
    } else {
      const filter = opts.agent ? normalizeAgentName(opts.agent) : undefined;
      events = engine.store.readRecentEvents(opts.limit, filter);
    }

    if (opts.json) {
      process.stdout.write(JSON.stringify(events, null, 2) + "\n");
      return;
    }

    if (events.length === 0) {
      process.stdout.write(
        `No behind-the-scenes events logged yet (${engine.store.getEventsLogPath()}).\n`,
      );
      return;
    }

    for (const ev of events) {
      process.stdout.write(`${formatActivityLine(ev)}\n`);
    }
  });

// --- watch ---
program
  .command("watch")
  .alias("tail")
  .alias("logs")
  .description("Live-stream behind-the-scenes peer CLI activity (tool calls, reads, thinking, replies) in real time")
  .option("-a, --agent <agent>", "Filter live stream to one agent (e.g. kimi or codex)")
  .option("-n, --history <n>", "Number of previous events to show on startup", (v) => Number(v), 25)
  .option("--json", "Emit raw JSONL events")
  .action((opts: { agent?: string; history: number; json?: boolean }) => {
    const engine = new BridgeEngine(loadConfig());
    const logPath = engine.store.getEventsLogPath();
    const filter = opts.agent ? normalizeAgentName(opts.agent) : undefined;

    if (!opts.json) {
      process.stdout.write(
        `${COLORS.bold}Antigravity CLI Bridge — Live Behind-the-Scenes Watch${COLORS.reset}\n`,
      );
      process.stdout.write(
        `${COLORS.dim}Watching: ${logPath}${filter ? ` (filter: ${filter})` : ""} · Ctrl+C to exit${COLORS.reset}\n\n`,
      );
    }

    const printEvent = (ev: AgentActivityEvent) => {
      if (filter && ev.agent !== filter) return;
      if (opts.json) {
        process.stdout.write(JSON.stringify(ev) + "\n");
      } else {
        process.stdout.write(`${formatActivityLine(ev)}\n`);
      }
    };

    const initial = engine.store.readRecentEvents(opts.history, filter);
    for (const ev of initial) {
      printEvent(ev);
    }

    let offset = fs.existsSync(logPath) ? fs.statSync(logPath).size : 0;
    let partial = "";

    const pollNewBytes = () => {
      if (!fs.existsSync(logPath)) return;
      const stat = fs.statSync(logPath);
      if (stat.size < offset) {
        offset = 0;
        partial = "";
      }
      if (stat.size === offset) return;
      const fd = fs.openSync(logPath, "r");
      try {
        const buf = Buffer.alloc(stat.size - offset);
        fs.readSync(fd, buf, 0, buf.length, offset);
        offset = stat.size;
        partial += buf.toString("utf8");
        const lines = partial.split(/\r?\n/);
        partial = lines.pop() ?? "";
        for (const line of lines) {
          if (!line.trim()) continue;
          try {
            printEvent(JSON.parse(line) as AgentActivityEvent);
          } catch {
            // ignore partial/corrupt line
          }
        }
      } finally {
        fs.closeSync(fd);
      }
    };

    const timer = setInterval(pollNewBytes, 250);
    process.on("SIGINT", () => {
      clearInterval(timer);
      process.exit(0);
    });
  });

// --- studio ---
program
  .command("studio")
  .alias("ui")
  .description("Launch the Parallel Peer Chat Studio web UI (Antigravity | Kimi | Codex side-by-side)")
  .option("-p, --port <port>", "Port to bind on 127.0.0.1", (v) => Number(v), 4477)
  .option("-H, --host <host>", "Host interface to bind", "127.0.0.1")
  .option("-a, --agents <list>", "Initial visible side-by-side peer columns", "antigravity,kimi")
  .option("-C, --cwd <dir>", "Shared workspace directory", process.cwd())
  .option("--read-only", "Start in read-only mode instead of workspace write")
  .option("--no-open", "Do not automatically open the browser")
  .action(
    async (opts: {
      port: number;
      host: string;
      agents: string;
      cwd: string;
      readOnly?: boolean;
      open: boolean;
    }) => {
      const agents = opts.agents
        .split(",")
        .map((s) => s.trim())
        .filter(Boolean);
      const { url } = await startStudioServer({
        port: opts.port,
        host: opts.host,
        cwd: opts.cwd,
        agents,
        permissionMode: opts.readOnly ? "read-only" : undefined,
      });

      process.stdout.write(
        `${COLORS.bold}Antigravity CLI Bridge — Parallel Studio${COLORS.reset}\n`,
      );
      process.stdout.write(`URL:       ${COLORS.cyan}${url}${COLORS.reset}\n`);
      process.stdout.write(`Workspace: ${path.resolve(opts.cwd)}\n`);
      process.stdout.write(
        `Peers:     ${agents.map((a) => colorAgent(normalizeAgentName(a))).join("  |  ")}\n`,
      );
      process.stdout.write(`${COLORS.dim}Press Ctrl+C to stop.${COLORS.reset}\n`);

      if (opts.open) {
        try {
          if (process.platform === "win32") {
            spawn("cmd", ["/c", "start", "", url], { detached: true, stdio: "ignore" }).unref();
          } else if (process.platform === "darwin") {
            spawn("open", [url], { detached: true, stdio: "ignore" }).unref();
          } else {
            spawn("xdg-open", [url], { detached: true, stdio: "ignore" }).unref();
          }
        } catch {
          // Non-fatal if browser open fails in headless shell
        }
      }
    },
  );

// --- split ---
program
  .command("split")
  .description("Open side-by-side native interactive CLI panes (e.g. agy | kimi) in Windows Terminal with shared live session sync")
  .option("-a, --agents <list>", "Comma-separated peer CLIs to open side-by-side", "antigravity,kimi")
  .option("-C, --cwd <dir>", "Shared working directory for all panes", process.cwd())
  .option("--with-watch", "Add a bottom live agy-bridge watch pane")
  .option("--fresh", "Start fresh sessions instead of continuing the latest workspace session in Kimi")
  .option("--dry-run", "Print the launch command without spawning")
  .action(
    (opts: { agents: string; cwd: string; withWatch?: boolean; fresh?: boolean; dryRun?: boolean }) => {
      const config = loadConfig(opts.cwd);
      const engine = new BridgeEngine(config);
      const cwd = path.resolve(opts.cwd);
      const list = opts.agents
        .split(",")
        .map((s) => normalizeAgentName(s))
        .filter(Boolean);

      if (list.length === 0) {
        process.stderr.write("Provide at least one agent (e.g. --agents agy,kimi)\n");
        process.exitCode = 1;
        return;
      }

      if (process.platform !== "win32") {
        process.stdout.write(
          `Native Windows Terminal split is Windows-only. On macOS/Linux, run \`agy-bridge studio\` or launch in tmux:\n` +
            `  tmux new-session -c "${cwd}" '${config.agents[list[0]]?.command ?? list[0]}'` +
            list
              .slice(1)
              .map((a) => ` \\; split-window -h -c "${cwd}" '${config.agents[a]?.command ?? a}'`)
              .join("") +
            "\n",
        );
        return;
      }

      const hasAgy = list.includes("antigravity");
      const liveKimi = !opts.fresh ? engine.store.getLivePeer("kimi", cwd) : undefined;

      // Ensure the shared Antigravity CLI server is running so external --conversation
      // messages from Kimi stream LIVE into the open Left Antigravity pane!
      if (hasAgy && !opts.dryRun) {
        try {
          const agyCmd = config.agents.antigravity?.command ?? "agy";
          const srv = spawn(agyCmd, ["server", "start"], {
            cwd,
            detached: true,
            stdio: "ignore",
            windowsHide: true,
          });
          srv.unref();
        } catch {
          // Non-fatal if agy server start is unavailable
        }
      }

      const wtArgs: string[] = [];
      list.forEach((agent, idx) => {
        const baseCmd = config.agents[agent]?.command ?? agent;
        let launchCmd = baseCmd;
        if (agent === "kimi" && liveKimi?.sessionId) {
          launchCmd = `${baseCmd} --session ${liveKimi.sessionId}`;
        }
        const title = agent.charAt(0).toUpperCase() + agent.slice(1);
        if (idx === 0) {
          wtArgs.push("-d", cwd, "--title", title, "powershell", "-NoExit", "-Command", launchCmd);
        } else {
          wtArgs.push(";", "split-pane", "-V", "-d", cwd, "--title", title, "powershell", "-NoExit", "-Command", launchCmd);
        }
      });

      if (opts.withWatch) {
        wtArgs.push(
          ";",
          "split-pane",
          "-H",
          "-d",
          cwd,
          "--title",
          "Bridge Watch",
          "powershell",
          "-NoExit",
          "-Command",
          "agy-bridge watch",
        );
      }

      if (opts.dryRun) {
        process.stdout.write(`wt ${wtArgs.join(" ")}\n`);
        return;
      }

      const child = spawn("wt.exe", wtArgs, {
        detached: true,
        stdio: "ignore",
      });
      child.on("error", (err) => {
        process.stderr.write(
          `Failed to launch Windows Terminal (wt.exe): ${err.message}\n` +
            `Try running \`agy-bridge studio\` for the browser-based parallel UI instead.\n`,
        );
        process.exitCode = 1;
      });
      child.unref();
      process.stdout.write(
        `Opened Windows Terminal parallel panes (${list.join(" | ")}${opts.withWatch ? " + watch" : ""}) in ${cwd}\n` +
          (hasAgy ? `Shared agy server enabled so Kimi -> Antigravity messages land in the same Left pane.\n` : ""),
      );
    },
  );

// --- doctor ---
program
  .command("doctor")
  .description("Check installed CLI agents (agy, codex, claude, kimi) and bridge configuration")
  .option("--json", "Emit JSON output")
  .action(async (opts: { json?: boolean }) => {
    const config = loadConfig();
    const engine = new BridgeEngine(config);
    const results = await engine.healthCheck();

    if (opts.json) {
      process.stdout.write(
        JSON.stringify({ config: { ...config, agents: undefined }, agents: results }, null, 2) +
          "\n",
      );
      return;
    }

    process.stdout.write(`${COLORS.bold}Antigravity CLI Bridge — Doctor${COLORS.reset}\n`);
    process.stdout.write(
      `Data dir: ${config.dataDir} | Default permission: ${config.defaultPermissionMode} | Max depth: ${config.maxRecursionDepth}\n\n`,
    );

    for (const r of results) {
      const badge = r.available
        ? `${COLORS.green}OK${COLORS.reset}     `
        : `${COLORS.red}MISSING${COLORS.reset}`;
      const detail = r.available
        ? `${r.resolvedPath} (${r.version ?? "unknown"})`
        : r.error ?? "not found";
      process.stdout.write(`  ${badge}  ${colorAgent(r.agent).padEnd(24)}  ${detail}\n`);
    }
  });

// --- setup ---
program
  .command("setup")
  .description("Print or install MCP registration config for Antigravity, Codex, Claude Code, and Kimi CLI")
  .argument("[agent]", "Optional specific agent: antigravity | claude | codex | kimi")
  .option("--write", "Automatically merge the MCP entry into the JSON config file (antigravity, claude, kimi)")
  .action((agentArg: string | undefined, opts: { write?: boolean }) => {
    const distCliPath = resolveDistCliPath();
    const guides = buildSetupGuides(distCliPath);
    const target = agentArg ? normalizeAgentName(agentArg) : undefined;
    const filtered = target ? guides.filter((g) => g.agent === target) : guides;

    if (filtered.length === 0) {
      process.stderr.write(`Unknown setup target "${agentArg}". Use: antigravity, claude, codex, kimi\n`);
      process.exitCode = 1;
      return;
    }

    for (const g of filtered) {
      if (opts.write) {
        if (g.agent === "codex") {
          process.stdout.write(
            `[${g.title}] Run the Codex CLI command directly:\n  ${g.cliCommand}\n\n`,
          );
        } else {
          const res = writeJsonMcpConfig(g.configPath, distCliPath);
          process.stdout.write(
            `[${g.title}] ${res.created ? "Created" : "Updated"} ${res.configPath}\n`,
          );
        }
        continue;
      }

      process.stdout.write(`${COLORS.bold}=== ${g.title} ===${COLORS.reset}\n`);
      if (g.cliCommand) {
        process.stdout.write(`Command:\n  ${g.cliCommand}\n\n`);
      }
      process.stdout.write(`Config file: ${g.configPath}\n${g.snippet}\n`);
      process.stdout.write(`${COLORS.dim}${g.notes}${COLORS.reset}\n\n`);
    }
  });

program.parseAsync(process.argv).catch((err) => {
  process.stderr.write(`${COLORS.red}Fatal:${COLORS.reset} ${err instanceof Error ? err.message : String(err)}\n`);
  process.exit(1);
});
