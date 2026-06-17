import type { Plugin } from "@opencode-ai/plugin";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { homedir } from "node:os";

const CONFIG_PATH = join(homedir(), ".config", "opencode", "opencode-core-slim.json");

export default (async () => {
  return {
    config: async (cfg) => {
      if (!existsSync(CONFIG_PATH)) return;
      try {
        const userConfig = JSON.parse(readFileSync(CONFIG_PATH, "utf-8"));
        const agents = userConfig?.agents ?? {};
        if (!cfg.agent) cfg.agent = {};
        for (const [name, fields] of Object.entries(agents)) {
          if (!cfg.agent[name]) cfg.agent[name] = {};
          for (const k of ["model", "variant", "temperature", "top_p"] as const) {
            if (k in (fields as object)) {
              (cfg.agent[name] as Record<string, unknown>)[k] = (fields as Record<string, unknown>)[k];
            }
          }
        }
      } catch (e) {
        const msg = e instanceof Error ? e.message : String(e);
        console.error(`[config_loader] failed to parse ${CONFIG_PATH}: ${msg}`);
      }
    },
  };
}) satisfies Plugin;
