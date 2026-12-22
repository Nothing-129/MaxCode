#!/bin/bash
# Host-side, never called from a workflow. No daemon or shared runner.
set -euo pipefail
repo=Nothing-129/MaxCode
[[ $# == 1 && $1 =~ ^[0-9]+$ ]] || { echo 'Usage: bash electron/scripts/run-mac-tests.sh RUN_ID' >&2; exit 2; }
run=$1
lifecycle="$(git rev-parse --absolute-git-dir)/maxcode-vm/lifecycle.py"
[[ -f $lifecycle ]] || { echo 'Missing local isolated VM controller' >&2; exit 1; }
head=$(git rev-parse HEAD)
api="repos/$repo/actions/runs/$run"
source_ref=$(gh api "$api" --jq '[.path,.head_branch,.head_sha,.actor.login,.triggering_actor.login,.event] | join(":")')
case $source_ref in
  ".github/workflows/test.yml:main:$head:Nothing-129:Nothing-129:push"|".github/workflows/test.yml:main:$head:Nothing-129:Nothing-129:workflow_dispatch") ;;
  *) echo 'Expected the owner’s Test run on this main commit' >&2; exit 1 ;;
esac
failed=0
for mode in electron server packaged; do
  label="maxcode-test-$run-$mode"
  # Re-read the queue before each clone: a newer push may cancel this run.
  for attempt in {1..30}; do
    job=$(gh api "$api/jobs?per_page=100" --jq ".jobs[] | select(.labels == [\"$label\"]) | [.id,.status,.conclusion] | @tsv")
    [[ -n $job ]] && break
    [[ $(gh api "$api" --jq .status) != completed ]] || break
    sleep 5
  done
  [[ -n $job && $job != *$'\n'* ]] || { echo "Missing or ambiguous $label" >&2; exit 1; }
  read -r id status conclusion <<< "$job"
  if [[ $status == queued ]]; then
    echo "Starting $label ($id)"
    caffeinate -i python3 -u "$lifecycle" --job "$id"
    # A one-job runner can exit successfully even when its tests failed.
    for attempt in {1..20}; do
      conclusion=$(gh api "repos/$repo/actions/jobs/$id" --jq '.conclusion // empty')
      [[ -n $conclusion ]] && break
      sleep 3
    done
  fi
  echo "$label: ${conclusion:-$status}"
  case $conclusion in
    success) ;;
    failure|timed_out) failed=1 ;;
    *) exit 1 ;;
  esac
done
exit "$failed"
