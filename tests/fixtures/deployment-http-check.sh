#!/bin/sh
set -eu
# shellcheck source=deploy/scripts/deployment-checks.sh
. "$1"
# shellcheck disable=SC2034 # Read by the sourced checks.
temporary_root=$2
deployment_checkpoint fixture-http
# shellcheck disable=SC2154 # Assigned when the trap runs.
trap 'status=$?; if [ "$status" -ne 0 ]; then deployment_report_failure "$status"; fi' EXIT
deployment_expect_body "$3" 'literal.[marker]'
