// MyHub Auto-Complete test. Drives myhub.user.js and the extension in myhub/ against myhub-mock.html,
// a page that mimics the task list and the seven-page renewal wizard as seen on the live site.
// Usage: node tests/myhub.test.js [userscript|extension|inject|all]   (default all, run in parallel)
// Needs Playwright with Chromium. CHROMIUM=/path/to/chrome overrides the browser.
'use strict';
const path = require('path');
const fs = require('fs');
const os = require('os');
const crypto = require('crypto');
const assert = require('assert');
const { chromium } = (() => { try { return require('playwright'); } catch (e) { return require('/opt/node-tools/node_modules/playwright'); } })();

const DIR = __dirname;
const MOCK = fs.readFileSync(path.join(DIR, 'myhub-mock.html'), 'utf8');
const USERSCRIPT = path.join(DIR, '..', 'myhub.user.js');
const EXT_SRC = path.join(DIR, '..', 'myhub');
const MYHUB = 'https://myhub.avepointonlineservices.com/';
const EXE = process.env.CHROMIUM;
const tmp = (p) => fs.mkdtempSync(path.join(os.tmpdir(), p));

/* What a full run over the mock tasks must produce. Team Zeta is unticked and must never be opened.
   Team Epsilon is refused on Membership ("at least 2 owners"): the run must pause there, not click on.
   fixed = the user assigned an owner and clicked Continue (completed); otherwise Resume once, then Skip task. */
const FULL = {
  total: 6,
  skippedNames: ['Team Beta: Interim Testing', 'Team Gamma 2024', 'Mystery Team', 'Team Delta'],
  pages: ['owners', 'members', 'spusers', 'spgroups', 'siteadmin', 'sharing', 'bc'],
  lines: ['  Workspace Owners -> Continue', '  Membership -> Continue', '  SharePoint (users) -> Continue',
    '  SharePoint (groups) -> Continue (x3)', '  Site admin -> Continue', '  Sharing Links -> Continue', '  Filling Business Context...'],
  submission: { task: 'Team Alpha 2024', dropdowns: ['Asia-Pacific', 'Asia East', 'Singapore', 'Consulting', 'Risk Consulting'],
    purpose: 'Work Collaboration', contentTypes: ['EY Business Data/Information', 'Client Data/Information', 'Client Owned Records'],
    classification: 'EY Confidential C3' },
};

function checkFull(st, logs, m, fixed) {
  try {
    assert.strictEqual(st.total, FULL.total); assert.strictEqual(st.completed, fixed ? 2 : 1); assert.strictEqual(st.skipped, fixed ? 4 : 5);
    assert.deepStrictEqual(st.skippedNames, FULL.skippedNames.concat(fixed ? [] : ['Team Epsilon']));
    assert.deepStrictEqual(m.submissions, [FULL.submission].concat(fixed ? [Object.assign({}, FULL.submission, { task: 'Team Epsilon' })] : []),
      'Business Context submitted with the configured answers, never for the unticked Team Zeta');
    // the SharePoint page ignores two clicks per task that reaches it; Membership refuses Team Epsilon once per
    // Continue (one from the script, one more after Resume); nothing else may happen
    const sp = ['sp-ignored', 'sp-ignored'];
    assert.deepStrictEqual(m.events, sp.concat(sp, fixed ? ['owner-error'].concat(sp) : ['owner-error', 'owner-error']),
      'no repeated Continue against a refusal, no Continue without a secondary owner, no rejected submit, no Yes to an unknown question');
    assert.ok(logs.includes('Leaving out 1 unticked: Team Zeta'), 'unticked task reported');
    assert.ok(!logs.some((l) => /Task \d+ of \d+: Team Zeta/.test(l)), 'unticked task never opened');
    assert.ok(logs.some((l) => /Membership: MyHub says "This group needs at least 2 owners\. Assign another owner to proceed\."\. Paused/.test(l)), 'refusal logged with its wording');
    assert.ok(logs.some((l) => (fixed ? /The page moved on, continuing/ : /Skip task pressed/).test(l)));
    assert.deepStrictEqual(m.visited.slice(0, 7), FULL.pages, 'all seven wizard pages in order');
    const i0 = logs.indexOf(FULL.lines[0]);
    assert.deepStrictEqual(logs.slice(i0, i0 + FULL.lines.length), FULL.lines, 'one log line per wizard page, in order');
    assert.ok(logs.includes('  Clicked Yes: Do you still need this team'), 'known intake question answered');
    assert.ok(logs.some((l) => /Secondary owner missing/.test(l)));
    assert.ok(logs.some((l) => /No intake question found, skipping\. Page "Team Gamma 2024", buttons: Close/.test(l)), 'diagnostics name the page');
    assert.ok(logs.some((l) => /Unknown intake question, not answering: "Does this team store client data\?/.test(l)), 'unknown question logged');
    assert.ok(logs.some((l) => /Submitted\./.test(l)) && logs.some((l) => /=== SUMMARY ===/.test(l)));
    assert.ok(logs.includes('    Dropdown 2: none of ASEAN | Asia East | All Regions found. Options: Europe West | Nordics'), 'dropdown miss lists the options');
    assert.ok(logs.some((l) => /Business Context incomplete \(dropdown 2, dropdown 3( missing)?\), not submitting/.test(l)), 'incomplete form never submitted');
  } catch (e) { e.message += '\n--- log ---\n' + logs.join('\n'); throw e; }
}

async function userscript() {
  const browser = await chromium.launch({ executablePath: EXE, args: ['--no-sandbox'] });
  try {
  const page = await browser.newPage({ viewport: { width: 1100, height: 800 } });
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  const mockFile = path.join(tmp('mh-us-'), 'mock.html');
  fs.writeFileSync(mockFile, MOCK);
  await page.goto('file://' + mockFile + '#/v2/todos');
  await page.addScriptTag({ path: USERSCRIPT });
  await page.waitForSelector('button:has-text("Start task")');
  await page.click('#mh-fab');
  assert.strictEqual(await page.locator('#mh-panel .tasks input').count(), 7, 'panel lists every task');
  await page.locator('#mh-panel .tasks label', { hasText: 'Team Zeta' }).locator('input').uncheck();
  await page.click('#mh-panel button.primary');
  await page.waitForFunction(() => /^Working: /.test(document.querySelector('#mh-panel .phase').textContent), null, { timeout: 15000 });
  // Team Epsilon: paused on the refusal, no further clicks; the user assigns an owner and clicks Continue
  await page.waitForFunction(() => window.MH.state().paused, null, { timeout: 420000 });
  assert.match(await page.textContent('#mh-panel .pause'), /MyHub stopped at Membership: "This group needs at least 2 owners/);
  await page.waitForTimeout(12000);
  assert.strictEqual(await page.evaluate(() => window.__mock.events.filter((e) => e === 'owner-error').length), 1, 'Continue is not clicked again while paused');
  await page.click('#mkowner');
  await page.click('#continue');
  await page.waitForFunction(() => window.MH.state().status === 'done', null, { timeout: 420000 });
  const st = await page.evaluate(() => window.MH.state());
  const m = await page.evaluate(() => window.__mock);
  checkFull(st, st.logs.map((l) => l.msg), m, true);
  assert.strictEqual(await page.textContent('#mh-panel .phase'), 'Finished.');
  assert.match(await page.textContent('#mh-panel .sum'), /Done 6\/6 \(2 done, 4 skipped\)/);
  assert.deepStrictEqual(errors, [], 'no page errors');
  } finally { await browser.close(); }
}

function extDir(stripContentScripts) {
  if (!stripContentScripts) return fs.realpathSync(EXT_SRC);
  const dir = fs.realpathSync(tmp('mh-ext-'));
  fs.cpSync(EXT_SRC, dir, { recursive: true });
  {   // simulate a tab opened before the extension was loaded: the popup must inject
    const mf = path.join(dir, 'manifest.json');
    const m = JSON.parse(fs.readFileSync(mf, 'utf8'));
    delete m.content_scripts;
    fs.writeFileSync(mf, JSON.stringify(m, null, 2));
  }
  return dir;
}
const extId = (dir) => [...crypto.createHash('sha256').update(dir).digest('hex').slice(0, 32)].map((c) => String.fromCharCode(97 + parseInt(c, 16))).join('');

async function extension(inject) {
  const ext = extDir(inject);
  const ctx = await chromium.launchPersistentContext(tmp('mh-udd-'), Object.assign(
    { headless: true, args: ['--no-sandbox', '--disable-extensions-except=' + ext, '--load-extension=' + ext] },
    EXE ? { executablePath: EXE } : { channel: 'chromium' }));
  try {
  await ctx.route(MYHUB + '**', (r) => r.fulfill({ status: 200, contentType: 'text/html', body: MOCK }));
  const releases = inject ? [] : [{ tag_name: 'eyetc-v1.0', html_url: 'https://example.invalid/other' }, { tag_name: 'myhub-v9.9', html_url: 'https://example.invalid/rel' }];
  await ctx.route('https://api.github.com/**', (r) => r.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(releases) }));
  const site = await ctx.newPage();
  await site.goto(MYHUB + (inject ? '?fast=1' : '') + '#/v2/todos');
  await site.waitForSelector('button:has-text("Start task")');

  const popup = await ctx.newPage();
  await popup.goto('chrome-extension://' + extId(ext) + '/popup.html');
  await popup.waitForFunction(() => document.getElementById('conn').textContent.trim() !== '');
  assert.match(await popup.textContent('#version'), /^v\d+\.\d+$/, 'installed version shown');
  if (inject) {
    await popup.waitForTimeout(500);
    assert.strictEqual(await popup.$eval('#update', (e) => e.style.display), 'none', 'no update bar without a newer release');
  } else {
    await popup.waitForFunction(() => document.getElementById('update').style.display === 'block', null, { timeout: 5000 });
    assert.match(await popup.textContent('#updateText'), /^v9\.9 is available \(installed v\d+\.\d+\)\. Run myhub-setup\.cmd/, 'newer release announced');
  }
  // opening the popup loads the page script when the tab has none, and lists the tasks with a tick box each
  await popup.waitForFunction((n) => document.querySelectorAll('#tasks input').length === n, inject ? 1 : 7, { timeout: 15000 });
  assert.match(await popup.textContent('#conn'), /Page script connected/);
  if (!inject) await popup.locator('#tasks label', { hasText: 'Team Zeta' }).locator('input').uncheck();
  await popup.click('#startBtn');
  await popup.waitForFunction(() => /Page script (connected|injected)\.|Could not|No MyHub/.test(document.getElementById('conn').textContent), null, { timeout: 15000 });
  assert.match(await popup.textContent('#conn'), /Page script connected/);
  await site.bringToFront();
  await popup.waitForFunction(() => /^Working: /.test(document.getElementById('progress').textContent), null, { timeout: 20000 });
  assert.strictEqual(await popup.$eval('#stopBtn', (b) => b.style.display), 'block');
  if (!inject) {
    // Team Epsilon: paused on the refusal. Resume clicks Continue once more, the refusal pauses it again, Skip task leaves it.
    const shown = () => popup.waitForFunction(() => document.getElementById('pauseBox').style.display === 'block', null, { timeout: 420000 });
    const errors = () => site.evaluate(() => window.__mock.events.filter((e) => e === 'owner-error').length);
    await shown();
    assert.match(await popup.textContent('#pauseText'), /MyHub stopped at Membership: "This group needs at least 2 owners/);
    assert.strictEqual(await popup.textContent('#progress'), 'Waiting for you.');
    await popup.waitForTimeout(12000);
    assert.strictEqual(await errors(), 1, 'Continue is not clicked again while paused');
    await popup.click('#resumeBtn');
    await site.waitForFunction(() => window.__mock.events.filter((e) => e === 'owner-error').length === 2, null, { timeout: 30000 });
    await popup.waitForFunction(() => document.getElementById('pauseBox').style.display === 'none', null, { timeout: 30000 }).catch(() => {});
    await shown();
    await popup.click('#skipBtn');
  }
  await popup.waitForFunction(() => /done|error/.test(document.getElementById('statusBox').className), null, { timeout: 420000 });

  const st = await popup.evaluate(() => chrome.storage.local.get(null));
  const logs = (st.logs || []).map((l) => l.msg);
  const m = await site.evaluate(() => window.__mock);
  assert.strictEqual(st.status, 'done');
  assert.strictEqual(st.running, false);
  if (inject) {
    assert.strictEqual(st.total, 1); assert.strictEqual(st.skipped, 1);
    assert.ok(logs.some((l) => /No intake question found/.test(l)));
  } else {
    checkFull(st, logs, m, false);
    assert.match(await popup.textContent('#summary'), /Completed 1\/6, skipped 5: Team Beta/);
    assert.deepStrictEqual(st.excluded, ['Team Zeta|Renew Microsoft 365 Group'], 'unticked task remembered');
  }
  assert.strictEqual(await popup.$eval('#startBtn', (b) => b.style.display), 'block');

  // stall warning and reset, with the page closed so nothing restarts
  await site.close();
  await popup.evaluate(() => chrome.storage.local.set({ running: true, heartbeat: Date.now() - 60000, phase: 'x' }));
  await popup.waitForFunction(() => /No activity for \d+s/.test(document.getElementById('progress').textContent), null, { timeout: 5000 });
  await popup.click('#resetLink');
  await popup.waitForFunction(() => document.getElementById('startBtn').style.display === 'block', null, { timeout: 5000 });
  } finally { await ctx.close(); }
}

const jobs = { userscript, extension: () => extension(false), inject: () => extension(true) };
const mode = process.argv[2] || 'all';
const names = mode === 'all' ? Object.keys(jobs) : [mode];
if (names.some((n) => !jobs[n])) { console.error('usage: node myhub.test.js [userscript|extension|inject|all]'); process.exit(2); }
Promise.all(names.map((n) => jobs[n]().then(
  () => console.log('PASS ' + n),
  (e) => { console.error('FAIL ' + n + ': ' + (e.stack || e)); process.exitCode = 1; },
))).then(() => { console.log(process.exitCode ? 'MYHUB TESTS FAILED' : 'MYHUB TESTS PASSED'); process.exit(process.exitCode || 0); });
