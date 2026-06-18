import { describe, test, expect, beforeEach, afterEach, mock } from "bun:test";

// ── Tests ──────────────────────────────────────────────────────────────

describe("token_truncate plugin", () => {
  test("plugin exports a function", async () => {
    const mod = await import("../opencode/plugins/token_truncate.ts");
    expect(typeof mod.default).toBe("function");
  });

  test("plugin function returns hooks object", async () => {
    const mod = await import("../opencode/plugins/token_truncate.ts");
    const input = {
      client: {
        app: { log: mock(() => Promise.resolve()) },
      },
      project: { id: "test", name: "test" },
      directory: "/tmp/test",
      worktree: "/tmp/test",
      experimental_workspace: { register: mock(() => {}) },
      serverUrl: new URL("http://localhost:3000"),
      $: {} as any,
    };
    const hooks = await (mod.default as any)(input, {});
    expect(hooks).toBeDefined();
    expect(typeof hooks["tool.execute.after"]).toBe("function");
  });

  test("plugin accepts valid threshold option", async () => {
    const mod = await import("../opencode/plugins/token_truncate.ts");
    const input = {
      client: { app: { log: mock(() => Promise.resolve()) } },
      project: { id: "test", name: "test" },
      directory: "/tmp/test",
      worktree: "/tmp/test",
      experimental_workspace: { register: mock(() => {}) },
      serverUrl: new URL("http://localhost:3000"),
      $: {} as any,
    };
    const hooks = await (mod.default as any)(input, { truncateThreshold: 5000 });
    expect(hooks).toBeDefined();
  });
});

describe("file_ops_tracker plugin", () => {
  test("plugin exports a function", async () => {
    const mod = await import("../opencode/plugins/file_ops_tracker.ts");
    expect(typeof mod.default).toBe("function");
  });

  test("plugin function returns hooks object with tool", async () => {
    const mod = await import("../opencode/plugins/file_ops_tracker.ts");
    const input = {
      client: { app: { log: mock(() => Promise.resolve()) } },
      project: { id: "test", name: "test" },
      directory: "/tmp/test",
      worktree: "/tmp/test",
      experimental_workspace: { register: mock(() => {}) },
      serverUrl: new URL("http://localhost:3000"),
      $: {} as any,
    };
    const hooks = await (mod.default as any)(input, {});
    expect(hooks).toBeDefined();
    expect(typeof hooks["tool.execute.after"]).toBe("function");
    expect(hooks.tool).toBeDefined();
    expect(hooks.tool.tracker_get).toBeDefined();
  });
});
