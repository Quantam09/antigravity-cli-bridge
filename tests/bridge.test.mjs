import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, before, describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { BridgeEngine } from "../dist/bridge.js";
import { loadConfig } from "../dist/config.js";
import { startStudioServer } from "../dist/studio-server.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const projectRoot = path.resolve(__dirname, "..");
const mockScript = path.join(__dirname, "mock-cli.mjs");
const distCli = path.join(projectRoot, "dist", "cli.js");

let tmpDir;
let dataDir;
let logFile;
let configFile;
let binDir;

function makeMockWrapper(name, kind) {
  if (process.platform === "win32") {
    const jsWrapperPath = path.join(binDir, `${name}-mock.mjs`);
    const jsWrapper = `process.env.MOCK_CLI_KIND = ${JSON.stringify(kind)};\nawait import(${JSON.stringify(new URL(`file:///${mockScript.replace(/\\/g, "/")}`).href)});\n`;
    fs.writeFileSync(jsWrapperPath, jsWrapper, "utf8");
    const cmdPath = path.join(binDir, `${name}.cmd`);
    const rel = path.basename(jsWrapperPath);
    fs.writeFileSync(
      cmdPath,
      `@ECHO off\r\nSET dp0=%~dp0\r\n"${process.execPath}" "%dp0%\\${rel}" %*\r\n`,
      "utf8",
    );
    return cmdPath;
  }
  const wrapperPath = path.join(binDir, name);
  const script = `#!/usr/bin/env bash\nexport MOCK_CLI_KIND="${kind}"\nexec "${process.execPath}" "${mockScript}" "$@"\n`;
  fs.writeFileSync(wrapperPath, script, { mode: 0o755 });
  return wrapperPath;
}

function readLogs() {
  if (!fs.existsSync(logFile)) return [];
  return fs
    .readFileSync(logFile, "utf8")
    .trim()
    .split("\n")
    .filter(Boolean)
    .map((line) => JSON.parse(line));
}

function clearLogs() {
  if (fs.existsSync(logFile)) fs.unlinkSync(logFile);
}

before(() => {
  tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "agy-bridge-test-"));
  dataDir = path.join(tmpDir, "data");
  logFile = path.join(tmpDir, "invocations.jsonl");
  binDir = path.join(tmpDir, "bin");
  fs.mkdirSync(binDir, { recursive: true });

  const agyBin = makeMockWrapper("agy", "antigravity");
  const codexBin = makeMockWrapper("codex", "codex");
  const claudeBin = makeMockWrapper("claude", "claude");
  const kimiBin = makeMockWrapper("kimi", "kimi");

  configFile = path.join(tmpDir, "agy-bridge.config.json");
  fs.writeFileSync(
    configFile,
    JSON.stringify(
      {
        dataDir,
        defaultPermissionMode: "write",
        defaultTimeoutSeconds: 30,
        maxRecursionDepth: 3,
        agents: {
          antigravity: { command: agyBin, adapter: "antigravity", env: { MOCK_LOG_FILE: logFile } },
          codex: { command: codexBin, adapter: "codex", env: { MOCK_LOG_FILE: logFile } },
          claude: { command: claudeBin, adapter: "claude", env: { MOCK_LOG_FILE: logFile } },
          kimi: { command: kimiBin, adapter: "kimi", env: { MOCK_LOG_FILE: logFile } },
        },
      },
      null,
      2,
    ),
  );
  process.env.AGY_BRIDGE_CONFIG = configFile;
});

after(() => {
  delete process.env.AGY_BRIDGE_CONFIG;
  delete process.env.AGY_BRIDGE_DEPTH;
  delete process.env.AGY_BRIDGE_CALL_CHAIN;
  if (tmpDir && fs.existsSync(tmpDir)) {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

describe("CLI Adapters & Direct Delegation", () => {
  it("delegates to Antigravity, Codex, Claude, and Kimi with write permissions by default and resumes sessions", async () => {
    clearLogs();
    const config = loadConfig(tmpDir);
    const engine = new BridgeEngine(config);

    for (const [alias, canonical, writeFlag, resumeFlag] of [
      ["agy", "antigravity", "--dangerously-skip-permissions", "--conversation"],
      ["codex", "codex", "workspace-write", "resume"],
      ["claude-code", "claude", "bypassPermissions", "--resume"],
      ["kimi", "kimi", "stream-json", "--session"],
    ]) {
      const turn1 = await engine.delegate({
        agent: alias,
        prompt: `Hello ${canonical}`,
        cwd: tmpDir,
      });
      assert.equal(turn1.result.ok, true, `${canonical} turn 1 failed: ${turn1.result.error}`);
      assert.equal(turn1.session.agent, canonical);
      assert.equal(turn1.session.providerSessionId, `${canonical}-sess-12345`);
      assert.match(turn1.result.response, new RegExp(`${canonical} handled prompt`));
      assert.ok(turn1.result.usage?.inputTokens > 0, `${canonical} should parse token usage`);

      // Follow-up turn using bridge sessionId
      const turn2 = await engine.delegate({
        agent: alias,
        sessionId: turn1.session.id,
        prompt: "Follow-up question",
        cwd: tmpDir,
      });
      assert.equal(turn2.result.ok, true);
      assert.equal(turn2.session.turns.length, 2);
      assert.match(turn2.result.response, new RegExp(`resumed session ${canonical}-sess-12345`));

      const logs = readLogs().filter((l) => l.kind === canonical);
      assert.equal(logs.length, 2);
      assert.ok(logs[0].args.includes(writeFlag), `${canonical} missing write flag ${writeFlag}`);
      assert.ok(logs[1].args.includes(resumeFlag), `${canonical} missing resume flag ${resumeFlag}`);
    }
  });

  it("supports opting into read-only mode per call", async () => {
    clearLogs();
    const engine = new BridgeEngine(loadConfig(tmpDir));

    await engine.delegate({ agent: "codex", prompt: "Inspect code", permissionMode: "read-only", cwd: tmpDir });
    await engine.delegate({ agent: "claude", prompt: "Inspect code", permissionMode: "read-only", cwd: tmpDir });
    await engine.delegate({ agent: "kimi", prompt: "Inspect code", permissionMode: "read-only", cwd: tmpDir });
    await engine.delegate({ agent: "agy", prompt: "Inspect code", permissionMode: "read-only", cwd: tmpDir });

    const logs = readLogs();
    assert.ok(logs.find((l) => l.kind === "codex").args.includes("read-only"));
    assert.ok(logs.find((l) => l.kind === "claude").args.includes("plan"));
    assert.ok(logs.find((l) => l.kind === "kimi").args.some((a) => a.includes("READ-ONLY MODE")));
    assert.ok(logs.find((l) => l.kind === "antigravity").args.includes("--sandbox"));
  });

  it("enforces anti-recursion depth limit to prevent infinite CLI loops", async () => {
    process.env.AGY_BRIDGE_DEPTH = "3";
    process.env.AGY_BRIDGE_CALL_CHAIN = "antigravity->claude->codex";
    const engine = new BridgeEngine(loadConfig(tmpDir));

    const out = await engine.delegate({ agent: "kimi", prompt: "Ping", cwd: tmpDir, newSession: true });
    assert.equal(out.result.ok, false);
    assert.match(out.result.error, /Maximum bridge recursion depth/);

    delete process.env.AGY_BRIDGE_DEPTH;
    delete process.env.AGY_BRIDGE_CALL_CHAIN;
  });

  it("delivers into the live open Antigravity conversation when idle, and inline via inbox when busy mid-turn", async () => {
    clearLogs();
    const engine = new BridgeEngine(loadConfig(tmpDir));

    // 1. Simulate idle open Left Antigravity pane
    engine.store.setLivePeer("antigravity", tmpDir, {
      sessionId: "live-agy-pane-42",
      conversationId: "live-agy-pane-42",
      busy: false,
      source: "hook",
    });

    const idleOut = await engine.delegate({
      agent: "antigravity",
      callerAgent: "kimi",
      prompt: "Hey Antigravity from Kimi while idle",
      cwd: tmpDir,
    });
    assert.equal(idleOut.result.ok, true);
    assert.equal(idleOut.session.providerSessionId, "live-agy-pane-42");
    const agyLogs = readLogs().filter((l) => l.kind === "antigravity");
    assert.equal(agyLogs.length, 1);
    assert.ok(agyLogs[0].args.includes("--conversation"));
    assert.ok(agyLogs[0].args.includes("live-agy-pane-42"));

    // 2. Simulate busy mid-turn Left Antigravity pane (waiting on Kimi MCP call)
    clearLogs();
    engine.store.setLivePeer("antigravity", tmpDir, {
      sessionId: "live-agy-pane-42",
      conversationId: "live-agy-pane-42",
      busy: true,
      source: "hook",
    });

    const busyOut = await engine.delegate({
      agent: "antigravity",
      callerAgent: "kimi",
      prompt: "Hi back from Kimi mid-turn!",
      cwd: tmpDir,
    });
    assert.equal(busyOut.result.ok, true);
    assert.match(busyOut.result.response, /active Antigravity session \(live-agy-pane-42\)/);
    // Should NOT spawn a separate orphan agy process
    assert.equal(readLogs().filter((l) => l.kind === "antigravity").length, 0);
    const inboxFile = path.join(dataDir, "inbox", "live-agy-pane-42.jsonl");
    assert.ok(fs.existsSync(inboxFile), "inbox file should be created for active conversation");
    const inboxContent = fs.readFileSync(inboxFile, "utf8");
    assert.match(inboxContent, /Hi back from Kimi mid-turn!/);

    // Clean up live peer record so subsequent tests start clean
    fs.rmSync(path.join(dataDir, "live-peers.json"), { force: true });
    fs.rmSync(inboxFile, { force: true });
  });
});

describe("Multi-Turn Collaboration & Shared Blackboard", () => {
  it("runs multi-round collaboration between Antigravity and Claude, updates blackboard, and detects consensus", async () => {
    clearLogs();
    const engine = new BridgeEngine(loadConfig(tmpDir));

    const room = await engine.collaborate({
      participants: ["agy", "claude"],
      topic: "Design a resilient event bus",
      mode: "collaborate",
      maxRounds: 4,
      cwd: tmpDir,
    });

    assert.equal(room.status, "consensus");
    assert.equal(room.currentRound, 2);
    assert.equal(room.messages.length, 4);
    assert.ok(room.blackboard.architecture, "Antigravity blackboard entry should be saved");
    assert.ok(room.blackboard.reliability, "Claude blackboard entry should be saved");
    assert.equal(room.participantSessions.antigravity, "antigravity-sess-12345");
    assert.equal(room.participantSessions.claude, "claude-sess-12345");

    // Verify peer message from Round 1 was handed to Claude
    const claudeRound1 = readLogs().find((l) => l.kind === "claude");
    const claudePrompt = claudeRound1.args[claudeRound1.args.indexOf("-p") + 1];
    assert.match(claudePrompt, /modular event bus/);
  });

  it("supports continuing an existing collaboration room with follow-up guidance", async () => {
    const engine = new BridgeEngine(loadConfig(tmpDir));
    const room1 = await engine.collaborate({
      participants: ["codex", "kimi"],
      topic: "Prototype cache layer",
      mode: "review",
      maxRounds: 1,
      cwd: tmpDir,
    });
    assert.equal(room1.status, "max_rounds");
    assert.equal(room1.messages.length, 2);

    const room2 = await engine.collaborate({
      roomId: room1.id,
      followUp: "Wrap up and confirm final sign-off.",
      maxRounds: 2,
    });
    assert.equal(room2.status, "consensus");
    assert.equal(room2.currentRound, 2);
    assert.equal(room2.messages.length, 4);
  });
});

describe("End-to-End MCP Server over Stdio", () => {
  it("exposes all 5 MCP tools and executes delegation, collaboration, blackboard, and session management", async () => {
    const transport = new StdioClientTransport({
      command: process.execPath,
      args: [distCli, "mcp", "--cwd", tmpDir],
      env: {
        ...process.env,
        AGY_BRIDGE_CONFIG: configFile,
      },
    });
    const client = new Client({ name: "test-client", version: "1.0.0" });
    await client.connect(transport);

    try {
      const toolsRes = await client.listTools();
      const names = toolsRes.tools.map((t) => t.name).sort();
      assert.deepEqual(names, [
        "bridge_blackboard",
        "bridge_collab",
        "bridge_delegate",
        "bridge_list_agents",
        "bridge_sessions",
      ]);

      // 1. List agents
      const agentsRes = await client.callTool({ name: "bridge_list_agents", arguments: {} });
      const agentsData = JSON.parse(agentsRes.content[0].text);
      assert.equal(agentsData.defaults.permissionMode, "write");
      assert.equal(agentsData.agents.length, 4);
      assert.ok(agentsData.agents.every((a) => a.available));

      // 2. Delegate to Kimi + resume
      const del1 = await client.callTool({
        name: "bridge_delegate",
        arguments: { agent: "kimi", prompt: "Audit API endpoints", cwd: tmpDir },
      });
      const del1Data = JSON.parse(del1.content[0].text);
      assert.equal(del1Data.ok, true);
      assert.ok(del1Data.sessionId.startsWith("sess_"));

      const del2 = await client.callTool({
        name: "bridge_delegate",
        arguments: {
          agent: "kimi",
          sessionId: del1Data.sessionId,
          prompt: "Check auth headers too",
          cwd: tmpDir,
        },
      });
      const del2Data = JSON.parse(del2.content[0].text);
      assert.equal(del2Data.turnCount, 2);
      assert.match(del2Data.response, /resumed session/);

      // 3. Collaborate Antigravity <-> Codex
      const collabRes = await client.callTool({
        name: "bridge_collab",
        arguments: {
          participants: ["antigravity", "codex"],
          topic: "Refactor billing worker",
          maxRounds: 3,
          cwd: tmpDir,
        },
      });
      const collabData = JSON.parse(collabRes.content[0].text);
      assert.equal(collabData.status, "consensus");
      assert.ok(collabData.roomId.startsWith("room_"));

      // 4. Blackboard append + read
      await client.callTool({
        name: "bridge_blackboard",
        arguments: {
          action: "set",
          roomId: collabData.roomId,
          key: "checklist",
          value: "- Add unit tests",
          updatedBy: "antigravity",
        },
      });
      const bbRes = await client.callTool({
        name: "bridge_blackboard",
        arguments: { action: "read", roomId: collabData.roomId },
      });
      const bbData = JSON.parse(bbRes.content[0].text);
      assert.equal(bbData.blackboard.checklist.value, "- Add unit tests");

      // 5. Sessions list
      const sessRes = await client.callTool({
        name: "bridge_sessions",
        arguments: { action: "list", kind: "all" },
      });
      const sessData = JSON.parse(sessRes.content[0].text);
      assert.ok(sessData.sessions.length >= 1);
      assert.ok(sessData.rooms.length >= 1);
    } finally {
      await client.close();
    }
  });
});

describe("Standalone CLI Commands", () => {
  it("runs doctor, setup, ask, and collab commands cleanly", () => {
    const env = { ...process.env, AGY_BRIDGE_CONFIG: configFile };

    const doctorOut = execFileSync(process.execPath, [distCli, "doctor", "--json"], {
      env,
      encoding: "utf8",
    });
    const doctorJson = JSON.parse(doctorOut);
    assert.equal(doctorJson.agents.length, 4);
    assert.ok(doctorJson.agents.every((a) => a.available));

    const askOut = execFileSync(
      process.execPath,
      [distCli, "ask", "claude", "Summarize README", "--cwd", tmpDir, "--json"],
      { env, encoding: "utf8" },
    );
    const askJson = JSON.parse(askOut);
    assert.equal(askJson.ok, true);
    assert.equal(askJson.agent, "claude");

    const collabOut = execFileSync(
      process.execPath,
      [
        distCli,
        "collab",
        "Plan API migration",
        "--agents",
        "agy,codex",
        "--rounds",
        "3",
        "--cwd",
        tmpDir,
        "--json",
      ],
      { env, encoding: "utf8" },
    );
    const collabJson = JSON.parse(collabOut);
    assert.equal(collabJson.status, "consensus");
    assert.equal(collabJson.participants.join(","), "antigravity,codex");

    const setupOut = execFileSync(process.execPath, [distCli, "setup"], {
      env,
      encoding: "utf8",
    });
    assert.match(setupOut, /Antigravity CLI/);
    assert.match(setupOut, /Claude Code CLI/);
    assert.match(setupOut, /OpenAI Codex CLI/);
    assert.match(setupOut, /Kimi Code CLI/);

    const splitDry = execFileSync(
      process.execPath,
      [distCli, "split", "--agents", "agy,kimi", "--cwd", tmpDir, "--dry-run"],
      { env, encoding: "utf8" },
    );
    assert.match(splitDry, /agy|antigravity/i);
    assert.match(splitDry, /kimi/i);
  });
});

describe("Parallel Peer Studio Server", () => {
  it("serves studio UI, runs parallel turns across Antigravity and Kimi, supports blackboard & cross-review", async () => {
    clearLogs();
    const { server, url } = await startStudioServer({
      port: 0,
      cwd: tmpDir,
      agents: ["antigravity", "kimi"],
    });

    try {
      const htmlRes = await fetch(`${url}/`);
      assert.equal(htmlRes.status, 200);
      const html = await htmlRes.text();
      assert.match(html, /Bridge Studio/);

      const bbRes = await fetch(`${url}/api/blackboard`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "set", key: "goal", value: "Stay fast" }),
      });
      assert.equal(bbRes.status, 200);

      const sendRes = await fetch(`${url}/api/send`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          prompt: "Compare approaches in parallel",
          agents: ["antigravity", "kimi"],
        }),
      });
      assert.equal(sendRes.status, 202);

      // Wait until both parallel turns finish
      let snapshot;
      for (let i = 0; i < 40; i++) {
        await new Promise((r) => setTimeout(r, 100));
        const stRes = await fetch(`${url}/api/state`);
        snapshot = await stRes.json();
        if (
          snapshot.peers.antigravity.turns[0]?.status === "done" &&
          snapshot.peers.kimi.turns[0]?.status === "done"
        ) {
          break;
        }
      }
      assert.equal(snapshot.peers.antigravity.turns[0]?.status, "done");
      assert.equal(snapshot.peers.kimi.turns[0]?.status, "done");
      assert.match(snapshot.peers.antigravity.turns[0].response, /antigravity handled prompt/);
      assert.match(snapshot.peers.kimi.turns[0].response, /kimi handled prompt/);

      // Trigger parallel cross-review between both peers
      const crossRes = await fetch(`${url}/api/crosstalk`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ agents: ["antigravity", "kimi"] }),
      });
      assert.equal(crossRes.status, 202);

      for (let i = 0; i < 40; i++) {
        await new Promise((r) => setTimeout(r, 100));
        const stRes = await fetch(`${url}/api/state`);
        snapshot = await stRes.json();
        if (
          snapshot.peers.antigravity.turns[1]?.status === "done" &&
          snapshot.peers.kimi.turns[1]?.status === "done"
        ) {
          break;
        }
      }
      assert.equal(snapshot.peers.antigravity.turns.length, 2);
      assert.equal(snapshot.peers.kimi.turns.length, 2);
      assert.equal(snapshot.peers.antigravity.turns[1].status, "done");
      assert.equal(snapshot.peers.kimi.turns[1].status, "done");
    } finally {
      await new Promise((resolve) => server.close(() => resolve()));
    }
  });
});
