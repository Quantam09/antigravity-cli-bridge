#!/usr/bin/env node
/**
 * Realistic mock CLI binary simulating `agy`, `codex`, `claude`, or `kimi`
 * depending on MOCK_CLI_KIND env var (or argv[0] basename).
 * Emits authentic NDJSON stream-json payloads and records received flags for assertions.
 */
import fs from "node:fs";
import path from "node:path";

const kind = process.env.MOCK_CLI_KIND || path.basename(process.argv[1]).replace(/^mock-/, "").replace(/\.mjs$/, "");
const args = process.argv.slice(2);

if (args.includes("--version")) {
  process.stdout.write(`${kind}-mock 1.0.0\n`);
  process.exit(0);
}

// Optionally record invocations for strict flag assertions
if (process.env.MOCK_LOG_FILE) {
  const entry = {
    kind,
    args,
    cwd: process.cwd(),
    depth: process.env.AGY_BRIDGE_DEPTH,
    chain: process.env.AGY_BRIDGE_CALL_CHAIN,
  };
  fs.appendFileSync(process.env.MOCK_LOG_FILE, JSON.stringify(entry) + "\n", "utf8");
}

function getFlagValue(flag) {
  const idx = args.indexOf(flag);
  return idx !== -1 && idx + 1 < args.length ? args[idx + 1] : undefined;
}

const prompt =
  kind === "codex"
    ? args[args.length - 1]
    : getFlagValue("-p") || args[args.length - 1] || "";

const resumeId =
  kind === "antigravity"
    ? getFlagValue("--conversation")
    : kind === "claude"
      ? getFlagValue("--resume")
      : kind === "kimi"
        ? getFlagValue("--session")
        : kind === "codex" && args.includes("resume")
          ? args[args.indexOf("resume") + 1]
          : undefined;

const sessionId = resumeId || `${kind}-sess-12345`;

// Determine reply text based on prompt scenario
let reply = "";
if (prompt.includes("FORCE_FAIL")) {
  process.stderr.write(`Simulated failure from ${kind}\n`);
  process.exit(2);
} else if (prompt.includes("Continuing collaboration room")) {
  reply = `${kind} agrees with the updated blackboard and peer feedback. Ready to ship.\n\n[CONSENSUS]`;
} else if (prompt.includes("collaboration room")) {
  if (kind === "antigravity") {
    reply =
      "I inspected the architecture and propose a modular event bus.\n\n[[BLACKBOARD:architecture]]\nUse modular event bus with strict typing.\n[[/BLACKBOARD]]";
  } else if (kind === "claude") {
    reply =
      "Reviewed Antigravity's event bus proposal. Looks solid; adding retry policy note.\n\n[[BLACKBOARD:reliability]]\nAdd exponential backoff and idempotency keys.\n[[/BLACKBOARD]]";
  } else if (kind === "codex") {
    reply =
      "Implemented the event bus prototype and verified edge cases.\n\n[[BLACKBOARD:implementation]]\nPrototype ready in src/bus.ts.\n[[/BLACKBOARD]]";
  } else {
    reply =
      "Reviewed prototype from Kimi side; confirmed compatibility.\n\n[[BLACKBOARD:kimi_review]]\nLooks great.\n[[/BLACKBOARD]]";
  }
} else if (resumeId) {
  reply = `${kind} resumed session ${resumeId} and answered: ${prompt}`;
} else {
  reply = `${kind} handled prompt: ${prompt}`;
}

// Emit provider-authentic NDJSON stream-json format
if (kind === "antigravity") {
  process.stdout.write(
    JSON.stringify({
      event: "init",
      conversation_id: sessionId,
      init: { cwd: process.cwd(), permission_mode: args.includes("--dangerously-skip-permissions") ? "always-proceed" : "request-review" },
    }) + "\n",
  );
  process.stdout.write(
    JSON.stringify({
      event: "step_update",
      step_update: {
        conversation_id: sessionId,
        step_index: 1,
        state: "DONE",
        step_type: "agent_response",
        text_delta: reply,
      },
    }) + "\n",
  );
  process.stdout.write(
    JSON.stringify({
      event: "result",
      result: {
        conversation_id: sessionId,
        status: "SUCCESS",
        response: reply,
        duration_seconds: 0.12,
        num_turns: resumeId ? 2 : 1,
        usage: { input_tokens: 120, output_tokens: 45, thinking_tokens: 10, total_tokens: 165 },
      },
    }) + "\n",
  );
} else if (kind === "codex") {
  process.stdout.write(JSON.stringify({ type: "thread.started", thread_id: sessionId }) + "\n");
  process.stdout.write(
    JSON.stringify({
      type: "item.completed",
      item: { id: "item_1", type: "agent_message", text: reply },
    }) + "\n",
  );
  process.stdout.write(
    JSON.stringify({
      type: "turn.completed",
      usage: { input_tokens: 200, cached_input_tokens: 50, output_tokens: 60 },
    }) + "\n",
  );
} else if (kind === "claude") {
  process.stdout.write(
    JSON.stringify({ type: "system", subtype: "init", session_id: sessionId }) + "\n",
  );
  process.stdout.write(
    JSON.stringify({
      type: "assistant",
      session_id: sessionId,
      message: { role: "assistant", content: [{ type: "text", text: reply }] },
    }) + "\n",
  );
  process.stdout.write(
    JSON.stringify({
      type: "result",
      subtype: "success",
      session_id: sessionId,
      is_error: false,
      result: reply,
      total_cost_usd: 0.0042,
      usage: { input_tokens: 150, output_tokens: 55, cache_read_input_tokens: 30 },
    }) + "\n",
  );
} else if (kind === "kimi") {
  process.stdout.write(
    JSON.stringify({
      role: "assistant",
      session_id: sessionId,
      content: [{ type: "text", text: reply }],
      usage: { input_tokens: 180, output_tokens: 40, total_tokens: 220 },
    }) + "\n",
  );
} else {
  process.stdout.write(reply + "\n");
}
