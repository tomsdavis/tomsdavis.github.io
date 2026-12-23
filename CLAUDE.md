# PWAs - Personal Tools Site

## Project Overview
A GitHub Pages site hosting independent progressive web apps (tools/calculators). Each tool is self-contained in its own subdirectory. The home page links to them.

### Repo structure: monorepo today, possibly per-tool repos later
The tools (ephemerides, armillarySphere, solfa, churchill, pitchPop, pitchInvaders) live together for one reason: a single GH Pages deploy. They are otherwise independent — different stacks, different dependencies, different audiences. If any single tool grows external interest (forks, issues, contributors) or the tools stop sharing structural conventions, splitting into per-tool repos deployed as GH Pages project pages is worth revisiting; public URLs (`tomsdavis.github.io/<tool>/`) stay the same under either layout, so the migration is mechanical rather than user-facing. Until then the monorepo wins on simplicity.

## Tech Stack & Constraints
- **Vanilla HTML + CSS + JavaScript** is the default — no frameworks, no build tools, no npm
- Functional-programming-style JS preferred (pure functions, immutable data, map/filter/reduce)
- Each PWA is self-contained: own HTML, CSS, JS, manifest, service worker
- Deploys from `main` branch to GitHub Pages — no build step at deploy time
- **Exception: pre-built apps.** A tool may use a build toolchain locally if its committed deploy artifact is plain static files (HTML/CSS/JS/assets) under its own subdirectory. Source lives in a sibling `<tool>-src/` directory; the built output is committed at `<tool>/`. See `solfa-src/` → `solfa/`.

## Project Structure
```
/
  index.html              # Home page linking to all tools
  CLAUDE.md
  /ephemerides/           # First tool — vanilla, source = deploy
    index.html
    style.css
    astronomy.js          # Pure calculation functions + star catalog (ES module)
    app.js                # UI logic, API integration, caching
    sw.js                 # Service worker (offline shell + static assets)
    manifest.json
    icon.svg
    tests.html            # In-browser test runner
    tests.js              # Also runnable via: deno run --allow-read ephemerides/tests.js
    private/              # Gitignored: change requests, scratch notes, anything not for the deploy
  /solfa-src/             # Pre-built tool: SvelteKit source (Deno + Vite + adapter-static)
                          # Run `deno task build` here to emit ../solfa/. See solfa-src/CLAUDE.md.
  /solfa/                 # Pre-built tool: committed deploy artifact (plain static files)
  /churchill/             # Churchill Solitaire: vanilla UI (source = deploy) plus core.wasm,
                          # a binary built from the separate private repo tomsdavis/churchill
                          # (its wasm/build.sh; steps in that repo's docs/pwa/README.md).
                          # Edit the UI freely; rebuild core.wasm only when the Rust core changes.
                          # Spec and status: churchill/REQUIREMENTS.md.
                          # Tests: node churchill/tests.js (or deno run --allow-read).
                          # sw.js is network first on purpose (cache-first mixed versions
                          # after an update and the app would not start); keep it so.
  /pitchPop/              # Ear-training game (relative pitch), vanilla, source = deploy
    music.js              # Pure: notes, chords, melody/spawn pickers, scoring, LEVELS
    audio.js              # Web Audio synths (no sample files) + half-bar lookahead sequencer
    game.js               # Canvas scene (neon/synthwave), orbs, beacon, input, play loop
    app.js                # Screens, localStorage save, settings
    tests.js              # node pitchPop/tests.js (pure functions)
    smoke.js              # node pitchPop/smoke.js: headless play-through of every level (stubbed canvas/audio)
    sw.js                 # Network first (same reason as churchill): mixed cached module versions break loading
  /pitchInvaders/         # Ear-training shooter (relative pitch + melodic memory), vanilla, source = deploy
    music.js              # Pure: tune generator, harmoniser, vamp chords, pad layout, rules, LEVELS, ENDLESS
    audio.js              # Web Audio synths + beat-by-beat sequencer (asks onBeat() what to play)
    game.js               # Canvas scene + wave state machine (enter, call, play, drop), run off the audio clock
    sprites.js            # Pixel art as text
    app.js                # Screens, localStorage save, settings
    tests.js              # node pitchInvaders/tests.js (pure functions, version check)
    smoke.js              # node pitchInvaders/smoke.js [1-8|9-16|endless]: headless bots play every level
    sw.js                 # Network first (same reason as churchill)
  /earvaders/             # Only a redirect: the first name of pitchInvaders
  /next-tool/             # Future tools follow either pattern
```

## Coding Conventions
- No dependencies or package managers
- Pure functions where possible; side effects isolated and explicit
- Service worker for PWA install + offline static asset caching
- localStorage for API response caching
- Tests: custom in-browser test runner (no test framework dependencies)
- Keep UI simple — tables over charts, minimal styling

## Testing
- Red-green TDD workflow
- In-browser test runner: each tool has `tests.html` + `tests.js`
- Tests also runnable headless via Deno: `deno run --allow-read ephemerides/tests.js`
- Test pure calculation functions; don't test DOM or network calls
- Run tests by opening `tests.html` in a browser

## Local Development
- Serve from the repo root: `python3 -m http.server 8000`
- App: http://localhost:8000/ephemerides/
- Tests: http://localhost:8000/ephemerides/tests.html
- A static server is required (ES module imports won't work over `file://`)

## Deployment
- GitHub Pages from `main` branch (user site repo `tomsdavis.github.io`, served at `https://tomsdavis.github.io/`)
- No build step at deploy time — files served as-is
- For vanilla tools: bump `CACHE_NAME` in each tool's `sw.js` when shipping changes to cached static assets, so the activate handler evicts the old cache on next load
- For churchill: bump `CACHE_NAME` in `churchill/sw.js` as for vanilla tools, including after copying in a new `core.wasm`
- For churchill, the menu shows `churchill/app-version.txt` ("v16 718744c": cache version, commit). A commit cannot hold its own hash, so ship in two commits: (1) the change, with `CACHE_NAME` bumped and `app-version.txt` set to the new version alone (`v17`; `node churchill/tests.js` checks they match); (2) after committing, stamp it: `printf '%s %s\n' v17 "$(git rev-parse --short HEAD)" > churchill/app-version.txt`, commit, then push both. The hash names the commit with the code.
- For pitchInvaders: same two-commit release as churchill, with `pitchInvaders/sw.js` and `pitchInvaders/app-version.txt` (shown in Settings; `node pitchInvaders/tests.js` checks they match)
- For pre-built tools (e.g. solfa): rebuild locally before commit (`cd solfa-src && deno task build`); the adapter writes to `../solfa/` and the SW cache key rotates per build automatically
- `.nojekyll` at the repo root disables GitHub Pages' Jekyll processing — required so paths beginning with `_` (e.g. SvelteKit's `_app/`) are served. Don't remove it.
