import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { AgentActivityEvent, BridgeSession, CollabRoom } from "./types.js";

export interface LivePeerRecord {
  sessionId: string;
  conversationId?: string;
  cwd: string;
  busy?: boolean;
  updatedAt: string;
  source?: string;
}

interface LivePeersFile {
  byCwd: Record<string, Record<string, LivePeerRecord>>;
  latest: Record<string, LivePeerRecord>;
}

function normCwdKey(cwd: string): string {
  const resolved = path.resolve(cwd);
  return process.platform === "win32" ? resolved.toLowerCase() : resolved;
}

function sanitizeId(id: string): string {
  const cleaned = id.trim();
  if (!/^[a-zA-Z0-9_-]{1,80}$/.test(cleaned)) {
    throw new Error(`Invalid identifier "${id}". Use alphanumeric characters, "-", or "_".`);
  }
  return cleaned;
}

export function generateId(prefix: string): string {
  const short = crypto.randomBytes(6).toString("hex");
  return `${prefix}_${short}`;
}

function atomicWriteJson(filePath: string, data: unknown): void {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const tmpPath = `${filePath}.${process.pid}.${crypto.randomBytes(4).toString("hex")}.tmp`;
  fs.writeFileSync(tmpPath, JSON.stringify(data, null, 2) + "\n", "utf8");
  fs.renameSync(tmpPath, filePath);
}

export class BridgeStore {
  private readonly sessionsDir: string;
  private readonly roomsDir: string;
  private readonly inboxDir: string;
  private readonly eventsLogPath: string;
  private readonly livePeersPath: string;

  constructor(private readonly dataDir: string) {
    this.sessionsDir = path.join(dataDir, "sessions");
    this.roomsDir = path.join(dataDir, "rooms");
    this.inboxDir = path.join(dataDir, "inbox");
    this.eventsLogPath = path.join(dataDir, "events.jsonl");
    this.livePeersPath = path.join(dataDir, "live-peers.json");
    fs.mkdirSync(this.sessionsDir, { recursive: true });
    fs.mkdirSync(this.roomsDir, { recursive: true });
  }

  getDataDir(): string {
    return this.dataDir;
  }

  getEventsLogPath(): string {
    return this.eventsLogPath;
  }

  private readLivePeersFile(): LivePeersFile {
    if (!fs.existsSync(this.livePeersPath)) {
      return { byCwd: {}, latest: {} };
    }
    try {
      const parsed = JSON.parse(fs.readFileSync(this.livePeersPath, "utf8")) as Partial<LivePeersFile>;
      return {
        byCwd: parsed.byCwd && typeof parsed.byCwd === "object" ? parsed.byCwd : {},
        latest: parsed.latest && typeof parsed.latest === "object" ? parsed.latest : {},
      };
    } catch {
      return { byCwd: {}, latest: {} };
    }
  }

  private findLatestKimiSessionForCwd(cwd: string): LivePeerRecord | undefined {
    const indexPath = path.join(os.homedir(), ".kimi-code", "session_index.jsonl");
    if (!fs.existsSync(indexPath)) return undefined;
    try {
      const targetKey = normCwdKey(cwd);
      const lines = fs.readFileSync(indexPath, "utf8").split(/\r?\n/).filter(Boolean);
      for (let i = lines.length - 1; i >= 0; i--) {
        try {
          const item = JSON.parse(lines[i]) as Record<string, unknown>;
          const workDir = typeof item.workDir === "string" ? item.workDir : "";
          const sessionId = typeof item.sessionId === "string" ? item.sessionId : "";
          if (workDir && sessionId && normCwdKey(workDir) === targetKey) {
            return {
              sessionId,
              cwd: path.resolve(workDir),
              updatedAt: new Date().toISOString(),
              source: "kimi-session-index",
            };
          }
        } catch {
          // ignore bad line
        }
      }
    } catch {
      // ignore read errors
    }
    return undefined;
  }

  getLivePeer(agent: string, cwd: string): LivePeerRecord | undefined {
    const data = this.readLivePeersFile();
    const cwdKey = normCwdKey(cwd);
    const maxAgeMs = 12 * 60 * 60 * 1000;
    const busyTimeoutMs = 10 * 60 * 1000;
    const now = Date.now();

    const normalizeRecord = (rec: LivePeerRecord | undefined): LivePeerRecord | undefined => {
      if (!rec || !rec.sessionId) return undefined;
      const age = now - Date.parse(rec.updatedAt || "");
      if (Number.isFinite(age) && age > maxAgeMs) return undefined;
      const effectiveBusy = Boolean(rec.busy) && (!Number.isFinite(age) || age < busyTimeoutMs);
      return { ...rec, busy: effectiveBusy };
    };

    const exact = normalizeRecord(data.byCwd[cwdKey]?.[agent]);
    if (exact) return exact;

    if (agent === "kimi") {
      const fromIndex = this.findLatestKimiSessionForCwd(cwd);
      if (fromIndex) return fromIndex;
    }

    // For antigravity, fall back to the latest active interactive pane if cwd matches or is a subdirectory
    const latest = normalizeRecord(data.latest[agent]);
    if (latest && agent === "antigravity") {
      const latestKey = normCwdKey(latest.cwd || "");
      if (!latestKey || latestKey === cwdKey || cwdKey.startsWith(latestKey + path.sep)) {
        return latest;
      }
    }

    return undefined;
  }

  setLivePeer(agent: string, cwd: string, record: Omit<LivePeerRecord, "cwd" | "updatedAt">): void {
    try {
      const data = this.readLivePeersFile();
      const cwdKey = normCwdKey(cwd);
      const entry: LivePeerRecord = {
        ...record,
        cwd: path.resolve(cwd),
        updatedAt: new Date().toISOString(),
      };
      data.byCwd[cwdKey] = {
        ...(data.byCwd[cwdKey] ?? {}),
        [agent]: entry,
      };
      data.latest[agent] = entry;
      atomicWriteJson(this.livePeersPath, data);
    } catch {
      // Non-fatal live peer write error
    }
  }

  enqueueInboxMessage(
    conversationId: string,
    payload: { from: string; prompt: string; sessionId?: string },
  ): string {
    const safeId = sanitizeId(conversationId);
    fs.mkdirSync(this.inboxDir, { recursive: true });
    const filePath = path.join(this.inboxDir, `${safeId}.jsonl`);
    const entry = {
      timestamp: new Date().toISOString(),
      from: payload.from,
      prompt: payload.prompt,
      sessionId: payload.sessionId,
    };
    fs.appendFileSync(filePath, JSON.stringify(entry) + "\n", "utf8");
    return filePath;
  }

  appendEvent(event: AgentActivityEvent): void {
    try {
      fs.mkdirSync(this.dataDir, { recursive: true });
      fs.appendFileSync(this.eventsLogPath, JSON.stringify(event) + "\n", "utf8");
    } catch {
      // Non-fatal live log write error
    }
  }

  readRecentEvents(limit = 50, agentFilter?: string): AgentActivityEvent[] {
    if (!fs.existsSync(this.eventsLogPath)) return [];
    try {
      const raw = fs.readFileSync(this.eventsLogPath, "utf8");
      const lines = raw.split(/\r?\n/).filter(Boolean);
      const parsed: AgentActivityEvent[] = [];
      for (const line of lines) {
        try {
          const ev = JSON.parse(line) as AgentActivityEvent;
          if (!agentFilter || ev.agent === agentFilter) {
            parsed.push(ev);
          }
        } catch {
          // ignore malformed line
        }
      }
      return limit > 0 ? parsed.slice(-limit) : parsed;
    } catch {
      return [];
    }
  }

  // --- Delegation Sessions ---

  private sessionPath(id: string): string {
    return path.join(this.sessionsDir, `${sanitizeId(id)}.json`);
  }

  saveSession(session: BridgeSession): void {
    atomicWriteJson(this.sessionPath(session.id), session);
  }

  getSession(id: string): BridgeSession | undefined {
    const p = this.sessionPath(id);
    if (!fs.existsSync(p)) return undefined;
    return JSON.parse(fs.readFileSync(p, "utf8")) as BridgeSession;
  }

  listSessions(): BridgeSession[] {
    if (!fs.existsSync(this.sessionsDir)) return [];
    const files = fs.readdirSync(this.sessionsDir).filter((f) => f.endsWith(".json"));
    const items: BridgeSession[] = [];
    for (const file of files) {
      try {
        items.push(
          JSON.parse(fs.readFileSync(path.join(this.sessionsDir, file), "utf8")) as BridgeSession,
        );
      } catch {
        // skip corrupted file
      }
    }
    return items.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  }

  deleteSession(id: string): boolean {
    const p = this.sessionPath(id);
    if (!fs.existsSync(p)) return false;
    fs.unlinkSync(p);
    return true;
  }

  // --- Collaboration Rooms & Shared Blackboards ---

  private roomPath(id: string): string {
    return path.join(this.roomsDir, `${sanitizeId(id)}.json`);
  }

  saveRoom(room: CollabRoom): void {
    atomicWriteJson(this.roomPath(room.id), room);
  }

  getRoom(id: string): CollabRoom | undefined {
    const p = this.roomPath(id);
    if (!fs.existsSync(p)) return undefined;
    return JSON.parse(fs.readFileSync(p, "utf8")) as CollabRoom;
  }

  listRooms(): CollabRoom[] {
    if (!fs.existsSync(this.roomsDir)) return [];
    const files = fs.readdirSync(this.roomsDir).filter((f) => f.endsWith(".json"));
    const items: CollabRoom[] = [];
    for (const file of files) {
      try {
        items.push(
          JSON.parse(fs.readFileSync(path.join(this.roomsDir, file), "utf8")) as CollabRoom,
        );
      } catch {
        // skip corrupted file
      }
    }
    return items.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  }

  deleteRoom(id: string): boolean {
    const p = this.roomPath(id);
    if (!fs.existsSync(p)) return false;
    fs.unlinkSync(p);
    return true;
  }
}
