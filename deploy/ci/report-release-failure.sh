#!/bin/bash
# Called last, only on failure. Never echo raw logs or guest-supplied text.
set -eu
case "$(cat "$1" 2>/dev/null || true)" in
    allowance) cause='environment failure (GitHub API allowance exhausted)' ;;
    github) cause='environment failure (GitHub 5xx)' ;;
    network) cause='environment failure (runner network)' ;;
    *) cause='product/test failure' ;;
esac
printf 'Hosted release cell failed — %s\n' "$cause" | tee -a "$GITHUB_STEP_SUMMARY"
