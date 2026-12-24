export { BridgeEngine } from "./bridge.js";
export type { CollaborateOptions, DelegateOptions, DelegateOutput } from "./bridge.js";
export { AGENT_ALIASES, getDefaultAgents, loadConfig, normalizeAgentName } from "./config.js";
export { createBridgeMcpServer, startMcpStdioServer } from "./mcp-server.js";
export { buildSetupGuides, writeJsonMcpConfig } from "./setup-guides.js";
export { BridgeStore } from "./store.js";
export { checkAllAgentsHealth, runAgent } from "./adapters/index.js";
export type * from "./types.js";
