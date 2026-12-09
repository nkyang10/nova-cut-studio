# NovaCut Studio — v2.0.0 Launch Guide

Sprint 20 launch-hardening doc (owner: docs/S20-B). It covers the **release checklist**, the
**installer configuration** as shipped, the **auto-update setup** (the scaffold ships without
the dependency — this is the guide that activates it), the **crash-reporting privacy stance**,
and the **step-by-step release procedure**. Store copy lives in
[STORE-LISTING.md](STORE-LISTING.md); performance budgets in [PERF.md](PERF.md).

> **Ownership note:** `package.json` (version, build config, deps), `main.js` (updater/crash
> scaffold), `CHANGELOG.md` and the UI surfaces are owned by the S20-A product engineer
> (task-46). Everything below was read from the tree as of the S20-B docs pass — re-read the
> live config before the gate; S20-A may still be adjusting it.

---

## 1. Launch checklist (v2.0.0 gate)

- [ ] **Version bumped** to `2.0.0` in `package.json` (S20-A owns the bump; the tree shipped
      `1.4.0` before Sprint 20).
- [ ] **CHANGELOG.md** has a `2.0.0` section covering S9→S20 (keyframes, color, word-timing
      captions, voice kit, multicam, cover studio, GPU encoders + timeline LOD, recipes + MCP
      server, review & feedback, media management, i18n zh-CN, launch hardening).
- [ ] **`npm test` green** — every suite in the `test` script (store, validation, export graph,
      CLI contract, creator, UI wiring, keyframes, encoders, MCP, color, word timing, TTS,
      multicam, covers, timeline LOD, feedback, media org, i18n). Record the pass count in the
      release notes (it moves every sprint — v1.4.0 gated at 543/543).
- [ ] **`npm run check` green** (main.js + preload.js + every ESM module parse).
- [ ] **`node tools/export-smoke.mjs` 10/10** — every export scenario renders (fit modes,
      titles, captions, ducking, brand, still-blur). Throughput context: [PERF.md](PERF.md).
- [ ] **Live CDP smoke, 0 errors** — start the app with a debug port and run the smokes
      (recipe in §5 step 7). v1.4.0 precedent: 8 modals opened / 0 exceptions.
- [ ] **`node tools/perf-probe.mjs`** — startup < 2.5 s and the 1000+ clip timeline budget
      measured (or explicitly waived with the run conditions recorded in
      [PERF.md](PERF.md)). Exit code 0 = pass, 1 = budget fail, 2 = pending-gate.
- [ ] **`npm run dist`** produces both Windows targets and the artifacts install cleanly:
      NSIS `NovaCut Studio Setup <version>.exe` + portable exe in `dist/`.
- [ ] **Clean-install acceptance** (Sprint 20 spec): clean install → guided tour → sample
      project → first export in **< 10 minutes**.
- [ ] **Update channel verified** on at least one older-version install (§3) — or the "no
      updater" mode is explicitly accepted for this release (the app degrades gracefully).
- [ ] **Crash-reporting toggle verified** (help modal): default OFF, opt-in writes local logs
      only (§4).
- [ ] **Store listing copy final** ([STORE-LISTING.md](STORE-LISTING.md)) + screenshots per
      the shot-list.
- [ ] **Tag**: `git tag v2.0.0` on the release commit, push, GitHub Release with both
      installers attached (+ `latest.yml` when the update feed is live, §3).

---

## 2. Installer configuration (as shipped)

Read from `package.json` → `build` (S20-A owns this block; re-read before the gate):

| Setting | Value | Notes |
|---|---|---|
| `appId` | `com.novacut.studio` | Windows install identity; changing it orphans old installs |
| `productName` | NovaCut Studio | drives shortcuts + the `%APPDATA%\NovaCut Studio` data folder |
| `win.target` | **NSIS (x64)** + **portable (x64)** | installer + no-install exe; both ship |
| `nsis.oneClick` | `false` | assisted installer — the user sees pages, not a silent drop |
| `nsis.allowToChangeInstallationDirectory` | `true` | user picks the install folder |
| `nsis.createDesktopShortcut` | `true` | shortcut name "NovaCut Studio" |
| `nsis.perMachine` | not set | **per-user install** (electron-builder NSIS default — no admin rights needed) |
| `files` | main.js, preload.js, renderer/**, cli/cli.mjs, icons, package.json | asar-packed |
| `extraFiles` | `cli/` → `cli`, `renderer/js` → `cli/core`, fonts → `cli/assets/fonts` | the installed app's CLI (`NovaCut Studio.exe --cli …`) runs the real engine from unpacked copies |
| `asarUnpack` | ffmpeg-static, ffprobe-static | the binaries must run outside the asar |
| `directories.output` | `dist/` | `npm run dist` = `electron-builder --win` |

**Data folder.** Everything the app writes locally lives in Electron's `userData` directory —
`%APPDATA%\NovaCut Studio` on Windows (autosave snapshots, proxies, recordings, TTS wavs,
cards, waves, fonts, session + ui-prefs, crash logs). Projects themselves live wherever the
user saves them (`.ncproj`).

**Signing stance.** Builds are **unsigned** for v2.0.0: no Authenticode cert is configured.
Consequences to accept knowingly: Windows SmartScreen shows a "unknown publisher" prompt on
first run (users click *More info → Run anyway*), and the auto-update feed cannot rely on
signature verification (§3). If a signing cert lands later, add it to the `win` config and
re-run the gate — nothing else changes.

---

## 3. Auto-update setup guide

**Current state:** the runtime scaffold is in `main.js` (Sprint 20A) but **`electron-updater`
is deliberately NOT a dependency yet** (no `npm install` was allowed during the sprint;
`node_modules` is shared). The scaffold's dynamic `import('electron-updater')` rejects while
the module is absent, the app logs one console note (`[updater] no updateFeedUrl configured…`
or `[updater] electron-updater unavailable…`) and runs in "no updater" mode — a missing
updater is never a startup failure. **This guide is how to turn it on.**

### Steps

1. **Add the dependency** (from the repo root):

   ```powershell
   npm install electron-updater
   ```

   It lands in `dependencies` (it must ship inside the asar).

2. **Point the feed at your release channel.** Edit `UPDATE_CONFIG` in `main.js`:

   ```js
   const UPDATE_CONFIG = {
     updateFeedUrl: 'https://github.com/nkyang10/nova-cut-studio/releases/latest/download/',
     // or any static host that serves the electron-builder artifacts:
     // 'https://releases.example.com/novacut-studio/'
     updateChannel: 'stable'   // 'stable' | 'beta'
   };
   ```

   `updateFeedUrl: null` keeps the scaffold idle (current state). The URL must serve the
   electron-builder update manifest (`latest.yml` for NSIS) **plus** the installer artifacts.

3. **Configure the builder publish target** so `npm run dist` produces the feed artifacts.
   Add to `package.json` → `build`:

   ```json
   "publish": { "provider": "github", "owner": "nkyang10", "repo": "nova-cut-studio" }
   ```

   (or `"provider": "generic", "url": "https://releases.example.com/novacut-studio/"` for a
   static host). GitHub publishing needs a `GH_TOKEN` env var with `repo` scope; the release
   itself is created by `electron-builder` (or by hand — attach `latest.yml` + the installer
   to every GitHub Release; `latest.yml` is what clients diff against).

4. **Verify the loop** on an install of the *previous* version:
   - launch it → main-process console shows `[updater] update available: 2.0.0`;
   - with the full UX wired (next step), the app offers the download and installs on quit.

5. **Extend the scaffold to the full UX (recommended before the first live feed).** The
   current scaffold checks once at startup and only logs. For a creator-facing product wire
   the standard electron-updater events in `initAutoUpdater`:

   ```js
   autoUpdater.on('update-downloaded', (info) => {
     // ask the user (toast/dialog), then:
     // autoUpdater.quitAndInstall();
   });
   autoUpdater.on('update-available', (info) => { /* progress UI via IPC */ });
   ```

   Keep the privacy stance: the updater is the **only** network surface the app may ever add,
   it only ever talks to the feed you configure, and it stays opt-out-able (a "check for
   updates" setting + the ability to run the portable build, which never updates itself).

### Unsigned-feed caveat

Without code signing (§2), `electron-updater` cannot verify artifact signatures — clients
trust the feed URL's TLS alone. That is an acceptable launch posture for a free, MIT-licensed
tool distributed from the project's own GitHub org, but document it in the release notes and
never point the feed at a third-party mirror.

---

## 4. Crash reporting — privacy stance & reading logs

**Stance (Sprint 20 product contract): no telemetry, no network, ever.** Crash reporting is
**opt-in and purely local**:

- The toggle lives in the **help modal** (`wireCrashToggle`, S20-A). It defaults **OFF** —
  anything other than a literal `true` for `crashReports` in `ui-prefs.json` means "do not
  capture".
- When ON, unexpected main-process failures (`uncaughtException`, `unhandledRejection`,
  `render-process-gone`) are written to **rotated log files on the user's disk only**:
  `%APPDATA%\NovaCut Studio\crash-logs\crash-<timestamp>-<rand>.log`.
- Each entry carries **timestamp, app version, UI locale, failure kind, platform and the
  stack trace ONLY** — file contents and media are never read, opened or copied (a stack may
  name a path the failing code touched; that is the whole story). Entries are capped at
  16 KB; the newest **10** files are kept (a crash loop can never grow the folder).
- Capture **never exits or rethrows** — after writing the log the app keeps running so an open
  edit is never lost.
- Nothing is uploaded. There is no server to upload to. The "share with support" path is the
  user deliberately attaching a log file they chose to read.

**Reading logs:**

1. Help modal → **View crash logs** (opens the folder via `shell.openPath`; the folder is
   created up front so the affordance works before the first crash).
2. Each `crash-*.log` is plain text: header block (`time`, `version`, `locale`, `kind`,
   `platform`) then the stack trace.
3. For export failures specifically, the last FFmpeg stderr also lands in
   `%APPDATA%\NovaCut Studio\ffmpeg-last-error.log` (written by the export pipeline).
4. When triaging a user report: reproduce with the debug port
   (`$env:NC_DEBUG_PORT='9333'; npx electron .`) and watch the main-process console —
   `[crash]` and `[updater]` lines print there regardless of the toggle.

---

## 5. Release procedure (step by step)

Run from the repo root on a quiet tree (no concurrent edits in flight):

1. **Bump** `package.json` → `"version": "2.0.0"` (S20-A).
2. **CHANGELOG.md** — write the `2.0.0` section (feature-complete vs the roadmap status
   board: S9 keyframes … S19 i18n/a11y, plus Sprint 20 launch hardening).
3. **`npm test`** — all suites green. Record the count.
4. **`npm run check`** — parse-check main/preload + every ESM module.
5. **`node tools/export-smoke.mjs`** — 10/10 scenarios render.
6. **`node tools/perf-probe.mjs`** — budgets measured; exit 0 (or the waiver is written into
   [PERF.md](PERF.md) with the run conditions).
7. **Live CDP smoke:**

   ```powershell
   $env:NC_DEBUG_PORT='9333'; npx electron .
   # in a second shell:
   node tools/smoke.mjs 9333        # boot probe + screenshot, exits non-zero on any page error
   node tools/ui-flow.mjs 9333      # montage, title card, project round-trip, a real export
   node tools/ui-shot.mjs 9333      # screenshots of every screen -> tools/shots-ui/ (store material)
   ```

   Gate: **0 exceptions / 0 console errors**. Close the app (window close or
   `Browser.close` over CDP — an exit code 1 right after a CDP close is a normal Electron
   artifact).
8. **`npm run dist`** — verify `dist/` holds the NSIS setup exe **and** the portable exe;
   smoke-install the setup exe on a clean VM/profile.
9. **Clean-install acceptance:** fresh profile → first-run tour → sample project → export —
   under 10 minutes (Sprint 20 acceptance criterion).
10. **Tag & publish:**

    ```powershell
    git tag v2.0.0
    git push origin main --tags   # or the project's release branch flow
    ```

    Create the GitHub Release `v2.0.0`, attach both installers (+ `latest.yml` when the
    update feed is live per §3), paste the CHANGELOG section into the notes, and link the
    store listing ([STORE-LISTING.md](STORE-LISTING.md)).

**Release history for reference:** v1.3.0 (S12 gate: 455/455 tests, export-smoke 10/10, live
smoke 6 modals/0 errors) · v1.4.0 (S16 gate: 543/543 tests, export-smoke 10/10, live smoke
8 modals/0 errors, shipped 2026-12-09). v2.0.0 is the Sprint 20 gate.

---

## 6. Cross-references

- **Store/marketplace copy + screenshots shot-list:** [STORE-LISTING.md](STORE-LISTING.md)
- **Performance budgets, probe methodology, LOD explanation:** [PERF.md](PERF.md)
- **Agent/MCP integration:** [AGENT-MCP.md](AGENT-MCP.md) · **CLI reference:** [CLI.md](CLI.md)
- **Roadmap + status board:** [product/ROADMAP-S9-20.md](product/ROADMAP-S9-20.md)