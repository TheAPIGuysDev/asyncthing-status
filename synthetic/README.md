# Boot checks

Three scheduled workflows open our front ends in a real browser and pass only
when the app has finished booting. An uptime check cannot see an app that
answers 200 and then fails to start. These are not part of Upptime and do not
appear on the status page.

| Workflow | Group | Target labels |
|---|---|---|
| `boot-check-portals.yml` | `portals` | `arrivals`, `shop`, `kds`, `pos` |
| `boot-check-check-in.yml` | `check-in` | `check-in` |
| `boot-check-registration.yml` | `registration` | `registration` |

All run `boot-check.mjs`. Each is scheduled four times an hour, but GitHub often
starts runs late or skips some, so allow for gaps of 40 minutes or more.

`registration` passes only when the home page drew and the API answered its
request for sessions, so it also fails when the API or its database is down. An
empty list passes, because that is normal between seasons. It blocks the page's visit tracking,
so these runs are not counted as marketing traffic.

## Everything here is public

This repository, its Actions logs and its run history can be read by anyone.

- Name a target by its label. Never write an address, a host name, or the name
  of a client or customer: not in code, comments, commit messages, branch
  names, pull requests or issues.
- Addresses come from secrets. So does any selector or pattern that would name
  somebody.
- The script prints fixed messages only. Text from a page or from Playwright
  (errors, console output, titles) can carry an address, so it is never
  printed. Do not add a `console.log` of an error message.
- No screenshots, traces or other artifacts are uploaded.

## Secrets

| Secret | Used for |
|---|---|
| `BOOT_URL_ARRIVALS`, `BOOT_URL_SHOP`, `BOOT_URL_KDS`, `BOOT_URL_POS` | addresses, group `portals` |
| `BOOT_URL_CHECK_IN` | address, group `check-in` |
| `BOOT_URL_REGISTRATION` | address of the home page, group `registration` |
| `BOOT_SELECTOR_CHECK_IN` | the element that proves the check-in screen drew |
| `BOOT_IGNORE_CHECK_IN` | optional: one more console-noise pattern for check-in |
| `SLACK_WEBHOOK_URL` | where alerts are posted |

A target whose address is missing fails. It is never skipped.

## Alerts

- `boot-check-notify.yml` posts a check's first failure, then a reminder every
  six hours while it stays red. A Slack post that is rejected fails that run.
- `announce-recovery.sh` posts once when a failing check passes again.
- `heartbeat.yml` reports an error to Sentry when any check has not finished
  a scheduled run for two hours (disabled, held, or failing before it starts),
  or when the notifier is disabled or missing. That Sentry monitor is shared
  with Upptime, so open the heartbeat's run log to see which one tripped.
- The notifier finds the checks by their `name:`. Rename a check and the
  notifier's list together, or failures stop being posted.

## Finding out why a check failed

The public log says which target failed and what kind of failure it was. For
the page's own error text, run the check on your own machine:

```
cd synthetic
npm install
npx playwright install chromium
BOOT_URL_POS='<address>' node boot-check.mjs --group portals --verbose
```

`--verbose` is refused inside GitHub Actions.

## Keeping Playwright current

`package.json` pins one exact Playwright version. Dependabot
(`.github/dependabot.yml`) proposes a newer one once it has been out for a
week. Nothing tests that pull request: the checks run on a schedule, not on
pull requests. The first scheduled runs after the merge are the test. If every
target fails at once right after a bump, revert it.

## Error-reporting self-test

Run **Boot check (check-in)** by hand with the self-test box ticked. It asks
the app to send one test event and passes only if the event was delivered.
