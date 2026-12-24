export type BuiltinAgentName = "antigravity" | "codex" | "claude" | "kimi";
export type AgentName = BuiltinAgentName | (string & {});

export type PermissionMode = "write" | "read-only";

export type CollabMode = "collaborate" | "debate" | "review";

export interface TokenUsage {
  inputTokens?: number;
  outputTokens?: number;
  thinkingTokens?: number;
  cacheReadTokens?: number;
  totalTokens?: number;
  costUsd?: number;
}

export interface AgentProviderConfig {
  /** Executable binary name or absolute path (e.g. "agy", "codex", "claude", "kimi") */
  command: string;
  /** Optional default model slug passed to the CLI */
  defaultModel?: string;
  /** Extra CLI flags always appended when invoking this agent */
  extraArgs?: string[];
  /** Extra environment variables merged into the subprocess environment */
  env?: Record<string, string>;
  /** Custom adapter kind; defaults to matching the provider key or "generic" */
  adapter?: BuiltinAgentName | "generic";
  /** For generic custom CLIs: flag before prompt (default "-p") */
  promptFlag?: string;
  /** For generic custom CLIs: flag before session ID on resume (optional) */
  resumeFlag?: string;
  /** For generic custom CLIs: extra args in write mode */
  writeArgs?: string[];
  /** For generic custom CLIs: extra args in read-only mode */
  readOnlyArgs?: string[];
}

export interface BridgeConfig {
  /** Directory where sessions and collaboration rooms are stored */
  dataDir: string;
  /** Default permission mode for delegated runs */
  defaultPermissionMode: PermissionMode;
  /** Default subprocess timeout in seconds */
  defaultTimeoutSeconds: number;
  /** Maximum nested bridge delegation depth to prevent infinite agent loops */
  maxRecursionDepth: number;
  /** Per-agent configuration overrides and custom CLI definitions */
  agents: Record<string, AgentProviderConfig>;
}

export type AgentActivityKind =
  | "start"
  | "thinking"
  | "tool_call"
  | "tool_result"
  | "message"
  | "meta"
  | "error"
  | "done";

export interface AgentActivityEvent {
  timestamp: string;
  agent: AgentName;
  sessionId?: string;
  roomId?: string;
  round?: number;
  kind: AgentActivityKind;
  toolName?: string;
  toolCallId?: string;
  summary: string;
  detail?: string;
}

export interface RunAgentRequest {
  agent: AgentName;
  prompt: string;
  cwd: string;
  /** Native CLI session ID to resume (managed automatically by BridgeSession) */
  providerSessionId?: string;
  model?: string;
  effort?: string;
  permissionMode: PermissionMode;
  timeoutSeconds: number;
  /** Extra system/context instructions prepended to the prompt */
  systemContext?: string;
  /** Callback for real-time streamed text deltas or status lines */
  onDelta?: (chunk: string) => void;
  /** Callback for structured behind-the-scenes activity events (tool calls, thinking, results) */
  onEvent?: (event: AgentActivityEvent) => void;
  /** Callback for stderr diagnostic lines */
  onDiagnostic?: (line: string) => void;
  /** Current call chain metadata for recursion tracking */
  callerAgent?: string;
}

export interface RunAgentResult {
  agent: AgentName;
  ok: boolean;
  response: string;
  providerSessionId?: string;
  exitCode: number | null;
  durationMs: number;
  usage?: TokenUsage;
  error?: string;
  stderr?: string;
  commandExecuted: string[];
  /** Behind-the-scenes activity trace (tool calls, tool results, reasoning, meta) */
  events?: AgentActivityEvent[];
}

export interface SessionTurn {
  index: number;
  timestamp: string;
  prompt: string;
  response: string;
  durationMs: number;
  ok: boolean;
  error?: string;
  usage?: TokenUsage;
  events?: AgentActivityEvent[];
}

export interface BridgeSession {
  id: string;
  agent: AgentName;
  providerSessionId?: string;
  cwd: string;
  model?: string;
  permissionMode: PermissionMode;
  createdAt: string;
  updatedAt: string;
  turns: SessionTurn[];
}

export interface BlackboardEntry {
  key: string;
  value: string;
  updatedBy: string;
  updatedAt: string;
}

export interface CollabMessage {
  round: number;
  turnIndex: number;
  agent: AgentName;
  role?: string;
  timestamp: string;
  content: string;
  signaledDone: boolean;
  durationMs: number;
  ok: boolean;
  error?: string;
  usage?: TokenUsage;
  blackboardUpdates?: Array<{ key: string; value: string }>;
  events?: AgentActivityEvent[];
}

export type CollabRoomStatus = "active" | "consensus" | "completed" | "max_rounds" | "error";

export interface CollabRoom {
  id: string;
  topic: string;
  mode: CollabMode;
  participants: AgentName[];
  cwd: string;
  permissionMode: PermissionMode;
  status: CollabRoomStatus;
  maxRounds: number;
  currentRound: number;
  /** Maps each participant agent name to its native CLI session ID for this room */
  participantSessions: Record<string, string>;
  blackboard: Record<string, BlackboardEntry>;
  messages: CollabMessage[];
  summary?: string;
  createdAt: string;
  updatedAt: string;
}

export interface AgentHealthStatus {
  agent: string;
  adapter: string;
  command: string;
  available: boolean;
  resolvedPath?: string;
  version?: string;
  error?: string;
}
