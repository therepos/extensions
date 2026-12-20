// ==UserScript==
// @name         MyHub Auto-Complete
// @namespace    https://github.com/therepos/extensions
// @version      3.5.0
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
 *   5. When the run pauses, the panel says why. Deal with it on the page, then press the button it offers
 *      (Resume, Save and resume, Answer Yes) or Skip task. MH hides the panel when it is in the way.
 *   6. To change the form answers: tick Review the form answers, Start, change them on the page when it
 *      pauses, press Save and resume. Use built-in answers goes back to CONFIG.
 *
 * Notes
 *   CONFIG holds the built-in answers. Your own answers, read from the page when you press Save and
 *   resume, replace them and are kept in localStorage with the run state (a reload resumes the run).
 *   The run pauses instead of guessing: a Continue refused with a message (such as "at least 2 owners"),
 *   a dropdown with none of the saved options, a saved choice or tick box that is gone, a field left
 *   unanswered, a refused Submit, an intake question never seen before. No answer for 15 minutes skips the task.
 *   A dropdown keeps its older acceptable options as fall-backs behind the one you chose.
 *   A task is skipped without asking when it has no intake question, no Continue or Submit, no
 *   secondary owner, or when a wizard page stays put for 90 seconds. Continue is retried while a page loads.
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
  const put = (patch) => setStatus(patch);
  const pauseState = () => { const d = load(); return { running: !!d.running, resume: d.resume || '' }; };
  const loadSettings = () => { const d = load(); S = Object.assign(defaults(), d.settings || {}); review = !!d.review; };
  const saveSettings = () => { save({ settings: S }); };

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
  const BLOCK_RE = /at least|must|required|cannot|can't|unable|error|invalid|not allowed|failed|needs? |please (add|select|assign|enter|provide|specify|choose|complete|fill)/i;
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

  /* ================= answers and form ================= */

  // The answers in use: CONFIG until the user saves their own from the page (Save and resume).
  const defaults = () => ({ dropdowns: CONFIG.dropdowns.map((d) => d.slice()), radios: [CONFIG.purpose, CONFIG.classification],
    checkboxes: CONFIG.contentTypes.slice(), intake: CONFIG.intake.slice(), accepted: [] });
  let S = defaults(), review = false, picked = [];

  const formInputs = (sel) => [...document.querySelectorAll(sel)].filter((e) => !inPanel(e));
  const combos = () => formInputs('input[role="combobox"]');
  const hasForm = () => formInputs('input[role="combobox"], input[type="radio"], input[type="checkbox"]').length > 0;
  const parentText = (i) => cleanText(i.parentElement && i.parentElement.innerText);
  const fieldLabel = (i) => parentText(i) || cleanText(i.getAttribute('aria-label')) || cleanText(i.name) || cleanText(i.value);

  // Pick the first acceptable option of a dropdown: exact text first, then an option starting with the text.
  const matchOption = (texts, wanted) => {
    for (const w of wanted) { const i = texts.indexOf(w); if (i >= 0) return i; }
    for (const w of wanted) { const i = texts.findIndex((t) => t.startsWith(w)); if (i >= 0) return i; }
    return -1;
  };

  // { ok, picked, value, kept, options }: options lists what the dropdown offered when nothing matched.
  // keep = a dropdown that already has a value is the user's choice and is left alone.
  async function fillCombo(index, wanted, keep) {
    const inputs = combos();
    if (index >= inputs.length) return { ok: false, options: [] };
    const inp = inputs[index];
    const cur = cleanText(inp.value);
    if (cur && keep) return { ok: true, kept: true, value: cur, picked: cur + ' (kept)' };
    if (cur && matchOption([cur], wanted) >= 0) return { ok: true, value: cur, picked: cur + ' (already set)' };
    const arrow = (inp.closest('.ms-ComboBox') || inp.parentElement)?.querySelector('button');
    if (!arrow) return { ok: false, options: [] };
    let options = [];
    for (let attempt = 0; attempt < 3; attempt++) {
      arrow.click();
      await sleep(1500);
      const opts = [...document.querySelectorAll('[role="option"]')];
      options = opts.map((o) => cleanText(o.innerText));
      const i = matchOption(options, wanted);
      if (i >= 0) { opts[i].click(); await sleep(2000); return { ok: true, value: options[i], picked: options[i] }; }
      document.body.click();
      await sleep(1000);
    }
    return { ok: false, options };
  }

  function pick(sel, match) {
    for (const input of formInputs(sel)) {
      if (match(input)) {
        if (!input.checked) { input.click(); input.dispatchEvent(new Event('change', { bubbles: true })); }
        return true;
      }
    }
    return false;
  }
  const clickRadio = (label) => pick('input[type="radio"]', (r) => fieldLabel(r) === label || parentText(r).startsWith(label));
  const clickCheckbox = (label) => pick('input[type="checkbox"]', (c) =>
    fieldLabel(c) === label || (c.name || '').includes(label) || parentText(c).startsWith(label));

  // Sets the saved answers and returns what it could not set. keep = after the user worked on the form:
  // only empty dropdowns are filled, choices and tick boxes are left as the user set them.
  async function fillForm(keep) {
    const problems = [];
    if (!keep) picked = [];
    let failed = false;
    for (let i = 0; i < S.dropdowns.length; i++) {
      const wanted = S.dropdowns[i] || [];
      if (!wanted.length) continue;
      await phase('Form: dropdown ' + (i + 1) + ' of ' + S.dropdowns.length);
      let found = false;
      for (let w = 0; w < 10; w++) {
        if (combos().length > i) { found = true; break; }
        await sleep(1500);
      }
      if (!found) {
        log('    Dropdown ' + (i + 1) + ': did not appear.', 'fail');
        if (!failed && !keep) problems.push('dropdown ' + (i + 1) + ' did not appear');
        break;
      }
      const r = await fillCombo(i, wanted, keep);
      if (r.ok) { if (!r.kept) picked[i] = r.value; log('    Dropdown ' + (i + 1) + ': ' + r.picked, 'ok'); }
      else { failed = true; log('    Dropdown ' + (i + 1) + ': none of ' + wanted.join(' | ') + ' found. Options: ' + (r.options.join(' | ') || 'none'), 'fail'); }
      await sleep(2500);
    }
    if (keep) return problems;
    await sleep(1000);
    for (const l of S.radios) { const ok = clickRadio(l); log('    Choice: ' + l + (ok ? '' : ' (not found)'), ok ? 'ok' : 'fail'); if (!ok) problems.push('choice "' + l + '" not found'); await sleep(400); }
    for (const l of S.checkboxes) { const ok = clickCheckbox(l); log('    Tick: ' + l + (ok ? '' : ' (not found)'), ok ? 'ok' : 'fail'); if (!ok) problems.push('tick box "' + l + '" not found'); await sleep(300); }
    await sleep(2000);
    return problems;
  }

  // Fields still unanswered: empty dropdowns and groups of choices with none selected.
  function formGaps() {
    const gaps = [];
    combos().forEach((c, i) => { if (!cleanText(c.value)) gaps.push('dropdown ' + (i + 1) + ' is empty'); });
    const groups = new Map();
    for (const r of formInputs('input[type="radio"]')) {
      const k = r.name || r.closest('[role="radiogroup"], fieldset') || document.body;
      groups.set(k, (groups.get(k) || []).concat(r));
    }
    for (const g of groups.values()) if (!g.some((r) => r.checked)) gaps.push('no choice made among ' + g.slice(0, 3).map(fieldLabel).join(' / '));
    return gaps;
  }
  const openGaps = () => formGaps().filter((g) => !S.accepted.includes(g));

  // Read the form as it stands and keep it as the answers for later tasks. A dropdown value the user chose
  // goes first in that dropdown's list, the older acceptable options stay behind it as fall-backs.
  // accept = gaps the user saw and left open: not asked about again.
  async function saveAnswers(accept) {
    if (!hasForm()) return;
    const vals = combos().map((c) => cleanText(c.value));
    // An empty dropdown may be holding back the ones after it: then the saved ones beyond the form are kept.
    const n = vals.every(Boolean) ? vals.length : Math.max(vals.length, S.dropdowns.length);
    S.dropdowns = Array.from({ length: n }, (x, i) => {
      const v = vals[i] || '', old = S.dropdowns[i] || [];
      if (!v || v === picked[i] || (picked[i] === undefined && matchOption([v], old) >= 0)) return old;
      return [v].concat(old.filter((y) => y !== v));
    });
    const checked = (sel) => [...new Set(formInputs(sel).filter((x) => x.checked).map(fieldLabel).filter(Boolean))];
    S.radios = checked('input[type="radio"]');
    S.checkboxes = checked('input[type="checkbox"]');
    S.accepted = [...new Set(S.accepted.concat(accept))];
    await saveSettings();
    log('  Saved as your answers: ' + S.dropdowns.map((d) => d[0] || '(empty)').join(' > ') + '; ' + S.radios.join(', ') + '; ' + S.checkboxes.join(', '), 'ok');
  }

  // Hand over to the user and wait. p.text says what is needed, p.resume names the Resume button,
  // p.here() is true while the page in question is still up, p.moved() when the user went on by hand.
  // 'retry' = Resume pressed, 'skip' = Skip task pressed, 'moved', 'left' (page closed), 'timeout', 'stopped'.
  async function waitForUser(p) {
    log('  ' + p.text, 'warn');
    await put({ paused: { text: p.text, resume: p.resume || 'Resume' }, resume: '' });
    const t0 = Date.now();
    let gone = 0;
    try {
      for (;;) {
        const d = await pauseState();
        if (!d.running) return 'stopped';
        if (d.resume) { await put({ resume: '' }); return d.resume === 'skip' ? 'skip' : 'retry'; }
        gone = p.here() ? 0 : gone + 1;
        if (gone > 5) return 'left';
        if (!gone && p.moved()) { log('  The page moved on, continuing.', 'ok'); return 'moved'; }
        if (Date.now() - t0 > PAUSE_MS) return 'timeout';
        await phase('Waiting for you');
        await sleep(1000);
      }
    } finally { await put({ paused: null }); }
  }
  // The pause ended without an answer to act on: the task is skipped.
  function endPause(r) {
    log(r === 'skip' ? '  Skip task pressed.' : r === 'left' ? '  The task was closed on the page, skipping it.'
      : '  No answer for ' + Math.round(PAUSE_MS / 60000) + ' minutes, skipping the task.', 'warn');
    if (r !== 'left') clickButton('Cancel');
    return false;
  }
  const SAVE_HINT = ' Set the answers on the page (do not press Submit), then press Save and resume: they become your answers from now on.';

  // Fill the form; when something cannot be set, is left unanswered, or a review was asked for, the user
  // completes it on the page and it is saved. 'ok', or how the pause ended.
  async function completeForm() {
    const problems = await fillForm(false);
    let gaps = openGaps();
    let need = problems.concat(gaps);
    while (need.length || review) {
      const r = await waitForUser({ text: (need.length ? 'The form needs you: ' + need.join('; ') + '.' : 'The form is filled with the saved answers.') + SAVE_HINT,
        resume: 'Save and resume', here: () => !!findButton('Submit'), moved: () => false });
      if (r !== 'retry') return r;
      if (review) { review = false; await put({ review: false }); }
      await fillForm(true);                              // what the user's choice unlocked is filled from the saved answers
      const now = openGaps();
      await saveAnswers(now.filter((g) => gaps.includes(g)));   // a gap listed and left open is the user's decision
      need = gaps = now.filter((g) => !gaps.includes(g));
    }
    return 'ok';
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

  const knownIntake = () => { const t = cleanText(document.body.innerText); return S.intake.find((q) => t.includes(cleanText(q))) || ''; };
  const intakeMarker = () => pageHas('Required intake question') || !!knownIntake();
  // The lines shown under the "Required intake question" badge: the question, then its hint.
  function intakeLines() {
    const lines = mainText().split('\n').map(cleanText).filter(Boolean);
    const i = lines.findIndex((l) => /Required intake question/i.test(l));
    return i >= 0 ? lines.slice(i + 1, i + 3) : lines.filter((l) => /\?$/.test(l)).slice(0, 2);
  }
  const intakeText = () => intakeLines().join(' ').slice(0, 160);
  const intakeQuestion = () => (intakeLines()[0] || '').slice(0, 160);
  const wizardButton = () => (findButton('Submit') ? 'submit' : findButton('Continue') ? 'continue' : null);

  // true = completed, false = skipped, null = stopped
  async function processTask(name, dryRun) {
    log('Processing: ' + name, 'info');

    let yes = 0;
    for (let i = 0; i < 3; i++) {
      const got = await waitFor(() => (intakeMarker() && findButton('Yes') ? 'intake' : wizardButton()), i ? 5000 : 12000, 'Waiting for the task to open');
      if (got === 'stopped') return null;
      if (got !== 'intake') break;
      const q = knownIntake();
      if (q) { clickButton('Yes'); yes++; log('  Clicked Yes: ' + q, 'ok'); await sleep(1500); continue; }
      // A question never seen before: the user decides, and a Yes is remembered for later tasks.
      const asked = intakeQuestion();
      const r = await waitForUser({ text: 'New question: "' + (intakeText() || '?') + '". Press Answer Yes to answer Yes now and from now on, or answer it on the page yourself.',
        resume: 'Answer Yes', here: () => !!(findButton('Yes') || wizardButton()), moved: () => !!wizardButton() || intakeQuestion() !== asked });
      if (r === 'stopped') return null;
      if (r === 'moved') { yes++; continue; }
      if (r !== 'retry') return endPause(r);
      if (asked && !S.intake.includes(asked)) { S.intake.push(asked); await saveSettings(); log('  Remembered: answer Yes to "' + asked + '"', 'ok'); }
      clickButton('Yes'); yes++;
      log('  Clicked Yes: ' + (asked || '?'), 'ok');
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
        if (pageHas('Business Context') || hasForm()) {
          log('  Filling Business Context...', 'info');
          const r = await completeForm();
          if (r === 'stopped') return null;
          if (r !== 'ok') return endPause(r);
          log('  Business Context filled.', 'ok');
          await sleep(1000);
        }
        if (dryRun) { log('  [DRY RUN] Would click Submit. Clicking Cancel.', 'warn'); clickButton('Cancel'); return true; }
        for (;;) {
          const before = snapshot(), lines = new Set(pageLines());
          await phase('Submitting');
          clickButton('Submit');
          const moved = await waitFor(() => (!findButton('Submit') || snapshot() !== before ? 'changed' : null), 10000, 'Waiting for the submit to go through');
          if (moved === 'stopped') return null;
          await sleep(500);
          const said = findButton('Submit') ? blocker(lines) : [];
          if (moved && !said.length) { log('  Submitted.', 'ok'); return true; }
          // Submit refused: the user corrects the form, it is saved and Submit is pressed again.
          const r = await waitForUser({ text: 'MyHub did not accept the Submit' + (said.length ? ': "' + said.join(' ').slice(0, 200) + '"' : '') + '.' + SAVE_HINT,
            resume: 'Save and resume', here: () => !!findButton('Submit'), moved: () => false });
          if (r === 'stopped') return null;
          if (r !== 'retry') return endPause(r);
          await fillForm(true);
          await saveAnswers([]);
        }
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
        const p0 = Date.now(), at = label;
        const r = await waitForUser({ text: 'MyHub stopped at ' + at + ': "' + said.join(' ').slice(0, 200) + '". Fix it on the page and click Continue there, or press Resume to try Continue again.',
          here: () => !!wizardButton(), moved: () => wizardButton() === 'submit' || stepLabel(0) !== at });
        if (r === 'stopped') return null;
        if (r !== 'retry' && r !== 'moved') return endPause(r);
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
    loadSettings();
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

  function start(dryRun, reviewForm) {
    save({ running: true, dryRun, review: !!reviewForm, status: 'running', paused: null, resume: '', logs: [], completed: 0, skipped: 0, skippedNames: [], total: 0, phase: 'Starting' });
    run();
  }
  const stop = () => { save({ running: false }); };

  window.MH = { CONFIG, start, stop, state: load, run, processTask, fillForm, formGaps, saveAnswers, listTasks, blocker, answers: () => S };

  /* ================= in-page panel ================= */

  const CSS = `
#mh-fab { position: fixed; right: 16px; bottom: 16px; z-index: 2147483646; font: 600 12px system-ui, sans-serif;
  padding: 8px 12px; border-radius: 20px; border: 1px solid #dadce0; background: #fff; color: #1a73e8;
  cursor: pointer; box-shadow: 0 2px 8px rgba(0,0,0,.2); }
#mh-panel { position: fixed; right: 16px; bottom: 56px; z-index: 2147483647; width: 360px; box-sizing: border-box;
  padding: 14px; border: 1px solid #dadce0; border-radius: 10px; background: #fff; color: #1f1f1f;
  box-shadow: 0 4px 16px rgba(0,0,0,.25); font: 13px/1.45 system-ui, sans-serif; text-align: left;
  max-height: calc(100vh - 72px); overflow: auto; }
#mh-panel h1 { font-size: 14px; margin: 0 0 2px; }
#mh-panel .sub { color: #5f6368; font-size: 11px; margin-bottom: 10px; }
#mh-panel .sum ~ .sub { margin: 8px 0 6px; }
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
    const rev = el('input', { type: 'checkbox', id: 'mh-review' });
    const revLabel = el('label', { for: 'mh-review' }); revLabel.append(rev, 'Review the form answers (pause on the first form to change and save them)');
    const revRow = el('div', { class: 'row' }); revRow.append(revLabel);
    const answers = el('div', { class: 'sub' });
    const resetBtn = el('button', { type: 'button' }, 'Use built-in answers');
    const tasksBox = el('div', { class: 'tasks', hidden: '' });
    const pauseText = el('div');
    const resumeBtn = el('button', { type: 'button', class: 'primary' }, 'Resume');
    const skipBtn = el('button', { type: 'button' }, 'Skip task');
    const pauseRow = el('div', { class: 'row' }); pauseRow.append(resumeBtn, skipBtn);
    const pauseBox = el('div', { class: 'pause', hidden: '' }); pauseBox.append(pauseText, pauseRow);
    const row = el('div', { class: 'row' }); row.append(startBtn, stopBtn);
    panel.append(el('h1', {}, 'MyHub Auto-Complete'), el('div', { class: 'sub' }, 'Renewal and confirmation tasks · userscript v3.5.0'),
      dryRow, revRow, tasksBox, row, phaseBox, pauseBox, logBox, sum, answers, resetBtn);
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
      startBtn.disabled = on; stopBtn.disabled = !on; dry.disabled = on; rev.disabled = on;
      const a = s.settings;
      answers.textContent = a ? 'Your answers: ' + (a.dropdowns || []).map((d) => d[0] || '(empty)').join(' > ') + '; ' + (a.radios || []).join(', ') + '; ' + (a.checkboxes || []).join(', ') : '';
      resetBtn.hidden = !a || on;
      tasksBox.querySelectorAll('input').forEach((b) => { b.disabled = on; });
      pauseBox.hidden = !(on && s.paused);
      pauseText.textContent = s.paused ? s.paused.text : '';
      resumeBtn.textContent = (s.paused && s.paused.resume) || 'Resume';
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

    startBtn.onclick = () => { start(dry.checked, rev.checked); rev.checked = false; };
    resetBtn.onclick = () => { save({ settings: null }); render(); };
    resumeBtn.onclick = () => { save({ resume: 'retry' }); };
    skipBtn.onclick = () => { save({ resume: 'skip' }); };
    stopBtn.onclick = () => { stop(); log('Stopping after the current step...', 'warn'); render(); };
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', buildPanel);
  else buildPanel();

  if (running()) setTimeout(run, 2000);   // resume after a reload
})();
