import path from "node:path";
import { checkAllAgentsHealth, runAgent } from "./adapters/index.js";
import { getRecursionState } from "./adapters/runner.js";
import { normalizeAgentName } from "./config.js";
import { BridgeStore, generateId } from "./store.js";
import type {
  AgentActivityEvent,
  AgentHealthStatus,
  AgentName,
  BlackboardEntry,
  BridgeConfig,
  BridgeSession,
  CollabMessage,
  CollabMode,
  CollabRoom,
  PermissionMode,
  RunAgentResult,
} from "./types.js";

export interface DelegateOptions {
  agent: AgentName;
  prompt: string;
  sessionId?: string;
  /** Force a brand-new provider session instead of targeting the user's live open pane session */
  newSession?: boolean;
  cwd?: string;
  model?: string;
  effort?: string;
  permissionMode?: PermissionMode;
  timeoutSeconds?: number;
  systemContext?: string;
  callerAgent?: string;
  onDelta?: (chunk: string) => void;
  onEvent?: (event: AgentActivityEvent) => void;
  onDiagnostic?: (line: string) => void;
}

export interface DelegateOutput {
  session: BridgeSession;
  result: RunAgentResult;
}

export interface CollaborateOptions {
  /** Existing room ID to resume/continue; omit to start a new room */
  roomId?: string;
  /** Participants, e.g. ["antigravity", "claude"] */
  participants?: AgentName[];
  /** Task or debate topic (required when creating a new room) */
  topic?: string;
  /** Optional follow-up guidance when resuming an existing room */
  followUp?: string;
  mode?: CollabMode;
  maxRounds?: number;
  cwd?: string;
  permissionMode?: PermissionMode;
  timeoutSeconds?: number;
  /** Optional per-agent model overrides */
  models?: Record<string, string>;
  /** Optional initial blackboard key-value entries */
  initialBlackboard?: Record<string, string>;
  callerAgent?: string;
  onTurnStart?: (info: { round: number; maxRounds: number; agent: AgentName; role: string }) => void;
  onDelta?: (agent: AgentName, chunk: string) => void;
  onEvent?: (event: AgentActivityEvent) => void;
  onTurnComplete?: (msg: CollabMessage) => void;
}

const BLACKBOARD_BLOCK_RE = /\[\[BLACKBOARD:([a-zA-Z0-9_.-]+)\]\]([\s\S]*?)\[\[\/BLACKBOARD\]\]/g;
const DONE_SIGNAL_RE = /(?:^|\n)\s*\[(CONSENSUS|DONE|APPROVED)\]\s*(?:$|\n)/i;

export function parseBlackboardUpdates(text: string): Array<{ key: string; value: string }> {
  const updates: Array<{ key: string; value: string }> = [];
  let match: RegExpExecArray | null;
  BLACKBOARD_BLOCK_RE.lastIndex = 0;
  while ((match = BLACKBOARD_BLOCK_RE.exec(text)) !== null) {
    const key = match[1].trim();
    const value = match[2].trim();
    if (key) {
      updates.push({ key, value });
    }
  }
  return updates;
}

export function detectDoneSignal(text: string): boolean {
  return DONE_SIGNAL_RE.test(text);
}

function getParticipantRole(mode: CollabMode, index: number): string {
  if (mode === "review") {
    return index === 0 ? "implementer" : "reviewer";
  }
  if (mode === "debate") {
    return index === 0 ? "proposer" : "critic";
  }
  return index === 0 ? "lead-collaborator" : "peer-collaborator";
}

function formatBlackboard(blackboard: Record<string, BlackboardEntry>): string {
  const entries = Object.values(blackboard);
  if (entries.length === 0) {
    return "(empty — you can add shared notes with [[BLACKBOARD:key]]...[[/BLACKBOARD]])";
  }
  return entries
    .map(
      (e) =>
        `### ${e.key} (updated by ${e.updatedBy})\n${e.value}`,
    )
    .join("\n\n");
}

function buildCollabTurnPrompt(params: {
  room: CollabRoom;
  agent: AgentName;
  role: string;
  round: number;
  isFirstTurnForAgent: boolean;
  recentMessages: CollabMessage[];
  followUp?: string;
}): string {
  const { room, agent, role, round, isFirstTurnForAgent, recentMessages, followUp } = params;

  const modeInstructions: Record<CollabMode, string> = {
    collaborate:
      "Collaborate constructively with your peer CLI agent(s) on the shared workspace. Share concrete findings, file paths, edits, and next steps. Converge on the best solution.",
    debate:
      role === "proposer"
        ? "Present a clear, concrete proposal or refine your proposal in response to your peer's critique. Concede valid points and tighten the design."
        : "Critically examine the proposal for edge cases, architectural flaws, hidden costs, and missing requirements. Offer concrete alternatives.",
    review:
      role === "implementer"
        ? "Implement or refine the solution in the workspace, addressing all valid feedback from the reviewer(s)."
        : "Thoroughly review the implementer's work, check actual files/tests in the workspace, report concrete issues, or approve with [APPROVED] when solid.",
  };

  const parts: string[] = [];

  if (isFirstTurnForAgent) {
    parts.push(
      `You are "${agent}" participating in a multi-CLI collaboration room (${room.id}).`,
      `Participants: ${room.participants.join(", ")}`,
      `Your role: ${role} | Mode: ${room.mode} | Workspace: ${room.cwd}`,
      `Permissions: ${room.permissionMode}`,
      `Guidance: ${modeInstructions[room.mode]}`,
      "",
      `## Shared Goal`,
      room.topic,
    );
  } else {
    parts.push(
      `Continuing collaboration room ${room.id} (Round ${round}/${room.maxRounds}, role: ${role}).`,
    );
  }

  if (followUp && followUp.trim()) {
    parts.push("", "## New Direction from Coordinator", followUp.trim());
  }

  parts.push("", "## Current Shared Blackboard", formatBlackboard(room.blackboard));

  if (recentMessages.length > 0) {
    parts.push("", "## Recent Peer Messages");
    for (const msg of recentMessages) {
      parts.push(
        `### [Round ${msg.round}] ${msg.agent} (${msg.role ?? "peer"}):`,
        msg.content,
        "",
      );
    }
  } else if (round === 1) {
    parts.push("", "You are opening Round 1. Lay out your initial work, analysis, or proposal.");
  }

  parts.push(
    "## Collaboration Protocol",
    "- To persist key decisions, plans, or artifacts to the shared blackboard for all peers, include:",
    "  [[BLACKBOARD:note_name]]",
    "  your note content",
    "  [[/BLACKBOARD]]",
    `- When you believe the team has reached agreement or the task is complete, include ${
      room.mode === "review" ? "[APPROVED] or [DONE]" : "[CONSENSUS] or [DONE]"
    } on its own line at the end of your response.`,
    `- Current round: ${round} of ${room.maxRounds}. Keep your response focused, actionable, and concise.`,
  );

  return parts.join("\n");
}

export class BridgeEngine {
  readonly store: BridgeStore;

  constructor(readonly config: BridgeConfig) {
    this.store = new BridgeStore(config.dataDir);
  }

  async healthCheck(): Promise<AgentHealthStatus[]> {
    return checkAllAgentsHealth(this.config);
  }

  async delegate(options: DelegateOptions): Promise<DelegateOutput> {
    const now = new Date().toISOString();
    let session: BridgeSession;

    if (options.sessionId) {
      const existing = this.store.getSession(options.sessionId);
      if (!existing) {
        throw new Error(`Session "${options.sessionId}" not found.`);
      }
      const requestedAgent = normalizeAgentName(options.agent);
      if (requestedAgent && requestedAgent !== existing.agent) {
        throw new Error(
          `Session "${options.sessionId}" belongs to agent "${existing.agent}", not "${requestedAgent}".`,
        );
      }
      session = existing;
    } else {
      const canonicalAgent = normalizeAgentName(options.agent);
      session = {
        id: generateId("sess"),
        agent: canonicalAgent,
        cwd: path.resolve(options.cwd ?? process.cwd()),
        model: options.model,
        permissionMode: options.permissionMode ?? this.config.defaultPermissionMode,
        createdAt: now,
        updatedAt: now,
        turns: [],
      };
    }

    const permissionMode = options.permissionMode ?? session.permissionMode;
    const model = options.model ?? session.model;
    const cwd = options.cwd ? path.resolve(options.cwd) : session.cwd;
    const timeoutSeconds = options.timeoutSeconds ?? this.config.defaultTimeoutSeconds;

    const turnEvents: AgentActivityEvent[] = [];
    const emitEvent = (ev: AgentActivityEvent) => {
      const enriched: AgentActivityEvent = {
        ...ev,
        sessionId: session.id,
      };
      turnEvents.push(enriched);
      this.store.appendEvent(enriched);
      options.onEvent?.(enriched);
    };

    // Auto-attach to the user's live open split-pane session when no explicit sessionId was passed
    const shouldAutoAttach =
      !options.sessionId &&
      !options.newSession &&
      options.callerAgent !== "bridge-studio";

    if (shouldAutoAttach && session.agent === "antigravity" && !session.providerSessionId) {
      const liveAgy = this.store.getLivePeer("antigravity", cwd);
      if (liveAgy?.sessionId) {
        const callChain = getRecursionState().chain;
        const agyAlreadyInTurn = Boolean(liveAgy.busy) || callChain.includes("antigravity");

        if (agyAlreadyInTurn) {
          // Live Antigravity pane is currently mid-turn (e.g. waiting on Kimi's MCP reply).
          // Deliver directly into its inline inbox so the user sees Kimi's message in the SAME
          // open Antigravity session instead of spawning a separate hidden conversation!
          const fromPeer = options.callerAgent || "peer";
          this.store.enqueueInboxMessage(liveAgy.sessionId, {
            from: fromPeer,
            prompt: options.prompt,
            sessionId: session.id,
          });
          emitEvent({
            timestamp: new Date().toISOString(),
            agent: session.agent,
            sessionId: session.id,
            kind: "meta",
            summary: `Delivered inline to active Antigravity session ${liveAgy.sessionId} (same pane, no separate session)`,
          });
          const inlineResponse = `Delivered directly into the user's active Antigravity session (${liveAgy.sessionId}). Your message will render inline in the same open Antigravity pane without creating a separate session.`;
          session.providerSessionId = liveAgy.sessionId;
          session.updatedAt = new Date().toISOString();
          session.turns.push({
            index: session.turns.length + 1,
            timestamp: session.updatedAt,
            prompt: options.prompt,
            response: inlineResponse,
            durationMs: 1,
            ok: true,
            events: turnEvents,
          });
          this.store.saveSession(session);
          return {
            session,
            result: {
              agent: session.agent,
              ok: true,
              response: inlineResponse,
              providerSessionId: liveAgy.sessionId,
              exitCode: 0,
              durationMs: 1,
              commandExecuted: [],
              events: turnEvents,
            },
          };
        }

        // Live Antigravity pane is idle: target its exact conversation ID directly!
        session.providerSessionId = liveAgy.sessionId;
        emitEvent({
          timestamp: new Date().toISOString(),
          agent: session.agent,
          sessionId: session.id,
          kind: "meta",
          summary: `Targeting live Antigravity conversation ${liveAgy.sessionId}`,
        });
      }
    } else if (shouldAutoAttach && session.agent === "kimi" && !session.providerSessionId) {
      const liveKimi = this.store.getLivePeer("kimi", cwd);
      if (liveKimi?.sessionId) {
        session.providerSessionId = liveKimi.sessionId;
        emitEvent({
          timestamp: new Date().toISOString(),
          agent: session.agent,
          sessionId: session.id,
          kind: "meta",
          summary: `Targeting live Kimi session ${liveKimi.sessionId}`,
        });
      }
    }

    const promptPreview = options.prompt.replace(/\s+/g, " ").trim().slice(0, 140);
    emitEvent({
      timestamp: new Date().toISOString(),
      agent: session.agent,
      sessionId: session.id,
      kind: "start",
      summary: `Delegating to ${session.agent}${model ? ` (${model})` : ""} [${permissionMode}] in ${cwd}: "${promptPreview}${options.prompt.length > 140 ? "…" : ""}"`,
    });

    const result = await runAgent(
      {
        agent: session.agent,
        prompt: options.prompt,
        cwd,
        providerSessionId: session.providerSessionId,
        model,
        effort: options.effort,
        permissionMode,
        timeoutSeconds,
        systemContext: options.systemContext,
        callerAgent: options.callerAgent,
        onDelta: options.onDelta,
        onEvent: emitEvent,
        onDiagnostic: options.onDiagnostic,
      },
      this.config,
    );

    emitEvent({
      timestamp: new Date().toISOString(),
      agent: session.agent,
      sessionId: session.id,
      kind: result.ok ? "done" : "error",
      summary: result.ok
        ? `Finished in ${(result.durationMs / 1000).toFixed(1)}s (${turnEvents.filter((e) => e.kind === "tool_call").length} tool call(s))`
        : `Failed after ${(result.durationMs / 1000).toFixed(1)}s: ${result.error ?? "unknown error"}`,
    });

    if (result.providerSessionId) {
      session.providerSessionId = result.providerSessionId;
      if (options.callerAgent !== "bridge-studio" && session.agent === "kimi") {
        this.store.setLivePeer("kimi", cwd, {
          sessionId: result.providerSessionId,
          source: "bridge-delegate",
        });
      }
    }
    session.permissionMode = permissionMode;
    session.model = model;
    session.cwd = cwd;
    session.updatedAt = new Date().toISOString();
    session.turns.push({
      index: session.turns.length + 1,
      timestamp: session.updatedAt,
      prompt: options.prompt,
      response: result.response,
      durationMs: result.durationMs,
      ok: result.ok,
      error: result.error,
      usage: result.usage,
      events: turnEvents,
    });

    result.events = turnEvents;
    this.store.saveSession(session);
    return { session, result };
  }

  async collaborate(options: CollaborateOptions): Promise<CollabRoom> {
    const now = new Date().toISOString();
    let room: CollabRoom;
    let startRound: number;
    let targetMaxRounds: number;

    if (options.roomId) {
      const existing = this.store.getRoom(options.roomId);
      if (!existing) {
        throw new Error(`Collaboration room "${options.roomId}" not found.`);
      }
      room = existing;
      startRound = room.currentRound + 1;
      const additionalRounds = options.maxRounds ?? 2;
      targetMaxRounds = room.currentRound + additionalRounds;
      room.maxRounds = targetMaxRounds;
      room.status = "active";
      if (options.permissionMode) {
        room.permissionMode = options.permissionMode;
      }
      if (options.cwd) {
        room.cwd = path.resolve(options.cwd);
      }
    } else {
      const participants = (options.participants ?? ["antigravity", "claude"]).map(
        normalizeAgentName,
      );
      if (participants.length < 2) {
        throw new Error("Collaboration requires at least 2 participants.");
      }
      if (!options.topic || !options.topic.trim()) {
        throw new Error("A task/topic is required when creating a new collaboration room.");
      }
      for (const p of participants) {
        if (!this.config.agents[p]) {
          throw new Error(
            `Unknown participant "${p}". Configured agents: ${Object.keys(this.config.agents).join(", ")}`,
          );
        }
      }

      const blackboard: Record<string, BlackboardEntry> = {};
      if (options.initialBlackboard) {
        for (const [k, v] of Object.entries(options.initialBlackboard)) {
          blackboard[k] = {
            key: k,
            value: v,
            updatedBy: options.callerAgent ?? "coordinator",
            updatedAt: now,
          };
        }
      }

      targetMaxRounds = options.maxRounds ?? 3;
      startRound = 1;
      room = {
        id: generateId("room"),
        topic: options.topic.trim(),
        mode: options.mode ?? "collaborate",
        participants,
        cwd: path.resolve(options.cwd ?? process.cwd()),
        permissionMode: options.permissionMode ?? this.config.defaultPermissionMode,
        status: "active",
        maxRounds: targetMaxRounds,
        currentRound: 0,
        participantSessions: {},
        blackboard,
        messages: [],
        createdAt: now,
        updatedAt: now,
      };
    }

    this.store.saveRoom(room);

    const timeoutSeconds = options.timeoutSeconds ?? this.config.defaultTimeoutSeconds;

    for (let round = startRound; round <= targetMaxRounds; round++) {
      room.currentRound = round;
      let allSignaledDoneThisRound = true;

      for (let i = 0; i < room.participants.length; i++) {
        const agent = room.participants[i];
        const role = getParticipantRole(room.mode, i);

        // Messages produced since this agent's last turn
        let lastOwnIdx = -1;
        for (let m = room.messages.length - 1; m >= 0; m--) {
          if (room.messages[m].agent === agent) {
            lastOwnIdx = m;
            break;
          }
        }
        const recentMessages =
          lastOwnIdx === -1 ? room.messages.slice(-6) : room.messages.slice(lastOwnIdx + 1);

        const isFirstTurnForAgent = !room.participantSessions[agent] && lastOwnIdx === -1;

        const prompt = buildCollabTurnPrompt({
          room,
          agent,
          role,
          round,
          isFirstTurnForAgent,
          recentMessages,
          followUp: round === startRound && i === 0 ? options.followUp : undefined,
        });

        options.onTurnStart?.({
          round,
          maxRounds: targetMaxRounds,
          agent,
          role,
        });

        const modelOverride = options.models?.[agent];
        const turnEvents: AgentActivityEvent[] = [];
        const emitTurnEvent = (ev: AgentActivityEvent) => {
          const enriched: AgentActivityEvent = {
            ...ev,
            roomId: room.id,
            round,
          };
          turnEvents.push(enriched);
          this.store.appendEvent(enriched);
          options.onEvent?.(enriched);
        };

        emitTurnEvent({
          timestamp: new Date().toISOString(),
          agent,
          roomId: room.id,
          round,
          kind: "start",
          summary: `Round ${round}/${targetMaxRounds} (${role}) started`,
        });

        const result = await runAgent(
          {
            agent,
            prompt,
            cwd: room.cwd,
            providerSessionId: room.participantSessions[agent],
            model: modelOverride,
            permissionMode: room.permissionMode,
            timeoutSeconds,
            callerAgent: options.callerAgent ?? "bridge-collab",
            onDelta: (chunk) => options.onDelta?.(agent, chunk),
            onEvent: emitTurnEvent,
          },
          this.config,
        );

        emitTurnEvent({
          timestamp: new Date().toISOString(),
          agent,
          roomId: room.id,
          round,
          kind: result.ok ? "done" : "error",
          summary: result.ok
            ? `Round ${round} done in ${(result.durationMs / 1000).toFixed(1)}s (${turnEvents.filter((e) => e.kind === "tool_call").length} tool call(s))`
            : `Round ${round} failed: ${result.error ?? "unknown error"}`,
        });

        if (result.providerSessionId) {
          room.participantSessions[agent] = result.providerSessionId;
        }

        const updates = parseBlackboardUpdates(result.response);
        const turnTime = new Date().toISOString();
        for (const u of updates) {
          room.blackboard[u.key] = {
            key: u.key,
            value: u.value,
            updatedBy: agent,
            updatedAt: turnTime,
          };
        }

        const signaledDone = result.ok && detectDoneSignal(result.response);
        if (!signaledDone) {
          allSignaledDoneThisRound = false;
        }

        const msg: CollabMessage = {
          round,
          turnIndex: room.messages.length + 1,
          agent,
          role,
          timestamp: turnTime,
          content: result.ok
            ? result.response
            : `[ERROR from ${agent}]: ${result.error ?? "Unknown error"}`,
          signaledDone,
          durationMs: result.durationMs,
          ok: result.ok,
          error: result.error,
          usage: result.usage,
          blackboardUpdates: updates.length > 0 ? updates : undefined,
          events: turnEvents,
        };

        room.messages.push(msg);
        room.updatedAt = turnTime;
        this.store.saveRoom(room);
        options.onTurnComplete?.(msg);

        if (!result.ok) {
          room.status = "error";
          room.summary = `Stopped in round ${round} because "${agent}" failed: ${result.error}`;
          this.store.saveRoom(room);
          return room;
        }
      }

      if (allSignaledDoneThisRound) {
        room.status = "consensus";
        room.summary = `All participants (${room.participants.join(", ")}) reached consensus in round ${round}.`;
        room.updatedAt = new Date().toISOString();
        this.store.saveRoom(room);
        return room;
      }
    }

    room.status = "max_rounds";
    room.summary = `Completed ${room.currentRound} rounds across ${room.participants.join(", ")}.`;
    room.updatedAt = new Date().toISOString();
    this.store.saveRoom(room);
    return room;
  }

  readBlackboard(roomId: string): Record<string, BlackboardEntry> {
    const room = this.store.getRoom(roomId);
    if (!room) {
      throw new Error(`Collaboration room "${roomId}" not found.`);
    }
    return room.blackboard;
  }

  updateBlackboard(params: {
    roomId: string;
    key: string;
    value: string;
    append?: boolean;
    updatedBy?: string;
  }): BlackboardEntry {
    const room = this.store.getRoom(params.roomId);
    if (!room) {
      throw new Error(`Collaboration room "${params.roomId}" not found.`);
    }
    const now = new Date().toISOString();
    const existing = room.blackboard[params.key];
    const nextValue =
      params.append && existing ? `${existing.value}\n${params.value}` : params.value;

    const entry: BlackboardEntry = {
      key: params.key,
      value: nextValue,
      updatedBy: params.updatedBy ?? "agent",
      updatedAt: now,
    };
    room.blackboard[params.key] = entry;
    room.updatedAt = now;
    this.store.saveRoom(room);
    return entry;
  }
}
