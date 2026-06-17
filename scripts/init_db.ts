#!/usr/bin/env bun
// Init manual del DB (recovery). El plugin auto-init en arranque.
// Solo usar si el auto-init falla (TUI toast rojo) y querés ver el error detallado.

import { Database } from "bun:sqlite";
import { resolve, dirname } from "node:path";
import { mkdirSync, existsSync } from "node:fs";

const DB_PATH = process.env.PLAN_DB_PATH ?? resolve(process.cwd(), ".opencode/data/plans.db");

// creamos dir padre si falta
const parentDir = dirname(DB_PATH);
if (!existsSync(parentDir)) mkdirSync(parentDir, { recursive: true });

const db = new Database(DB_PATH, { create: true });

// PRAGMAs de hardening
db.exec("PRAGMA busy_timeout = 5000;");
db.exec("PRAGMA synchronous = NORMAL;");
db.exec("PRAGMA foreign_keys = ON;");

try {
  db.exec(`
    CREATE TABLE IF NOT EXISTS project_plans (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      parent_id INTEGER REFERENCES project_plans(id) ON DELETE CASCADE,
      task_description TEXT NOT NULL,
      plan_data TEXT,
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
  console.error("table create failed:", e);
  db.close();
  process.exit(1);
}

const row = db
  .prepare("SELECT COUNT(*) AS n FROM project_plans")
  .get() as { n: number };
const schema = db
  .prepare("SELECT sql FROM sqlite_master WHERE name = 'project_plans'")
  .get() as { sql: string } | null;
const indexes = db
  .prepare(
    "SELECT name, sql FROM sqlite_master WHERE type='index' AND tbl_name='project_plans' AND name NOT LIKE 'sqlite_%' ORDER BY name"
  )
  .all() as Array<{ name: string; sql: string }>;

db.close();

console.log(
  JSON.stringify(
    {
      db: DB_PATH,
      initial_rows: row.n,
      schema: schema?.sql ?? null,
      indexes,
    },
    null,
    2
  )
);
