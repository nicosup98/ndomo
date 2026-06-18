import type { Plugin, PluginInput } from "@opencode-ai/plugin";

// ── Constants ───────────────────────────────────────────────────────────
const PLUGIN_NAME = "auto_compact";
const DEFAULT_THRESHOLD = 0.5; // 50% of max context

// ── Module-scope state ──────────────────────────────────────────────────
let opencodeClient: PluginInput["client"] | null = null;
let messageCounts: Map<string, number> = new Map();
let compacting: Set<string> = new Set(); // prevent infinite loops
let threshold = DEFAULT_THRESHOLD;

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
function getProviderAndModel(): { providerID: string; modelID: string } | null {
  // Use defaults from config — same as plugin default
  // The summarize API needs a model to generate the summary
  return { providerID: "xiaomi-token-plan-sgp", modelID: "mimo-v2.5-pro" };
}

// ── Plugin ──────────────────────────────────────────────────────────────
export default (async (input, options) => {
  opencodeClient = input.client;

  // Parse threshold from options
  if (options?.compactionThreshold && typeof options.compactionThreshold === "number") {
    const t = options.compactionThreshold;
    if (t > 0 && t <= 1) {
      threshold = t;
    } else {
      await log("warn", `Invalid compactionThreshold ${t}, using default ${DEFAULT_THRESHOLD}`);
    }
  }

  await log("info", `Loaded with threshold=${threshold}`);

  return {
    // Listen to all events for session.compacted
    event: async ({ event }) => {
      if (event.type === "session.compacted") {
        const sid = event.properties.sessionID;
        messageCounts.delete(sid);
        compacting.delete(sid);
        await log("debug", `Session ${sid} compacted, counter reset`);
      }
    },

    // Count messages per session
    "chat.message": async (input) => {
      const sid = input.sessionID;
      if (!sid) return;

      // Skip if we're already compacting this session
      if (compacting.has(sid)) return;

      const count = (messageCounts.get(sid) ?? 0) + 1;
      messageCounts.set(sid, count);

      // Check threshold (use message count as proxy for context usage)
      // Assume max ~100 messages before context overflow
      const estimatedUsage = count / 100;
      if (estimatedUsage >= threshold) {
        compacting.add(sid);
        await log("info", `Session ${sid} at ${Math.round(estimatedUsage * 100)}% (${count} messages), triggering compaction`);

        const model = getProviderAndModel();
        if (!model) {
          await log("error", "No model configured for summarization");
          compacting.delete(sid);
          return;
        }

        try {
          await opencodeClient!.session.summarize({
            path: { id: sid },
            body: model,
          });
          await log("info", `Compaction triggered for session ${sid}`);
        } catch (e) {
          const msg = e instanceof Error ? e.message : String(e);
          await log("error", `Compaction failed for session ${sid}: ${msg}`);
          compacting.delete(sid);
        }
      }
    },
  };
}) satisfies Plugin;
