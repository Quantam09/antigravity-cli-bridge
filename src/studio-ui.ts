/**
 * Zero-dependency Parallel Peer Chat Studio UI (`agy-bridge studio`).
 *
 * Renders Antigravity, Kimi, and Codex side-by-side as equal first-class
 * parallel chat columns with live streaming tool calls, file reads, thinking
 * traces, markdown replies, peer cross-review, and a shared blackboard.
 */
export function renderStudioHtml(): string {
  return `<!DOCTYPE html>
<html lang="en" data-mode="operate" data-theme="light">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>Bridge Studio — Parallel Peer Chat (Antigravity | Kimi | Codex)</title>
  <style>
    :root {
      --bg-canvas: #f5f6f8;
      --bg-surface: #ffffff;
      --bg-subtle: #eef0f4;
      --bg-elevated: #f8f9fb;
      --ink-primary: #181a1f;
      --ink-secondary: #4c515c;
      --ink-muted: #6c727f;
      --border: rgba(24, 26, 31, 0.11);
      --border-strong: rgba(24, 26, 31, 0.22);
      --accent: #0b57d0;
      --accent-soft: rgba(11, 87, 208, 0.10);
      --agy-color: #0e7490;
      --agy-soft: rgba(14, 116, 144, 0.10);
      --kimi-color: #9a3412;
      --kimi-soft: rgba(154, 52, 18, 0.10);
      --codex-color: #166534;
      --codex-soft: rgba(22, 101, 52, 0.10);
      --claude-color: #6b21a8;
      --claude-soft: rgba(107, 33, 168, 0.10);
      --danger: #b91c1c;
      --ok: #15803d;
      --code-bg: #f1f3f7;
      --font-sans: "Inter", -apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC", "Microsoft YaHei", sans-serif;
      --font-mono: "JetBrains Mono", "Cascadia Code", Consolas, ui-monospace, monospace;
      --radius-sm: 6px;
      --radius-md: 10px;
      --radius-lg: 14px;
    }

    [data-theme="dark"] {
      --bg-canvas: #111317;
      --bg-surface: #181b21;
      --bg-subtle: #22262e;
      --bg-elevated: #1d2027;
      --ink-primary: #e8ebf0;
      --ink-secondary: #b4bcc9;
      --ink-muted: #848d9d;
      --border: rgba(232, 235, 240, 0.10);
      --border-strong: rgba(232, 235, 240, 0.22);
      --accent: #8ab4f8;
      --accent-soft: rgba(138, 180, 248, 0.14);
      --agy-color: #38bdf8;
      --agy-soft: rgba(56, 189, 248, 0.14);
      --kimi-color: #fb923c;
      --kimi-soft: rgba(251, 146, 60, 0.14);
      --codex-color: #4ade80;
      --codex-soft: rgba(74, 222, 128, 0.14);
      --claude-color: #c084fc;
      --claude-soft: rgba(192, 132, 252, 0.14);
      --danger: #f87171;
      --ok: #4ade80;
      --code-bg: #0e1014;
    }

    *, *::before, *::after { box-sizing: border-box; }
    html, body { height: 100%; margin: 0; overflow: hidden; }
    body {
      font-family: var(--font-sans);
      font-size: 14px;
      line-height: 1.5;
      color: var(--ink-primary);
      background: var(--bg-canvas);
      display: flex;
      flex-direction: column;
    }

    :focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; }
    .tabular { font-variant-numeric: tabular-nums lining-nums; }

    /* Top bar */
    .topbar {
      flex: 0 0 auto;
      min-height: 52px;
      padding: 8px 14px;
      background: var(--bg-surface);
      border-bottom: 1px solid var(--border);
      display: flex;
      align-items: center;
      gap: 10px;
      flex-wrap: wrap;
    }
    .brand {
      display: flex;
      align-items: center;
      gap: 8px;
      font-weight: 600;
      font-size: 14px;
      white-space: nowrap;
      margin-right: 4px;
    }
    .brand-dot {
      width: 9px;
      height: 9px;
      border-radius: 50%;
      background: var(--ok);
    }
    .brand-dot.offline { background: var(--danger); }

    .peer-toggles {
      display: flex;
      align-items: center;
      gap: 6px;
    }
    .pill-btn {
      height: 32px;
      padding: 0 11px;
      border-radius: 999px;
      border: 1px solid var(--border);
      background: transparent;
      color: var(--ink-secondary);
      font-family: inherit;
      font-size: 12.5px;
      font-weight: 500;
      cursor: pointer;
      display: inline-flex;
      align-items: center;
      gap: 6px;
      white-space: nowrap;
    }
    .pill-btn:hover { border-color: var(--border-strong); color: var(--ink-primary); }
    .pill-btn.active { border-color: transparent; font-weight: 600; }
    .pill-btn[data-agent="antigravity"].active { background: var(--agy-soft); color: var(--agy-color); border-color: var(--agy-color); }
    .pill-btn[data-agent="kimi"].active { background: var(--kimi-soft); color: var(--kimi-color); border-color: var(--kimi-color); }
    .pill-btn[data-agent="codex"].active { background: var(--codex-soft); color: var(--codex-color); border-color: var(--codex-color); }
    .pill-btn[data-agent="claude"].active { background: var(--claude-soft); color: var(--claude-color); border-color: var(--claude-color); }
    .pill-btn.missing { opacity: 0.45; }

    .cwd-wrap {
      flex: 1 1 200px;
      min-width: 160px;
      max-width: 420px;
      display: flex;
      align-items: center;
      gap: 6px;
      background: var(--bg-subtle);
      border: 1px solid var(--border);
      border-radius: var(--radius-sm);
      padding: 0 8px;
      height: 32px;
    }
    .cwd-wrap label { font-size: 11px; color: var(--ink-muted); font-family: var(--font-mono); }
    .cwd-input {
      flex: 1;
      min-width: 0;
      border: 0;
      background: transparent;
      color: var(--ink-primary);
      font-family: var(--font-mono);
      font-size: 12px;
      outline: none;
    }

    .topbar-right {
      margin-left: auto;
      display: flex;
      align-items: center;
      gap: 6px;
    }
    .tool-btn {
      height: 32px;
      padding: 0 10px;
      border-radius: var(--radius-sm);
      border: 1px solid var(--border);
      background: var(--bg-surface);
      color: var(--ink-primary);
      font-family: inherit;
      font-size: 12.5px;
      font-weight: 500;
      cursor: pointer;
      display: inline-flex;
      align-items: center;
      gap: 5px;
      white-space: nowrap;
    }
    .tool-btn:hover { background: var(--bg-subtle); border-color: var(--border-strong); }
    .tool-btn.active { background: var(--accent-soft); color: var(--accent); border-color: var(--accent); }

    /* Main workspace */
    .workspace {
      flex: 1 1 auto;
      min-height: 0;
      display: flex;
      overflow: hidden;
    }

    .columns {
      flex: 1 1 auto;
      min-width: 0;
      display: grid;
      grid-template-columns: repeat(var(--col-count, 2), minmax(0, 1fr));
      gap: 1px;
      background: var(--border);
      overflow: hidden;
    }

    .peer-col {
      display: flex;
      flex-direction: column;
      min-width: 0;
      min-height: 0;
      background: var(--bg-canvas);
    }

    .col-header {
      flex: 0 0 auto;
      padding: 8px 14px;
      background: var(--bg-surface);
      border-bottom: 1px solid var(--border);
      display: flex;
      align-items: center;
      gap: 8px;
      flex-wrap: wrap;
    }
    .agent-badge {
      font-size: 12px;
      font-weight: 600;
      padding: 2px 9px;
      border-radius: 999px;
      text-transform: capitalize;
    }
    .agent-badge.antigravity { background: var(--agy-soft); color: var(--agy-color); }
    .agent-badge.kimi { background: var(--kimi-soft); color: var(--kimi-color); }
    .agent-badge.codex { background: var(--codex-soft); color: var(--codex-color); }
    .agent-badge.claude { background: var(--claude-soft); color: var(--claude-color); }

    .status-text {
      font-size: 12px;
      color: var(--ink-muted);
      font-family: var(--font-mono);
    }
    .status-text.running { color: var(--accent); font-weight: 600; }
    .status-text.error { color: var(--danger); }

    .model-input {
      margin-left: auto;
      width: 170px;
      height: 26px;
      padding: 0 8px;
      border-radius: var(--radius-sm);
      border: 1px solid var(--border);
      background: var(--bg-elevated);
      color: var(--ink-secondary);
      font-family: var(--font-mono);
      font-size: 11.5px;
    }
    .col-clear {
      height: 26px;
      padding: 0 8px;
      border-radius: var(--radius-sm);
      border: 1px solid var(--border);
      background: transparent;
      color: var(--ink-muted);
      font-size: 11.5px;
      cursor: pointer;
    }
    .col-clear:hover { color: var(--ink-primary); background: var(--bg-subtle); }

    .chat-feed {
      flex: 1 1 auto;
      min-height: 0;
      overflow-y: auto;
      scrollbar-width: thin;
      scrollbar-color: var(--border-strong) transparent;
      padding: 14px;
      display: flex;
      flex-direction: column;
      gap: 14px;
    }

    .empty-col {
      margin: auto;
      max-width: 320px;
      text-align: center;
      color: var(--ink-muted);
      padding: 24px 12px;
    }
    .empty-col strong { display: block; color: var(--ink-secondary); margin-bottom: 6px; font-weight: 600; }

    .turn-block {
      display: flex;
      flex-direction: column;
      gap: 8px;
    }

    .user-msg {
      align-self: flex-end;
      max-width: 90%;
      background: var(--bg-surface);
      border: 1px solid var(--border);
      border-radius: var(--radius-md);
      padding: 8px 12px;
      white-space: pre-wrap;
      word-break: break-word;
      font-size: 13.5px;
    }
    .user-msg-tag {
      display: inline-block;
      font-size: 11px;
      font-family: var(--font-mono);
      color: var(--accent);
      margin-bottom: 4px;
      font-weight: 600;
    }

    .agent-card {
      background: var(--bg-surface);
      border: 1px solid var(--border);
      border-radius: var(--radius-md);
      overflow: hidden;
    }

    /* Live behind-the-scenes work rail */
    .work-rail {
      border-bottom: 1px solid var(--border);
      background: var(--bg-elevated);
    }
    .work-rail summary {
      list-style: none;
      cursor: pointer;
      padding: 7px 12px;
      font-size: 12px;
      font-family: var(--font-mono);
      color: var(--ink-secondary);
      display: flex;
      align-items: center;
      gap: 8px;
      user-select: none;
    }
    .work-rail summary::-webkit-details-marker { display: none; }
    .work-rail summary:hover { background: var(--bg-subtle); }
    .work-spinner {
      width: 8px;
      height: 8px;
      border-radius: 50%;
      background: var(--accent);
      display: inline-block;
    }
    .work-list {
      padding: 6px 12px 10px;
      display: flex;
      flex-direction: column;
      gap: 5px;
      max-height: 240px;
      overflow-y: auto;
      scrollbar-width: thin;
      border-top: 1px solid var(--border);
    }
    .ev-row {
      display: flex;
      align-items: baseline;
      gap: 8px;
      font-family: var(--font-mono);
      font-size: 11.5px;
      line-height: 1.45;
      color: var(--ink-secondary);
      word-break: break-word;
    }
    .ev-kind {
      flex: 0 0 auto;
      font-size: 10.5px;
      font-weight: 600;
      padding: 1px 5px;
      border-radius: 4px;
      text-transform: uppercase;
    }
    .ev-kind.tool_call { background: rgba(217, 119, 6, 0.14); color: #b45309; }
    [data-theme="dark"] .ev-kind.tool_call { color: #fbbf24; }
    .ev-kind.tool_result { background: var(--bg-subtle); color: var(--ink-muted); }
    .ev-kind.thinking { background: rgba(124, 58, 237, 0.13); color: #6d28d9; }
    [data-theme="dark"] .ev-kind.thinking { color: #c4b5fd; }
    .ev-kind.error { background: rgba(185, 28, 28, 0.14); color: var(--danger); }
    .ev-kind.meta, .ev-kind.start, .ev-kind.done { background: var(--bg-subtle); color: var(--ink-muted); }

    .agent-body {
      padding: 12px 14px;
      font-size: 14px;
      line-height: 1.62;
      word-break: break-word;
    }
    .agent-body p { margin: 0 0 10px; }
    .agent-body p:last-child { margin-bottom: 0; }
    .agent-body h1, .agent-body h2, .agent-body h3 { margin: 12px 0 6px; line-height: 1.3; font-weight: 600; }
    .agent-body h1 { font-size: 17px; }
    .agent-body h2 { font-size: 15.5px; }
    .agent-body h3 { font-size: 14.5px; }
    .agent-body ul, .agent-body ol { margin: 6px 0 10px; padding-left: 20px; }
    .agent-body li { margin-bottom: 4px; }
    .agent-body blockquote {
      margin: 8px 0;
      padding: 4px 12px;
      border-left: 2px solid var(--border-strong);
      color: var(--ink-secondary);
    }
    .agent-body code {
      font-family: var(--font-mono);
      font-size: 12.5px;
      background: var(--code-bg);
      padding: 1px 5px;
      border-radius: 4px;
    }
    .agent-body pre {
      margin: 8px 0;
      padding: 10px 12px;
      background: var(--code-bg);
      border: 1px solid var(--border);
      border-radius: var(--radius-sm);
      overflow-x: auto;
      scrollbar-width: thin;
      font-family: var(--font-mono);
      font-size: 12px;
      line-height: 1.5;
    }
    .agent-body pre code { background: none; padding: 0; }

    .agent-error {
      padding: 10px 14px;
      color: var(--danger);
      font-family: var(--font-mono);
      font-size: 12.5px;
      background: rgba(185, 28, 28, 0.06);
      border-top: 1px solid var(--border);
    }

    .turn-footer {
      padding: 6px 12px;
      border-top: 1px solid var(--border);
      background: var(--bg-elevated);
      display: flex;
      align-items: center;
      gap: 10px;
      font-size: 11.5px;
      color: var(--ink-muted);
      font-family: var(--font-mono);
    }
    .handoff-btn {
      margin-left: auto;
      border: 1px solid var(--border);
      background: var(--bg-surface);
      color: var(--ink-secondary);
      border-radius: var(--radius-sm);
      padding: 2px 8px;
      font-size: 11.5px;
      font-family: var(--font-sans);
      cursor: pointer;
    }
    .handoff-btn:hover { color: var(--ink-primary); border-color: var(--border-strong); }

    /* Shared Blackboard Drawer */
    .drawer {
      width: 300px;
      flex: 0 0 300px;
      border-left: 1px solid var(--border);
      background: var(--bg-surface);
      display: none;
      flex-direction: column;
      min-height: 0;
    }
    .drawer.open { display: flex; }
    .drawer-head {
      padding: 10px 14px;
      border-bottom: 1px solid var(--border);
      display: flex;
      align-items: center;
      justify-content: space-between;
      font-weight: 600;
      font-size: 13px;
    }
    .drawer-body {
      flex: 1 1 auto;
      overflow-y: auto;
      padding: 12px;
      display: flex;
      flex-direction: column;
      gap: 10px;
      scrollbar-width: thin;
    }
    .bb-note {
      border: 1px solid var(--border);
      border-radius: var(--radius-sm);
      padding: 8px 10px;
      background: var(--bg-elevated);
    }
    .bb-note-head {
      display: flex;
      justify-content: space-between;
      align-items: center;
      font-family: var(--font-mono);
      font-size: 12px;
      font-weight: 600;
      margin-bottom: 4px;
    }
    .bb-note-val { font-size: 12.5px; color: var(--ink-secondary); white-space: pre-wrap; }
    .bb-form {
      padding: 10px 12px;
      border-top: 1px solid var(--border);
      display: flex;
      flex-direction: column;
      gap: 6px;
    }
    .bb-form input, .bb-form textarea {
      width: 100%;
      border: 1px solid var(--border);
      border-radius: var(--radius-sm);
      background: var(--bg-elevated);
      color: var(--ink-primary);
      padding: 6px 8px;
      font-family: inherit;
      font-size: 12.5px;
    }

    /* Bottom unified parallel composer */
    .composer-bar {
      flex: 0 0 auto;
      background: var(--bg-surface);
      border-top: 1px solid var(--border);
      padding: 10px 14px 12px;
    }
    .composer-inner {
      max-width: 1120px;
      margin: 0 auto;
      display: flex;
      flex-direction: column;
      gap: 8px;
    }
    .composer-controls {
      display: flex;
      align-items: center;
      gap: 6px;
      flex-wrap: wrap;
    }
    .target-label { font-size: 12px; color: var(--ink-muted); margin-right: 2px; }
    .composer-row {
      display: flex;
      align-items: flex-end;
      gap: 8px;
    }
    .composer-input {
      flex: 1;
      min-height: 44px;
      max-height: 160px;
      resize: vertical;
      border: 1px solid var(--border-strong);
      border-radius: var(--radius-md);
      background: var(--bg-elevated);
      color: var(--ink-primary);
      padding: 10px 12px;
      font-family: inherit;
      font-size: 14px;
      line-height: 1.45;
    }
    .send-btn {
      height: 44px;
      padding: 0 18px;
      border-radius: var(--radius-md);
      border: 0;
      background: var(--accent);
      color: #ffffff;
      font-family: inherit;
      font-size: 13.5px;
      font-weight: 600;
      cursor: pointer;
      white-space: nowrap;
    }
    [data-theme="dark"] .send-btn { color: #0e1014; }
    .send-btn:disabled { opacity: 0.5; cursor: not-allowed; }
    .cross-btn {
      height: 44px;
      padding: 0 13px;
      border-radius: var(--radius-md);
      border: 1px solid var(--border-strong);
      background: var(--bg-surface);
      color: var(--ink-primary);
      font-family: inherit;
      font-size: 13px;
      font-weight: 500;
      cursor: pointer;
      white-space: nowrap;
    }
    .cross-btn:hover { background: var(--bg-subtle); }

    @media (max-width: 860px) {
      .columns { grid-template-columns: 1fr; overflow-y: auto; }
      .peer-col { min-height: 360px; }
      .drawer { position: fixed; right: 0; top: 52px; bottom: 0; z-index: 30; }
    }
  </style>
</head>
<body>
  <header class="topbar">
    <div class="brand">
      <span id="connDot" class="brand-dot" title="Live SSE connected"></span>
      <span>Bridge Studio</span>
    </div>

    <div class="peer-toggles" id="peerToggles" aria-label="Visible peer columns"></div>

    <div class="cwd-wrap">
      <label for="cwdInput">cwd</label>
      <input id="cwdInput" class="cwd-input" type="text" spellcheck="false" />
    </div>

    <div class="topbar-right">
      <button id="permBtn" class="tool-btn" type="button" title="Toggle workspace write vs read-only">write</button>
      <button id="bbBtn" class="tool-btn" type="button">Blackboard <span id="bbCount" class="tabular">0</span></button>
      <button id="themeBtn" class="tool-btn" type="button">Dark</button>
      <button id="resetBtn" class="tool-btn" type="button">New Chat</button>
    </div>
  </header>

  <main class="workspace">
    <section class="columns" id="columns" aria-label="Parallel peer chat columns"></section>

    <aside class="drawer" id="bbDrawer" aria-label="Shared Blackboard">
      <div class="drawer-head">
        <span>Shared Blackboard</span>
        <button id="bbClose" class="col-clear" type="button">Close</button>
      </div>
      <div class="drawer-body" id="bbList"></div>
      <form class="bb-form" id="bbForm">
        <input id="bbKey" type="text" placeholder="Note key (e.g. design_goal)" required />
        <textarea id="bbVal" rows="3" placeholder="Shared constraint or decision visible to all peers..."></textarea>
        <button class="tool-btn active" type="submit">Save Shared Note</button>
      </form>
    </aside>
  </main>

  <footer class="composer-bar">
    <div class="composer-inner">
      <div class="composer-controls" id="sendTargetBar">
        <span class="target-label">Send to:</span>
      </div>
      <div class="composer-row">
        <textarea
          id="promptInput"
          class="composer-input"
          rows="1"
          placeholder="Message both Antigravity and Kimi in parallel... (Enter to send, Shift+Enter for newline)"
        ></textarea>
        <button id="crossBtn" class="cross-btn" type="button" title="Send each peer's latest reply to the other in parallel">Cross-Review</button>
        <button id="sendBtn" class="send-btn" type="button">Send Parallel</button>
      </div>
    </div>
  </footer>

  <script>
    const PEER_ORDER = ["antigravity", "kimi", "codex", "claude"];
    const PEER_LABELS = { antigravity: "Antigravity", kimi: "Kimi Code", codex: "Codex", claude: "Claude" };

    let state = {
      cwd: "",
      permissionMode: "write",
      activeAgents: ["antigravity", "kimi"],
      health: [],
      peers: {},
      blackboard: {},
    };
    let sendTargets = new Set(["antigravity", "kimi"]);
    let customTargets = false;

    const $ = (id) => document.getElementById(id);

    function esc(str) {
      return String(str ?? "")
        .replace(/&/g, "&amp;")
        .replace(/</g, "&lt;")
        .replace(/>/g, "&gt;")
        .replace(/"/g, "&quot;");
    }

    function renderMarkdown(md) {
      if (!md) return "";
      const codeBlocks = [];
      let text = String(md).replace(/\\x60\\x60\\x60([a-zA-Z0-9_-]*)\\n([\\s\\S]*?)\\x60\\x60\\x60/g, (_, lang, code) => {
        const idx = codeBlocks.length;
        codeBlocks.push('<pre><code>' + esc(code.replace(/\\n$/, "")) + '</code></pre>');
        return "%%CODEBLOCK_" + idx + "%%";
      });

      const lines = text.split(/\\r?\\n/);
      const out = [];
      let inUl = false;
      let inOl = false;

      const inlineFmt = (s) =>
        esc(s)
          .replace(/\\x60([^\\x60]+)\\x60/g, "<code>$1</code>")
          .replace(/\\*\\*([^*]+)\\*\\*/g, "<strong>$1</strong>")
          .replace(/\\*([^*]+)\\*/g, "<em>$1</em>");

      const closeLists = () => {
        if (inUl) { out.push("</ul>"); inUl = false; }
        if (inOl) { out.push("</ol>"); inOl = false; }
      };

      for (const line of lines) {
        const cb = /^%%CODEBLOCK_(\\d+)%%$/.exec(line.trim());
        if (cb) { closeLists(); out.push(codeBlocks[Number(cb[1])]); continue; }
        if (/^###\\s+/.test(line)) { closeLists(); out.push("<h3>" + inlineFmt(line.slice(4)) + "</h3>"); continue; }
        if (/^##\\s+/.test(line)) { closeLists(); out.push("<h2>" + inlineFmt(line.slice(3)) + "</h2>"); continue; }
        if (/^#\\s+/.test(line)) { closeLists(); out.push("<h1>" + inlineFmt(line.slice(2)) + "</h1>"); continue; }
        if (/^>\\s?/.test(line)) { closeLists(); out.push("<blockquote>" + inlineFmt(line.replace(/^>\\s?/, "")) + "</blockquote>"); continue; }
        if (/^[-*]\\s+/.test(line)) {
          if (inOl) { out.push("</ol>"); inOl = false; }
          if (!inUl) { out.push("<ul>"); inUl = true; }
          out.push("<li>" + inlineFmt(line.replace(/^[-*]\\s+/, "")) + "</li>");
          continue;
        }
        if (/^\\d+\\.\\s+/.test(line)) {
          if (inUl) { out.push("</ul>"); inUl = false; }
          if (!inOl) { out.push("<ol>"); inOl = true; }
          out.push("<li>" + inlineFmt(line.replace(/^\\d+\\.\\s+/, "")) + "</li>");
          continue;
        }
        closeLists();
        if (line.trim()) out.push("<p>" + inlineFmt(line) + "</p>");
      }
      closeLists();
      return out.join("");
    }

    function renderTopControls() {
      const availMap = Object.fromEntries((state.health || []).map((h) => [h.agent, h]));
      const toggles = $("peerToggles");
      toggles.innerHTML = "";
      for (const agent of PEER_ORDER) {
        if (!state.peers[agent]) continue;
        const info = availMap[agent];
        const isActive = state.activeAgents.includes(agent);
        const btn = document.createElement("button");
        btn.type = "button";
        btn.className = "pill-btn" + (isActive ? " active" : "") + (info && !info.available ? " missing" : "");
        btn.dataset.agent = agent;
        btn.title = info ? (info.available ? info.version : info.error) : agent;
        btn.textContent = (isActive ? "● " : "○ ") + (PEER_LABELS[agent] || agent);
        btn.onclick = async () => {
          const next = isActive
            ? state.activeAgents.filter((a) => a !== agent)
            : [...state.activeAgents, agent];
          if (next.length === 0) return;
          if (!customTargets) sendTargets = new Set(next);
          await fetch("/api/config", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ activeAgents: next }),
          });
        };
        toggles.appendChild(btn);
      }

      $("cwdInput").value = state.cwd || "";
      $("permBtn").textContent = state.permissionMode;
      $("permBtn").classList.toggle("active", state.permissionMode === "read-only");
      $("bbCount").textContent = String(Object.keys(state.blackboard || {}).length);

      renderTargetBar();
    }

    function renderTargetBar() {
      const bar = $("sendTargetBar");
      bar.innerHTML = '<span class="target-label">Send to:</span>';

      const allBtn = document.createElement("button");
      allBtn.type = "button";
      const isAll = state.activeAgents.every((a) => sendTargets.has(a)) && sendTargets.size === state.activeAgents.length;
      allBtn.className = "pill-btn" + (isAll ? " active" : "");
      if (isAll) { allBtn.style.background = "var(--accent-soft)"; allBtn.style.color = "var(--accent)"; allBtn.style.borderColor = "var(--accent)"; }
      allBtn.textContent = "All Parallel (" + state.activeAgents.length + ")";
      allBtn.onclick = () => {
        customTargets = false;
        sendTargets = new Set(state.activeAgents);
        renderTargetBar();
      };
      bar.appendChild(allBtn);

      for (const agent of state.activeAgents) {
        const btn = document.createElement("button");
        btn.type = "button";
        btn.className = "pill-btn" + (sendTargets.has(agent) ? " active" : "");
        btn.dataset.agent = agent;
        btn.textContent = PEER_LABELS[agent] || agent;
        btn.onclick = () => {
          customTargets = true;
          if (sendTargets.has(agent) && sendTargets.size > 1) sendTargets.delete(agent);
          else sendTargets.add(agent);
          renderTargetBar();
        };
        bar.appendChild(btn);
      }

      const targets = [...sendTargets].filter((a) => state.activeAgents.includes(a));
      $("sendBtn").textContent = targets.length > 1 ? "Send Parallel (" + targets.length + ")" : "Send to " + (PEER_LABELS[targets[0]] || targets[0]);
    }

    function renderWorkEventsHtml(turn) {
      const visible = (turn.events || []).filter((e) => e.kind !== "message" && e.kind !== "start" && e.kind !== "done");
      if (visible.length === 0 && turn.status !== "running") return "";
      const toolCount = visible.filter((e) => e.kind === "tool_call").length;
      const latest = visible[visible.length - 1];
      const summaryText =
        turn.status === "running"
          ? (latest ? latest.summary : "Working...")
          : toolCount > 0
            ? toolCount + " tool call(s) · " + visible.length + " behind-the-scenes steps"
            : visible.length + " trace step(s)";
      const rows = visible
        .map(
          (e) =>
            '<div class="ev-row"><span class="ev-kind ' +
            esc(e.kind) +
            '">' +
            esc(e.kind.replace("_", " ")) +
            '</span><span>' +
            esc(e.summary) +
            "</span></div>",
        )
        .join("");

      return (
        '<details class="work-rail"' +
        (turn.status === "running" ? " open" : "") +
        '><summary>' +
        (turn.status === "running" ? '<span class="work-spinner"></span>' : "▸") +
        "<span>" +
        esc(summaryText) +
        "</span></summary>" +
        (rows ? '<div class="work-list">' + rows + "</div>" : "") +
        "</details>"
      );
    }

    function renderTurnHtml(agent, turn) {
      const otherPeers = state.activeAgents.filter((a) => a !== agent);
      const handoffButtons =
        turn.status === "done" && turn.response && otherPeers.length > 0
          ? otherPeers
              .map(
                (other) =>
                  '<button class="handoff-btn" type="button" data-from="' +
                  esc(agent) +
                  '" data-to="' +
                  esc(other) +
                  '" data-turn="' +
                  esc(turn.turnId) +
                  '">Send to ' +
                  esc(PEER_LABELS[other] || other) +
                  "</button>",
              )
              .join("")
          : "";

      const footerMeta =
        turn.status === "running"
          ? '<span class="tabular" data-live-timer="' + esc(turn.startedAt) + '">running...</span>'
          : '<span class="tabular">' +
            ((turn.durationMs || 0) / 1000).toFixed(1) +
            "s</span>" +
            (turn.sessionId ? "<span>" + esc(turn.sessionId) + "</span>" : "");

      return (
        '<div class="turn-block" data-turn-id="' +
        esc(turn.turnId) +
        '">' +
        '<div class="user-msg">' +
        (turn.label ? '<div class="user-msg-tag">' + esc(turn.label) + "</div>" : "") +
        esc(turn.prompt) +
        "</div>" +
        '<div class="agent-card">' +
        renderWorkEventsHtml(turn) +
        '<div class="agent-body">' +
        (turn.response
          ? renderMarkdown(turn.response)
          : turn.status === "running"
            ? '<span style="color:var(--ink-muted)">Streaming live...</span>'
            : "") +
        "</div>" +
        (turn.error ? '<div class="agent-error">' + esc(turn.error) + "</div>" : "") +
        '<div class="turn-footer">' +
        footerMeta +
        handoffButtons +
        "</div></div></div>"
      );
    }

    function renderColumns() {
      const container = $("columns");
      container.style.setProperty("--col-count", String(Math.max(1, state.activeAgents.length)));
      container.innerHTML = "";

      for (const agent of state.activeAgents) {
        const peer = state.peers[agent] || { agent, turns: [], running: false };
        const col = document.createElement("div");
        col.className = "peer-col";
        col.dataset.colAgent = agent;

        const statusClass = peer.running ? "status-text running tabular" : "status-text tabular";
        const statusLabel = peer.running ? "working..." : peer.sessionId ? peer.sessionId : "ready";

        col.innerHTML =
          '<div class="col-header">' +
          '<span class="agent-badge ' +
          esc(agent) +
          '">' +
          esc(PEER_LABELS[agent] || agent) +
          "</span>" +
          '<span class="' +
          statusClass +
          '" id="status-' +
          esc(agent) +
          '">' +
          esc(statusLabel) +
          "</span>" +
          '<input class="model-input" type="text" placeholder="default model" value="' +
          esc(peer.model || "") +
          '" data-model-agent="' +
          esc(agent) +
          '" />' +
          '<button class="col-clear" type="button" data-clear-agent="' +
          esc(agent) +
          '">Reset</button>' +
          "</div>" +
          '<div class="chat-feed" id="feed-' +
          esc(agent) +
          '">' +
          (peer.turns.length === 0
            ? '<div class="empty-col"><strong>' +
              esc(PEER_LABELS[agent] || agent) +
              " is ready in parallel</strong>Type below to work with both peers side-by-side and watch live tool calls, reads, and replies stream here.</div>"
            : peer.turns.map((t) => renderTurnHtml(agent, t)).join("")) +
          "</div>";

        container.appendChild(col);
        const feed = col.querySelector(".chat-feed");
        if (feed) feed.scrollTop = feed.scrollHeight;
      }

      bindColumnEvents();
    }

    function updateSingleColumn(agent) {
      const peer = state.peers[agent];
      const feed = $("feed-" + agent);
      const status = $("status-" + agent);
      if (!peer || !feed) {
        renderColumns();
        return;
      }
      if (status) {
        status.className = peer.running ? "status-text running tabular" : "status-text tabular";
        status.textContent = peer.running ? "working..." : peer.sessionId ? peer.sessionId : "ready";
      }
      const wasNearBottom = feed.scrollHeight - feed.scrollTop - feed.clientHeight < 90;
      feed.innerHTML =
        peer.turns.length === 0
          ? '<div class="empty-col"><strong>' + esc(PEER_LABELS[agent] || agent) + " is ready in parallel</strong></div>"
          : peer.turns.map((t) => renderTurnHtml(agent, t)).join("");
      if (wasNearBottom) feed.scrollTop = feed.scrollHeight;
      bindHandoffButtons(feed);
    }

    function bindHandoffButtons(scope) {
      scope.querySelectorAll(".handoff-btn").forEach((btn) => {
        btn.onclick = async () => {
          const fromAgent = btn.dataset.from;
          const toAgent = btn.dataset.to;
          const turnId = btn.dataset.turn;
          const turn = (state.peers[fromAgent]?.turns || []).find((t) => t.turnId === turnId);
          if (!turn) return;
          await fetch("/api/crosstalk", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ fromAgent, toAgent, content: turn.response }),
          });
        };
      });
    }

    function bindColumnEvents() {
      document.querySelectorAll(".model-input").forEach((inp) => {
        inp.onchange = async () => {
          const agent = inp.dataset.modelAgent;
          await fetch("/api/config", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ models: { [agent]: inp.value } }),
          });
        };
      });
      document.querySelectorAll(".col-clear").forEach((btn) => {
        const agent = btn.dataset.clearAgent;
        if (!agent) return;
        btn.onclick = async () => {
          await fetch("/api/reset", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ agent }),
          });
        };
      });
      bindHandoffButtons(document);
    }

    function renderBlackboard() {
      const list = $("bbList");
      const entries = Object.values(state.blackboard || {});
      $("bbCount").textContent = String(entries.length);
      if (entries.length === 0) {
        list.innerHTML = '<div style="color:var(--ink-muted);font-size:12.5px">No shared notes yet. Notes saved here are shared with every parallel peer on the next turn.</div>';
        return;
      }
      list.innerHTML = entries
        .map(
          (e) =>
            '<div class="bb-note"><div class="bb-note-head"><span>' +
            esc(e.key) +
            '</span><button class="col-clear" data-del-bb="' +
            esc(e.key) +
            '">×</button></div><div class="bb-note-val">' +
            esc(e.value) +
            "</div></div>",
        )
        .join("");
      list.querySelectorAll("[data-del-bb]").forEach((btn) => {
        btn.onclick = async () => {
          await fetch("/api/blackboard", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ action: "delete", key: btn.dataset.delBb }),
          });
        };
      });
    }

    async function sendPrompt() {
      const input = $("promptInput");
      const prompt = input.value.trim();
      if (!prompt) return;
      const targets = [...sendTargets].filter((a) => state.activeAgents.includes(a));
      if (targets.length === 0) return;
      input.value = "";
      input.style.height = "44px";
      const res = await fetch("/api/send", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ prompt, agents: targets }),
      });
      if (!res.ok) {
        const err = await res.json().catch(() => ({}));
        alert(err.error || "Failed to send prompt");
      }
    }

    $("sendBtn").onclick = sendPrompt;
    $("promptInput").addEventListener("keydown", (e) => {
      if (e.key === "Enter" && !e.shiftKey) {
        e.preventDefault();
        sendPrompt();
      }
    });
    $("crossBtn").onclick = async () => {
      const guidance = $("promptInput").value.trim();
      if (guidance) $("promptInput").value = "";
      const res = await fetch("/api/crosstalk", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ agents: state.activeAgents, guidance: guidance || undefined }),
      });
      if (!res.ok) {
        const err = await res.json().catch(() => ({}));
        alert(err.error || "Cannot start cross-review yet");
      }
    };

    $("cwdInput").onchange = async () => {
      await fetch("/api/config", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ cwd: $("cwdInput").value }),
      });
    };
    $("permBtn").onclick = async () => {
      const next = state.permissionMode === "write" ? "read-only" : "write";
      await fetch("/api/config", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ permissionMode: next }),
      });
    };
    $("bbBtn").onclick = () => $("bbDrawer").classList.toggle("open");
    $("bbClose").onclick = () => $("bbDrawer").classList.remove("open");
    $("themeBtn").onclick = () => {
      const root = document.documentElement;
      const next = root.getAttribute("data-theme") === "dark" ? "light" : "dark";
      root.setAttribute("data-theme", next);
      $("themeBtn").textContent = next === "dark" ? "Light" : "Dark";
    };
    $("resetBtn").onclick = async () => {
      await fetch("/api/reset", { method: "POST", headers: { "Content-Type": "application/json" }, body: "{}" });
    };
    $("bbForm").onsubmit = async (e) => {
      e.preventDefault();
      const key = $("bbKey").value.trim();
      const value = $("bbVal").value.trim();
      if (!key) return;
      await fetch("/api/blackboard", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "set", key, value }),
      });
      $("bbKey").value = "";
      $("bbVal").value = "";
    };

    // Live elapsed timer tick
    setInterval(() => {
      document.querySelectorAll("[data-live-timer]").forEach((el) => {
        const started = Date.parse(el.getAttribute("data-live-timer") || "");
        if (!Number.isNaN(started)) {
          el.textContent = "working " + ((Date.now() - started) / 1000).toFixed(1) + "s";
        }
      });
    }, 200);

    // Connect live SSE stream
    const es = new EventSource("/api/stream");
    es.onopen = () => $("connDot").classList.remove("offline");
    es.onerror = () => $("connDot").classList.add("offline");

    es.addEventListener("snapshot", (e) => {
      state = JSON.parse(e.data);
      if (!customTargets) sendTargets = new Set(state.activeAgents);
      renderTopControls();
      renderColumns();
      renderBlackboard();
    });

    es.addEventListener("settings", (e) => {
      const s = JSON.parse(e.data);
      state.cwd = s.cwd;
      state.permissionMode = s.permissionMode;
      state.activeAgents = s.activeAgents;
      if (!customTargets) sendTargets = new Set(state.activeAgents);
      if (s.models) {
        for (const [k, v] of Object.entries(s.models)) {
          if (state.peers[k]) state.peers[k].model = v || undefined;
        }
      }
      renderTopControls();
      renderColumns();
    });

    es.addEventListener("blackboard", (e) => {
      state.blackboard = JSON.parse(e.data).blackboard || {};
      renderBlackboard();
    });

    es.addEventListener("turn_start", (e) => {
      const { agent, turn } = JSON.parse(e.data);
      if (!state.peers[agent]) state.peers[agent] = { agent, turns: [], running: true };
      state.peers[agent].running = true;
      state.peers[agent].activeTurnId = turn.turnId;
      state.peers[agent].turns.push(turn);
      updateSingleColumn(agent);
    });

    es.addEventListener("delta", (e) => {
      const { agent, turnId, chunk } = JSON.parse(e.data);
      const turn = (state.peers[agent]?.turns || []).find((t) => t.turnId === turnId);
      if (turn) {
        turn.response += chunk;
        updateSingleColumn(agent);
      }
    });

    es.addEventListener("activity", (e) => {
      const { agent, turnId, event } = JSON.parse(e.data);
      const turn = (state.peers[agent]?.turns || []).find((t) => t.turnId === turnId);
      if (turn) {
        turn.events.push(event);
        updateSingleColumn(agent);
      }
    });

    es.addEventListener("turn_done", (e) => {
      const d = JSON.parse(e.data);
      const peer = state.peers[d.agent];
      if (!peer) return;
      peer.running = false;
      peer.activeTurnId = undefined;
      if (d.sessionId) peer.sessionId = d.sessionId;
      if (d.providerSessionId) peer.providerSessionId = d.providerSessionId;
      const turn = peer.turns.find((t) => t.turnId === d.turnId);
      if (turn) {
        turn.status = d.ok ? "done" : "error";
        turn.durationMs = d.durationMs;
        turn.response = d.response ?? turn.response;
        turn.error = d.error;
        turn.sessionId = d.sessionId ?? turn.sessionId;
      }
      updateSingleColumn(d.agent);
    });
  </script>
</body>
</html>`;
}
