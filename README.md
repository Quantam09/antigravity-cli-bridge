# Antigravity CLI Bridge (`agy-bridge`)

A bidirectional **MCP server** and **standalone multi-agent orchestrator CLI** that connects **Antigravity CLI (`agy`)**, **OpenAI Codex CLI (`codex`)**, **Claude Code CLI (`claude`)**, and **Kimi Code CLI (`kimi`)** so two or more AI coding CLIs can delegate tasks, resume native conversations, share a persistent blackboard, and collaborate across multiple rounds.

## Features

- **Bidirectional MCP Server (`agy-bridge mcp`)**: Register once in Antigravity CLI, Codex CLI, Claude Code, or Kimi CLI so any CLI can invoke the others mid-chat as native MCP tools.
- **Standalone Orchestrator CLI**: Run direct delegation (`agy-bridge ask`) or live multi-round collaboration / debate / code review (`agy-bridge collab`) right from your terminal.
- **Persistent Native Session Resume**: Tracks bridge sessions (`sess_*`) and maps them to each CLI's native session ID (`agy --conversation`, `codex exec resume`, `claude --resume`, `kimi --session`).
- **Shared Blackboard & Consensus Detection**: Agents in a collaboration room share key-value notes via `[[BLACKBOARD:key]]...[[/BLACKBOARD]]` blocks (or the `bridge_blackboard` MCP tool) and automatically wrap up early when all peers signal `[CONSENSUS]`, `[DONE]`, or `[APPROVED]`.
- **Full Workspace Write Access by Default**: Configured for workspace-write / auto-approve by default (`--dangerously-skip-permissions`, `--full-auto`, `--permission-mode bypassPermissions`, `--yolo`), with one-flag opt-in `--read-only` mode whenever you want safe review-only runs.
- **Recursion Loop Guard**: Automatically tracks `AGY_BRIDGE_DEPTH` and `AGY_BRIDGE_CALL_CHAIN` so bidirectional MCP setups can never get stuck in infinite ping-pong loops.
- **Parallel Peer Chat Studio UI (`agy-bridge studio`)**: Local side-by-side multi-agent chat workspace (`http://127.0.0.1:4477`) where Antigravity, Kimi, and Codex run simultaneously in equal columns — streaming live tool calls, file reads/edits, thinking traces, and Markdown replies in parallel, with one-click peer cross-review, single-turn handoff, and a shared blackboard.
- **Native Split-Pane Launcher (`agy-bridge split`)**: Opens side-by-side interactive `agy` and `kimi` (or `codex`) TUIs in Windows Terminal (`wt.exe`) in the same workspace, with optional `--with-watch` live activity strip.
- **Live Behind-the-Scenes Visibility (`agy-bridge watch` / `agy-bridge trace`)**: Captures real-time peer CLI tool calls, file reads, command executions, reasoning/thinking blocks, and session metadata into `~/.agy-bridge/events.jsonl`, streams them to stderr and MCP logging notifications, and returns structured `trace` data in MCP responses.
- **Cross-Platform Windows Support**: Native `PATHEXT` resolution, direct Node execution of npm `.cmd` shims without `cmd.exe` quoting hazards, cross-platform postbuild, and updated adapters for Codex CLI 0.163+ (`--sandbox workspace-write`) and Kimi Code CLI 2.11+.
- **Extensible to Any Custom CLI**: Override binary paths, default models, flags, or add custom CLIs in `agy-bridge.config.json`.

---

## Quick Start

### 1. Install & Build

```bash
npm install
npm run build
```

Optional global link so `agy-bridge` is on your `PATH`:

```bash
npm link
```

### 2. Check Installed Peer CLIs

```bash
node dist/cli.js doctor
```

### 3. Register as an MCP Server in Your CLIs

Print exact setup commands and JSON/TOML snippets for all four CLIs:

```bash
node dist/cli.js setup
```

Or auto-write the JSON MCP config for Antigravity, Claude Code, or Kimi:

```bash
node dist/cli.js setup antigravity --write
node dist/cli.js setup claude --write
node dist/cli.js setup kimi --write
```

For Codex CLI, run the `codex mcp add` command printed by `node dist/cli.js setup codex`.

---

## Usage Examples

### Standalone CLI

**Delegate a task directly (with persistent session resume):**

```bash
# Ask Claude Code to inspect and fix an issue
agy-bridge ask claude "Find and fix race conditions in src/queue.ts"

# Follow up in the same Claude Code conversation
agy-bridge ask claude --session sess_abc123 "Now write regression tests for that fix"

# Run a read-only audit with Codex
agy-bridge ask codex --read-only "Audit our SQL queries for injection risks"
```

**Run multi-round collaboration between two CLIs:**

```bash
# Antigravity + Claude collaborating on a shared workspace
agy-bridge collab --agents agy,claude --mode collaborate --rounds 3 \
  "Design and implement rate limiting for the API gateway"

# Antigravity + Codex adversarial design debate (read-only)
agy-bridge collab --agents agy,codex --mode debate --read-only --rounds 4 \
  "Compare Postgres LISTEN/NOTIFY vs Redis Streams for our job queue"

# Codex implements, Kimi reviews
agy-bridge collab --agents codex,kimi --mode review --rounds 3 \
  "Implement JWT refresh token rotation in src/auth/"

# Continue an existing collaboration room with new direction
agy-bridge collab --room room_abc123 --follow-up "Now verify edge cases with tests" --rounds 2
```

**Work side-by-side with Antigravity & Kimi as equal parallel peers:**

```bash
# Open the local Parallel Peer Chat Studio web UI (Antigravity | Kimi side-by-side)
agy-bridge studio

# Include Codex as a 3rd parallel column in a specific project folder
agy-bridge studio --agents agy,kimi,codex --cwd C:\path\to\project

# Or open native interactive TUIs side-by-side in Windows Terminal
agy-bridge split --agents agy,kimi --with-watch
```

**Inspect sessions, rooms, live behind-the-scenes traces, and shared blackboards:**

```bash
# Watch all peer CLI tool calls, reads, thinking, and replies live in real time
agy-bridge watch
agy-bridge watch --agent kimi

# Replay behind-the-scenes steps from the latest run or a specific session/room
agy-bridge trace
agy-bridge trace --agent kimi

agy-bridge sessions
agy-bridge rooms
agy-bridge blackboard room_abc123
agy-bridge blackboard room_abc123 --set "constraints=Must stay under 50ms p99"
```

### Inside Antigravity CLI (or Claude / Codex / Kimi) via MCP

Once registered, you can simply tell Antigravity CLI in natural language:

- *"Ask Claude Code via the bridge to review my changes in `src/auth.ts`."*
- *"Start a 3-round debate room between Antigravity and Codex on whether we should split this service."*
- *"Delegate the frontend refactor to Kimi CLI and track the session so we can follow up."*

### MCP Tools Exposed

| Tool | Description |
| --- | --- |
| `bridge_list_agents` | Lists configured CLIs (`antigravity`, `codex`, `claude`, `kimi`, custom) and checks installation/versions. |
| `bridge_delegate` | Sends a task to a target CLI with optional `sessionId` resume, `model`, `cwd`, and `permissionMode`. |
| `bridge_collab` | Runs a multi-round `collaborate`, `debate`, or `review` room between 2+ CLIs with a shared blackboard. |
| `bridge_blackboard` | Reads, sets, or appends shared notes on a room's blackboard. |
| `bridge_sessions` | Lists, inspects, or deletes saved delegation sessions and collaboration rooms. |

---

## Configuration

Create `agy-bridge.config.json` in your project root or `~/.agy-bridge/config.json` (see `agy-bridge.config.example.json`):

```json
{
  "defaultPermissionMode": "write",
  "defaultTimeoutSeconds": 300,
  "maxRecursionDepth": 3,
  "agents": {
    "antigravity": { "command": "agy", "defaultModel": "gemini-4-hydrogen-high" },
    "codex": { "command": "codex" },
    "claude": { "command": "claude" },
    "kimi": { "command": "kimi" }
  }
}
```

> **Note for legacy Python `kimi-cli` users**: If you use the archived Python `kimi-cli` rather than the newer Kimi Code CLI, add `"extraArgs": ["--print"]` under `agents.kimi` in your config.

Environment overrides: `AGY_BIN`, `CODEX_BIN`, `CLAUDE_BIN`, `KIMI_BIN`, `AGY_BRIDGE_DATA_DIR`, `AGY_BRIDGE_CONFIG`, `AGY_BRIDGE_PERMISSION_MODE`, `AGY_BRIDGE_TIMEOUT_SECONDS`, `AGY_BRIDGE_MAX_DEPTH`.

## Testing

```bash
npm test
```
