import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import type { AgentActivityEvent, BridgeSession, CollabRoom } from "./types.js";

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
  private readonly eventsLogPath: string;

  constructor(private readonly dataDir: string) {
    this.sessionsDir = path.join(dataDir, "sessions");
    this.roomsDir = path.join(dataDir, "rooms");
    this.eventsLogPath = path.join(dataDir, "events.jsonl");
    fs.mkdirSync(this.sessionsDir, { recursive: true });
    fs.mkdirSync(this.roomsDir, { recursive: true });
  }

  getDataDir(): string {
    return this.dataDir;
  }

  getEventsLogPath(): string {
    return this.eventsLogPath;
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
