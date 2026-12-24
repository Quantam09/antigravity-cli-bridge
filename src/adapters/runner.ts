import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import type { AgentHealthStatus, AgentProviderConfig, BridgeConfig } from "../types.js";

export interface SpawnCliOptions {
  command: string;
  args: string[];
  cwd: string;
  env?: Record<string, string>;
  stdinText?: string;
  timeoutSeconds: number;
  maxRecursionDepth: number;
  targetAgent: string;
  callerAgent?: string;
  onStdoutLine?: (line: string) => void;
  onStderrLine?: (line: string) => void;
}

export interface SpawnCliOutput {
  stdout: string;
  stderr: string;
  exitCode: number | null;
  timedOut: boolean;
  durationMs: number;
  spawnError?: string;
}

export function getRecursionState(): { depth: number; chain: string[] } {
  const depth = Number(process.env.AGY_BRIDGE_DEPTH || "0");
  const chainRaw = process.env.AGY_BRIDGE_CALL_CHAIN || "";
  const chain = chainRaw
    .split("->")
    .map((s) => s.trim())
    .filter(Boolean);
  return {
    depth: Number.isFinite(depth) && depth >= 0 ? depth : 0,
    chain,
  };
}

export async function spawnCli(options: SpawnCliOptions): Promise<SpawnCliOutput> {
  const start = Date.now();
  const { depth, chain } = getRecursionState();

  if (depth >= options.maxRecursionDepth) {
    const chainDisplay = [...chain, options.targetAgent].join(" -> ");
    return {
      stdout: "",
      stderr: "",
      exitCode: 1,
      timedOut: false,
      durationMs: 0,
      spawnError: `Maximum bridge recursion depth (${options.maxRecursionDepth}) reached (call chain: ${chainDisplay}). Set maxRecursionDepth or AGY_BRIDGE_MAX_DEPTH to adjust.`,
    };
  }

  const nextChain = [
    ...chain,
    ...(options.callerAgent && chain[chain.length - 1] !== options.callerAgent
      ? [options.callerAgent]
      : []),
    options.targetAgent,
  ];

  const env: NodeJS.ProcessEnv = {
    ...process.env,
    ...(options.env ?? {}),
    AGY_BRIDGE_DEPTH: String(depth + 1),
    AGY_BRIDGE_CALL_CHAIN: nextChain.join("->"),
  };

  const resolvedTarget = resolveSpawnTarget(options.command, options.args);

  return new Promise<SpawnCliOutput>((resolve) => {
    let stdout = "";
    let stderr = "";
    let stdoutBuffer = "";
    let stderrBuffer = "";
    let timedOut = false;
    let settled = false;

    const child = spawn(resolvedTarget.command, resolvedTarget.args, {
      cwd: options.cwd,
      env,
      stdio: ["pipe", "pipe", "pipe"],
      windowsHide: true,
      windowsVerbatimArguments: resolvedTarget.windowsVerbatimArguments,
    });

    const killTimer =
      options.timeoutSeconds > 0
        ? setTimeout(() => {
            timedOut = true;
            child.kill("SIGTERM");
            setTimeout(() => {
              if (!child.killed) {
                child.kill("SIGKILL");
              }
            }, 5000).unref();
          }, options.timeoutSeconds * 1000)
        : undefined;

    if (killTimer) killTimer.unref();

    const finish = (exitCode: number | null, spawnError?: string) => {
      if (settled) return;
      settled = true;
      if (killTimer) clearTimeout(killTimer);
      if (stdoutBuffer.length > 0) {
        options.onStdoutLine?.(stdoutBuffer);
        stdoutBuffer = "";
      }
      if (stderrBuffer.length > 0) {
        options.onStderrLine?.(stderrBuffer);
        stderrBuffer = "";
      }
      resolve({
        stdout,
        stderr,
        exitCode,
        timedOut,
        durationMs: Date.now() - start,
        spawnError,
      });
    };

    child.on("error", (err) => {
      finish(null, `Failed to start "${options.command}": ${err.message}`);
    });

    child.stdout.setEncoding("utf8");
    child.stdout.on("data", (chunk: string) => {
      stdout += chunk;
      stdoutBuffer += chunk;
      let idx: number;
      while ((idx = stdoutBuffer.indexOf("\n")) !== -1) {
        const line = stdoutBuffer.slice(0, idx).replace(/\r$/, "");
        stdoutBuffer = stdoutBuffer.slice(idx + 1);
        options.onStdoutLine?.(line);
      }
    });

    child.stderr.setEncoding("utf8");
    child.stderr.on("data", (chunk: string) => {
      stderr += chunk;
      stderrBuffer += chunk;
      let idx: number;
      while ((idx = stderrBuffer.indexOf("\n")) !== -1) {
        const line = stderrBuffer.slice(0, idx).replace(/\r$/, "");
        stderrBuffer = stderrBuffer.slice(idx + 1);
        options.onStderrLine?.(line);
      }
    });

    if (options.stdinText !== undefined) {
      child.stdin.write(options.stdinText);
    }
    child.stdin.end();

    child.on("close", (code) => {
      finish(code);
    });
  });
}

interface ResolvedSpawnTarget {
  command: string;
  args: string[];
  windowsVerbatimArguments?: boolean;
}

function getWindowsExtensions(): string[] {
  const preferred = [".exe", ".com", ".cmd", ".bat"];
  const raw = (process.env.PATHEXT || ".COM;.EXE;.BAT;.CMD")
    .split(";")
    .map((ext) => ext.trim().toLowerCase())
    .filter(Boolean);
  const seen = new Set<string>(preferred);
  const ordered = [...preferred];
  for (const ext of raw) {
    if (!seen.has(ext) && ext !== ".ps1") {
      seen.add(ext);
      ordered.push(ext);
    }
  }
  return ordered;
}

function isRunnableFile(filePath: string): boolean {
  try {
    const stat = fs.statSync(filePath);
    if (!stat.isFile()) return false;
    if (process.platform !== "win32") {
      fs.accessSync(filePath, fs.constants.X_OK);
    }
    return true;
  } catch {
    return false;
  }
}

function quoteCmdArg(arg: string): string {
  if (!/[\s"&|<>^()%!]/.test(arg)) return arg;
  return `"${arg.replace(/"/g, '""')}"`;
}

function tryResolveNpmCmdShim(cmdPath: string): string | undefined {
  try {
    const content = fs.readFileSync(cmdPath, "utf8");
    const match =
      content.match(/"%(?:dp0|~dp0)%\\?([^"]+\.(?:[cm]?js))"\s+%\*/i) ??
      content.match(/%(?:dp0|~dp0)%\\?([^\s"]+\.(?:[cm]?js))\s+%\*/i);
    if (!match) return undefined;
    const relScript = match[1].replace(/^\\+/, "");
    const candidate = path.resolve(path.dirname(cmdPath), relScript);
    if (fs.existsSync(candidate) && fs.statSync(candidate).isFile()) {
      return candidate;
    }
  } catch {
    // ignore shim parse errors and fall back to cmd.exe
  }
  return undefined;
}

function resolveSpawnTarget(command: string, args: string[]): ResolvedSpawnTarget {
  const resolved = resolveExecutable(command) ?? command;
  if (process.platform === "win32" && /\.(?:cmd|bat)$/i.test(resolved)) {
    const jsEntry = tryResolveNpmCmdShim(resolved);
    if (jsEntry) {
      return {
        command: process.execPath,
        args: [jsEntry, ...args],
      };
    }
    const comspec = process.env.COMSPEC || "cmd.exe";
    const commandLine = [quoteCmdArg(resolved), ...args.map(quoteCmdArg)].join(" ");
    return {
      command: comspec,
      args: ["/d", "/s", "/c", `"${commandLine}"`],
      windowsVerbatimArguments: true,
    };
  }
  return { command: resolved, args };
}

export function resolveExecutable(command: string): string | undefined {
  const isWin = process.platform === "win32";
  const hasPathSep =
    command.includes(path.sep) || (isWin && command.includes("/")) || command.startsWith(".");
  const exts = isWin ? (path.extname(command) ? [""] : getWindowsExtensions()) : [""];

  if (hasPathSep) {
    const base = path.resolve(command);
    for (const ext of exts) {
      const candidate = ext ? `${base}${ext}` : base;
      if (isRunnableFile(candidate)) return candidate;
    }
    return undefined;
  }

  const pathEnv = process.env.PATH || "";
  const dirs = pathEnv.split(path.delimiter).filter(Boolean);
  for (const dir of dirs) {
    for (const ext of exts) {
      const candidate = path.join(dir, ext ? `${command}${ext}` : command);
      if (isRunnableFile(candidate)) return candidate;
    }
  }
  return undefined;
}

export async function checkAgentHealth(
  agent: string,
  providerConfig: AgentProviderConfig,
  config: BridgeConfig,
): Promise<AgentHealthStatus> {
  const adapter = providerConfig.adapter ?? "generic";
  const resolvedPath = resolveExecutable(providerConfig.command);
  if (!resolvedPath) {
    return {
      agent,
      adapter,
      command: providerConfig.command,
      available: false,
      error: `Command "${providerConfig.command}" not found on PATH`,
    };
  }

  const out = await spawnCli({
    command: resolvedPath,
    args: ["--version"],
    cwd: process.cwd(),
    env: providerConfig.env,
    timeoutSeconds: 8,
    maxRecursionDepth: config.maxRecursionDepth + 1,
    targetAgent: `${agent}:health`,
  });

  const versionLine = (out.stdout || out.stderr)
    .split(/\r?\n/)
    .map((l) => l.trim())
    .find(Boolean);

  return {
    agent,
    adapter,
    command: providerConfig.command,
    available: !out.spawnError,
    resolvedPath,
    version: versionLine || "unknown",
    error: out.spawnError,
  };
}

export function composePrompt(prompt: string, systemContext?: string): string {
  if (!systemContext || !systemContext.trim()) {
    return prompt;
  }
  return `${systemContext.trim()}\n\n---\n\n${prompt}`;
}

export function safeJsonParse(line: string): Record<string, unknown> | undefined {
  const trimmed = line.trim();
  if (!trimmed.startsWith("{") || !trimmed.endsWith("}")) {
    return undefined;
  }
  try {
    const parsed = JSON.parse(trimmed);
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
      return parsed as Record<string, unknown>;
    }
  } catch {
    // ignore non-JSON lines
  }
  return undefined;
}

export function extractTextContent(content: unknown): string {
  if (typeof content === "string") return content;
  if (Array.isArray(content)) {
    const parts: string[] = [];
    for (const block of content) {
      if (typeof block === "string") {
        parts.push(block);
      } else if (block && typeof block === "object") {
        const obj = block as Record<string, unknown>;
        if (typeof obj.text === "string") {
          parts.push(obj.text);
        } else if (typeof obj.content === "string") {
          parts.push(obj.content);
        }
      }
    }
    return parts.join("");
  }
  return "";
}
