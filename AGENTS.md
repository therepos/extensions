# Agent rules

Browser tools for web apps with no API. Preferred form is a userscript, one file per tool.
`myhub/` is an unpacked Edge/Chrome extension (manifest, content.js, popup) for users without a userscript
manager; `ext-eyETC.zip` is a legacy zip. Do not add new extensions unless a userscript cannot do the job.

<!-- BEGIN shared: only edit in therepos/.github -->
## Shared rules

Only edit in therepos/.github.
These apply in every therepos repo. This repo's own rules, outside this section, win where they differ.

### Owner

- The owner is non-technical. Discuss first and show a plan or mock; change nothing until the owner says "build".
- Answer with the conclusion in plain words, one to three sentences. Explain only when asked.
- Say what was verified and what was not, and name what the owner should try: most things cannot be tested from here.
- When the owner corrects a name, wording or format, apply it everywhere in the same change and record the rule
  in AGENTS.md, so it is not corrected twice.
- Before adding a rule to a repo, read the shared rules: if it is already there, add nothing; if it holds for
  every repo, add it in therepos/.github.
- When a new technical term comes up, propose a one-line entry for GLOSSARY.md in therepos/.github: it is the owner's
  recall aid for technical words, not for everyday ones.
- On a voice call, do not read results aloud: say they are in the chat, and keep the talk for discussing the approach.

### Documents

- Recall notes are written for the owner: README.md, docs/ and guides. Rules are written for assistants: AGENTS.md.
- History, reasons and plans go in AGENTS.md or log.md, never in recall notes.
- Recall notes start at `## Usage` with no title, use `##` headings only, and end with References, then Resources.
- Usage is one line: what it does and where.
- A tree shows names only, with nothing beside the lines. Notes go under the tree, in its order, as
  `- **label** - text`.
- A note is one line, about 100 characters and 180 at most. It opens with a plain word, never code.
- A note says what the item is for, or the one thing easily forgotten. Leave out what the name already says.
- `ci-readme.yml` checks recall notes with `.github/scripts/lint-readme.py` from therepos/.github.

### Files

- AGENTS.md sits at the repo root. CLAUDE.md holds only `@AGENTS.md`, so every assistant reads the same rules.
- Workflows are named `ci-<name>.yml`. Helpers used only by workflows live in `.github/scripts/`.
- Interface text is for non-technical users: short labels, no jargon, errors that say what to do.

### App icons

- A guide, not a formula: the owner likes an icon that feels subtly raised without trying hard.
- The mark is flat: one bold shape in few colours, with no glow, gradient or depth drawn on it.
- The raised feel comes from the tile: choose one whose edge the phone can show. A dark tile fades softly from
  top to bottom and is never pure black, which hides the edge.
- Draw it at the scale of the other therepos icons, and mock it beside them on a light and a dark wallpaper
  before building.

### Safety

- Never commit tokens, passwords, LAN IPs, serial numbers, MAC addresses or personal data: most repos are public.
  Write `<host-ip>` in examples.
- No AI model names in commits, comments or docs.
- Push to `main` only as this repo's own rules say; with no rule, ask first. In some repos a push to `main`
  publishes a release.
- Run negative tests on a temp copy, never via `git checkout`, which drops uncommitted edits.
- Check each edit landed before reporting it.
- In cloud sessions use `gh api repos/...`: `gh pr` and other GraphQL commands are blocked there.
<!-- END shared -->

## Extension releases (myhub)

- Source of truth is `myhub/`. Bump `version` in `manifest.json` on every change.
- `.github/workflows/ci-myhub.yml` runs on push to main and publishes a release tagged `myhub-v<version>`
  with `ext-myhub.zip` (the extension) and `myhub-setup.zip` (the setup cmd). An already-released version
  is skipped, so a change without a bump never ships.
- `myhub-setup.cmd` (same pattern as the excelUI setup cmd) finds the latest `myhub-v*` release, downloads
  the zip into `%LOCALAPPDATA%\\myhub-ext` and overwrites it. Edge loads the extension unpacked from that
  folder once; after an update the popup's "Reload extension" link re-reads it. The popup also checks the
  releases API (at most every 6 hours) and announces a newer version.

## Userscript rules

- File: `<tool>.user.js`. Standalone. No README, no shared modules. Install and use steps live in the file.
- Header order: `@name`, `@namespace https://github.com/therepos/extensions`, `@version`, `@description`,
  `@author therepos`, `@match` per host, `@run-at document-idle`, `@noframes`, `@grant none`,
  `@updateURL` and `@downloadURL` pointing at `raw.githubusercontent.com/therepos/extensions/main/<tool>.user.js`.
- After the header, one comment block with three sections: Install, Use, Notes. Numbered steps, concise.
- Bump `@version` on every change. Managers only update when the version rises.
- Structure inside the IIFE, in this order: page helpers, job runner, actions, in-page panel.
- UI is drawn into the page. A fixed floating button bottom-right (`#<prefix>-fab`) toggles a panel
  (`#<prefix>-panel`). No manager menu commands, they do not exist on iPad.
- Destructive actions: scan and list first, require typing DELETE, provide Stop, report skipped items.
- Never use `innerHTML`. Google pages enforce Trusted Types. Use `replaceChildren()`, `textContent`, `append()`.
- Never keep element references across a re-render. Re-query each iteration.
- Retry with back-off, then skip. One failure must not abort the run.
- Exclude the panel from page scans (`el.closest('#<prefix>-panel')`).
- Prefix ids and classes with the tool's short name to avoid clashing with page CSS.
- Expose the helper API on `window.<PREFIX>` for console debugging.

## Test before commit

`node --check <tool>.user.js`, then `node tests/<tool>.test.js`. Each test drives the script with
Playwright against `tests/<tool>-mock.html`, a page that mimics the target markup. When the site
changes (new wizard page, renamed step, new question, new table), update the mock first so the test
reproduces the live behaviour, then fix the script until it is green. Keep the mock faithful: the wizard
mock carries the left step column because that is what broke page detection on the live site.
`myhub.test.js` also loads `myhub/` as an extension and runs the popup and content script against
the mock, including a tab opened before the extension loaded; the GitHub releases API is stubbed. Live site cannot be tested here, it needs the
user's login; after a MyHub UI change run once with Dry run and read the log.

Keep `myhub/content.js` logic in step with `myhub.user.js`. CONFIG in both holds only the built-in answers;
the user's own (`settings`: dropdown preferences, choices, tick boxes, intake questions allowed a Yes) are read
from the page when they press Save and resume or Answer Yes, and replace CONFIG. The scripts never guess:
an unticked task (`excluded`) is left alone, and a refused Continue or Submit, a form field that cannot be set
or is left unanswered, and a new intake question pause for the user (Resume / Skip task). So a renamed option
or a new field needs no code change; a new kind of wizard page or renamed buttons still does. The mock's
Team Zeta (unticked), Mystery Team (new question), Team Delta (missing option) and Team Epsilon (one owner)
cover these; the two test runs answer the pauses differently.

## Reference

`nlmm.user.js` is the template. Copy its skeleton for a new tool.
