import type { Plugin, PluginInput } from "@opencode-ai/plugin";
import { tool } from "@opencode-ai/plugin";
import { z, type ZodRawShape } from "zod";
import { Database } from "bun:sqlite";
import { existsSync, mkdirSync } from "node:fs";

// ── Constants ───────────────────────────────────────────────────────────
const PLUGIN_NAME = "db_init";

// ── Module-scope state ──────────────────────────────────────────────────
let opencodeClient: PluginInput["client"] | null = null;
let dbHandle: Database | null = null;
let initWorktree: string | null = null;
let initDirectory: string | null = null;

// ── Logging ─────────────────────────────────────────────────────────────
async function log(level: "debug" | "info" | "warn" | "error", msg: string, extra?: Record<string, unknown>): Promise<void> {
  if (!opencodeClient) {
    Bun.stderr.write(`[${PLUGIN_NAME}] ${level.toUpperCase()}: ${msg}\n`);
    return;
  }
  try {
    await opencodeClient.app.log({
      body: {
        service: PLUGIN_NAME,
        level,
        message: msg,
        extra,
      },
    });
  } catch {
    Bun.stderr.write(`[${PLUGIN_NAME}] ${level.toUpperCase()}: ${msg}\n`);
  }
}

// ── DB helper ───────────────────────────────────────────────────────────
function resolveDbPath(): string {
  const fromEnv = process.env.PLAN_DB_PATH;
  if (fromEnv && fromEnv.length > 0) return fromEnv;
  // fallback chain: directory → worktree (if valid) → cwd
  // worktree puede ser "/" en algunas configs de opencode, lo descartamos
  const isValidPath = (p: string | null) => p && p.length > 0 && p !== "/" && p !== "";
  const base =
    isValidPath(initDirectory) ? initDirectory! :
    isValidPath(initWorktree) ? initWorktree! :
    process.cwd();
  if (!base || base === "/" || base.length === 0) {
    throw new Error(
      `Cannot resolve project root: worktree='${initWorktree}', directory='${initDirectory}', cwd='${process.cwd()}'. ` +
      `Set PLAN_DB_PATH env var or run from a project directory.`
    );
  }
  return `${base}/.opencode/data/plans.db`;
}

function initDb(): void {
  const path = resolveDbPath();

  // creamos dir padre si falta
  const parentDir = path.substring(0, path.lastIndexOf("/"));
  if (!existsSync(parentDir)) {
    mkdirSync(parentDir, { recursive: true });
  }

  const conn = new Database(path, { create: true });

  // PRAGMAs de hardening
  conn.exec("PRAGMA busy_timeout = 5000;");
  conn.exec("PRAGMA synchronous = NORMAL;");
  conn.exec("PRAGMA foreign_keys = ON;");

  try {
    conn.exec(`
      CREATE TABLE IF NOT EXISTS project_plans (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        parent_id INTEGER REFERENCES project_plans(id) ON DELETE CASCADE,
        task_description TEXT NOT NULL,
        plan_data TEXT,
        original_plan_data TEXT,  -- preserved on add, never overwritten by complete
        status TEXT NOT NULL DEFAULT 'pending',
        created_at TEXT NOT NULL DEFAULT (datetime('now')),
        completed_at TEXT,
        embedding BLOB  -- nullable; reserved for future semantic search via sqlite-vector
      );
      CREATE INDEX IF NOT EXISTS idx_plans_status ON project_plans(status);
      CREATE INDEX IF NOT EXISTS idx_plans_parent ON project_plans(parent_id);

      CREATE TABLE IF NOT EXISTS plan_files (
        plan_id INTEGER NOT NULL REFERENCES project_plans(id) ON DELETE CASCADE,
        file_path TEXT NOT NULL,
        role TEXT,
        PRIMARY KEY (plan_id, file_path)
      );
      CREATE INDEX IF NOT EXISTS idx_plan_files_path ON plan_files(file_path);
    `);
  } catch (e) {
    conn.close();
    const msg = e instanceof Error ? e.message : String(e);
    throw new Error(`failed to create project_plans table: ${msg}`);
  }

  // Migration: add original_plan_data column for existing DBs
  try {
    conn.exec("ALTER TABLE project_plans ADD COLUMN original_plan_data TEXT");
  } catch {
    // column already exists — safe to ignore
  }

  dbHandle = conn;
}

function getDb(): Database {
  if (dbHandle) return dbHandle;
  try {
    initDb();
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    throw new Error(
      `DB not initialized (${msg}). The plugin attempted auto-init but failed. ` +
      `Restart opencode or check TUI toast for details.`
    );
  }
  if (!dbHandle) throw new Error("DB init returned no handle (unknown error)");
  return dbHandle;
}

// ── Tool schema ─────────────────────────────────────────────────────────
const argsShape = {
  operation: z.enum(["add", "search", "complete", "list", "get", "delete", "archive"]),
  task_description: z.string().optional(),
  plan_data: z.string().optional(),
  parent_id: z.number().int().positive().optional(),
  id: z.number().int().positive().optional(),
  query: z.string().optional(),
  status: z.string().optional(),
  limit: z.number().int().positive().max(100).optional(),
  files: z.array(z.string()).optional(),
  file_path: z.string().optional(),
  confirm: z.boolean().optional(),
} satisfies ZodRawShape;

const OperationSchema = z.discriminatedUnion("operation", [
  z.object({
    operation: z.literal("add"),
    task_description: z.string().min(1),
    plan_data: z.string().optional(),
    parent_id: z.number().int().positive().optional(),
    files: z.array(z.string()).optional(),
  }),
  z.object({
    operation: z.literal("search"),
    query: z.string().optional(),
    status: z.string().optional(),
    limit: z.number().int().positive().max(100).optional(),
    file_path: z.string().optional(),
  }),
  z.object({
    operation: z.literal("complete"),
    id: z.number().int().positive(),
    plan_data: z.string().optional(),
  }),
  z.object({
    operation: z.literal("list"),
    status: z.string().optional(),
    limit: z.number().int().positive().max(100).optional(),
    file_path: z.string().optional(),
  }),
  z.object({
    operation: z.literal("get"),
    id: z.number().int().positive(),
  }),
  z.object({
    operation: z.literal("delete"),
    id: z.number().int().positive(),
    confirm: z.boolean(),
  }),
  z.object({
    operation: z.literal("archive"),
    id: z.number().int().positive(),
  }),
]);

type PlanRow = {
  id: number;
  parent_id: number | null;
  task_description: string;
  plan_data: string | null;
  original_plan_data: string | null;
  status: string;
  created_at: string;
  completed_at: string | null;
};

// ── Tool definition ─────────────────────────────────────────────────────
const planDbTool = tool({
  description:
    "Plan persistence: add, search (LLM-side ranking), list, get, complete, delete, archive. " +
    "Backed by SQLite. Plans can have associated files (file paths) to track which code each plan touches. " +
    "Use files[] on add, and file_path on search/list to filter by file. " +
    "Search returns rows with optional LIKE prefilter; LLM picks the most relevant. " +
    "Convention: after plan_db.complete, generate a 5-10 line summary and memory.add with tags plan-archive, plan_id=<N>. " +
    "original_plan_data preserves the original plan structure on add and is never overwritten by complete (audit trail).",
  args: argsShape,
  async execute(rawArgs) {
    const args = OperationSchema.parse(rawArgs);
    await log("debug", `plan_db ${args.operation} called`);
    const db = getDb();

    switch (args.operation) {
      case "add": {
        const result = db.prepare(`
          INSERT INTO project_plans (task_description, plan_data, parent_id)
          VALUES (?, ?, ?)
        `).run(args.task_description, args.plan_data ?? null, args.parent_id ?? null);
        const newId = Number(result.lastInsertRowid);

        // Preserve original plan structure (never overwritten by complete)
        db.prepare(`UPDATE project_plans SET original_plan_data = plan_data WHERE id = ?`).run(newId);

        if (args.files && args.files.length > 0) {
          const stmt = db.prepare(`
            INSERT OR IGNORE INTO plan_files (plan_id, file_path, role) VALUES (?, ?, ?)
          `);
          for (const f of args.files) {
            stmt.run(newId, f, null);
          }
        }

        return JSON.stringify({ id: newId, status: "pending", files: args.files ?? [] });
      }

      case "search": {
        const limit = args.limit ?? 20;
        const status = args.status ?? "pending";
        const query = (args.query ?? "").trim();
        const filePath = args.file_path;

        let sql: string;
        let params: (string | number)[];

        if (filePath) {
          // JOIN con plan_files para filtrar por archivo
          if (query.length > 0) {
            sql = `
              SELECT DISTINCT p.id, p.task_description, p.plan_data, p.status, p.created_at
              FROM project_plans p
              JOIN plan_files pf ON p.id = pf.plan_id
              WHERE p.status = ? AND pf.file_path LIKE ? AND p.task_description LIKE ?
              ORDER BY p.created_at DESC LIMIT ?
            `;
            params = [status, `%${filePath}%`, `%${query}%`, limit];
          } else {
            sql = `
              SELECT DISTINCT p.id, p.task_description, p.plan_data, p.status, p.created_at
              FROM project_plans p
              JOIN plan_files pf ON p.id = pf.plan_id
              WHERE p.status = ? AND pf.file_path LIKE ?
              ORDER BY p.created_at DESC LIMIT ?
            `;
            params = [status, `%${filePath}%`, limit];
          }
        } else {
          if (query.length > 0) {
            sql = `
              SELECT id, task_description, plan_data, status, created_at
              FROM project_plans
              WHERE status = ? AND task_description LIKE ?
              ORDER BY created_at DESC LIMIT ?
            `;
            params = [status, `%${query}%`, limit];
          } else {
            sql = `
              SELECT id, task_description, plan_data, status, created_at
              FROM project_plans
              WHERE status = ?
              ORDER BY created_at DESC LIMIT ?
            `;
            params = [status, limit];
          }
        }

        const rows = db.prepare(sql).all(...params);
        return JSON.stringify({
          plans: rows,
          hint: "Review the plans above and select the most relevant based on the user's query. file_path filter is a JOIN match; task_description LIKE is keyword-only; use semantic understanding to pick the best one. Call plan_db get id=<id> for full context including files."
        });
      }

      case "complete": {
        if (!args.id) throw new Error("id required");
        const result = db.prepare(`
          UPDATE project_plans
          SET status = 'completed', completed_at = datetime('now'), plan_data = COALESCE(?, plan_data)
          WHERE id = ? AND status != 'completed'
        `).run(args.plan_data ?? null, args.id);
        if (result.changes === 0) {
          const exists = db.prepare("SELECT id, status FROM project_plans WHERE id = ?").get(args.id) as { id: number; status: string } | null;
          if (!exists) throw new Error(`plan ${args.id} not found`);
          throw new Error(`plan ${args.id} already completed`);
        }
        return JSON.stringify({ id: args.id, status: "completed" });
      }

      case "list": {
        const status = args.status;
        const filePath = args.file_path;
        const limit = args.limit ?? 20;
        let rows: unknown[];

        if (filePath) {
          if (status) {
            rows = db.prepare(`
              SELECT DISTINCT p.id, p.task_description, p.status, p.created_at, p.completed_at,
                (SELECT COUNT(*) FROM plan_files WHERE plan_id = p.id) AS file_count
              FROM project_plans p
              JOIN plan_files pf ON p.id = pf.plan_id
              WHERE p.status = ? AND pf.file_path LIKE ?
              ORDER BY p.created_at DESC LIMIT ?
            `).all(status, `%${filePath}%`, limit);
          } else {
            rows = db.prepare(`
              SELECT DISTINCT p.id, p.task_description, p.status, p.created_at, p.completed_at,
                (SELECT COUNT(*) FROM plan_files WHERE plan_id = p.id) AS file_count
              FROM project_plans p
              JOIN plan_files pf ON p.id = pf.plan_id
              WHERE pf.file_path LIKE ?
              ORDER BY p.created_at DESC LIMIT ?
            `).all(`%${filePath}%`, limit);
          }
        } else {
          if (status) {
            rows = db.prepare(`
              SELECT id, task_description, status, created_at, completed_at,
                (SELECT COUNT(*) FROM plan_files WHERE plan_id = id) AS file_count
              FROM project_plans WHERE status = ?
              ORDER BY created_at DESC LIMIT ?
            `).all(status, limit);
          } else {
            rows = db.prepare(`
              SELECT id, task_description, status, created_at, completed_at,
                (SELECT COUNT(*) FROM plan_files WHERE plan_id = id) AS file_count
              FROM project_plans
              ORDER BY created_at DESC LIMIT ?
            `).all(limit);
          }
        }

        return JSON.stringify({ plans: rows });
      }

      case "get": {
        if (!args.id) throw new Error("id required");
        const row = db.prepare(`
          SELECT id, parent_id, task_description, plan_data, original_plan_data, status, created_at, completed_at
          FROM project_plans WHERE id = ?
        `).get(args.id) as PlanRow | null;
        if (!row) throw new Error(`plan ${args.id} not found`);

        const files = db.prepare(`
          SELECT file_path, role FROM plan_files WHERE plan_id = ? ORDER BY file_path
        `).all(args.id) as Array<{ file_path: string; role: string | null }>;

        return JSON.stringify({ plan: { ...row, files } });
      }

      case "delete": {
        if (!args.id) throw new Error("id required");
        if (args.confirm !== true) throw new Error("confirm=true required to delete a plan");
        // Safety: refuse on pending (active work)
        const dPlan = db.prepare("SELECT id, status FROM project_plans WHERE id = ?").get(args.id) as { id: number; status: string } | null;
        if (!dPlan) throw new Error(`plan ${args.id} not found`);
        if (dPlan.status === "pending") throw new Error(`plan ${args.id} is pending (active work). Only completed/archived plans can be deleted.`);
        const dResult = db.prepare("DELETE FROM project_plans WHERE id = ?").run(args.id);
        if (dResult.changes === 0) throw new Error(`plan ${args.id} not found`);
        return JSON.stringify({ id: args.id, status: "deleted" });
      }

      case "archive": {
        if (!args.id) throw new Error("id required");
        const aResult = db.prepare(`
          UPDATE project_plans SET status = 'archived', completed_at = COALESCE(completed_at, datetime('now'))
          WHERE id = ? AND status != 'archived'
        `).run(args.id);
        if (aResult.changes === 0) {
          const aExists = db.prepare("SELECT id, status FROM project_plans WHERE id = ?").get(args.id) as { id: number; status: string } | null;
          if (!aExists) throw new Error(`plan ${args.id} not found`);
          throw new Error(`plan ${args.id} already archived`);
        }
        return JSON.stringify({ id: args.id, status: "archived" });
      }
    }
    // exhaustiveness guard — unreachable
    const _exhaustive: never = args as never;
    throw new Error(`Unknown operation: ${JSON.stringify(_exhaustive)}`);
  },
});

// ── Plugin ──────────────────────────────────────────────────────────────
export default (async (input) => {
  // sync setup — no bloquear plugin loader
  opencodeClient = input.client;
  initWorktree = input.worktree;
  initDirectory = input.directory;

  // fire-and-forget: DB init async, plugin fn retorna ya
  void (async () => {
    try {
      initDb();
      await log("info", `DB ready: ${resolveDbPath()}`);
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      await log("error", `DB init failed: ${msg}`);
      if (input.client) {
        await input.client.tui.showToast({
          body: {
            message: `DB init failed: ${msg}. Restart opencode to retry.`,
            variant: "error",
          },
        }).catch(() => {});
      }
    }
  })();

  return {
    tool: {
      plan_db: planDbTool,
    },
  };
}) satisfies Plugin;
