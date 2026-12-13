#!/bin/sh
set -eu

# Resolve image defaults last. Baking them into MAXCODE_* with ENV would
# hide explicit CODEG_* overrides from deployments created before the rename.
export MAXCODE_STATIC_DIR="${MAXCODE_STATIC_DIR:-${CODEG_STATIC_DIR:-/app/web}}"
export MAXCODE_DATA_DIR="${MAXCODE_DATA_DIR:-${CODEG_DATA_DIR:-/data}}"
export MAXCODE_PORT="${MAXCODE_PORT:-${CODEG_PORT:-3080}}"
export MAXCODE_HOST="${MAXCODE_HOST:-${CODEG_HOST:-0.0.0.0}}"
export MAXCODE_RESTART_DELAY_MS="${MAXCODE_RESTART_DELAY_MS:-${CODEG_RESTART_DELAY_MS:-2000}}"
case "${1:-}" in
  codeg-server|/usr/local/bin/codeg-server) shift; set -- maxcode-server "$@" ;;
  codeg-mcp|/usr/local/bin/codeg-mcp) shift; set -- maxcode-mcp "$@" ;;
esac
exec "$@"
