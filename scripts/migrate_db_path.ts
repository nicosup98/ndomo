#!/usr/bin/env bun
// Migration: root plans.db → .opencode/data/plans.db (per-project).
// Idempotent. Run once after upgrading to the auto-init version.

import { Database } from "bun:sqlite";
import { existsSync, mkdirSync, copyFileSync, renameSync } from "node:fs";
import { resolve } from "node:path";

const FORCE = process.argv.includes("--force");
const oldPath = resolve(process.cwd(), "plans.db");
const newPath = resolve(process.cwd(), ".opencode/data/plans.db");
const newDir = resolve(process.cwd(), ".opencode/data");

// nada que migrar
if (!existsSync(oldPath)) {
  console.log("No root plans.db — nothing to migrate");
  process.exit(0);
}

// destino ya existe, pedir --force
if (existsSync(newPath) && !FORCE) {
  console.error(`Target ${newPath} already exists. Use --force to overwrite.`);
  process.exit(1);
}

// backup old (rename, no delete)
const ts = new Date().toISOString().replace(/[:.]/g, "-");
const bak = resolve(process.cwd(), `plans.db.bak.${ts}`);
renameSync(oldPath, bak);
console.log(`Backed up: ${oldPath} → ${bak}`);

// copy a nuevo location
if (!existsSync(newDir)) mkdirSync(newDir, { recursive: true });
copyFileSync(bak, newPath);
console.log(`Migrated: ${oldPath} → ${newPath}`);

// verificar integridad
try {
  const db = new Database(newPath, { readonly: true });
  const count = db.query("SELECT COUNT(*) AS n FROM project_plans").get() as { n: number };
  console.log(`Verified: ${count.n} plans in new location`);
  db.close();
} catch (e) {
  console.error(`Verification failed: ${e}`);
  process.exit(1);
}

console.log("Migration complete. Restart opencode to use new path.");
