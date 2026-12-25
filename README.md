# prismantis-pi

prismantis-pi is a pi package for the pi coding agent that brings prismantis' colorful Claude-style terminal presentation to pi: figures in ` ```figure ` fenced blocks are recolored through the active pi theme, and all 17 prismantis presets (including monochrome) are available as pi themes under `themes/prismantis-<preset>.json`.

## Showcase

Captured from patched pi running `morning-haze` inside Orca.

### Reply card, tables, alerts & copy links

Assistant text sits on a full-width `toolPendingBg` card (`thinking` keeps the default background). Box tables include `⧉ md`, `⧉ art`, `⧉ html`, `▣ png`, and (in Orca) `▣ open`; GitHub alerts (`> [!NOTE]`, `> [!TIP]`, …) render with colored bars.

![Reply card, table with action links, and NOTE alert](docs/images/01-reply-table-alert.png)

### Figures & timelines

` ```figure ` blocks map semantic roles (`strong`, `ok`, `warn`, `note`, `dim`, `accent`) to the active pi theme and align boxes and timeline axes automatically.

![Figure semantic roles and timeline](docs/images/02-figures-timeline.png)

### Mermaid diagrams (13 kinds)

Flowchart, state, sequence, class, ER, pie, gantt, quadrant, mindmap, journey, kanban, gitGraph, and xychart-beta draw in the active theme with `⧉ source`, `⧉ art`, `▣ png`, and `▣ open`.

![Mermaid flowchart and state diagram](docs/images/03-mermaid-flow-state.png)

![Mermaid kanban, gitGraph, and xychart](docs/images/04-mermaid-kanban-git-xy.png)

### Code blocks & interactive actions

Code blocks get syntax highlighting and `⧉ copy` (`pi-copy:` OSC8 links copy directly to the clipboard). `▣ png` renders the drawn art to a PNG and places it on the macOS clipboard.

![Code block copy button and TIP alert](docs/images/05-code-and-alert.png)

### Orca `▣ open` viewer

Inside Orca, art PNGs are prefetched to `.prismantis-pi/art-<hash>.png` inside the worktree (once the art stops changing; the directory ignores itself in git and drops files beyond the newest 200 that have not been used for a week) and linked via `file://…#L1`. `⌘`-clicking `▣ open` opens the PNG in Orca's split image viewer on desktop (or previews locally on paired/mobile clients).

![Orca split view with terminal and image viewer](docs/images/06-orca-open-viewer.png)

### Framed message style (`card` vs `framed`) & tool styles

Switch **Message style** in `/settings` (persisted as `"messageStyle": "framed"` in `~/.pi/agent/settings.json`) to drop background fills on user prompts, assistant replies, custom/summary cards, and `figure` blocks, drawing rounded frames with dual-tone theme borders instead (`borderAccent` for user prompts, `border` for assistant replies; `thinking` stays unframed without background).

Pair it with **Tool style** in `/settings` (`"toolStyle"`, default `"bar"`):
- `bar` (default) — borderless left status bar `▌` (`borderAccent` while running, `border` on success, `toolDiffRemoved` on error) with shell syntax highlighting
- `classic` — Claude-style unframed tree (`●` blinking dot while running, `toolDiffAdded`/`toolDiffRemoved` when settled, `  ⎿  ` output branch, and rounded diff frame)
- `framed` — borderless rounded frame (`dim(border)` / `toolDiffRemoved`)
- `card` — pi's solid background tool cards

![Framed message style with borderAccent user frame and border assistant frame](docs/images/07-framed-style.png)

![Borderless tool styles with left status bar and framed replies](docs/images/09-tool-styles.png)

### Markdown beautification

Patched pi brings prismantis' Markdown presentation directly into pi's Markdown renderer: H1 `┏━┓` boxes and H2 `━━━` underlines (`banner`), `•`/`◦` nested bullets, `[✓]` task strikethrough with progress bar, inline number/path/emphasis coloring, `── lang` code block headers with line numbers (`>= 10` lines) and shell token coloring, plus colored double-line (`╞═╪═╡`) tables with column alignment, `<br>` wrapping, smart Status/Test/Benchmark/Schema detection, fenced `⧉ art`, and rich HTML+TSV clipboard copy.

![Markdown beautification with banner headings, colored inline prose, task progress, and smart table](docs/images/08-markdown-beautify.png)

## Installed pi extensions & packages

My daily pi setup combines `prismantis-pi` with these packages (all settings live in `~/.pi/agent/settings.json`):

| Package | What it adds | Link |
| --- | --- | --- |
| **coralline** | Powerlevel10k-inspired statusline and native pi footer (also the palette source for `morning-haze`) | [Nanako0129/coralline](https://github.com/Nanako0129/coralline) |
| **prismantis-pi** | Colored `figure` blocks, 17 presets + `morning-haze`, Mermaid/GitHub alerts, and patched pi cards/frames/buttons | [Nanako0129/prismantis-pi](https://github.com/Nanako0129/prismantis-pi) |
| **pilotfish-pi** | Multi-model orchestration policy and 7 leaf roles (`scout`, `executor`, `verifier`, …) registered into `pi-subagents` | [Nanako0129/pilotfish (`plugin-pi`)](https://github.com/Nanako0129/pilotfish/tree/main/plugin-pi) |
| **pi-subagents** | Single-agent delegation, parallel lanes, and scripted multi-agent workflows | [nicobailon/pi-subagents](https://github.com/nicobailon/pi-subagents) |
| **pi-web-access** | Web search, URL fetching, GitHub repo inspection, PDF extraction, and video analysis | [nicobailon/pi-web-access](https://github.com/nicobailon/pi-web-access) |
| **@juicesharp/rpiv-ask-user-question** | Structured multi-choice questionnaire UI when requirements need user decisions | [juicesharp/rpiv-mono (`rpiv-ask-user-question`)](https://github.com/juicesharp/rpiv-mono/tree/main/packages/rpiv-ask-user-question) |
| **@juicesharp/rpiv-todo** | Persistent task tracker overlay surviving `/reload` and compaction | [juicesharp/rpiv-mono (`rpiv-todo`)](https://github.com/juicesharp/rpiv-mono/tree/main/packages/rpiv-todo) |
| **@narumitw/pi-plan-mode** | Codex-style read-only `/plan` collaboration mode | [narumiruna/pi-extensions (`pi-plan-mode`)](https://github.com/narumiruna/pi-extensions/tree/main/packages/pi-plan-mode) |
| **pi-btw** | Parallel side-conversation overlay (`/btw`) without interrupting the active turn | [dbachelder/pi-btw](https://github.com/dbachelder/pi-btw) |

One-line install for all packages above:

```bash
pi install git:github.com/Nanako0129/coralline && pi install git:github.com/Nanako0129/prismantis-pi && pi install npm:pi-subagents && pi install npm:pi-web-access && pi install npm:@juicesharp/rpiv-ask-user-question && pi install npm:@juicesharp/rpiv-todo && pi install npm:@narumitw/pi-plan-mode && pi install npm:pi-btw && ([ -d "${HOME}/.pi/agent/pilotfish" ] || git clone --depth 1 https://github.com/Nanako0129/pilotfish.git "${HOME}/.pi/agent/pilotfish") && pi install "${HOME}/.pi/agent/pilotfish/plugin-pi"
```

## Install

```bash
pi install /Users/nanako/side-project/prismantis-pi
```

The package registers one extension (`extensions/prismantis.ts`) and 17 themes (`themes/prismantis-*.json`).

## Personal theme (your Claude Code look)

`scripts/build-personal-theme.mjs` reads `~/.claude/settings.json` →
`pluginConfigs["prismantis@prismantis"].options`, takes the preset named in `options.theme` as the base
(the override colours `headingColor`, `accentColor`, `tableHeaderColor`, … replace the preset tokens),
and writes `themes/morning-haze.json` so pi matches the Claude Code session.

```bash
node scripts/build-personal-theme.mjs
# pick it in /settings → Theme, or set "theme": "morning-haze" in ~/.pi/agent/settings.json
```

Re-run the script after changing prismantis options in Claude Code.
The package ships `themes/morning-haze.json` (coralline's original morning-haze palette) in its `themes/*.json` glob. The script reports tokens pi's theme schema has no slot for (diagram, path, alerts, bubbles) as ignored; figure accent uses `mdLink`.

## Themes

Generate the 17 stock themes from the upstream presets:

```bash
node scripts/build-themes.mjs
```

## Tests

```bash
node --test tests/*.test.mjs
node tests/e2e.mjs            # real pi in tmux, offline replay session
```

(On Node v24.21.0 a bare directory argument is treated as a module path, so use the glob form.)

## Limits

pi's extension API renders assistant replies with its own built-in Markdown component (there is no hook to replace the code-block renderer, the message components, or the table frame). So what prismantis draws that pi does not get:

- `figure` blocks in color (via `registerMarkdownTransformer`)
- 17 themes, plus the personal `morning-haze` theme
- the model-only figure hint (via `before_agent_start`)
- `/prismantis` help command (plus `/prismantis copy [code]` to copy the last reply or fenced code block)

Not carried over (pi API boundary): code-block cards, table frame styles, prompt/reply bubbles, turn footer, RTL layout. Copy buttons and `▣ png` / Orca `▣ open` are provided by the patched-pi section below. Mermaid diagrams, LaTeX, syntax highlighting, diffs and tool rows are already drawn by pi itself with the active prismantis theme.


## Patched pi (core patches) and automatic releases

`patches/pi.patch` patches upstream `@earendil-works/pi-coding-agent` (v1.11.0):

- assistant text replies sit on a full-width `toolPendingBg` background card (`thinking` keeps the default background), or switch `/settings` → **Message style** to `framed` for borderless rounded frames (`borderAccent` on user prompts, `border` on assistant replies, and no background fill on custom/summary cards or `figure` blocks)
- `/settings` → **Tool style** supports borderless `bar` (default, left status `▌`), `classic` (`●` blinking running dot + `  ⎿  ` tree), `framed`, and `card` tool execution presentations, with shell command/flag highlighting
- markdown links that resolve to a URL or file always emit OSC8 links, also when the terminal does not report support; code blocks get a `── <lang>` header with `⧉ copy`, line numbers (`>= 10` lines), and shell command/flag coloring; tables get colored double-line (`╞═╪═╡`) headers, column alignment, `<br>` cell breaks, smart Status/Test/Benchmark/Schema coloring, `⧉ md`, fenced `⧉ art`, and rich HTML+TSV `⧉ html`
- `pi-copy:` and `pi-html:` OSC8 links are handled by pi itself (clicking copies text or rich HTML+TSV to the clipboard); the link carries a short id, so block size does not matter
- banner headings (`┏━┓` H1 box, `━━━` H2 underline, no `### ` prefix on H3+), `•`/`◦` bullets, `[✓]` task strikethrough + progress bar, and inline number/path/emphasis highlighting
- `▣ png` renders the drawn table/figure/diagram to a PNG with the active theme and copies it to the macOS clipboard (`pi-png:`); inside Orca, `▣ open` writes `.prismantis-pi/art-<hash>.png` inside the worktree once the art stops changing and links it as `file://…#L1`, so desktop opens it in Orca's image viewer and paired/mobile clients preview it from the worktree path (no focus steal on the host)
- extension markdown transformers run before pi's built-in mermaid transformer. Flowchart, state, sequence, class and ER diagrams are laid out by pi's built-in renderer, and prismantis-pi adds the colors and buttons; links inside a diagram are dropped. Pie, gantt, quadrant, mindmap, journey, kanban, gitGraph and xychart use prismantis-pi's own renderers (ported from upstream prismantis), and pi's gets a try when they fail
- a diagram nothing can draw stays as source with one warning, and a note says when an arrow label in a flowchart, state or class diagram had no room; a missing value in an xychart is a gap; `markdown.mermaid` (`off`, `final`, `streaming`) applies to both
- GitHub alert blockquotes (`> [!NOTE]` etc.) get a colored `▌` bar and title, and keep the lists, links and code inside them (on stock pi the extension draws them as plain rows)
- in `regular` TUI mode, where clicks never reach pi, the `pi-*:` buttons are not drawn (Orca's `▣ open` stays) and link targets are printed unless the terminal reports OSC8 support
- `pi --version` reports `<version> (prismantis)`

### Build locally

```bash
bash scripts/build-pi-release.sh --version 1.11.0 --out work/dist
# => work/dist/prismantis-pi-coding-agent-1.11.0.tgz
```

### Automatic releases (GitHub Actions)

- `.github/workflows/watch-pi-release.yml` — every 15 min / on push: checks the newest
  `@earendil-works/pi-coding-agent` npm dist-tag version, checks whether a patched release exists and is
  current, preflights `patches/pi.patch` against that upstream tag, then dispatches `patch-pi.yml`. After two
  failed builds of the same version from the same commit within 24 hours it waits for a new commit or for that day
  to pass; run `patch-pi.yml` by hand to retry sooner.
- `.github/workflows/patch-pi.yml` — builds the patched npm tarball on ubuntu, runs unit tests and
  tmux E2E against the packed tarball, generates `checksums.txt`/`metadata.txt`, attests build
  provenance, and publishes a GitHub release (`v<upstream>` or `v<upstream>-N` rebuild suffix).

### Local auto-update (npm-release delivery)

```bash
bash install-prismantis-pi.sh
```

This installs `~/.pi/agent/prismantis-pi-update/update.sh` and `config`, runs an initial update
(which downloads the latest GitHub release tarball, verifies checksum + optional `gh attestation
verify`, smoke-installs in a scratch prefix, then `npm install -g`s the patched package), and on
macOS loads the hourly launchd agent `com.prismantis-pi.auto-update`. The `prismantis-pi` extension
also calls `update.sh --hook` from `session_start` (throttled hourly, detached) as the pi analogue of
calico-claude's SessionStart hook. The updater self-heals an official npm overwrite (missing
`(prismantis)` marker) on its next run. When the installed pi is newer than the latest patched release,
it keeps that version until a patched release catches up; `update.sh --force` installs the patched one anyway.
When an install fails halfway, it puts the previously installed release back from its cached tarball.

### Watchers / auto-repair

- `tools/watch-pi-release.sh` — launchd hourly poke that dispatches the watch workflow when GitHub's
  scheduler has drifted (this machine only).
- `tools/watch-repair.sh` — background event watcher (upstream npm version change or failed
  patch/watch workflow runs); exits on an event so a Monitor/loop session can repair `patches/pi.patch`
  and re-dispatch the release. Run it from a pi session with long-running work; it prints one event
  line and exits.

### Test

```bash
node --test tests/*.test.mjs
PI_BIN=/path/to/patched/pi node tests/e2e.mjs   # 16 checks vs stock 7
```

## Acknowledgements

- [prismantis](https://github.com/NahumLitvin/prismantis) by Nahum Litvin — the original Claude Code formatter that provides the `figure` layout/reframe engine, ASCII/box-drawing diagram and chart renderers, GitHub alert styling, and the 17 color presets.
- [beautiful-mermaid](https://github.com/lukilabs/beautiful-mermaid) by Craft Docs — the Mermaid parser and text renderer vendored in `src/vendor/mermaid-text.js`.
- [pi](https://github.com/earendil-works/pi) by Earendil Inc. (Mario Zechner) — the coding agent harness, theme schema, and TUI runtime extended by `patches/pi.patch`.
- [coralline](https://github.com/Nanako0129/coralline) — source of the default `morning-haze` personal theme palette.
- Upstream MIT-licensed color palette authors (Catppuccin, Dracula, Nord, Tokyo Night, Gruvbox, Rosé Pine, Everforest, GitHub Primer, One Dark, Solarized, and Neon HUD); see [THIRD_PARTY_NOTICES.md](./THIRD_PARTY_NOTICES.md).

## License

[MIT License](./LICENSE) — see [THIRD_PARTY_NOTICES.md](./THIRD_PARTY_NOTICES.md) for derived code and third-party palette notices.
