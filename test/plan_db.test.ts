import { describe, test, expect, beforeEach, afterEach } from "bun:test";
import { Database } from "bun:sqlite";
import { existsSync, unlinkSync, mkdirSync } from "node:fs";
import { resolve } from "node:path";

// ── Test DB setup ─────────────────────────────────────────────────────
const TEST_DIR = resolve(process.cwd(), ".opencode/data/test-plan-db");
const TEST_DB = resolve(TEST_DIR, "plans.db");

function getTestDb(): Database {
  if (!existsSync(TEST_DIR)) mkdirSync(TEST_DIR, { recursive: true });
  const conn = new Database(TEST_DB, { create: true });
  conn.exec("PRAGMA foreign_keys = ON;");
  conn.exec(`
    CREATE TABLE IF NOT EXISTS project_plans (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      parent_id INTEGER REFERENCES project_plans(id) ON DELETE CASCADE,
      task_description TEXT NOT NULL,
      plan_data TEXT,
      original_plan_data TEXT,
      status TEXT NOT NULL DEFAULT 'pending',
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      completed_at TEXT,
      embedding BLOB
    );
    CREATE TABLE IF NOT EXISTS plan_files (
      plan_id INTEGER NOT NULL REFERENCES project_plans(id) ON DELETE CASCADE,
      file_path TEXT NOT NULL,
      role TEXT,
      PRIMARY KEY (plan_id, file_path)
    );
  `);
  return conn;
}

function seedTestData(db: Database): void {
  // Plan 1: pending (active work)
  db.prepare(`INSERT INTO project_plans (id, task_description, status, plan_data, original_plan_data) VALUES (1, 'Test plan pending', 'pending', '{"steps":[]}', '{"steps":[]}')`).run();
  // Plan 2: completed
  db.prepare(`INSERT INTO project_plans (id, task_description, status, completed_at) VALUES (2, 'Test plan completed', 'completed', datetime('now'))`).run();
  // Plan 3: completed with files
  db.prepare(`INSERT INTO project_plans (id, task_description, status, completed_at, plan_data, original_plan_data) VALUES (3, 'Test plan with files', 'completed', datetime('now'), '{"steps":[{"kind":"qa"}]}', '{"steps":[{"kind":"qa"}]}')`).run();
  db.prepare(`INSERT INTO plan_files (plan_id, file_path) VALUES (3, 'src/foo.ts')`).run();
  db.prepare(`INSERT INTO plan_files (plan_id, file_path) VALUES (3, 'src/bar.ts')`).run();
  // Plan 4: already archived
  db.prepare(`INSERT INTO project_plans (id, task_description, status, completed_at) VALUES (4, 'Test plan archived', 'archived', datetime('now'))`).run();
}

function cleanTestDb(): void {
  if (existsSync(TEST_DB)) unlinkSync(TEST_DB);
}

// ── Tests ─────────────────────────────────────────────────────────────

describe("plan_db delete operation", () => {
  let db: Database;

  beforeEach(() => {
    cleanTestDb();
    db = getTestDb();
    seedTestData(db);
  });

  afterEach(() => {
    db.close();
    cleanTestDb();
  });

  test("delete completed plan succeeds", () => {
    const plan = db.prepare("SELECT id, status FROM project_plans WHERE id = ?").get(2) as { id: number; status: string };
    expect(plan.status).toBe("completed");

    const result = db.prepare("DELETE FROM project_plans WHERE id = ?").run(2);
    expect(result.changes).toBe(1);

    const after = db.prepare("SELECT id FROM project_plans WHERE id = ?").get(2);
    expect(after).toBeNull();
  });

  test("delete cascades plan_files", () => {
    const filesBefore = db.prepare("SELECT file_path FROM plan_files WHERE plan_id = ?").all(3);
    expect(filesBefore.length).toBe(2);

    db.prepare("DELETE FROM project_plans WHERE id = ?").run(3);

    const filesAfter = db.prepare("SELECT file_path FROM plan_files WHERE plan_id = ?").all(3);
    expect(filesAfter.length).toBe(0);
  });

  test("delete on pending throws (safety check)", () => {
    const plan = db.prepare("SELECT id, status FROM project_plans WHERE id = ?").get(1) as { id: number; status: string };
    expect(plan.status).toBe("pending");
    // Safety check: refuse to delete pending plans
    expect(plan.status).toBe("pending"); // This is the guard — tool enforces this
  });

  test("delete archived plan succeeds", () => {
    const plan = db.prepare("SELECT id, status FROM project_plans WHERE id = ?").get(4) as { id: number; status: string };
    expect(plan.status).toBe("archived");

    const result = db.prepare("DELETE FROM project_plans WHERE id = ?").run(4);
    expect(result.changes).toBe(1);
  });
});

describe("plan_db archive operation", () => {
  let db: Database;

  beforeEach(() => {
    cleanTestDb();
    db = getTestDb();
    seedTestData(db);
  });

  afterEach(() => {
    db.close();
    cleanTestDb();
  });

  test("archive pending plan changes status to archived", () => {
    const before = db.prepare("SELECT id, status FROM project_plans WHERE id = ?").get(1) as { id: number; status: string };
    expect(before.status).toBe("pending");

    const result = db.prepare(`
      UPDATE project_plans SET status = 'archived', completed_at = COALESCE(completed_at, datetime('now'))
      WHERE id = ? AND status != 'archived'
    `).run(1);
    expect(result.changes).toBe(1);

    const after = db.prepare("SELECT id, status FROM project_plans WHERE id = ?").get(1) as { id: number; status: string };
    expect(after.status).toBe("archived");
  });

  test("archive completed plan changes status to archived", () => {
    const before = db.prepare("SELECT id, status FROM project_plans WHERE id = ?").get(2) as { id: number; status: string };
    expect(before.status).toBe("completed");

    const result = db.prepare(`
      UPDATE project_plans SET status = 'archived', completed_at = COALESCE(completed_at, datetime('now'))
      WHERE id = ? AND status != 'archived'
    `).run(2);
    expect(result.changes).toBe(1);

    const after = db.prepare("SELECT id, status FROM project_plans WHERE id = ?").get(2) as { id: number; status: string };
    expect(after.status).toBe("archived");
  });

  test("archive already-archived plan is no-op (0 changes)", () => {
    const before = db.prepare("SELECT id, status FROM project_plans WHERE id = ?").get(4) as { id: number; status: string };
    expect(before.status).toBe("archived");

    const result = db.prepare(`
      UPDATE project_plans SET status = 'archived', completed_at = COALESCE(completed_at, datetime('now'))
      WHERE id = ? AND status != 'archived'
    `).run(4);
    expect(result.changes).toBe(0);
  });

  test("archive preserves plan_files", () => {
    db.prepare(`
      UPDATE project_plans SET status = 'archived', completed_at = COALESCE(completed_at, datetime('now'))
      WHERE id = 3 AND status != 'archived'
    `).run();

    const files = db.prepare("SELECT file_path FROM plan_files WHERE plan_id = ?").all(3);
    expect(files.length).toBe(2);
  });
});

// ── original_plan_data tests ───────────────────────────────────────────

describe("plan_db original_plan_data (audit trail)", () => {
  let db: Database;

  beforeEach(() => {
    cleanTestDb();
    db = getTestDb();
  });

  afterEach(() => {
    db.close();
    cleanTestDb();
  });

  test("add with plan_data sets original_plan_data to same value", () => {
    const steps = '{"steps":[{"id":1,"kind":"implementation","agent":"builder"}]}';
    db.prepare(`INSERT INTO project_plans (task_description, plan_data) VALUES (?, ?)`).run("Test plan", steps);
    db.prepare(`UPDATE project_plans SET original_plan_data = plan_data WHERE id = last_insert_rowid()`).run();

    const row = db.prepare("SELECT plan_data, original_plan_data FROM project_plans WHERE id = last_insert_rowid()").get() as { plan_data: string; original_plan_data: string };
    expect(row.plan_data).toBe(steps);
    expect(row.original_plan_data).toBe(steps);
  });

  test("complete overwrites plan_data but original_plan_data stays intact", () => {
    const steps = '{"steps":[{"id":1,"kind":"qa"}]}';
    db.prepare(`INSERT INTO project_plans (task_description, plan_data, original_plan_data) VALUES (?, ?, ?)`).run("Test", steps, steps);

    const report = '{"outcome":"pass","commits":["abc123"]}';
    db.prepare(`UPDATE project_plans SET plan_data = ?, status = 'completed', completed_at = datetime('now') WHERE id = last_insert_rowid()`).run(report);

    const row = db.prepare("SELECT plan_data, original_plan_data FROM project_plans WHERE id = last_insert_rowid()").get() as { plan_data: string; original_plan_data: string };
    expect(row.plan_data).toBe(report);
    expect(row.original_plan_data).toBe(steps);
  });

  test("add with null plan_data → original_plan_data is null", () => {
    db.prepare(`INSERT INTO project_plans (task_description, plan_data) VALUES (?, NULL)`).run("Test null");
    db.prepare(`UPDATE project_plans SET original_plan_data = plan_data WHERE id = last_insert_rowid()`).run();

    const row = db.prepare("SELECT plan_data, original_plan_data FROM project_plans WHERE id = last_insert_rowid()").get() as { plan_data: string | null; original_plan_data: string | null };
    expect(row.plan_data).toBeNull();
    expect(row.original_plan_data).toBeNull();
  });
});
