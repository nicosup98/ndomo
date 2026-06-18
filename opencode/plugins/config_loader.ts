import type { Plugin } from "@opencode-ai/plugin";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { homedir } from "node:os";

const AGENT_KEYS = ["model", "variant", "temperature", "top_p"] as const;

const GLOBAL_CONFIG_PATH = join(
  homedir(), ".config", "opencode", "opencode-core-slim.json",
);

function readJson(path: string): Record<string, unknown> | null {
  try {
    return JSON.parse(readFileSync(path, "utf-8"));
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    console.error(`[config_loader] failed to parse ${path}: ${msg}`);
    return null;
  }
}

function applyAgents(
  cfg: Record<string, unknown>,
  agents: Record<string, Record<string, unknown>>,
): void {
  if (!cfg.agent) cfg.agent = {};
  const agentCfg = cfg.agent as Record<string, Record<string, unknown>>;
  for (const [name, fields] of Object.entries(agents)) {
    if (!agentCfg[name]) agentCfg[name] = {};
    for (const k of AGENT_KEYS) {
      if (k in fields) {
        agentCfg[name][k] = fields[k];
      }
    }
  }
}

export default (async () => {
  return {
    config: async (cfg) => {
      // 1. Local project config (<cwd>/opencode.jsonc) — field: "agent"
      const localPath = join(process.cwd(), "opencode.jsonc");
      if (existsSync(localPath)) {
        const local = readJson(localPath);
        const localAgents = local?.agent as Record<string, Record<string, unknown>> | undefined;
        if (localAgents && Object.keys(localAgents).length > 0) {
          applyAgents(cfg as Record<string, unknown>, localAgents);
          return;
        }
      }

      // 2. Global fallback (~/.config/opencode/opencode-core-slim.json) — field: "agents"
      if (!existsSync(GLOBAL_CONFIG_PATH)) return;
      const global = readJson(GLOBAL_CONFIG_PATH);
      const globalAgents = global?.agents as Record<string, Record<string, unknown>> | undefined;
      if (globalAgents) {
        applyAgents(cfg as Record<string, unknown>, globalAgents);
      }
    },
  };
}) satisfies Plugin;
