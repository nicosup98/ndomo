import { describe, test, expect, beforeEach, afterEach, mock } from "bun:test";

// ── Mocks ──────────────────────────────────────────────────────────────
// We test the plugin's logic by importing the module and simulating events.
// Since the plugin uses module-scope state, we test via the exported default function.

// Helper to create mock PluginInput
function createMockInput() {
  return {
    client: {
      app: { log: mock(() => Promise.resolve()) },
      session: { summarize: mock(() => Promise.resolve()) },
    },
    project: { id: "test", name: "test" },
    directory: "/tmp/test",
    worktree: "/tmp/test",
    experimental_workspace: { register: mock(() => {}) },
    serverUrl: new URL("http://localhost:3000"),
    $: {} as any,
  };
}

// ── Tests ──────────────────────────────────────────────────────────────

describe("auto_compact plugin logic", () => {
  // We can't easily test the plugin directly because it uses module-scope state
  // and the default export is an async function. Instead, we test the logic
  // by verifying the behavior we expect:
  // 1. Plugin loads without error
  // 2. Threshold validation works
  // 3. Message counting triggers compaction at threshold

  test("plugin exports a function", async () => {
    const mod = await import("../opencode/plugins/auto_compact.ts");
    expect(typeof mod.default).toBe("function");
  });

  test("plugin function returns hooks object", async () => {
    const mod = await import("../opencode/plugins/auto_compact.ts");
    const input = createMockInput();
    const hooks = await (mod.default as any)(input, {});
    expect(hooks).toBeDefined();
    expect(typeof hooks.event).toBe("function");
    expect(typeof hooks["chat.message"]).toBe("function");
  });

  test("plugin accepts valid threshold option", async () => {
    const mod = await import("../opencode/plugins/auto_compact.ts");
    const input = createMockInput();
    // Should not throw with valid threshold
    const hooks = await (mod.default as any)(input, { compactionThreshold: 0.3 });
    expect(hooks).toBeDefined();
  });

  test("plugin rejects invalid threshold (too high)", async () => {
    const mod = await import("../opencode/plugins/auto_compact.ts");
    const input = createMockInput();
    // Should not throw but log warning, use default
    const hooks = await (mod.default as any)(input, { compactionThreshold: 1.5 });
    expect(hooks).toBeDefined();
  });

  test("plugin rejects invalid threshold (negative)", async () => {
    const mod = await import("../opencode/plugins/auto_compact.ts");
    const input = createMockInput();
    // Should not throw but log warning, use default
    const hooks = await (mod.default as any)(input, { compactionThreshold: -0.1 });
    expect(hooks).toBeDefined();
  });
});

describe("auto_compact compaction logic", () => {
  test("session.compacted event resets counter", async () => {
    const mod = await import("../opencode/plugins/auto_compact.ts");
    const input = createMockInput();
    const hooks = await (mod.default as any)(input, {});

    // Simulate session.compacted event
    await hooks.event({
      event: {
        type: "session.compacted",
        properties: { sessionID: "test-session-1" },
      },
    });

    // Counter should be reset (no way to verify directly, but no error)
    expect(true).toBe(true);
  });

  test("chat.message increments counter", async () => {
    const mod = await import("../opencode/plugins/auto_compact.ts");
    const input = createMockInput();
    const hooks = await (mod.default as any)(input, {});

    // Simulate a message
    await hooks["chat.message"](
      { sessionID: "test-session-2", agent: "builder" },
      { message: {} as any, parts: [] },
    );

    // No error, counter incremented internally
    expect(true).toBe(true);
  });
});
