# prismantis-pi

prismantis-pi is a pi package for the pi coding agent that brings prismantis' colorful Claude-style terminal presentation to pi: figures in ` ```figure ` fenced blocks are recolored through the active pi theme, and all 17 prismantis presets (including monochrome) are available as pi themes under `themes/prismantis-<preset>.json`.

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

Not carried over (pi API boundary): copy buttons, code-block cards, table frame styles, prompt/reply bubbles, turn footer, RTL layout. Mermaid diagrams, LaTeX, syntax highlighting, diffs and tool rows are already drawn by pi itself with the active prismantis theme.
