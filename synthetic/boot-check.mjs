#!/usr/bin/env node
/**
 * Boot check: does each target's app finish booting in a real browser?
 *
 * WHY THIS IS NOT AN UPTIME CHECK
 * -------------------------------
 * A single-page app can answer HTTP 200 for the page and every asset while it
 * throws during start-up and never draws its first screen. A status-code
 * monitor reports that as healthy for the whole outage. So this opens each
 * target in headless Chromium and passes only when the app FINISHED BOOTING.
 *
 * WHAT IT ASSERTS, PER TARGET
 * ---------------------------
 *  1. The page answered with a status below 400.
 *  2. The first screen rendered (`mustSee` became visible).
 *  3. Where the app shows a spinner while it boots, the spinner went away
 *     (`spinnerGone`).
 *  4. Where the first screen draws without the API (`mustLoad`), the API also
 *     answered the page's own request with a list.
 *  5. No uncaught exception, and no console error outside the ignore list.
 *
 * THIS FILE, ITS LOGS AND ITS RUN HISTORY ARE PUBLIC
 * --------------------------------------------------
 * Targets are named by neutral labels. Where a target lives comes from the
 * environment and is never printed. Text that comes from a page or from
 * Playwright is never printed either: error messages, console messages, page
 * titles and selectors from the environment can all carry an address or a
 * name. Every line printed here is a fixed message plus, at most, a label, a
 * count, a status code, a duration, an error class from a fixed list, or a
 * Chromium network error code.
 *
 * To see the withheld detail, run this on your own machine with `--verbose`.
 * That flag is refused inside GitHub Actions.
 *
 * USAGE
 *   node boot-check.mjs --group portals
 *   node boot-check.mjs --group check-in [--selftest]
 *   node boot-check.mjs --group registration
 *   node boot-check.mjs --group portals --verbose      (your machine only)
 *
 * ENVIRONMENT
 *   BOOT_URL_ARRIVALS, BOOT_URL_SHOP, BOOT_URL_KDS, BOOT_URL_POS
 *                            addresses for the group "portals"
 *   BOOT_URL_CHECK_IN        address for the group "check-in"
 *   BOOT_URL_REGISTRATION    address for the group "registration"
 *   BOOT_SELECTOR_CHECK_IN   the element that proves the check-in screen drew
 *   BOOT_IGNORE_CHECK_IN     optional: one more console-noise pattern, check-in
 *   BOOT_CHECK_SELFTEST      "true" does the same as --selftest
 *   BOOT_CHECK_TIMEOUT_MS    optional, default 30000
 *
 * A target whose address is not set FAILS. A skipped target would pass while
 * checking nothing, and nobody would be told.
 */

import { chromium } from 'playwright';

const argv = process.argv.slice(2);
const IN_ACTIONS = process.env.GITHUB_ACTIONS === 'true';
const VERBOSE = argv.includes('--verbose');
const SELFTEST = argv.includes('--selftest') || process.env.BOOT_CHECK_SELFTEST === 'true';
const GROUP = argv.includes('--group') ? argv[argv.indexOf('--group') + 1] : '';
const TIMEOUT_MS = Number(process.env.BOOT_CHECK_TIMEOUT_MS || 30000);

// Third-party embeds and analytics that a visitor's own browser may block.
const THIRD_PARTY_NOISE = /googletagmanager|google-analytics|doubleclick|facebook\.net/i;

// Visit tracking. Only a target with `blockTracking` uses this: its page reports
// every visit as marketing traffic, and four robot visits an hour would skew
// those numbers. Matched requests get an empty answer and never leave the
// browser. The last entry is the page's own relay to an ad network.
const TRACKING = [
  /^https:\/\/([^/]+\.)?(googletagmanager|google-analytics|doubleclick|googleadservices|googlesyndication)\.(com|net)\//i,
  /^https:\/\/analytics\.google\.com\//i,
  /^https:\/\/www\.google\.[a-z.]+\/(ccm|rmkt|pagead|ads)\//i,
  /^https:\/\/([^/]+\.)?facebook\.(com|net)\//i,
  /^https:\/\/[^/]+\/api\/v1\/facebook-conversion\//i,
];

const TARGETS = [
  {
    name: 'arrivals',
    group: 'portals',
    urlEnv: 'BOOT_URL_ARRIVALS',
    // The first screen: the lookup form. Present only once the venue resolved.
    mustSee: 'input#ref',
    // The app decides which venue it serves from the host name. When that
    // lookup fails the page renders this instead, with 200 and no exception.
    mustNotSee: 'h1:has-text("No venue selected")',
    // A blocked error-reporting envelope is not a boot failure.
    ignore: /sentry|err-relay/i,
  },
  {
    name: 'shop',
    group: 'portals',
    urlEnv: 'BOOT_URL_SHOP',
    // Rendered only once the host resolved AND the storefront loaded, on every
    // venue. Never assert on a home-page section here: those are each venue's
    // own choice, and a venue that drops one turns the check red against a
    // shop that booted fine.
    mustSee: 'shop-footer',
    mustNotSee: 'h1:has-text("No shop here")',
    ignore: /sentry|err-relay/i,
  },
  {
    name: 'kds',
    group: 'portals',
    urlEnv: 'BOOT_URL_KDS',
    // The pairing page, the first screen of an unpaired tablet.
    mustSee: 'input#code',
    mustNotSee: 'h1:has-text("No kitchen here")',
    ignore: /sentry|err-relay/i,
  },
  {
    name: 'pos',
    group: 'portals',
    urlEnv: 'BOOT_URL_POS',
    // The pairing page, the first screen of an unpaired tablet.
    mustSee: 'input#code',
    mustNotSee: 'h1:has-text("No till here")',
    ignore: /sentry|err-relay/i,
  },
  {
    name: 'check-in',
    group: 'check-in',
    urlEnv: 'BOOT_URL_CHECK_IN',
    // The first-screen element is set from the environment for this target.
    mustSeeEnv: 'BOOT_SELECTOR_CHECK_IN',
    // THE load-bearing assertion for this app. Its header renders from the
    // template and stays visible when the boot handler throws, so "is the
    // header there" passes during an outage. The spinner is in the DOM and is
    // hidden only when boot completes.
    spinnerGone: 'mat-spinner',
    // A blocked error-reporting envelope is reported by --selftest, not here.
    ignore: /err-relay/i,
    ignoreEnv: 'BOOT_IGNORE_CHECK_IN',
    // This app answers `?__selftest=sentry` by sending one test event and
    // putting the outcome on `window.__sentrySelfTest`.
    selftest: true,
  },
  {
    name: 'registration',
    group: 'registration',
    urlEnv: 'BOOT_URL_REGISTRATION',
    mustSee: 'app-home',
    // This home page draws in full with no API at all, so seeing it proves only
    // that the app started. The app loads the session list on every page, and
    // that answer comes from the database. An empty list passes: it still took
    // a working database, and it is normal between seasons.
    mustLoad: /\/api\/v1\/sessions\/(\?|$)/,
    ignore: /sentry|err-relay/i,
    blockTracking: true,
  },
];

// Error classes that say what kind of failure it was and nothing else.
const KNOWN_ERROR_NAMES = new Set([
  'Error',
  'TypeError',
  'ReferenceError',
  'RangeError',
  'SyntaxError',
  'URIError',
  'EvalError',
  'AggregateError',
  'DOMException',
  'ChunkLoadError',
  'HttpErrorResponse',
  'TimeoutError',
]);

function errorName(err) {
  const name = err && typeof err.name === 'string' ? err.name : '';
  return KNOWN_ERROR_NAMES.has(name) ? name : 'Error';
}

function rawText(err) {
  return String(err && err.message ? err.message : err);
}

/** Count repeats: ['a', 'b', 'a'] -> 'a x2, b x1'. */
function tally(labels) {
  const counts = new Map();
  for (const label of labels) {
    counts.set(label, (counts.get(label) || 0) + 1);
  }
  return [...counts].map(([label, count]) => `${label} x${count}`).join(', ');
}

/** Chromium's two fixed resource-failure messages, reduced to their code. */
function consoleErrorKind(text) {
  const status = /the server responded with a status of (\d{3})\b/.exec(text);
  if (status) return `a resource answered HTTP ${status[1]}`;
  const net = /\bnet::(ERR_[A-Z0-9_]+)\b/.exec(text);
  if (net) return `a resource failed to load (${net[1]})`;
  return 'other console error (text withheld)';
}

function navigationFailure(err) {
  if (err && err.name === 'TimeoutError') {
    return `navigation timed out after ${TIMEOUT_MS} ms`;
  }
  const net = /\bnet::(ERR_[A-Z0-9_]+)\b/.exec(rawText(err));
  return net ? `navigation failed (${net[1]})` : 'navigation failed (detail withheld)';
}

/** Read one target's settings from the environment. Never prints them. */
function configure(target) {
  const problems = [];

  const url = (process.env[target.urlEnv] || '').trim();
  if (!url) {
    problems.push(`not configured: the secret ${target.urlEnv} is not set`);
  } else if (!/^https?:\/\/\S+$/i.test(url) || /[\u0000-\u001f\u007f]/.test(url) || !URL.canParse(url)) {
    problems.push(`not configured: the secret ${target.urlEnv} is not a web address`);
  }

  let mustSee = target.mustSee || '';
  if (target.mustSeeEnv) {
    mustSee = (process.env[target.mustSeeEnv] || '').trim();
    if (!mustSee) {
      problems.push(`not configured: the secret ${target.mustSeeEnv} is not set`);
    }
  }

  const ignore = [THIRD_PARTY_NOISE, target.ignore];
  const extra = target.ignoreEnv ? (process.env[target.ignoreEnv] || '').trim() : '';
  if (extra) {
    try {
      ignore.push(new RegExp(extra, 'i'));
    } catch {
      problems.push(`not configured: the secret ${target.ignoreEnv} is not a valid pattern`);
    }
  }

  return { url, mustSee, ignore, problems };
}

async function checkTarget(browser, target) {
  const config = configure(target);
  const result = { name: target.name, ok: false, failures: [], detail: [], note: '', ms: 0 };
  const fail = (message, detail) => {
    result.failures.push(message);
    if (detail) result.detail.push(`${message} -> ${detail}`);
  };

  if (config.problems.length) {
    result.failures.push(...config.problems);
    return result;
  }
  result.detail.push(`address -> ${config.url}`);

  const started = Date.now();
  const context = await browser.newContext();
  const page = await context.newPage();

  const pageErrors = [];
  const consoleErrors = [];
  page.on('pageerror', (err) => pageErrors.push(err));
  page.on('console', (msg) => {
    if (msg.type() !== 'error') return;
    const text = msg.text();
    if (!config.ignore.some((pattern) => pattern.test(text))) {
      consoleErrors.push(text);
    }
  });

  const selftest = SELFTEST && target.selftest;

  try {
    if (target.blockTracking) {
      await page.route(
        (url) => TRACKING.some((pattern) => pattern.test(url.href)),
        async (route) => {
          const origin = (await route.request().headerValue('origin')) || '*';
          await route.fulfill({
            status: 200,
            headers: { 'access-control-allow-origin': origin, 'access-control-allow-credentials': 'true' },
            body: '',
          });
        },
      );
    }

    // Listen before navigating, so an early answer is not missed.
    const loading = target.mustLoad
      ? page.waitForResponse((res) => target.mustLoad.test(res.url()), { timeout: TIMEOUT_MS }).catch(() => null)
      : null;

    const url = selftest ? config.url + (config.url.includes('?') ? '&' : '?') + '__selftest=sentry' : config.url;
    const response = await page.goto(url, { waitUntil: 'domcontentloaded', timeout: TIMEOUT_MS });

    if (!response || response.status() >= 400) {
      fail(`HTTP ${response ? response.status() : 'no response'}`);
    }

    try {
      await page.waitForSelector(config.mustSee, { state: 'visible', timeout: TIMEOUT_MS });
    } catch (err) {
      if (err && err.name !== 'TimeoutError') {
        fail('the first-screen selector could not be used (detail withheld)', rawText(err));
      } else {
        const unresolved = target.mustNotSee
          ? await page
              .locator(target.mustNotSee)
              .count()
              .catch(() => 0)
          : 0;
        fail(
          unresolved
            ? 'the tenant did not resolve: the app drew its "nothing here" screen (host unmapped, or the site lookup failed)'
            : `the first screen never appeared within ${TIMEOUT_MS} ms: the app mounted but never finished booting`,
          config.mustSee,
        );
      }
    }

    if (loading) {
      const answer = await loading;
      if (!answer) {
        fail(`the API never answered the page's data request within ${TIMEOUT_MS} ms`);
      } else if (!answer.ok()) {
        fail(`the API answered the page's data request with HTTP ${answer.status()}`);
      } else {
        const data = await answer.json().catch(() => null);
        const records = Array.isArray(data) ? data : data && data.results;
        if (!Array.isArray(records)) {
          fail("the API's answer to the page's data request was not a list");
        }
      }
    }

    if (target.spinnerGone) {
      try {
        await page.waitForSelector(target.spinnerGone, { state: 'hidden', timeout: TIMEOUT_MS });
      } catch {
        fail(`still loading after ${TIMEOUT_MS} ms (the spinner never cleared): the app mounted but never finished booting`);
      }
    }

    if (selftest) {
      const outcome = await page
        .waitForFunction(() => window.__sentrySelfTest, null, { timeout: TIMEOUT_MS })
        .then((handle) => handle.jsonValue())
        .catch(() => null);

      if (!outcome) {
        fail('error-reporting self-test never reported: the SDK did not initialise');
      } else if (!outcome.ok) {
        fail('error-reporting self-test FAILED to deliver (detail withheld)', JSON.stringify(outcome));
      } else {
        // An event id is 32 hex characters. Anything else is not printed.
        const id = typeof outcome.eventId === 'string' && /^[0-9a-f]{32}$/i.test(outcome.eventId) ? outcome.eventId : '';
        result.note = id ? `error-reporting self-test delivered, event ${id}` : 'error-reporting self-test delivered';
      }
    }

    if (pageErrors.length) {
      fail(`uncaught exception(s): ${tally(pageErrors.map(errorName))}`, pageErrors.map(rawText).join(' | '));
    }
    if (consoleErrors.length) {
      fail(`console error(s): ${tally(consoleErrors.map(consoleErrorKind))}`, consoleErrors.join(' | '));
    }
  } catch (err) {
    fail(navigationFailure(err), rawText(err));
  } finally {
    await context.close().catch(() => {});
  }

  result.ms = Date.now() - started;
  result.ok = result.failures.length === 0;
  return result;
}

/** Our own line number in a stack, so a crash can be found without its message. */
function ownLine(err) {
  const match = /boot-check\.mjs:(\d+):\d+/.exec(String(err && err.stack ? err.stack : ''));
  return match ? ` at line ${match[1]}` : '';
}

function crash(err) {
  console.log(`ERROR  the boot check itself crashed (${errorName(err)}${ownLine(err)}); detail withheld`);
  if (VERBOSE && !IN_ACTIONS) console.log(err);
  process.exit(2);
}

async function main() {
  if (VERBOSE && IN_ACTIONS) {
    console.log('ERROR  --verbose is refused inside GitHub Actions: this log is public.');
    process.exit(2);
  }

  const targets = TARGETS.filter((target) => target.group === GROUP);
  if (!targets.length) {
    const groups = [...new Set(TARGETS.map((target) => target.group))].join(', ');
    console.log(`ERROR  pass --group with one of: ${groups}`);
    process.exit(2);
  }

  // Every wait has its own timeout. This is the backstop for a hang none of
  // them covers, so a stuck run ends as a FAILURE, which alerts, and not as a
  // cancelled run, which does not.
  const waits = targets.reduce((sum, target) => sum + 2 + (target.spinnerGone ? 1 : 0) + (target.mustLoad ? 1 : 0) + (target.selftest ? 1 : 0), 0);
  const deadlineMs = waits * TIMEOUT_MS + 60000;
  setTimeout(() => {
    console.log(`ERROR  the check did not finish within ${Math.round(deadlineMs / 1000)} s and was stopped`);
    process.exit(1);
  }, deadlineMs).unref();

  let browser;
  try {
    browser = await chromium.launch();
  } catch (err) {
    // Playwright's launch error quotes paths and the browser's own stderr, so
    // it is reduced to the two causes worth telling apart.
    const text = rawText(err);
    let why = 'detail withheld';
    if (/Executable doesn't exist|playwright install/i.test(text)) {
      why = 'the browser is not installed';
    } else if (/shared libraries|missing dependencies|install-deps/i.test(text)) {
      why = 'the runner lacks system libraries the browser needs';
    }
    console.log(`ERROR  could not start the browser (${why})`);
    if (VERBOSE) console.log(text);
    process.exit(2);
  }

  let failed = 0;
  try {
    for (const target of targets) {
      const result = await checkTarget(browser, target);
      if (result.ok) {
        const note = result.note ? `  (${result.note})` : '';
        console.log(`PASS  ${result.name}  ${result.ms} ms${note}`);
      } else {
        failed += 1;
        console.log(`FAIL  ${result.name}`);
        for (const failure of result.failures) {
          console.log(`        - ${failure}`);
        }
        if (IN_ACTIONS) {
          console.log(`::error title=Boot check failed::${result.name}: ${result.failures.join('; ')}`);
        }
      }
      if (VERBOSE) {
        for (const line of result.detail) {
          console.log(`          detail: ${line}`);
        }
      }
    }
  } finally {
    await browser.close().catch(() => {});
  }

  console.log(`${targets.length - failed} passed, ${failed} failed`);
  process.exit(failed === 0 ? 0 : 1);
}

process.on('uncaughtException', crash);
process.on('unhandledRejection', crash);
main().catch(crash);
