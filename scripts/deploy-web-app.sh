#!/usr/bin/env bash
# deploy-web-app.sh - Atomic deployment of the PRISM Web Worker bundle (web-dist/*)
# and web/web-serve.ts to activ-2 (/home/infra-sj278/caisse-app) for https://app.caisse.bzh/.
#
# Defaults to --dry-run. Pass --apply to perform the remote backup, upload,
# caisse-app.service restart, HTTP 200 verification, and automatic rollback on failure.

set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ROOT_DIR="$(cd "${SCRIPT_DIR}/.." && pwd)"
WEB_DIST="${ROOT_DIR}/web-dist"
WEB_SERVE_SRC="${ROOT_DIR}/web/web-serve.ts"

APPLY=0
SKIP_BUILD=0
REMOTE_HOST="${CAISSE_WEB_HOST:-activ-2}"
REMOTE_DIR="${CAISSE_WEB_REMOTE_DIR:-/home/infra-sj278/caisse-app}"
SERVICE_NAME="${CAISSE_WEB_SERVICE:-caisse-app.service}"
APP_ORIGIN="${CAISSE_APP_ORIGIN:-https://app.caisse.bzh}"
SITE_ORIGIN="${CAISSE_SITE_ORIGIN:-https://caisse.bzh}"
ISSH_BIN="${ISSH_BIN:-}"

usage() {
  cat <<'EOF'
Usage: scripts/deploy-web-app.sh [options]

Options:
  --dry-run           Show planned deployment actions without touching the server (default)
  --apply             Perform backup, upload, service restart, and live verification
  --skip-build        Reuse existing web-dist/ instead of running build-web.mjs first
  --host <alias>      SSH host or issh alias (default: activ-2)
  -h, --help          Show this help message
EOF
}

while [[ $# -gt 0 ]]; do
  case "$1" in
    --dry-run)
      APPLY=0
      shift
      ;;
    --apply)
      APPLY=1
      shift
      ;;
    --skip-build)
      SKIP_BUILD=1
      shift
      ;;
    --host)
      [[ $# -ge 2 ]] || { echo "[deploy-web] Missing value for --host" >&2; exit 2; }
      REMOTE_HOST="$2"
      shift 2
      ;;
    -h|--help)
      usage
      exit 0
      ;;
    *)
      echo "[deploy-web] Unknown argument: $1" >&2
      usage >&2
      exit 2
      ;;
  esac
done

if [[ -z "${ISSH_BIN}" && -x "${ROOT_DIR}/../infra/dashboard/issh" ]]; then
  ISSH_BIN="${ROOT_DIR}/../infra/dashboard/issh"
fi

run_remote() {
  local cmd="$1"
  if [[ -n "${ISSH_BIN}" ]]; then
    "${ISSH_BIN}" "${REMOTE_HOST}" "${cmd}"
  else
    ssh "${REMOTE_HOST}" "${cmd}"
  fi
}

upload_file() {
  local src="$1"
  local dst="$2"
  if [[ -n "${ISSH_BIN}" ]]; then
    local cfg
    cfg="$("${ISSH_BIN}" --config)"
    scp -F "${cfg}" -q "${src}" "${REMOTE_HOST}:${dst}"
  else
    scp -q "${src}" "${REMOTE_HOST}:${dst}"
  fi
}

if [[ "${SKIP_BUILD}" -eq 0 ]]; then
  if [[ "${APPLY}" -eq 1 ]]; then
    echo "[deploy-web] Building web-dist/ with --relay-injects-bridge..."
    node "${ROOT_DIR}/scripts/build-web.mjs" --relay-injects-bridge
  else
    echo "[deploy-web] [dry-run] Would run: node scripts/build-web.mjs --relay-injects-bridge"
  fi
fi

REQUIRED_FILES=(
  "${WEB_SERVE_SRC}"
  "${WEB_DIST}/index.html"
  "${WEB_DIST}/caisse.json"
  "${WEB_DIST}/prism-web-worker.js"
  "${WEB_DIST}/web-bridge.js"
  "${WEB_DIST}/app.js"
  "${WEB_DIST}/aot-app.css"
  "${WEB_DIST}/sw.js"
  "${WEB_DIST}/manifest.webmanifest"
  "${WEB_DIST}/icon.png"
  "${WEB_DIST}/register-body.ttf"
  "${WEB_DIST}/register-heading.ttf"
  "${WEB_DIST}/register-mono.ttf"
)

MISSING=0
for f in "${REQUIRED_FILES[@]}"; do
  if [[ ! -f "${f}" ]]; then
    echo "[deploy-web] Missing artifact: ${f}" >&2
    MISSING=1
  fi
done

if [[ "${APPLY}" -eq 0 ]]; then
  echo "[deploy-web] DRY RUN (pass --apply to deploy)"
  echo "[deploy-web] Host: ${REMOTE_HOST} (transport: ${ISSH_BIN:-ssh/scp})"
  echo "[deploy-web] Remote directory: ${REMOTE_DIR}"
  echo "[deploy-web] Service: systemctl --user restart ${SERVICE_NAME}"
  echo "[deploy-web] Backup: ${REMOTE_DIR}/backup-deploy-<timestamp>/"
  echo "[deploy-web] Upload: web-dist/* -> ${REMOTE_DIR}/dist/, web-dist/web-bridge.js -> ${REMOTE_DIR}/web-bridge.js, web/web-serve.ts -> ${REMOTE_DIR}/web-serve.ts"
  echo "[deploy-web] Health checks (HTTP 200 required, auto-rollback on failure):"
  echo "  - ${APP_ORIGIN}/"
  echo "  - ${APP_ORIGIN}/caisse.json"
  echo "  - ${SITE_ORIGIN}/.well-known/assetlinks.json"
  if [[ "${MISSING}" -ne 0 && "${SKIP_BUILD}" -eq 1 ]]; then
    exit 1
  fi
  exit 0
fi

if [[ "${MISSING}" -ne 0 ]]; then
  echo "[deploy-web] Aborting: required build artifacts are missing." >&2
  exit 1
fi

TIMESTAMP="$(date -u +%Y%m%d-%H%M%S)"
BACKUP_DIR="${REMOTE_DIR}/backup-deploy-${TIMESTAMP}"
STAGE_DIR="${REMOTE_DIR}/.stage-deploy-${TIMESTAMP}"
BUNDLE_TAR="$(mktemp /tmp/caisse-web-dist-XXXXXX.tar.gz)"
trap 'rm -f "${BUNDLE_TAR}"' EXIT

tar -czf "${BUNDLE_TAR}" -C "${WEB_DIST}" .

echo "[deploy-web] Creating timestamped backup on ${REMOTE_HOST}: ${BACKUP_DIR}"
run_remote "set -euo pipefail
mkdir -p '${BACKUP_DIR}/dist' '${STAGE_DIR}/dist'
if [[ -d '${REMOTE_DIR}/dist' ]]; then cp -a '${REMOTE_DIR}/dist/.' '${BACKUP_DIR}/dist/'; fi
if [[ -f '${REMOTE_DIR}/web-serve.ts' ]]; then cp -a '${REMOTE_DIR}/web-serve.ts' '${BACKUP_DIR}/web-serve.ts'; fi
if [[ -f '${REMOTE_DIR}/web-bridge.js' ]]; then cp -a '${REMOTE_DIR}/web-bridge.js' '${BACKUP_DIR}/web-bridge.js'; fi"

echo "[deploy-web] Uploading web-dist/* and web/web-serve.ts..."
upload_file "${BUNDLE_TAR}" "${STAGE_DIR}/web-dist.tar.gz"
upload_file "${WEB_SERVE_SRC}" "${STAGE_DIR}/web-serve.ts"

rollback_remote() {
  echo "[deploy-web] ERROR: Health check failed! Rolling back from ${BACKUP_DIR}..." >&2
  run_remote "set -euo pipefail
if [[ -d '${BACKUP_DIR}/dist' ]]; then
  mkdir -p '${REMOTE_DIR}/dist'
  cp -a '${BACKUP_DIR}/dist/.' '${REMOTE_DIR}/dist/'
fi
if [[ -f '${BACKUP_DIR}/web-serve.ts' ]]; then
  cp -a '${BACKUP_DIR}/web-serve.ts' '${REMOTE_DIR}/web-serve.ts'
fi
if [[ -f '${BACKUP_DIR}/web-bridge.js' ]]; then
  cp -a '${BACKUP_DIR}/web-bridge.js' '${REMOTE_DIR}/web-bridge.js'
fi
rm -rf '${STAGE_DIR}'
systemctl --user restart '${SERVICE_NAME}'
systemctl --user is-active --quiet '${SERVICE_NAME}'"
  echo "[deploy-web] Rollback completed and ${SERVICE_NAME} is active." >&2
}

echo "[deploy-web] Activating staged files and restarting ${SERVICE_NAME}..."
if ! run_remote "set -euo pipefail
tar -xzf '${STAGE_DIR}/web-dist.tar.gz' -C '${STAGE_DIR}/dist'
mkdir -p '${REMOTE_DIR}/dist'
cp -a '${STAGE_DIR}/dist/.' '${REMOTE_DIR}/dist/'
cp -a '${STAGE_DIR}/dist/web-bridge.js' '${REMOTE_DIR}/web-bridge.js'
cp -a '${STAGE_DIR}/web-serve.ts' '${REMOTE_DIR}/web-serve.ts'
rm -rf '${STAGE_DIR}'
systemctl --user restart '${SERVICE_NAME}'
for _ in 1 2 3 4 5; do
  if systemctl --user is-active --quiet '${SERVICE_NAME}'; then
    exit 0
  fi
  sleep 1
done
exit 1"; then
  rollback_remote
  exit 1
fi

verify_url_200() {
  local url="$1"
  local code=""
  for _ in 1 2 3 4 5; do
    code="$(curl -sS -o /dev/null -w '%{http_code}' --max-time 10 "${url}" || true)"
    if [[ "${code}" == "200" ]]; then
      echo "[deploy-web] OK (HTTP 200): ${url}"
      return 0
    fi
    sleep 1
  done
  echo "[deploy-web] FAIL (HTTP ${code:-000}): ${url}" >&2
  return 1
}

echo "[deploy-web] Running live HTTP 200 health checks..."
if ! verify_url_200 "${APP_ORIGIN}/" \
  || ! verify_url_200 "${APP_ORIGIN}/caisse.json" \
  || ! verify_url_200 "${SITE_ORIGIN}/.well-known/assetlinks.json"; then
  rollback_remote
  exit 1
fi

echo "[deploy-web] Deployment verified successfully (backup retained at ${BACKUP_DIR})."
