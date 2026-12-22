## Usage

Browser tools for web apps that have no API: userscripts, and an Edge/Chrome extension for MyHub.

## Structure

```
extensions
├── AGENTS.md
├── .github
│   └── workflows
├── eyetc.user.js
├── myhub.user.js
├── nlmm.user.js
├── myhub
├── myhub-setup.cmd
├── ext-eyETC.zip
├── ext-nlmm.zip
└── tests
```

- **AGENTS.md** - the rules every tool follows, and how to test one.
- **workflows** - releases the MyHub extension when its version goes up, and deletes merged branches.
- **eyetc** - copies the table on screen in the ETC app as CSV, JSON or an Excel paste.
- **myhub.user.js** - completes MyHub renewal and confirmation tasks.
- **nlmm** - deletes NotebookLM notebooks in bulk.
- **myhub** - the same MyHub tool as an extension, for a browser without a userscript manager.
- **myhub-setup.cmd** - installs, updates or removes the extension on Windows, no admin needed.
- **zips** - older extension versions of eyetc and nlmm.
- **tests** - a mock page and a test for eyetc and myhub.

## Install

- **Userscript** - open its `.user.js` in a userscript manager; it updates itself from this repo.
- **Extension** - unzip `myhub-setup.zip` from the latest `myhub-v` release and run `myhub-setup.cmd`; run it again to update.

## References

- [Releases](https://github.com/therepos/extensions/releases)
