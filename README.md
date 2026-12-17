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

Flowchart, state, sequence, class, ER, pie, gantt, quadrant, mindmap, journey, kanban, gitGraph, and xychart-beta render through prismantis' ANSI renderer with `⧉ source`, `⧉ art`, `▣ png`, and `▣ open`.

![Mermaid flowchart and state diagram](docs/images/03-mermaid-flow-state.png)

![Mermaid journey, kanban, gitGraph, and xychart](docs/images/04-mermaid-journey-kanban-git-xy.png)

### Code blocks & interactive actions

Code blocks get syntax highlighting and `⧉ copy` (`pi-copy:` OSC8 links copy directly to the clipboard). `▣ png` renders the drawn art to a PNG and places it on the macOS clipboard.

![Code block copy button and TIP alert](docs/images/05-code-and-alert.png)

### Orca `▣ open` viewer

Inside Orca, art PNGs are prefetched to `.prismantis-pi/art-<hash>.png` inside the worktree and linked via `file://…#L1`. `⌘`-clicking `▣ open` opens the PNG in Orca's split image viewer on desktop (or previews locally on paired/mobile clients).

![Orca split view with terminal and image viewer](docs/images/06-orca-open-viewer.png)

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
node tests/e2e.mjs            # real pi 1.10.0 in tmux, offline replay session
```

(On Node v24.21.0 a bare directory argument is treated as a module path, so use the glob form.)

## Limits

pi's extension API renders assistant replies with its own built-in Markdown component (there is no hook to replace the code-block renderer, the message components, or the table frame). So what prismantis draws that pi does not get:

- `figure` blocks in color (via `registerMarkdownTransformer`)
- 17 themes, plus the personal `morning-haze` theme
- the model-only figure hint (via `before_agent_start`)
- `/prismantis` help command

Not carried over (pi API boundary): code-block cards, table frame styles, prompt/reply bubbles, turn footer, RTL layout. Copy buttons and `▣ png` / Orca `▣ open` are provided by the patched-pi section below. Mermaid diagrams, LaTeX, syntax highlighting, diffs and tool rows are already drawn by pi itself with the active prismantis theme.


## Patched pi (core patches) and automatic releases

`patches/pi.patch` patches upstream `@earendil-works/pi-coding-agent` (v1.10.0):

- assistant replies (text + thinking) are drawn on a full-width `toolPendingBg` background card
- markdown links always emit OSC8 links; code blocks get `⧉ copy`, tables get `⧉ md ⧉ art ⧉ html`, diagrams/figures get `⧉ source ⧉ art`
- `pi-copy:` OSC8 links are handled by pi itself (clicking copies to clipboard)
- `▣ png` renders the drawn table/figure/diagram to a PNG with the active theme and copies it to the macOS clipboard (`pi-png:`); inside Orca, `▣ open` writes `.prismantis-pi/art-<hash>.png` inside the worktree as soon as the art renders and links it as `file://…#L1`, so desktop opens it in Orca's image viewer and paired/mobile clients preview it from the worktree path (no focus steal on the host)
- extension markdown transformers run before pi's built-in mermaid transformer, so prismantis-pi's own mermaid/chart renderer (ported from upstream prismantis: flowchart, state, sequence, class, ER, pie, gantt, quadrant, mindmap, journey, kanban, gitGraph, xychart) takes over
- GitHub alert blockquotes (`> [!NOTE]` etc.) are rendered by prismantis-pi
- `pi --version` reports `<version> (prismantis)`

### Build locally

```bash
bash scripts/build-pi-release.sh --version 1.10.0 --out work/dist
# => work/dist/prismantis-pi-coding-agent-1.10.0.tgz
```

### Automatic releases (GitHub Actions)

- `.github/workflows/watch-pi-release.yml` — every 15 min / on push: checks the newest
  `@earendil-works/pi-coding-agent` npm dist-tag version, checks whether a patched release exists and is
  current, preflights `patches/pi.patch` against that upstream tag, then dispatches `patch-pi.yml`.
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
`(prismantis)` marker) on its next run.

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
PI_BIN=/path/to/patched/pi node tests/e2e.mjs   # 9 checks vs stock 7
```

## Acknowledgements

- [prismantis](https://github.com/NahumLitvin/prismantis) by Nahum Litvin — the original Claude Code formatter that provides the `figure` layout/reframe engine, ASCII/box-drawing diagram and chart renderers, GitHub alert styling, and the 17 color presets.
- [beautiful-mermaid](https://github.com/lukilabs/beautiful-mermaid) by Craft Docs — the Mermaid parser and text renderer vendored in `src/vendor/mermaid-text.js`.
- [pi](https://github.com/earendil-works/pi) by Earendil Inc. (Mario Zechner) — the coding agent harness, theme schema, and TUI runtime extended by `patches/pi.patch`.
- [coralline](https://github.com/Nanako0129/coralline) — source of the default `morning-haze` personal theme palette.
- Upstream MIT-licensed color palette authors (Catppuccin, Dracula, Nord, Tokyo Night, Gruvbox, Rosé Pine, Everforest, GitHub Primer, One Dark, Solarized, and Neon HUD); see [THIRD_PARTY_NOTICES.md](./THIRD_PARTY_NOTICES.md).

## License

[MIT License](./LICENSE) — see [THIRD_PARTY_NOTICES.md](./THIRD_PARTY_NOTICES.md) for derived code and third-party palette notices.
