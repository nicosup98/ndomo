import { describe, test, expect, beforeEach } from "bun:test";
import { existsSync, readFileSync, mkdirSync, writeFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { homedir } from "node:os";

const TMP = join(import.meta.dir, ".tmp-config-loader-test");
const GLOBAL_PATH = join(homedir(), ".config", "opencode", "opencode-core-slim.json");

function tmpDir(name: string): string {
  const dir = join(TMP, name);
  mkdirSync(dir, { recursive: true });
  return dir;
}

function writeJson(path: string, data: unknown): void {
  writeFileSync(path, JSON.stringify(data, null, 2));
}

/**
 * Test strategy: create real files in temp dirs, write a REAL global config
 * file (backup existing first), run plugin with process.cwd() mocked,
 * then restore.
 */
async function runPluginWith(
  localDir: string | null,
  globalData: Record<string, unknown> | null,
): Promise<Record<string, unknown>> {
  // Backup existing global config if present
  let globalBackup: string | null = null;
  if (existsSync(GLOBAL_PATH)) {
    globalBackup = readFileSync(GLOBAL_PATH, "utf-8");
  }

  // Write or remove global config for this test
  if (globalData) {
    mkdirSync(join(homedir(), ".config", "opencode"), { recursive: true });
    writeJson(GLOBAL_PATH, globalData);
  } else {
    rmSync(GLOBAL_PATH, { force: true });
  }

  // Mock process.cwd
  const originalCwd = process.cwd;
  process.cwd = () => localDir ?? "/nonexistent-dir-12345";

  try {
    // Fresh import each time (bun caches, but plugin reads from fs each call)
    // We need to bust the module cache. Bun doesn't have a built-in for this,
    // so we rely on the plugin being pure (reads fs each time, no caching).
    // The module IS cached, but the config hook reads from disk each invocation.
    const mod = await import("../opencode/plugins/config_loader.ts");
    const pluginFactory = mod.default as () => Promise<{
      config: (cfg: Record<string, unknown>) => Promise<void>;
    }>;
    const plugin = await pluginFactory();
    const cfg: Record<string, unknown> = {};
    await plugin.config(cfg);
    return cfg;
  } finally {
    process.cwd = originalCwd;
    // Restore global config
    if (globalBackup !== null) {
      writeFileSync(GLOBAL_PATH, globalBackup);
    } else {
      rmSync(GLOBAL_PATH, { force: true });
    }
  }
}

beforeEach(() => {
  rmSync(TMP, { recursive: true, force: true });
  mkdirSync(TMP, { recursive: true });
});

describe("config_loader plugin", () => {
  test("local opencode.jsonc with agent.qagent applies kimi and skips global", async () => {
    const localDir = tmpDir("case1-local-with-qagent");
    writeJson(join(localDir, "opencode.jsonc"), {
      agent: {
        qagent: { model: "opencode-go/kimi-k2.7-code", variant: "high", temperature: 0.1 },
        architect: { model: "minimax/MiniMax-M3", variant: "high", temperature: 0.2 },
      },
    });

    const cfg = await runPluginWith(localDir, {
      agent: { qagent: { model: "WRONG-MODEL-SHOULD-NOT-APPLY" } },
    });

    expect(cfg.agent).toBeDefined();
    const agent = cfg.agent as Record<string, Record<string, unknown>>;
    expect(agent.qagent.model).toBe("opencode-go/kimi-k2.7-code");
    expect(agent.qagent.variant).toBe("high");
    expect(agent.architect.model).toBe("minimax/MiniMax-M3");
    expect(agent.qagent.model).not.toBe("WRONG-MODEL-SHOULD-NOT-APPLY");
  });

  test("local opencode.jsonc with empty agent {} falls back to global", async () => {
    const localDir = tmpDir("case2-local-empty-fallback-global");
    writeJson(join(localDir, "opencode.jsonc"), { agent: {} });

    const cfg = await runPluginWith(localDir, {
      agent: {
        qagent: { model: "global-kimi", temperature: 0.5 },
        architect: { model: "global-minimax" },
      },
    });

    expect(cfg.agent).toBeDefined();
    const agent = cfg.agent as Record<string, Record<string, unknown>>;
    expect(agent.qagent.model).toBe("global-kimi");
    expect(agent.architect.model).toBe("global-minimax");
  });

  test("no local opencode.jsonc falls back to global", async () => {
    const cfg = await runPluginWith(null, {
      agent: {
        qagent: { model: "global-kimi-fallback", temperature: 0.3 },
        builder: { model: "global-mimo-v2.5-pro" },
      },
    });

    expect(cfg.agent).toBeDefined();
    const agent = cfg.agent as Record<string, Record<string, unknown>>;
    expect(agent.qagent.model).toBe("global-kimi-fallback");
    expect(agent.builder.model).toBe("global-mimo-v2.5-pro");
  });
});
