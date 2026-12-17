// ==UserScript==
// @name         MyHub Auto-Complete
// @namespace    https://github.com/therepos/extensions
// @version      3.4.0
// @description  Walk every MyHub renewal and confirmation task: answer Yes, Continue through the wizard, fill Business Context, Submit.
// @author       therepos
// @match        https://myhub.avepointonlineservices.com/*
// @run-at       document-idle
// @noframes
// @grant        none
// @updateURL    https://raw.githubusercontent.com/therepos/extensions/main/myhub.user.js
// @downloadURL  https://raw.githubusercontent.com/therepos/extensions/main/myhub.user.js
// ==/UserScript==

/* Install
 *   1. Install Tampermonkey or Violentmonkey (iPad: Userscripts app).
 *   2. Open the @downloadURL above, click Install.
 *
 * Use
 *   1. Open MyHub. Click MH (bottom-right).
 *   2. Tick Dry run to click through without submitting. Untick to submit for real.
 *   3. Untick the tasks to leave alone (for example a team you do not own). The choice is remembered.
 *   4. Start. Stop ends after the current step. Keep the tab open and in the foreground.
 *   5. When MyHub refuses a Continue with a message (such as "at least 2 owners"), the run pauses.
 *      Fix it on the page and click Continue there, or press Resume or Skip task in the panel.
 *
 * Notes
 *   Business Context answers and the intake questions it may answer Yes to are in CONFIG below.
 *   An unknown intake question is logged with its wording and the task is skipped, never answered.
 *   Each dropdown lists acceptable options in order of preference. When none is offered, the log shows
 *   the options that were, and the task is skipped instead of submitting an incomplete form.
 *   Run state is kept in localStorage so a page reload resumes the run.
 *   The panel shows the current step while it waits. A skipped task logs what was on the page
 *   (heading and buttons) so the reason is visible.
 *   A task is skipped when it has no or an unknown intake question, no Continue or Submit, no secondary owner,
 *   or when a wizard page stays put for 90 seconds. Continue is retried while a page loads.
 *   Same logic as the Edge extension in myhub/ (installed with myhub-setup.cmd), popup replaced by
 *   an in-page panel.
 */

(() => {
  'use strict';
  if (window.MH) return;

  const CONFIG = {
    // One list per dropdown, in order of preference: the first option present is picked, by exact text
    // first, then by an option that starts with the text. MyHub renamed ASEAN to Asia East in 2026.
    dropdowns: [['Asia-Pacific'], ['ASEAN', 'Asia East', 'All Regions'], ['Singapore', 'All Locations'], ['Consulting'], ['Risk Consulting']],
    purpose: 'Work Collaboration',
    contentTypes: ['EY Business Data/Information', 'Client Data/Information', 'Client Owned Records'],
    classification: 'EY Confidential C3',
    // Intake questions the script may answer Yes to. Any other question is logged and the task skipped.
    intake: ['Do you still need this team', 'Are you responsible for this team'],
    todos: '/v2/todos',
  };

  /* ================= state (survives reload) ================= */

  const KEY = 'mh.state';
  const load = () => { try { return JSON.parse(localStorage.getItem(KEY)) || {}; } catch { return {}; } };
  const save = (patch) => { const s = { ...load(), ...patch }; try { localStorage.setItem(KEY, JSON.stringify(s)); } catch {} return s; };
  const running = () => !!load().running;

  const listeners = [];
  const notify = () => listeners.forEach((fn) => fn());
  function log(msg, cls = '') {
    const s = load();
    const logs = (s.logs || []).concat({ msg, cls, ts: Date.now() }).slice(-150);
    save({ logs });
    console.log('[MyHub Auto] ' + msg);
    notify();
  }
  const setStatus = (patch) => { save(patch); notify(); };
  // One line per wizard page: repeated Continue clicks on the same page update the count in place.
  function logStep(label, n) {
    const prefix = '  ' + label + ' -> Continue';
    const msg = prefix + (n > 1 ? ' (x' + n + ')' : '');
    const logs = (load().logs || []).slice(-150);
    const last = logs[logs.length - 1];
    if (n > 1 && last && last.msg.startsWith(prefix)) logs[logs.length - 1] = { msg, cls: 'ok', ts: Date.now() };
    else logs.push({ msg, cls: 'ok', ts: Date.now() });
    save({ logs });
    console.log('[MyHub Auto] ' + msg);
    notify();
  }
  const phase = (text) => setStatus({ phase: text });

  /* ================= page helpers ================= */

  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const inPanel = (el) => !!el.closest('#mh-panel');
  const visible = (el) => !!el && el.offsetParent !== null;
  const buttons = () => [...document.querySelectorAll('button')].filter((b) => visible(b) && !inPanel(b));
  const findButton = (text) => { const all = buttons(); return all.find((b) => cleanText(b.innerText) === text) || all.find((b) => b.innerText.includes(text)) || null; };
  const isDisabled = (b) => !b || b.disabled || b.getAttribute('aria-disabled') === 'true' || b.classList.contains('is-disabled');
  const TASK_MS = 8 * 60000, DISABLED_MS = 90000, SAME_MS = 90000, PAUSE_MS = 15 * 60000;
  const pageHas = (text) => document.body.innerText.includes(text);   // panel lives outside body
  // The wizard's left column names every step on every page, so page checks ignore that step list:
  // pageText() returns the body text and the text of the smallest element that lists all six steps.
  const STEPS = ['Workspace Owners', 'Membership', 'SharePoint permissions', 'Site admin', 'Sharing Links', 'Business Context'];
  const listsSteps = (el) => {   // the renewal wizard's six steps, or the two-step confirm wizard
    const t = el.innerText || '';
    return STEPS.every((s) => t.includes(s)) || (t.includes('Workspace Owners') && t.includes('Business Context') && t.includes('Confirm whether'));
  };
  function pageText() {
    const body = document.body.innerText || '';
    let nav = listsSteps(document.body) ? document.body : null;
    while (nav) { const next = [...nav.children].find((c) => c.getClientRects().length && listsSteps(c)); if (!next) break; nav = next; }
    const t = nav && nav !== document.body ? nav.innerText || '' : '';
    return { body, nav: t && body.includes(t) ? t : '' };
  }
  const mainText = () => { const p = pageText(); return p.nav ? p.body.replace(p.nav, '') : p.body; };
  const mainHas = (text) => mainText().includes(text);
  const snapshot = () => mainText();

  function clickButton(text) {
    const b = findButton(text);
    if (!b) return false;
    b.scrollIntoView({ block: 'center' });
    b.click();
    return true;
  }

  const cleanText = (t) => (t || '')
    .replace(/[▶▷◀◁➕➖⭐⚠✔✖⏱⏰]|\uD83D[\uDC00-\uDFFF]|️|​| /g, '')
    .replace(/[^\x20-\x7E\xA0-\xFF]/g, '')
    .replace(/\s+/g, ' ').trim();

  const startButtons = () => buttons().filter((b) => b.innerText.includes('Start task'));

  // What is on screen, for the log when a step does not look as expected.
  const buttonTexts = () => [...new Set(buttons().map((b) => cleanText(b.innerText)).filter(Boolean))].slice(0, 10).join(' | ') || 'none';
  // Title of the current wizard page: the first line after the step list, else the first heading on the page.
  function headline() {
    const p = pageText();
    const after = p.nav ? p.body.slice(p.body.indexOf(p.nav) + p.nav.length).split('\n').map(cleanText) : [];
    const first = after.find((l) => l && !/guidance$/i.test(l));
    if (first) return first.slice(0, 80);
    const h = [...document.querySelectorAll('h1, h2, h3, [role="heading"]')].find((x) => visible(x) && !inPanel(x));
    return cleanText(h ? h.innerText : p.body.slice(0, 100)).slice(0, 80);
  }
  function alerts() {
    const els = [...document.querySelectorAll('[role="alert"], .ms-MessageBar, [class*="error" i]')].filter((e) => visible(e) && !inPanel(e));
    return cleanText(els.map((e) => e.innerText).join(' | ')).slice(0, 160);
  }
  const where = () => { const a = alerts(); return 'Page "' + headline() + '", buttons: ' + buttonTexts() + (a ? ', message: ' + a : ''); };

  function taskInfo(btn) {
    let el = btn.parentElement;
    for (let i = 0; i < 10 && el; i++) {
      const lines = (el.innerText || '').split('\n').map(cleanText)
        .filter((l) => l && l !== 'Start task' && !l.startsWith('Due on') && l !== '...');
      if (lines.length) return { name: lines[0], type: lines[1] || '' };
      el = el.parentElement;
    }
    return { name: 'Unknown', type: '' };
  }

  // Lines of text on the page, and the ones inside an alert, message bar or dialog.
  const pageLines = () => (document.body.innerText || '').split('\n').map(cleanText).filter(Boolean);
  const boxedLines = () => [...document.querySelectorAll('[role="alert"], [role="alertdialog"], [role="dialog"], .ms-MessageBar, [class*="error" i]')]
    .filter((e) => visible(e) && !inPanel(e)).flatMap((e) => (e.innerText || '').split('\n').map(cleanText)).filter(Boolean);
  const BLOCK_RE = /at least|must|required|cannot|can't|unable|error|invalid|not allowed|failed|needs? |please (add|select|assign|enter|provide|specify|choose)/i;
  // What MyHub answered to a Continue that did not move on: lines that were not on the page before the click
  // (base) and read like a refusal, or sit in an alert or dialog. Notes the page always shows are in base.
  function blocker(base) {
    const fresh = pageLines().filter((l) => !base.has(l));
    if (!fresh.length) return [];
    const boxed = new Set(boxedLines());
    return [...new Set(fresh.filter((l) => BLOCK_RE.test(l) || boxed.has(l)))];
  }
  const taskKey = (t) => t.name + '|' + t.type;
  const listTasks = () => { const seen = new Set(); return startButtons().map(taskInfo).filter((t) => !seen.has(taskKey(t)) && seen.add(taskKey(t))); };

  const secondaryOwnerOk = () =>
    !pageHas('Add the Secondary Workspace Owner to proceed') && !pageHas('Add Secondary Workspace Owner');

  async function gotoTodos() {
    if (!location.hash.includes('todos')) { location.hash = CONFIG.todos; await sleep(3000); }
  }

  // Poll pred() once a second until it returns something, showing the wait as the current phase.
  // Returns pred()'s value, null on timeout, 'stopped' when the user pressed Stop.
  async function waitFor(pred, ms, label) {
    const t0 = Date.now();
    for (;;) {
      if (!running()) return 'stopped';
      const r = pred();
      if (r) return r;
      if (Date.now() - t0 >= ms) return null;
      phase(label + ' (' + Math.round((Date.now() - t0) / 1000) + 's)');
      await sleep(1000);
    }
  }

  /* ================= Business Context form ================= */

  // Pick the first acceptable option of a dropdown: exact text first, then an option starting with the text.
  const matchOption = (texts, wanted) => {
    for (const w of wanted) { const i = texts.indexOf(w); if (i >= 0) return i; }
    for (const w of wanted) { const i = texts.findIndex((t) => t.startsWith(w)); if (i >= 0) return i; }
    return -1;
  };

  // { ok, picked, options }: options lists what the dropdown offered when nothing matched.
  async function fillCombo(index, wanted) {
    const inputs = document.querySelectorAll('input[role="combobox"]');
    if (index >= inputs.length) return { ok: false, options: [] };
    const inp = inputs[index];
    if (inp.value && matchOption([cleanText(inp.value)], wanted) >= 0) return { ok: true, picked: cleanText(inp.value) + ' (already set)' };
    const arrow = (inp.closest('.ms-ComboBox') || inp.parentElement)?.querySelector('button');
    if (!arrow) return { ok: false, options: [] };
    let options = [];
    for (let attempt = 0; attempt < 3; attempt++) {
      arrow.click();
      await sleep(1500);
      const opts = [...document.querySelectorAll('[role="option"]')];
      options = opts.map((o) => cleanText(o.innerText));
      const i = matchOption(options, wanted);
      if (i >= 0) { opts[i].click(); await sleep(2000); return { ok: true, picked: options[i] }; }
      document.body.click();
      await sleep(1000);
    }
    return { ok: false, options };
  }

  function pick(sel, match) {
    for (const input of document.querySelectorAll(sel)) {
      if (inPanel(input)) continue;
      if (match(input)) {
        if (!input.checked) { input.click(); input.dispatchEvent(new Event('change', { bubbles: true })); }
        return true;
      }
    }
    return false;
  }
  const clickRadio = (label) => pick('input[type="radio"]', (r) => (r.parentElement?.innerText?.trim() || '').startsWith(label));
  const clickCheckbox = (label) => pick('input[type="checkbox"]', (c) =>
    (c.name || '').includes(label) || (c.parentElement?.innerText?.trim() || '').startsWith(label));

  // Returns the fields it could not set. Nothing is submitted while that list is not empty.
  async function fillBusinessContext() {
    const problems = [];
    for (let i = 0; i < CONFIG.dropdowns.length; i++) {
      const wanted = CONFIG.dropdowns[i];
      phase('Business Context: dropdown ' + (i + 1) + ' of ' + CONFIG.dropdowns.length);
      let found = false;
      for (let w = 0; w < 10; w++) {
        if (document.querySelectorAll('input[role="combobox"]').length > i) { found = true; break; }
        await sleep(1500);
      }
      if (!found) { log('    Dropdown ' + (i + 1) + ': did not appear.', 'fail'); problems.push('dropdown ' + (i + 1) + ' missing'); break; }
      const r = await fillCombo(i, wanted);
      if (r.ok) log('    Dropdown ' + (i + 1) + ': ' + r.picked, 'ok');
      else { log('    Dropdown ' + (i + 1) + ': none of ' + wanted.join(' | ') + ' found. Options: ' + (r.options.join(' | ') || 'none'), 'fail'); problems.push('dropdown ' + (i + 1)); }
      await sleep(2500);
    }
    await sleep(1000);
    const p = clickRadio(CONFIG.purpose); log('    Purpose: ' + CONFIG.purpose + (p ? '' : ' (not found)'), p ? 'ok' : 'fail'); if (!p) problems.push('purpose'); await sleep(500);
    for (const ct of CONFIG.contentTypes) { const c = clickCheckbox(ct); log('    Content: ' + ct + (c ? '' : ' (not found)'), c ? 'ok' : 'fail'); if (!c) problems.push('content'); await sleep(300); }
    const k = clickRadio(CONFIG.classification); log('    Classification: ' + CONFIG.classification + (k ? '' : ' (not found)'), k ? 'ok' : 'fail'); if (!k) problems.push('classification');
    await sleep(2000);
    return problems;
  }

  /* ================= one task ================= */

  // Most specific phrases first; all checks are on the content column, not the step list.
  function stepLabel(step) {
    if (mainHas('Membership renewal')) return 'Membership';
    if (mainHas('users with direct access')) return 'SharePoint (users)';
    if (mainHas('SharePoint permissions (groups)')) return 'SharePoint (groups)';
    if (mainHas('Workspace Owners renewal') || mainHas('Change Workspace Owners') || mainHas('Confirm or change')) return 'Workspace Owners';
    if (mainHas('Site admin')) return 'Site admin';
    if (mainHas('Sharing Links')) return 'Sharing Links';
    if (mainHas('Business Context')) return 'Business Context';
    if (mainHas('SharePoint permissions')) return 'SharePoint';
    if (mainHas('Workspace Owners')) return 'Workspace Owners';
    if (mainHas('Membership')) return 'Membership';
    return headline() || 'Step ' + (step + 1);
  }

  const intakeMarker = () => pageHas('Required intake question') || CONFIG.intake.some((q) => pageHas(q));
  const knownIntake = () => CONFIG.intake.find((q) => pageHas(q)) || '';
  // The question shown under the "Required intake question" badge, for the log.
  function intakeText() {
    const lines = mainText().split('\n').map(cleanText).filter(Boolean);
    const i = lines.findIndex((l) => /Required intake question/i.test(l));
    return (i >= 0 ? lines.slice(i + 1, i + 3) : lines.filter((l) => /\?$/.test(l)).slice(0, 2)).join(' ').slice(0, 160);
  }
  const wizardButton = () => (findButton('Submit') ? 'submit' : findButton('Continue') ? 'continue' : null);

  // MyHub refused a Continue with a message. Wait for the user, who fixes it and clicks Continue on the page
  // ('moved'), or presses Resume ('retry') or Skip task ('skip') in the panel. Also 'left', 'timeout', 'stopped'.
  async function waitForUser(label, said) {
    const text = said.join(' ').slice(0, 200);
    log('  ' + label + ': MyHub says "' + text + '". Paused: fix it on the page and click Continue there, or press Resume or Skip task.', 'warn');
    setStatus({ paused: { step: label, msg: text }, resume: '' });
    const t0 = Date.now();
    let gone = 0;
    try {
      for (;;) {
        const d = load();
        if (!d.running) return 'stopped';
        if (d.resume) { save({ resume: '' }); if (d.resume !== 'skip') log('  Resume pressed, trying Continue again.', 'info'); return d.resume === 'skip' ? 'skip' : 'retry'; }
        const wb = wizardButton();
        gone = wb ? 0 : gone + 1;
        if (gone > 5) return 'left';
        if (wb === 'submit' || (wb && stepLabel(0) !== label)) { log('  The page moved on, continuing.', 'ok'); return 'moved'; }
        if (Date.now() - t0 > PAUSE_MS) return 'timeout';
        phase('Waiting for you on ' + label);
        await sleep(1000);
      }
    } finally { setStatus({ paused: null }); }
  }

  /* returns true = completed, false = skipped, null = stopped */
  async function processTask(name, dryRun) {
    log('Processing: ' + name, 'info');

    let yes = 0;
    for (let i = 0; i < 3; i++) {
      const got = await waitFor(() => (intakeMarker() && findButton('Yes') ? 'intake' : wizardButton()), i ? 5000 : 12000, 'Waiting for the task to open');
      if (got === 'stopped') return null;
      if (got !== 'intake') break;
      const q = knownIntake();
      if (!q) {
        log('  Unknown intake question, not answering: "' + (intakeText() || '?') + '". Add it to CONFIG.intake if Yes is the right answer.', 'warn');
        clickButton('Cancel');
        return false;
      }
      clickButton('Yes'); yes++;
      log('  Clicked Yes: ' + q, 'ok');
      await sleep(1500);
    }
    if (!yes) { log('  No intake question found, skipping. ' + where(), 'warn'); return false; }

    // Steps are bounded by time, not by count: a page may need several Continue clicks while it loads.
    let t0 = Date.now();
    let label = '', clicks = 0, sameSince = 0, steps = 0, base = new Set(), holdBase = false;
    for (;;) {
      if (Date.now() - t0 > TASK_MS) { log('  Task is taking more than ' + Math.round(TASK_MS / 60000) + ' minutes, giving up. ' + where(), 'fail'); clickButton('Cancel'); return false; }
      const got = await waitFor(wizardButton, 15000, 'Waiting for wizard step ' + (steps + 1));
      if (got === 'stopped') return null;
      if (!got) { log('  Step ' + (steps + 1) + ': no Submit or Continue after 15s. ' + where(), 'fail'); return false; }

      if (got === 'submit') {
        if (pageHas('Business Context')) {
          log('  Filling Business Context...', 'info');
          const problems = await fillBusinessContext();
          if (problems.length) {
            log('  Business Context incomplete (' + problems.join(', ') + '), not submitting. Fix CONFIG and run again.', 'fail');
            clickButton('Cancel');
            return false;
          }
          log('  Business Context filled.', 'ok');
          await sleep(1000);
        }
        if (dryRun) { log('  [DRY RUN] Would click Submit. Clicking Cancel.', 'warn'); clickButton('Cancel'); return true; }
        const before = snapshot();
        phase('Submitting');
        clickButton('Submit');
        const moved = await waitFor(() => (snapshot() !== before ? 'changed' : null), 10000, 'Waiting for the submit to go through');
        if (moved === 'stopped') return null;
        if (!moved) { log('  Submit did not go through. ' + where(), 'fail'); clickButton('Cancel'); return false; }
        log('  Submitted.', 'ok');
        return true;
      }

      if (stepLabel(steps) === 'Workspace Owners' && !secondaryOwnerOk()) {
        log('  Secondary owner missing, skipping task.', 'warn');
        clickButton('Cancel');
        return false;
      }

      const cur = stepLabel(steps);
      if (isDisabled(findButton('Continue'))) {
        const en = await waitFor(() => (findButton('Submit') ? 'submit' : !isDisabled(findButton('Continue')) ? 'enabled' : null),
          DISABLED_MS, cur + ': Continue is disabled, waiting for the page to finish');
        if (en === 'stopped') return null;
        if (!en) { log('  ' + cur + ': Continue stayed disabled for ' + Math.round(DISABLED_MS / 1000) + 's. ' + where(), 'fail'); clickButton('Cancel'); return false; }
        if (en === 'submit') continue;
      }
      if (cur !== label) { label = cur; clicks = 0; sameSince = Date.now(); steps++; }
      clicks++;
      if (clicks > 1 && Date.now() - sameSince > SAME_MS) { log('  Still on ' + label + ' after ' + clicks + ' clicks. ' + where(), 'fail'); clickButton('Cancel'); return false; }
      if (steps > 40) { log('  More than 40 wizard steps, giving up. ' + where(), 'fail'); clickButton('Cancel'); return false; }

      const before = snapshot();
      if (!holdBase) base = new Set(pageLines());   // after Resume the message is still up: keep the older base
      holdBase = false;
      clickButton('Continue');
      logStep(label, clicks);
      const moved = await waitFor(() => (snapshot() !== before ? 'changed' : null), 8000, 'Waiting for the next step');
      if (moved === 'stopped') return null;
      await sleep(moved ? 500 : 1500);

      // Same page and a new message: MyHub refused the Continue. Hand over to the user instead of clicking again.
      const said = wizardButton() === 'continue' && stepLabel(steps) === label ? blocker(base) : [];
      if (said.length) {
        const p0 = Date.now();
        const r = await waitForUser(label, said);
        if (r === 'stopped') return null;
        if (r === 'left') { log('  The task was closed, skipping it.', 'warn'); return false; }
        if (r === 'skip' || r === 'timeout') {
          log(r === 'skip' ? '  Skip task pressed.' : '  No answer for ' + Math.round(PAUSE_MS / 60000) + ' minutes, skipping the task.', 'warn');
          clickButton('Cancel');
          return false;
        }
        t0 += Date.now() - p0; sameSince = Date.now(); clicks = 0; holdBase = r === 'retry';
      }
    }
  }

  /* ================= main loop ================= */

  let loopActive = false;

  async function run() {
    if (loopActive || !running()) return;
    loopActive = true;
    const dryRun = !!load().dryRun;
    let completed = 0, skipped = 0, total = 0;
    const skippedNames = [];
    const attempted = new Set();
    const excluded = new Set(load().excluded || []);   // tasks unticked in the panel

    try {
      log('=== MyHub Auto-Complete ===' + (dryRun ? ' (DRY RUN)' : ''), 'info');
      phase('Opening the task list');
      await gotoTodos();
      const first = await waitFor(() => (startButtons().length ? 'ok' : null), 30000, 'Loading the task list');
      if (first === 'stopped') { log('Stopped by user.', 'warn'); return; }
      if (!first) { log('No "Start task" button after 30s. ' + where(), 'warn'); return; }

      const mine = listTasks().filter((t) => !excluded.has(taskKey(t)));
      const left = listTasks().filter((t) => excluded.has(taskKey(t)));
      total = mine.length;
      log('Found ' + total + ' task(s) to run: ' + mine.slice(0, 3).map((t) => t.name).join(', ') + (total > 3 ? ', ...' : ''), 'info');
      if (left.length) log('Leaving out ' + left.length + ' unticked: ' + left.map((t) => t.name).join(', '), 'info');
      setStatus({ status: 'running', completed: 0, skipped: 0, skippedNames: [], total });
      if (!total) { log('No ticked task on the list.', 'warn'); return; }

      let n = 0;
      while (running()) {
        await gotoTodos();
        const ready = await waitFor(() => (startButtons().length ? 'ok' : null), 15000, 'Loading the task list');
        if (ready === 'stopped') break;
        if (!ready) { log('All tasks processed.', 'ok'); break; }

        let target = null, info = null;
        for (const b of startButtons()) {
          const t = taskInfo(b);
          const key = taskKey(t);
          if (!excluded.has(key) && !attempted.has(key)) { attempted.add(key); target = b; info = t; break; }
        }
        if (!target) { log('All ticked tasks have been attempted.', 'info'); break; }

        n++;
        log('--- Task ' + n + ' of ' + total + ': ' + info.name + ' (' + info.type + ') ---', 'info');
        phase('Opening task ' + n + ': ' + info.name);
        target.scrollIntoView({ block: 'center' });
        target.click();
        await sleep(2000);

        let result;
        try { result = await processTask(info.name, dryRun); }
        catch (e) { log('  Error: ' + e.message, 'fail'); result = false; }
        if (result === null) { log('Stopped by user.', 'warn'); break; }
        if (result) { completed++; log('  Task ' + n + ': COMPLETED', 'ok'); }
        else { skipped++; skippedNames.push(info.name); log('  Task ' + n + ': SKIPPED', 'warn'); }
        setStatus({ completed, skipped, skippedNames });

        phase('Returning to the task list');
        await sleep(1500);
        location.hash = CONFIG.todos;
        await sleep(2500);
      }

      log('=== SUMMARY === Completed ' + completed + ' of ' + total + (skipped ? ', skipped ' + skipped : ''), completed ? 'ok' : 'warn');
      skippedNames.forEach((s) => log('  - ' + s, 'warn'));
    } catch (e) {
      log('Stopped with an error: ' + (e && e.message || e), 'fail');
    } finally {
      setStatus({ status: 'done', running: false, paused: null, resume: '', completed, skipped, skippedNames, total, phase: 'Finished' });
      loopActive = false;
    }
  }

  function start(dryRun) {
    save({ running: true, dryRun, status: 'running', paused: null, resume: '', logs: [], completed: 0, skipped: 0, skippedNames: [], total: 0, phase: 'Starting' });
    run();
  }
  const stop = () => { save({ running: false }); };

  window.MH = { CONFIG, start, stop, state: load, run, processTask, fillBusinessContext, listTasks, blocker };

  /* ================= in-page panel ================= */

  const CSS = `
#mh-fab { position: fixed; right: 16px; bottom: 16px; z-index: 2147483646; font: 600 12px system-ui, sans-serif;
  padding: 8px 12px; border-radius: 20px; border: 1px solid #dadce0; background: #fff; color: #1a73e8;
  cursor: pointer; box-shadow: 0 2px 8px rgba(0,0,0,.2); }
#mh-panel { position: fixed; right: 16px; bottom: 56px; z-index: 2147483647; width: 360px; box-sizing: border-box;
  padding: 14px; border: 1px solid #dadce0; border-radius: 10px; background: #fff; color: #1f1f1f;
  box-shadow: 0 4px 16px rgba(0,0,0,.25); font: 13px/1.45 system-ui, sans-serif; text-align: left; }
#mh-panel h1 { font-size: 14px; margin: 0 0 2px; }
#mh-panel .sub { color: #5f6368; font-size: 11px; margin-bottom: 10px; }
#mh-panel button { font: inherit; padding: 7px 12px; border-radius: 6px; border: 1px solid #dadce0;
  background: #fff; color: #1f1f1f; cursor: pointer; }
#mh-panel button:hover:not(:disabled) { background: #f1f3f4; }
#mh-panel button:disabled { opacity: .45; cursor: default; }
#mh-panel button.primary { border-color: #1a73e8; color: #1a73e8; font-weight: 600; }
#mh-panel .row { display: flex; gap: 6px; margin: 8px 0; align-items: center; }
#mh-panel label { font-size: 12px; display: flex; gap: 6px; align-items: center; cursor: pointer; }
#mh-panel .phase { margin-top: 8px; font-size: 12px; font-weight: 600; color: #1a73e8; min-height: 16px; }
#mh-panel .phase.fail { color: #d93025; }
#mh-panel .log { margin-top: 8px; font: 11px/1.5 ui-monospace, monospace; max-height: 220px; overflow: auto;
  border: 1px solid #e8eaed; border-radius: 6px; padding: 6px 8px; white-space: pre-wrap; }
#mh-panel .log .ok { color: #188038; } #mh-panel .log .warn { color: #b06000; } #mh-panel .log .fail { color: #d93025; }
#mh-panel .sum { margin-top: 8px; font-size: 12px; color: #5f6368; }
#mh-panel .tasks { max-height: 120px; overflow: auto; border: 1px solid #e8eaed; border-radius: 6px; padding: 6px 8px; margin: 8px 0; }
#mh-panel .tasks .head { font-size: 11px; color: #5f6368; margin-bottom: 4px; }
#mh-panel .pause { margin-top: 8px; padding: 8px; border-radius: 6px; background: #fff7e6; border: 1px solid #f5c26b; font-size: 12px; }
#mh-panel [hidden] { display: none !important; }
`;

  const el = (tag, attrs = {}, text) => {
    const n = document.createElement(tag);
    Object.entries(attrs).forEach(([k, v]) => (k === 'class' ? (n.className = v) : n.setAttribute(k, v)));
    if (text != null) n.textContent = text;
    return n;
  };

  function buildPanel() {
    const style = el('style'); style.textContent = CSS;
    const fab = el('button', { id: 'mh-fab', type: 'button' }, 'MH');
    const panel = el('div', { id: 'mh-panel', hidden: '' });

    const dry = el('input', { type: 'checkbox', id: 'mh-dry' });
    const dryLabel = el('label', { for: 'mh-dry' }); dryLabel.append(dry, 'Dry run (click through, do not Submit)');
    const startBtn = el('button', { type: 'button', class: 'primary' }, 'Start');
    const stopBtn = el('button', { type: 'button', disabled: '' }, 'Stop');
    const phaseBox = el('div', { class: 'phase' });
    const logBox = el('div', { class: 'log' });
    const sum = el('div', { class: 'sum' });
    const dryRow = el('div', { class: 'row' }); dryRow.append(dryLabel);
    const tasksBox = el('div', { class: 'tasks', hidden: '' });
    const pauseText = el('div');
    const resumeBtn = el('button', { type: 'button', class: 'primary' }, 'Resume');
    const skipBtn = el('button', { type: 'button' }, 'Skip task');
    const pauseRow = el('div', { class: 'row' }); pauseRow.append(resumeBtn, skipBtn);
    const pauseBox = el('div', { class: 'pause', hidden: '' }); pauseBox.append(pauseText, pauseRow);
    const row = el('div', { class: 'row' }); row.append(startBtn, stopBtn);
    panel.append(el('h1', {}, 'MyHub Auto-Complete'), el('div', { class: 'sub' }, 'Renewal and confirmation tasks · userscript v3.4.0'),
      dryRow, tasksBox, row, phaseBox, pauseBox, logBox, sum);
    document.documentElement.append(style, fab, panel);

    // The tasks on the page with a tick box each; unticked ones are remembered and left alone.
    function renderTasks() {
      const tasks = listTasks();
      const out = new Set(load().excluded || []);
      tasksBox.hidden = !tasks.length;
      tasksBox.replaceChildren(el('div', { class: 'head' }, 'Run on (untick to leave a task alone)'), ...tasks.map((t) => {
        const box = el('input', { type: 'checkbox', 'data-key': taskKey(t) });
        box.checked = !out.has(taskKey(t));
        box.disabled = !!load().running;
        box.onchange = () => save({ excluded: [...tasksBox.querySelectorAll('input')].filter((b) => !b.checked).map((b) => b.getAttribute('data-key')) });
        const label = el('label'); label.append(box, t.name + (t.type ? ' · ' + t.type : ''));
        return label;
      }));
    }
    fab.onclick = () => { panel.hidden = !panel.hidden; if (!panel.hidden) renderTasks(); };

    function render() {
      const s = load();
      const on = !!s.running;
      startBtn.disabled = on; stopBtn.disabled = !on; dry.disabled = on;
      tasksBox.querySelectorAll('input').forEach((b) => { b.disabled = on; });
      pauseBox.hidden = !(on && s.paused);
      pauseText.textContent = s.paused ? 'MyHub stopped at ' + s.paused.step + ': "' + s.paused.msg + '". Fix it on the page and click Continue there, or:' : '';
      const last = (s.logs || []).slice(-1)[0];
      phaseBox.textContent = on ? 'Working: ' + (s.phase || 'starting') : s.status === 'done' ? 'Finished.' : '';
      phaseBox.className = 'phase' + (!on && last && last.cls === 'fail' ? ' fail' : '');
      logBox.replaceChildren(...(s.logs || []).map((l) => el('div', { class: l.cls || '' }, l.msg)));
      logBox.scrollTop = logBox.scrollHeight;
      const done = (s.completed || 0) + (s.skipped || 0);
      sum.textContent = s.total ? (on ? 'Progress ' : 'Done ') + done + '/' + s.total + ' (' + (s.completed || 0) + ' done, ' + (s.skipped || 0) + ' skipped)' : '';
    }
    listeners.push(render);
    dry.checked = !!load().dryRun;
    render();

    startBtn.onclick = () => start(dry.checked);
    resumeBtn.onclick = () => { save({ resume: 'retry' }); };
    skipBtn.onclick = () => { save({ resume: 'skip' }); };
    stopBtn.onclick = () => { stop(); log('Stopping after the current step...', 'warn'); render(); };
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', buildPanel);
  else buildPanel();

  if (running()) setTimeout(run, 2000);   // resume after a reload
})();
