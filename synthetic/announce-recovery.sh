#!/usr/bin/env bash
# Posts one Slack message when a boot check passes after a failed scheduled run,
# so a quiet channel after a failure means "fixed" and not "the alarm died".
#
# Run as the last step of each boot check, on scheduled runs that passed. It is
# the other half of boot-check-notify.yml, which posts the failures. It lives in
# the check because that job is already running.
#
# Needs: GH_TOKEN (actions: read) and SLACK_WEBHOOK_URL. It never fails the
# check: a recovery nobody was told about is a warning on the run.
set -euo pipefail

# owner/repo/.github/workflows/<file>@<ref>  ->  <file>
workflow_file=${GITHUB_WORKFLOW_REF%%@*}
workflow_file=${workflow_file##*/}
runs="repos/${GITHUB_REPOSITORY}/actions/workflows/${workflow_file}/runs"

# The last scheduled run that passed or failed. This run is still in progress,
# so it is not in the list; a run cancelled by the concurrency group says
# nothing either way.
previous=$(gh api "${runs}?event=schedule&status=completed&per_page=10" \
  | jq -r '[.workflow_runs[]
            | select(.conclusion == "success" or .conclusion == "failure")][0].conclusion // "none"')
if [ "$previous" != "failure" ]; then
  echo "Previous scheduled run: ${previous}. Nothing to announce."
  exit 0
fi
if [ -z "${SLACK_WEBHOOK_URL:-}" ]; then
  echo "::warning::The check recovered but SLACK_WEBHOOK_URL is not set, so nobody was told."
  exit 0
fi

since=""
last_pass=$(gh api "${runs}?event=schedule&status=success&per_page=1" \
  --jq '.workflow_runs[0].created_at // empty')
if [ -n "$last_pass" ]; then
  since=$(printf ' It had not passed since %s UTC.' "$(date -u -d "$last_pass" '+%Y-%m-%d %H:%M')")
fi
text=$(printf ':white_check_mark: *%s* is passing again on `%s`.%s\n<%s/%s/actions/runs/%s|View run>' \
  "$GITHUB_WORKFLOW" "${GITHUB_REPOSITORY#*/}" "$since" "$GITHUB_SERVER_URL" "$GITHUB_REPOSITORY" "$GITHUB_RUN_ID")
payload=$(jq -n --arg text "$text" '{text: $text, mrkdwn: true}')
response=$(curl -sS --max-time 30 -X POST \
  -H 'Content-type: application/json' \
  --data "$payload" \
  "$SLACK_WEBHOOK_URL" || true)
echo "Slack response: ${response:-<empty>}"
if [ "$response" != "ok" ]; then
  echo "::warning::Slack rejected the recovery message (${response:-empty response})."
fi
