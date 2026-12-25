import crypto from "node:crypto";
import http from "node:http";
import path from "node:path";
import { BridgeEngine } from "./bridge.js";
import { loadConfig, normalizeAgentName } from "./config.js";
import { renderStudioHtml } from "./studio-ui.js";
import type { AgentActivityEvent, AgentHealthStatus, PermissionMode, TokenUsage } from "./types.js";

export interface StudioTurnRecord {
  turnId: string;
  agent: string;
  prompt: string;
  label?: string;
  status: "running" | "done" | "error";
  startedAt: string;
  durationMs?: number;
  response: string;
  error?: string;
  sessionId?: string;
  providerSessionId?: string;
  usage?: TokenUsage;
  events: AgentActivityEvent[];
}

export interface StudioPeerState {
  agent: string;
  sessionId?: string;
  providerSessionId?: string;
  model?: string;
  running: boolean;
  activeTurnId?: string;
  turns: StudioTurnRecord[];
}

export interface StudioBlackboardItem {
  key: string;
  value: string;
  updatedBy: string;
  updatedAt: string;
}

export interface StartStudioOptions {
  port?: number;
  host?: string;
  cwd?: string;
  agents?: string[];
  permissionMode?: PermissionMode;
}

function readRequestBody(req: http.IncomingMessage): Promise<string> {
  return new Promise((resolve, reject) => {
    let data = "";
    req.setEncoding("utf8");
    req.on("data", (chunk: string) => {
      data += chunk;
      if (data.length > 2_000_000) {
        reject(new Error("Request body too large"));
        req.destroy();
      }
    });
    req.on("end", () => resolve(data));
    req.on("error", reject);
  });
}

function sendJson(res: http.ServerResponse, statusCode: number, payload: unknown): void {
  const body = JSON.stringify(payload);
  res.writeHead(statusCode, {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
  });
  res.end(body);
}

export async function startStudioServer(options: StartStudioOptions = {}): Promise<{
  server: http.Server;
  url: string;
  port: number;
}> {
  let cwd = path.resolve(options.cwd ?? process.cwd());
  let config = loadConfig(cwd);
  let engine = new BridgeEngine(config);
  let permissionMode: PermissionMode = options.permissionMode ?? config.defaultPermissionMode;

  const initialAgents = (options.agents?.length ? options.agents : ["antigravity", "kimi"])
    .map(normalizeAgentName)
    .filter((a) => Boolean(config.agents[a]));

  let activeAgents = initialAgents.length > 0 ? initialAgents : ["antigravity", "kimi"];

  const peers: Record<string, StudioPeerState> = {};
  for (const name of Object.keys(config.agents)) {
    peers[name] = {
      agent: name,
      model: config.agents[name]?.defaultModel,
      running: false,
      turns: [],
    };
  }

  let health: AgentHealthStatus[] = await engine.healthCheck();
  const blackboard: Record<string, StudioBlackboardItem> = {};
  const sseClients = new Set<http.ServerResponse>();

  const broadcast = (event: string, data: unknown) => {
    const payload = `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
    for (const client of sseClients) {
      try {
        client.write(payload);
      } catch {
        sseClients.delete(client);
      }
    }
  };

  const buildSharedBlackboardContext = (): string | undefined => {
    const entries = Object.values(blackboard);
    if (entries.length === 0) return undefined;
    return [
      "Shared Studio Blackboard (visible to all parallel peers):",
      ...entries.map((e) => `- [${e.key}] (by ${e.updatedBy}): ${e.value}`),
    ].join("\n");
  };

  const runPeerTurn = async (params: {
    agent: string;
    prompt: string;
    label?: string;
    model?: string;
  }): Promise<StudioTurnRecord> => {
    const canonical = normalizeAgentName(params.agent);
    if (!peers[canonical]) {
      peers[canonical] = {
        agent: canonical,
        model: config.agents[canonical]?.defaultModel,
        running: false,
        turns: [],
      };
    }
    const peer = peers[canonical];
    if (peer.running) {
      throw new Error(`Agent "${canonical}" is already running a turn.`);
    }

    const turnId = `turn_${crypto.randomBytes(4).toString("hex")}`;
    const turn: StudioTurnRecord = {
      turnId,
      agent: canonical,
      prompt: params.prompt,
      label: params.label,
      status: "running",
      startedAt: new Date().toISOString(),
      response: "",
      sessionId: peer.sessionId,
      providerSessionId: peer.providerSessionId,
      events: [],
    };

    peer.running = true;
    peer.activeTurnId = turnId;
    if (params.model !== undefined) {
      peer.model = params.model.trim() || undefined;
    }
    peer.turns.push(turn);

    broadcast("turn_start", {
      agent: canonical,
      turn,
    });

    try {
      const { session, result } = await engine.delegate({
        agent: canonical,
        prompt: params.prompt,
        sessionId: peer.sessionId,
        cwd,
        model: peer.model,
        permissionMode,
        systemContext: buildSharedBlackboardContext(),
        callerAgent: "bridge-studio",
        onDelta: (chunk) => {
          turn.response += chunk;
          broadcast("delta", { agent: canonical, turnId, chunk });
        },
        onEvent: (ev) => {
          turn.events.push(ev);
          broadcast("activity", { agent: canonical, turnId, event: ev });
        },
      });

      peer.sessionId = session.id;
      peer.providerSessionId = session.providerSessionId;
      turn.sessionId = session.id;
      turn.providerSessionId = session.providerSessionId;
      turn.durationMs = result.durationMs;
      turn.usage = result.usage;
      turn.status = result.ok ? "done" : "error";
      turn.error = result.error;
      if (result.response) {
        turn.response = result.response;
      }

      broadcast("turn_done", {
        agent: canonical,
        turnId,
        ok: result.ok,
        durationMs: result.durationMs,
        sessionId: session.id,
        providerSessionId: session.providerSessionId,
        response: turn.response,
        error: result.error,
        usage: result.usage,
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      turn.status = "error";
      turn.error = msg;
      broadcast("turn_done", {
        agent: canonical,
        turnId,
        ok: false,
        durationMs: Date.now() - Date.parse(turn.startedAt),
        response: turn.response,
        error: msg,
      });
    } finally {
      peer.running = false;
      peer.activeTurnId = undefined;
    }

    return turn;
  };

  const getSnapshot = () => ({
    cwd,
    permissionMode,
    activeAgents,
    health,
    peers,
    blackboard,
    eventsLogPath: engine.store.getEventsLogPath(),
  });

  const server = http.createServer(async (req, res) => {
    const reqUrl = new URL(req.url || "/", "http://127.0.0.1");
    const pathname = reqUrl.pathname;
    const method = (req.method || "GET").toUpperCase();

    try {
      if (method === "GET" && pathname === "/") {
        res.writeHead(200, {
          "Content-Type": "text/html; charset=utf-8",
          "Cache-Control": "no-store",
        });
        res.end(renderStudioHtml());
        return;
      }

      if (method === "GET" && pathname === "/api/state") {
        sendJson(res, 200, getSnapshot());
        return;
      }

      if (method === "GET" && pathname === "/api/health") {
        health = await engine.healthCheck();
        sendJson(res, 200, { health });
        return;
      }

      if (method === "GET" && pathname === "/api/stream") {
        res.writeHead(200, {
          "Content-Type": "text/event-stream; charset=utf-8",
          "Cache-Control": "no-cache, no-transform",
          Connection: "keep-alive",
        });
        res.write(`event: snapshot\ndata: ${JSON.stringify(getSnapshot())}\n\n`);
        sseClients.add(res);
        const keepAlive = setInterval(() => {
          try {
            res.write(": ping\n\n");
          } catch {
            clearInterval(keepAlive);
            sseClients.delete(res);
          }
        }, 15000);
        req.on("close", () => {
          clearInterval(keepAlive);
          sseClients.delete(res);
        });
        return;
      }

      if (method === "POST" && pathname === "/api/send") {
        const body = JSON.parse((await readRequestBody(req)) || "{}") as {
          prompt?: string;
          agents?: string[];
          label?: string;
          models?: Record<string, string>;
        };
        const prompt = (body.prompt || "").trim();
        if (!prompt) {
          sendJson(res, 400, { ok: false, error: "Prompt is required." });
          return;
        }
        const targets = (body.agents?.length ? body.agents : activeAgents)
          .map(normalizeAgentName)
          .filter((a) => Boolean(config.agents[a]));
        if (targets.length === 0) {
          sendJson(res, 400, { ok: false, error: "Select at least one configured agent." });
          return;
        }

        const busy = targets.filter((a) => peers[a]?.running);
        if (busy.length > 0) {
          sendJson(res, 409, {
            ok: false,
            error: `Still running: ${busy.join(", ")}. Wait for completion or target an idle peer.`,
          });
          return;
        }

        // Launch all selected peers simultaneously in true parallel!
        void Promise.allSettled(
          targets.map((agent) =>
            runPeerTurn({
              agent,
              prompt,
              label: body.label,
              model: body.models?.[agent],
            }),
          ),
        );

        sendJson(res, 202, { ok: true, launched: targets });
        return;
      }

      if (method === "POST" && pathname === "/api/crosstalk") {
        const body = JSON.parse((await readRequestBody(req)) || "{}") as {
          agents?: string[];
          guidance?: string;
          fromAgent?: string;
          toAgent?: string;
          content?: string;
        };

        // Single-direction handoff: send one peer's message to another peer
        if (body.fromAgent && body.toAgent && body.content) {
          const from = normalizeAgentName(body.fromAgent);
          const to = normalizeAgentName(body.toAgent);
          if (peers[to]?.running) {
            sendJson(res, 409, { ok: false, error: `${to} is currently busy.` });
            return;
          }
          const guidance =
            body.guidance?.trim() ||
            "Review, critique, or build on your parallel peer's response below. Be concrete and direct.";
          const prompt = `${guidance}\n\n--- Latest response from ${from} ---\n${body.content}`;
          void runPeerTurn({ agent: to, prompt, label: `Peer handoff from ${from}` });
          sendJson(res, 202, { ok: true, launched: [to] });
          return;
        }

        // Bidirectional parallel cross-review among active agents with completed replies
        const targets = (body.agents?.length ? body.agents : activeAgents)
          .map(normalizeAgentName)
          .filter((a) => Boolean(peers[a]));
        if (targets.length < 2) {
          sendJson(res, 400, { ok: false, error: "Need at least 2 active peers for cross-review." });
          return;
        }
        const busy = targets.filter((a) => peers[a]?.running);
        if (busy.length > 0) {
          sendJson(res, 409, { ok: false, error: `Peers still busy: ${busy.join(", ")}.` });
          return;
        }

        const latestByAgent: Record<string, string> = {};
        for (const a of targets) {
          const lastDone = [...peers[a].turns].reverse().find((t) => t.status === "done" && t.response);
          if (lastDone) latestByAgent[a] = lastDone.response;
        }
        const readyPeers = targets.filter((a) => Object.keys(latestByAgent).some((other) => other !== a));
        if (readyPeers.length === 0) {
          sendJson(res, 400, {
            ok: false,
            error: "Send at least one turn first so peers have responses to cross-review.",
          });
          return;
        }

        const guidance =
          body.guidance?.trim() ||
          "Peer Cross-Review: Inspect your parallel peer's latest response below. Challenge weak assumptions, adopt stronger ideas, and refine your own answer concisely.";

        void Promise.allSettled(
          readyPeers.map((agent) => {
            const peerBlocks = targets
              .filter((other) => other !== agent && latestByAgent[other])
              .map((other) => `### Peer "${other}" latest response:\n${latestByAgent[other]}`)
              .join("\n\n");
            return runPeerTurn({
              agent,
              prompt: `${guidance}\n\n${peerBlocks}`,
              label: "Parallel Cross-Review",
            });
          }),
        );

        sendJson(res, 202, { ok: true, launched: readyPeers });
        return;
      }

      if (method === "POST" && pathname === "/api/config") {
        const body = JSON.parse((await readRequestBody(req)) || "{}") as {
          cwd?: string;
          permissionMode?: PermissionMode;
          activeAgents?: string[];
          models?: Record<string, string>;
        };
        if (typeof body.cwd === "string" && body.cwd.trim()) {
          cwd = path.resolve(body.cwd.trim());
          config = loadConfig(cwd);
          engine = new BridgeEngine(config);
        }
        if (body.permissionMode === "write" || body.permissionMode === "read-only") {
          permissionMode = body.permissionMode;
        }
        if (Array.isArray(body.activeAgents) && body.activeAgents.length > 0) {
          const cleaned = body.activeAgents
            .map(normalizeAgentName)
            .filter((a) => Boolean(config.agents[a]));
          if (cleaned.length > 0) activeAgents = cleaned;
        }
        if (body.models && typeof body.models === "object") {
          for (const [k, v] of Object.entries(body.models)) {
            const name = normalizeAgentName(k);
            if (peers[name]) {
              peers[name].model = typeof v === "string" && v.trim() ? v.trim() : undefined;
            }
          }
        }
        broadcast("settings", {
          cwd,
          permissionMode,
          activeAgents,
          models: Object.fromEntries(Object.entries(peers).map(([k, v]) => [k, v.model ?? ""])),
        });
        sendJson(res, 200, { ok: true, cwd, permissionMode, activeAgents });
        return;
      }

      if (method === "POST" && pathname === "/api/reset") {
        const body = JSON.parse((await readRequestBody(req)) || "{}") as { agent?: string };
        if (body.agent) {
          const name = normalizeAgentName(body.agent);
          if (peers[name] && !peers[name].running) {
            peers[name].sessionId = undefined;
            peers[name].providerSessionId = undefined;
            peers[name].turns = [];
          }
        } else {
          for (const p of Object.values(peers)) {
            if (!p.running) {
              p.sessionId = undefined;
              p.providerSessionId = undefined;
              p.turns = [];
            }
          }
        }
        broadcast("snapshot", getSnapshot());
        sendJson(res, 200, { ok: true });
        return;
      }

      if (method === "POST" && pathname === "/api/blackboard") {
        const body = JSON.parse((await readRequestBody(req)) || "{}") as {
          action?: "set" | "delete";
          key?: string;
          value?: string;
          updatedBy?: string;
        };
        const key = (body.key || "").trim();
        if (!key) {
          sendJson(res, 400, { ok: false, error: "Blackboard key is required." });
          return;
        }
        if (body.action === "delete") {
          delete blackboard[key];
        } else {
          blackboard[key] = {
            key,
            value: body.value ?? "",
            updatedBy: body.updatedBy?.trim() || "user",
            updatedAt: new Date().toISOString(),
          };
        }
        broadcast("blackboard", { blackboard });
        sendJson(res, 200, { ok: true, blackboard });
        return;
      }

      sendJson(res, 404, { ok: false, error: `Not found: ${pathname}` });
    } catch (err) {
      sendJson(res, 500, { ok: false, error: err instanceof Error ? err.message : String(err) });
    }
  });

  const host = options.host || "127.0.0.1";
  const requestedPort = options.port ?? 4477;

  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(requestedPort, host, () => {
      server.off("error", reject);
      resolve();
    });
  });

  const addr = server.address();
  const actualPort = typeof addr === "object" && addr ? addr.port : requestedPort;
  const url = `http://${host}:${actualPort}`;
  return { server, url, port: actualPort };
}
