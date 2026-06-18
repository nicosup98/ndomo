#!/usr/bin/env bash
set -euo pipefail

# ── Colors ──────────────────────────────────────────────────────────────
if [[ -t 1 ]] && command -v tput &>/dev/null; then
  T_CYAN="$(tput setaf 6)"
  T_YELLOW="$(tput setaf 3)"
  T_RED="$(tput setaf 1)"
  T_GREEN="$(tput setaf 2)"
  T_BOLD="$(tput bold)"
  T_RESET="$(tput sgr0)"
else
  T_CYAN="" T_YELLOW="" T_RED="" T_GREEN="" T_BOLD="" T_RESET=""
fi

# ── Log helpers ─────────────────────────────────────────────────────────
log()     { echo -e "${T_CYAN}[install]${T_RESET} $*"; }
warn()    { echo -e "${T_YELLOW}[warn]${T_RESET} $*" >&2; }
err()     { echo -e "${T_RED}[error]${T_RESET} $*" >&2; }
success() { echo -e "${T_GREEN}[ok]${T_RESET} $*"; }
die()     { local code="${1:-1}"; shift; err "$@"; exit "$code"; }

# ── Paths ───────────────────────────────────────────────────────────────
BUNDLE_DIR="$(cd "$(dirname "$(realpath "${BASH_SOURCE[0]}")")" && pwd)"
TARGET_DIR="${HOME}/.config/opencode"

# ── Flags ───────────────────────────────────────────────────────────────
DRY_RUN=false
UNINSTALL=false

# ── Usage ───────────────────────────────────────────────────────────────
usage() {
  cat <<EOF
${T_BOLD}USAGE${T_RESET}
  bash install.sh [FLAGS]

${T_BOLD}FLAGS${T_RESET}
  --uninstall   Remove files installed to \$HOME/.config/opencode/
  --dry-run     Print every step without making changes
  --help        Show this message

${T_BOLD}EXAMPLES${T_RESET}
  bash install.sh                       # Full install
  bash install.sh --dry-run             # Preview what install would do
  bash install.sh --uninstall --dry-run # Preview what uninstall would do
EOF
}

# ── Argument parsing ────────────────────────────────────────────────────
while [[ $# -gt 0 ]]; do
  case "$1" in
    --uninstall) UNINSTALL=true ;;
    --dry-run)   DRY_RUN=true ;;
    --help)      usage; exit 0 ;;
    *)
      err "Unknown option: $1"
      usage
      exit 2
      ;;
  esac
  shift
done

# ── Dry-run wrapper (only for commands WITHOUT shell redirections) ──────
# Do NOT use with: > file, >> file, < file, <<heredoc
run() {
  if $DRY_RUN; then
    echo -e "${T_YELLOW}[dry-run]${T_RESET} would: $*"
    return 0
  fi
  "$@"
}

# ── Pre-check ───────────────────────────────────────────────────────────
precheck() {
  log "Running pre-checks …"
  if ! command -v bun &>/dev/null; then
    die 1 "bun is not installed. Install bun ≥1.3.14 from https://bun.sh and retry."
  fi
  success "bun $(bun --version) detected"
  if ! command -v opencode &>/dev/null; then
    warn "opencode CLI not found in PATH. Plugin install step will fail."
    warn "Install opencode ≥1.17.x from https://opencode.ai and re-run, or skip plugin install."
  else
    success "opencode $(opencode --version) detected"
  fi
}

# ── Backup existing file ────────────────────────────────────────────────
backup_file() {
  local src="$1"
  if [[ ! -f "$src" ]]; then
    return 0
  fi
  local ts
  ts="$(date +%Y%m%d%H%M%S)"
  local bak="${src}.bak.${ts}"
  run cp "$src" "$bak"
  log "Backed up  ${src}  →  ${bak}"
}

# ── Backup existing directory (preserves user customizations) ───────────
backup_dir() {
  local name="$1"
  local dir="${TARGET_DIR}/${name}"
  if [[ ! -d "$dir" ]]; then
    return 0
  fi
  local n
  n=$(find "$dir" -mindepth 1 2>/dev/null | wc -l) || n=0
  if [[ "$n" -eq 0 ]]; then
    return 0
  fi
  local ts
  ts="$(date +%Y%m%d%H%M%S)"
  local bak="${TARGET_DIR}/.backups/${name}.${ts}.$$"
  run mkdir -p "${TARGET_DIR}/.backups"
  run cp -r "$dir" "$bak"
  log "Backed up dir  ${dir}  →  ${bak}"
}

# ══════════════════════════════════════════════════════════════════════════
#  INSTALL
# ══════════════════════════════════════════════════════════════════════════
do_install() {
  precheck

  # ── Back up existing directories (preserve user customizations) ──────
  backup_dir "agent"
  backup_dir "plugins"
  backup_dir "skills"
  backup_dir "scripts"
  backup_dir "schema"

  # ── Directory scaffolding ───────────────────────────────────────────
  run mkdir -p "${TARGET_DIR}/agent"
  run mkdir -p "${TARGET_DIR}/skills"
  run mkdir -p "${TARGET_DIR}/plugins"
  run mkdir -p "${TARGET_DIR}/scripts"
  run mkdir -p "${TARGET_DIR}/schema"

  # ── 1. Agent markdown files ─────────────────────────────────────────
  local agent_src_dir="${BUNDLE_DIR}/opencode/agent"
  if [[ -d "$agent_src_dir" ]]; then
    local count=0
    for src in "${agent_src_dir}/"*.md; do
      [[ -f "$src" ]] || continue
      local name
      name="$(basename "$src")"
      local dest="${TARGET_DIR}/agent/${name}"
      backup_file "$dest"
      run cp "$src" "$dest"
      log "Installed agent: ${name}"
      count=$((count + 1))
    done
    if [[ $count -eq 0 ]]; then
      warn "No .md files found in ${agent_src_dir}"
    fi
  else
    warn "Agent source directory missing: ${agent_src_dir}"
  fi

  # ── 2. Skills ────────────────────────────────────────────────────────
  # Instala TODOS los skills del bundle. Cada skill vive en su subdir
  # (opencode/skills/<nombre>/SKILL.md) con assets/references opcionales.
  local skills_src_dir="${BUNDLE_DIR}/opencode/skills"
  if [[ -d "$skills_src_dir" ]]; then
    local count=0
    for skill_dir in "${skills_src_dir}"/*/; do
      [[ -d "$skill_dir" ]] || continue
      local name
      name="$(basename "$skill_dir")"
      [[ -f "${skill_dir}SKILL.md" ]] || { warn "Skipping ${name}: no SKILL.md"; continue; }
      local dest="${TARGET_DIR}/skills/${name}"
      # backup existing skill dir if present
      if [[ -d "$dest" ]]; then
        local ts2 n2
        ts2="$(date +%Y%m%d%H%M%S)"
        n2=$(find "$dest" -mindepth 1 2>/dev/null | wc -l) || n2=0
        if [[ "$n2" -gt 0 ]]; then
          run mkdir -p "${TARGET_DIR}/.backups"
          run cp -r "$dest" "${TARGET_DIR}/.backups/${name}.${ts2}.$$"
          log "Backed up  ${dest}  →  ${TARGET_DIR}/.backups/${name}.${ts2}.$$"
        fi
      fi
      run rm -rf "$dest"
      run cp -r "$skill_dir" "$dest"
      log "Installed skill: ${name}"
      count=$((count + 1))
    done
    if [[ $count -eq 0 ]]; then
      warn "No valid skills found in ${skills_src_dir}"
    fi
  else
    warn "Skills source directory missing: ${skills_src_dir}"
  fi

  # ── 3. Plugin: db_init.ts ──────────────────────────────────────────
  local plug_src="${BUNDLE_DIR}/opencode/plugins/db_init.ts"
  local plug_dest="${TARGET_DIR}/plugins/db_init.ts"
  if [[ -f "$plug_src" ]]; then
    backup_file "$plug_dest"
    run cp "$plug_src" "$plug_dest"
    log "Installed plugin: db_init.ts"
  else
    warn "Missing: ${plug_src}"
  fi

  # ── 4b. Config loader plugin ────────────────────────────────────────
  local cfg_plug_src="${BUNDLE_DIR}/opencode/plugins/config_loader.ts"
  local cfg_plug_dest="${TARGET_DIR}/plugins/config_loader.ts"
  if [[ -f "$cfg_plug_src" ]]; then
    backup_file "$cfg_plug_dest"
    run cp "$cfg_plug_src" "$cfg_plug_dest"
    log "Installed plugin: config_loader.ts"
  else
    warn "Missing: ${cfg_plug_src}"
  fi

  # ── 4c. Schema ──────────────────────────────────────────────────────
  local schema_src="${BUNDLE_DIR}/opencode/schema/opencode-core-slim.schema.json"
  local schema_dest="${TARGET_DIR}/schema/opencode-core-slim.schema.json"
  if [[ -f "$schema_src" ]]; then
    backup_file "$schema_dest"
    run cp "$schema_src" "$schema_dest"
    log "Installed schema: opencode-core-slim.schema.json"
  else
    warn "Missing: ${schema_src}"
  fi

  # ── 4d. Default config template (no-clobber) ───────────────────────
  local tmpl_src="${BUNDLE_DIR}/templates/opencode-core-slim.default.json"
  local tmpl_dest="${TARGET_DIR}/opencode-core-slim.json"
  if [[ -f "$tmpl_src" ]]; then
    if [[ ! -f "$tmpl_dest" ]]; then
      run cp "$tmpl_src" "$tmpl_dest"
      log "Installed default config: opencode-core-slim.json"
    else
      log "Config exists, skipping: opencode-core-slim.json"
    fi
  else
    warn "Missing: ${tmpl_src}"
  fi

  # ── 5. Merge opencode.json ──────────────────────────────────────────
  local cfg_file="${TARGET_DIR}/opencode.json"
  log "Merging opencode.json …"

  if $DRY_RUN; then
    echo -e "${T_YELLOW}[dry-run]${T_RESET} would: write merge script → bun run → rm"
  else
    local merge_tmp="${TARGET_DIR}/.merge-tmp.mjs"
    cat > "$merge_tmp" <<'MERGESCRIPT'
import { readFileSync, writeFileSync, existsSync, mkdirSync } from "node:fs";
import { join } from "node:path";
const home = process.env.HOME;
const dir = join(home, ".config", "opencode");
const cfgPath = join(dir, "opencode.json");
mkdirSync(dir, { recursive: true });
// Note: `plugin` array is intentionally NOT in defaults.
// `opencode plugin <name> --global` (run later in install.sh) is the
// single source of truth for plugin entries — it both installs the
// npm module and updates this array. Setting it here would either be
// overwritten or cause duplicates on re-install.
const defaults = {
  "$schema": "https://opencode.ai/config.json",
  "default_agent": "build",
  "skills": { "paths": [join(home, ".config", "opencode", "skills")] },
  "agent": {}
};
let existing = {};
if (existsSync(cfgPath)) {
  try { existing = JSON.parse(readFileSync(cfgPath, "utf8")); } catch {}
}
const merged = { ...existing, ...defaults };
writeFileSync(cfgPath, JSON.stringify(merged, null, 2) + "\n");
MERGESCRIPT
    bun run "$merge_tmp" || die 3 "Failed to merge opencode.json"
    rm -f "$merge_tmp"
    success "Merged  ${cfg_file}"
  fi

  # ── 6. Minimal package.json ────────────────────────────────────────
  local pkg_file="${TARGET_DIR}/package.json"
  if [[ -f "$pkg_file" ]]; then
    log "package.json exists, skipping"
  else
    if $DRY_RUN; then
      echo -e "${T_YELLOW}[dry-run]${T_RESET} would: create ${pkg_file}"
    else
      printf '{"name":"opencode-core-slim","type":"module"}\n' > "$pkg_file"
      log "Created package.json"
    fi
  fi

  # ── 7a. Install bundle SDK dep via bun ───────────────────────────
  # The bundle's own plugins (opencode/plugins/db_init.ts,
  # config_loader.ts) import from @opencode-ai/plugin at runtime.
  # opencode CLI's `plugin` command is for external plugins, not for
  # SDK peer-deps, so we use bun add here. Idempotent: skips if
  # already present in node_modules.
  local node_mod="${TARGET_DIR}/node_modules"
  if [[ -d "${node_mod}/@opencode-ai/plugin" ]]; then
    log "@opencode-ai/plugin already installed, skipping"
  else
    run bash -c "cd '${TARGET_DIR}' && bun add @opencode-ai/plugin"
    if ! $DRY_RUN; then
      success "Installed @opencode-ai/plugin (bundle SDK peer-dep)"
    fi
  fi

  # ── 7b. Register external plugins via opencode CLI ───────────────
  # `opencode plugin <module> --global` both installs the npm module
  # (in opencode's own location) AND updates the `plugin:` array in
  # ~/.config/opencode/opencode.json. We do NOT touch that array in
  # the merge script — opencode CLI is the single source of truth.
  if ! command -v opencode &>/dev/null; then
    warn "Skipping plugin registration: opencode CLI not in PATH"
    warn "After installing opencode ≥1.17.x, run manually:"
    warn "  opencode plugin @tarquinen/opencode-dcp --global"
    warn "  opencode plugin opencode-mem --global"
  else
    local plugins=("@tarquinen/opencode-dcp" "opencode-mem")
    for plugin in "${plugins[@]}"; do
      run opencode plugin "$plugin" --global --force
      log "Registered plugin: ${plugin}"
    done
    if ! $DRY_RUN; then
      success "Registered ${#plugins[@]} external plugin(s) via opencode CLI"
    fi
  fi

  # ── 8. Plan DB ───────────────────────────────────────────────────────
  # Per-project: each worktree gets its own .opencode/data/plans.db.
  # Plugin auto-creates on first opencode start; no manual init needed.
  log "Plan DB is per-project (auto-created by plugin on first run)"

  # ── Done ────────────────────────────────────────────────────────────
  echo ""
  success "Install complete — bundle is ready in ${TARGET_DIR}/"
  echo ""
  log "Next steps:"
  log '  1. Restart opencode — plugin auto-initializes per-project DB at <worktree>/.opencode/data/plans.db'
  log '  2. (Optional) If you have an old plans.db at project root, run `bun run migrate:db` to move it.'
  log '  3. Plans are now project-scoped. Each worktree has its own plans.db. Use plan_files to link plans to source files.'
}

# ══════════════════════════════════════════════════════════════════════════
#  UNINSTALL
# ══════════════════════════════════════════════════════════════════════════
do_uninstall() {
  if ! $DRY_RUN; then
    echo ""
    warn "This will remove installed files from ${TARGET_DIR}/"
    read -r -p "  Continue? [y/N] " confirm
    if [[ ! "$confirm" =~ ^[Yy]$ ]]; then
      die 2 "Uninstall cancelled."
    fi
    echo ""
  fi

  local files=(
    "${TARGET_DIR}/agent/architect.md"
    "${TARGET_DIR}/agent/builder.md"
    "${TARGET_DIR}/agent/scout.md"
    "${TARGET_DIR}/agent/researcher.md"
    "${TARGET_DIR}/agent/tester.md"
    "${TARGET_DIR}/agent/qagent.md"
    "${TARGET_DIR}/plugins/db_init.ts"
    "${TARGET_DIR}/plugins/config_loader.ts"
    "${TARGET_DIR}/schema/opencode-core-slim.schema.json"
    "${TARGET_DIR}/opencode-core-slim.json"
  )

  local removed=0
  for f in "${files[@]}"; do
    if [[ -f "$f" ]]; then
      run rm "$f"
      log "Removed  ${f}"
      removed=$((removed + 1))
    fi
  done

  # Remove all installed skills (loop)
  for skill_dir in "${TARGET_DIR}/skills/"*/; do
    [[ -d "$skill_dir" ]] || continue
    run rm -rf "$skill_dir"
    log "Removed  ${skill_dir}"
    removed=$((removed + 1))
  done

  # Remove empty directories (best-effort)
  run rmdir "${TARGET_DIR}/schema"  2>/dev/null || true
  run rmdir "${TARGET_DIR}/scripts"  2>/dev/null || true
  run rmdir "${TARGET_DIR}/plugins"  2>/dev/null || true
  run rmdir "${TARGET_DIR}/tools"    2>/dev/null || true
  run rmdir "${TARGET_DIR}/skills"   2>/dev/null || true
  run rmdir "${TARGET_DIR}/agent"    2>/dev/null || true
  run rmdir "${TARGET_DIR}/.backups" 2>/dev/null || true

  if [[ $removed -gt 0 ]]; then
    echo ""
    success "Removed ${removed} file(s)."
  else
    log "Nothing to remove — no installed files found."
  fi

  echo ""
  warn "Manual cleanup may be needed for:"
  warn "  - \${TARGET_DIR}/opencode.json   (may contain other config)"
  warn "  - \${TARGET_DIR}/node_modules/"
  warn "  - \${TARGET_DIR}/package.json"
  warn "  - \${TARGET_DIR}/bun.lock"
  warn "  - Per-project plans.db at each worktree's .opencode/data/"
}

# ══════════════════════════════════════════════════════════════════════════
#  MAIN
# ══════════════════════════════════════════════════════════════════════════
if $UNINSTALL; then
  do_uninstall
else
  do_install
fi
