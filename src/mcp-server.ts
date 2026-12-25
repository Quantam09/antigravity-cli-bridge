import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";
import { BridgeEngine } from "./bridge.js";
import { loadConfig, normalizeAgentName } from "./config.js";
import type { AgentActivityEvent } from "./types.js";

function toTextContent(payload: unknown): { content: Array<{ type: "text"; text: string }> } {
  const text = typeof payload === "string" ? payload : JSON.stringify(payload, null, 2);
  return {
    content: [{ type: "text", text }],
  };
}

function compactTrace(events: AgentActivityEvent[] | undefined, maxItems = 40) {
  if (!events || events.length === 0) return [];
  return events
    .filter((e) => e.kind !== "message")
    .slice(-maxItems)
    .map((e) => ({
      time: e.timestamp.slice(11, 19),
      kind: e.kind,
      ...(e.toolName ? { tool: e.toolName } : {}),
      summary: e.summary,
    }));
}

function formatTraceLines(events: AgentActivityEvent[] | undefined): string[] {
  return compactTrace(events).map(
    (t) => `[${t.time}] ${t.kind}${t.tool ? `(${t.tool})` : ""}: ${t.summary}`,
  );
}

export function createBridgeMcpServer(engine: BridgeEngine): McpServer {
  const server = new McpServer(
    {
      name: "antigravity-cli-bridge",
      version: "0.1.0",
    },
    {
      capabilities: {
        logging: {},
      },
    },
  );

  const notifyLiveEvent = (ev: AgentActivityEvent) => {
    try {
      void server.server
        .sendLoggingMessage({
          level: ev.kind === "error" ? "error" : "info",
          logger: `cli-bridge:${ev.agent}`,
          data: `[${ev.agent}] ${ev.kind}${ev.toolName ? `(${ev.toolName})` : ""}: ${ev.summary}`,
        })
        .catch(() => {
          // Client may not subscribe to logging notifications
        });
    } catch {
      // Ignore notification errors on non-logging transports
    }
  };

  // 1. List available CLI agents & check health
  server.tool(
    "bridge_list_agents",
    "List all configured peer CLI agents (antigravity, codex, claude, kimi, and custom CLIs) along with installation status, resolved binary path, version, and bridge defaults.",
    {},
    async () => {
      const agents = await engine.healthCheck();
      return toTextContent({
        defaults: {
          permissionMode: engine.config.defaultPermissionMode,
          timeoutSeconds: engine.config.defaultTimeoutSeconds,
          maxRecursionDepth: engine.config.maxRecursionDepth,
          dataDir: engine.config.dataDir,
        },
        agents,
      });
    },
  );

  // 2. Direct delegation with persistent session resume
  server.tool(
    "bridge_delegate",
    "Delegate a prompt or coding task to another CLI agent (antigravity/agy, codex, claude, kimi, or custom) and return its response plus a persistent sessionId for multi-turn follow-ups.",
    {
      agent: z
        .string()
        .describe("Target CLI agent name or alias: antigravity (agy), codex, claude, kimi, or custom"),
      prompt: z.string().min(1).describe("Task or message to send to the target CLI agent"),
      sessionId: z
        .string()
        .optional()
        .describe("Existing bridge session ID returned by an earlier call to continue the same CLI conversation"),
      newSession: z
        .boolean()
        .optional()
        .describe("Set true to force a brand-new separate CLI session instead of delivering into the user's open live pane session"),
      cwd: z
        .string()
        .optional()
        .describe("Working directory for the target CLI agent (defaults to current working directory)"),
      model: z.string().optional().describe("Optional model override for the target CLI"),
      effort: z
        .string()
        .optional()
        .describe("Optional reasoning effort override (used by Antigravity CLI: low|medium|high|xhigh|max)"),
      permissionMode: z
        .enum(["write", "read-only"])
        .optional()
        .describe('Permission mode: "write" (default full workspace access) or "read-only"'),
      timeoutSeconds: z
        .number()
        .int()
        .positive()
        .optional()
        .describe("Maximum run duration in seconds"),
      systemContext: z
        .string()
        .optional()
        .describe("Optional extra context or constraints prepended to the prompt"),
      callerAgent: z
        .string()
        .optional()
        .describe("Optional name of the calling CLI agent (for recursion chain tracking)"),
    },
    async (args) => {
      try {
        const { session, result } = await engine.delegate({
          agent: args.agent,
          prompt: args.prompt,
          sessionId: args.sessionId,
          newSession: args.newSession,
          cwd: args.cwd,
          model: args.model,
          effort: args.effort,
          permissionMode: args.permissionMode,
          timeoutSeconds: args.timeoutSeconds,
          systemContext: args.systemContext,
          callerAgent: args.callerAgent,
          onEvent: notifyLiveEvent,
        });

        return {
          isError: !result.ok,
          ...toTextContent({
            ok: result.ok,
            agent: session.agent,
            sessionId: session.id,
            providerSessionId: session.providerSessionId,
            turnCount: session.turns.length,
            durationMs: result.durationMs,
            usage: result.usage,
            trace: compactTrace(result.events),
            traceSummary: formatTraceLines(result.events).join("\n"),
            liveLogPath: engine.store.getEventsLogPath(),
            watchCommand: `agy-bridge watch --agent ${session.agent}`,
            response: result.response,
            error: result.error,
          }),
        };
      } catch (err) {
        return {
          isError: true,
          ...toTextContent({
            ok: false,
            error: err instanceof Error ? err.message : String(err),
          }),
        };
      }
    },
  );

  // 3. Multi-turn collaboration / debate / review between two or more CLIs
  server.tool(
    "bridge_collab",
    "Run a multi-round collaboration, debate, or code-review session between two or more CLI agents (e.g., antigravity + claude, antigravity + codex, antigravity + kimi) with a shared persistent blackboard and automatic consensus detection.",
    {
      roomId: z
        .string()
        .optional()
        .describe("Existing collaboration room ID to continue for additional rounds"),
      participants: z
        .array(z.string())
        .min(2)
        .optional()
        .describe('List of 2+ participating CLI agents, e.g. ["antigravity", "claude"] or ["codex", "kimi"]'),
      topic: z
        .string()
        .optional()
        .describe("Shared goal, task, or debate topic (required when starting a new room)"),
      followUp: z
        .string()
        .optional()
        .describe("Optional follow-up guidance injected when continuing an existing room"),
      mode: z
        .enum(["collaborate", "debate", "review"])
        .optional()
        .describe('Collaboration style: "collaborate" (default), "debate" (proposer vs critic), or "review" (implementer vs reviewer)'),
      maxRounds: z
        .number()
        .int()
        .min(1)
        .max(20)
        .optional()
        .describe("Number of back-and-forth rounds to run (default 3 for new rooms, 2 when continuing)"),
      cwd: z
        .string()
        .optional()
        .describe("Shared workspace directory for all participating CLIs"),
      permissionMode: z
        .enum(["write", "read-only"])
        .optional()
        .describe('Permission mode for participants: "write" (default) or "read-only"'),
      timeoutSeconds: z
        .number()
        .int()
        .positive()
        .optional()
        .describe("Per-turn timeout in seconds"),
      models: z
        .record(z.string(), z.string())
        .optional()
        .describe('Optional per-agent model map, e.g. {"claude": "claude-sonnet-4-6", "codex": "gpt-5.4"}'),
      initialBlackboard: z
        .record(z.string(), z.string())
        .optional()
        .describe("Optional initial shared blackboard key-value notes"),
    },
    async (args) => {
      try {
        const room = await engine.collaborate({
          roomId: args.roomId,
          participants: args.participants,
          topic: args.topic,
          followUp: args.followUp,
          mode: args.mode,
          maxRounds: args.maxRounds,
          cwd: args.cwd,
          permissionMode: args.permissionMode,
          timeoutSeconds: args.timeoutSeconds,
          models: args.models,
          initialBlackboard: args.initialBlackboard,
          onEvent: notifyLiveEvent,
        });

        return {
          isError: room.status === "error",
          ...toTextContent({
            roomId: room.id,
            status: room.status,
            mode: room.mode,
            participants: room.participants,
            roundsCompleted: room.currentRound,
            summary: room.summary,
            liveLogPath: engine.store.getEventsLogPath(),
            watchCommand: "agy-bridge watch",
            blackboard: room.blackboard,
            transcript: room.messages.map((m) => ({
              round: m.round,
              agent: m.agent,
              role: m.role,
              ok: m.ok,
              signaledDone: m.signaledDone,
              durationMs: m.durationMs,
              trace: compactTrace(m.events, 25),
              content: m.content,
            })),
          }),
        };
      } catch (err) {
        return {
          isError: true,
          ...toTextContent({
            ok: false,
            error: err instanceof Error ? err.message : String(err),
          }),
        };
      }
    },
  );

  // 4. Shared blackboard read/write
  server.tool(
    "bridge_blackboard",
    "Read, set, or append shared notes on a collaboration room's persistent blackboard so multiple CLI agents can exchange specs, decisions, or checklists.",
    {
      action: z.enum(["read", "set", "append"]).describe("Operation to perform on the room blackboard"),
      roomId: z.string().min(1).describe("Collaboration room ID"),
      key: z.string().optional().describe("Blackboard note key (required for set/append)"),
      value: z.string().optional().describe("Note content (required for set/append)"),
      updatedBy: z.string().optional().describe("Name of the agent updating the note"),
    },
    async (args) => {
      try {
        if (args.action === "read") {
          const blackboard = engine.readBlackboard(args.roomId);
          return toTextContent({ roomId: args.roomId, blackboard });
        }
        if (!args.key || args.value === undefined) {
          return {
            isError: true,
            ...toTextContent({
              ok: false,
              error: 'Both "key" and "value" are required for set/append actions.',
            }),
          };
        }
        const entry = engine.updateBlackboard({
          roomId: args.roomId,
          key: args.key,
          value: args.value,
          append: args.action === "append",
          updatedBy: args.updatedBy,
        });
        return toTextContent({ roomId: args.roomId, entry });
      } catch (err) {
        return {
          isError: true,
          ...toTextContent({
            ok: false,
            error: err instanceof Error ? err.message : String(err),
          }),
        };
      }
    },
  );

  // 5. Manage saved delegation sessions, collaboration rooms, and live behind-the-scenes traces
  server.tool(
    "bridge_sessions",
    "List, inspect, delete, or view behind-the-scenes activity traces (tool calls, files read, reasoning) for bridge delegation sessions and collaboration rooms.",
    {
      action: z.enum(["list", "get", "delete", "trace"]).describe("Action to perform (use 'trace' to inspect recent behind-the-scenes peer CLI activity)"),
      kind: z
        .enum(["session", "room", "all"])
        .optional()
        .describe('Target store type (default "all" for list, required for get/delete if ambiguous)'),
      id: z.string().optional().describe("Session ID or room ID (required for get/delete; optional for trace)"),
      agent: z.string().optional().describe("Optional agent filter for action='trace' (e.g. 'kimi', 'codex')"),
      limit: z.number().int().positive().max(200).optional().describe("Max events to return for action='trace' (default 40)"),
    },
    async (args) => {
      try {
        if (args.action === "trace") {
          if (args.id) {
            const isRoom =
              args.kind === "room" || (args.kind !== "session" && args.id.startsWith("room_"));
            if (isRoom) {
              const room = engine.store.getRoom(args.id);
              if (!room) {
                return {
                  isError: true,
                  ...toTextContent({ ok: false, error: `Room not found: ${args.id}` }),
                };
              }
              const events = room.messages.flatMap((m) => m.events ?? []);
              return toTextContent({
                roomId: room.id,
                liveLogPath: engine.store.getEventsLogPath(),
                events,
              });
            }
            const sess = engine.store.getSession(args.id);
            if (!sess) {
              return {
                isError: true,
                ...toTextContent({ ok: false, error: `Session not found: ${args.id}` }),
              };
            }
            const events = sess.turns.flatMap((t) => t.events ?? []);
            return toTextContent({
              sessionId: sess.id,
              agent: sess.agent,
              liveLogPath: engine.store.getEventsLogPath(),
              events,
            });
          }
          const filter = args.agent ? normalizeAgentName(args.agent) : undefined;
          const events = engine.store.readRecentEvents(args.limit ?? 40, filter);
          return toTextContent({
            liveLogPath: engine.store.getEventsLogPath(),
            watchCommand: filter ? `agy-bridge watch --agent ${filter}` : "agy-bridge watch",
            count: events.length,
            events,
          });
        }

        if (args.action === "list") {
          const kind = args.kind ?? "all";
          const sessions =
            kind === "room"
              ? undefined
              : engine.store.listSessions().map((s) => ({
                  id: s.id,
                  agent: s.agent,
                  providerSessionId: s.providerSessionId,
                  cwd: s.cwd,
                  turns: s.turns.length,
                  updatedAt: s.updatedAt,
                }));
          const rooms =
            kind === "session"
              ? undefined
              : engine.store.listRooms().map((r) => ({
                  id: r.id,
                  topic: r.topic,
                  mode: r.mode,
                  participants: r.participants,
                  status: r.status,
                  rounds: r.currentRound,
                  messages: r.messages.length,
                  updatedAt: r.updatedAt,
                }));
          return toTextContent({ sessions, rooms });
        }

        if (!args.id) {
          return {
            isError: true,
            ...toTextContent({ ok: false, error: '"id" is required for get/delete.' }),
          };
        }

        const isRoom =
          args.kind === "room" || (args.kind !== "session" && args.id.startsWith("room_"));

        if (args.action === "get") {
          const item = isRoom ? engine.store.getRoom(args.id) : engine.store.getSession(args.id);
          if (!item) {
            return {
              isError: true,
              ...toTextContent({ ok: false, error: `Not found: ${args.id}` }),
            };
          }
          return toTextContent(item);
        }

        const deleted = isRoom
          ? engine.store.deleteRoom(args.id)
          : engine.store.deleteSession(args.id);
        return toTextContent({ id: args.id, deleted });
      } catch (err) {
        return {
          isError: true,
          ...toTextContent({
            ok: false,
            error: err instanceof Error ? err.message : String(err),
          }),
        };
      }
    },
  );

  return server;
}

export async function startMcpStdioServer(cwd?: string): Promise<void> {
  const config = loadConfig(cwd);
  const engine = new BridgeEngine(config);
  const server = createBridgeMcpServer(engine);
  const transport = new StdioServerTransport();
  await server.connect(transport);
}
