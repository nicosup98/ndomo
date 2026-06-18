import type { Plugin, PluginInput } from "@opencode-ai/plugin";

// ── Constants ───────────────────────────────────────────────────────────
const PLUGIN_NAME = "token_truncate";
const DEFAULT_THRESHOLD = 2000; // tokens (approximate: 1 token ≈ 4 chars)
const TRUNCATE_MARKER = "\n\n... (truncated. Use grep/read with limit for full output)";

// ── Module-scope state ──────────────────────────────────────────────────
let opencodeClient: PluginInput["client"] | null = null;
let truncateThreshold = DEFAULT_THRESHOLD;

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
function estimateTokens(text: string): number {
  // Rough estimate: 1 token ≈ 4 characters
  return Math.ceil(text.length / 4);
}

// ── Plugin ──────────────────────────────────────────────────────────────
export default (async (input, options) => {
  opencodeClient = input.client;

  // Parse threshold from options
  if (options?.truncateThreshold && typeof options.truncateThreshold === "number") {
    const t = options.truncateThreshold;
    if (t > 0) {
      truncateThreshold = t;
    } else {
      await log("warn", `Invalid truncateThreshold ${t}, using default ${DEFAULT_THRESHOLD}`);
    }
  }

  await log("info", `Loaded with truncateThreshold=${truncateThreshold}`);

  return {
    "tool.execute.after": async (input, output) => {
      const toolName = input.tool;
      // Only truncate specific tools that can return large outputs
      const truncatableTools = ["read", "grep", "bash", "glob"];
      if (!truncatableTools.includes(toolName)) return;

      const content = output.output;
      if (!content || typeof content !== "string") return;

      const tokens = estimateTokens(content);
      if (tokens > truncateThreshold) {
        // Truncate to threshold and add marker
        const charLimit = truncateThreshold * 4; // reverse of estimate
        output.output = content.substring(0, charLimit) + TRUNCATE_MARKER;
        await log("debug", `Truncated ${toolName} output: ${tokens} → ${truncateThreshold} tokens`);
      }
    },
  };
}) satisfies Plugin;
