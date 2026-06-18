import type { Plugin, PluginInput } from "@opencode-ai/plugin";
import { tool } from "@opencode-ai/plugin";
import { z, type ZodRawShape } from "zod";

// ── Constants ───────────────────────────────────────────────────────────
const PLUGIN_NAME = "file_ops_tracker";

// ── Module-scope state ──────────────────────────────────────────────────
let opencodeClient: PluginInput["client"] | null = null;
const sessionOps: Map<string, { read: Set<string>; modified: Set<string> }> = new Map();

// ── Logging ─────────────────────────────────────────────────────────────
async function log(level: "debug" | "info" | "warn" | "error", msg: string): Promise<void> {
  if (!opencodeClient) {
    Bun.stderr.write(`[${PLUGIN_NAME}] ${level.toUpperCase()}: ${msg}\n`);
    return;
  }
  try {
    await opencodeClient.app.log({
      body: { service: PLUGIN_NAME, level, message: msg },
    });
  } catch {
    Bun.stderr.write(`[${PLUGIN_NAME}] ${level.toUpperCase()}: ${msg}\n`);
  }
}

// ── Helpers ─────────────────────────────────────────────────────────────
function getOrCreateSession(sessionID: string): { read: Set<string>; modified: Set<string> } {
  if (!sessionOps.has(sessionID)) {
    sessionOps.set(sessionID, { read: new Set(), modified: new Set() });
  }
  return sessionOps.get(sessionID)!;
}

// ── Tool schema ─────────────────────────────────────────────────────────
const trackerArgsShape = {
  session_id: z.string().min(1),
} satisfies ZodRawShape;

const trackerTool = tool({
  description: "Get file operations tracked for a session. Returns lists of files read and modified.",
  args: trackerArgsShape,
  async execute(rawArgs) {
    const args = z.object({ session_id: z.string().min(1) }).parse(rawArgs);
    const ops = sessionOps.get(args.session_id);
    if (!ops) {
      return JSON.stringify({ read: [], modified: [], note: "No operations tracked for this session" });
    }
    return JSON.stringify({
      read: [...ops.read].sort(),
      modified: [...ops.modified].sort(),
    });
  },
});

// ── Plugin ──────────────────────────────────────────────────────────────
export default (async (input) => {
  opencodeClient = input.client;
  await log("info", "Loaded");

  return {
    tool: {
      tracker_get: trackerTool,
    },

    "tool.execute.after": async (input, output) => {
      const sid = input.sessionID;
      if (!sid) return;

      const toolName = input.tool;
      const ops = getOrCreateSession(sid);

      // Track file reads
      if (toolName === "read") {
        try {
          const args = typeof input.args === "string" ? JSON.parse(input.args) : input.args;
          if (args?.filePath) ops.read.add(args.filePath);
        } catch { /* ignore parse errors */ }
      }

      // Track file edits/writes
      if (toolName === "edit" || toolName === "write") {
        try {
          const args = typeof input.args === "string" ? JSON.parse(input.args) : input.args;
          if (args?.filePath) ops.modified.add(args.filePath);
        } catch { /* ignore parse errors */ }
      }
    },
  };
}) satisfies Plugin;
