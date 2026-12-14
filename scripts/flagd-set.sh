#!/usr/bin/env bash
# flagd-set.sh — flip an OTel demo feature flag via the flagd-ui HTTP API.
#
# Usage:
#   scripts/flagd-set.sh <flagName> <variant>     # turn a flag on/to a variant
#   scripts/flagd-set.sh <flagName> off           # turn it off
#   scripts/flagd-set.sh --list                   # list all flags + variants
#   scripts/flagd-set.sh --status                 # show currently-active flags
#   scripts/flagd-set.sh --all-off                # revert every flag to its off variant
#
# Examples:
#   scripts/flagd-set.sh paymentFailure 50%
#   scripts/flagd-set.sh kafkaQueueProblems 1sec
#   scripts/flagd-set.sh emailMemoryLeak 100x
#   scripts/flagd-set.sh paymentFailure off
#
# Uses the same Node.js version and flag handling as the APM eval harness.
# Set FLAGD_UI_URL in the environment or in the repo's .env file.
set -euo pipefail
case "${1:-}" in
  -h|--help|'') sed -n '1,18p' "$0"; exit 0 ;;
esac
script_dir="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
args=()
if [[ -z "${FLAGD_UI_URL:-}" && -f "$script_dir/../.env" ]]; then
  args+=("--env-file=$script_dir/../.env")
fi
exec node "${args[@]}" "$script_dir/flagd-set.mjs" "$@"
