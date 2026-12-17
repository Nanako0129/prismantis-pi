import type { ExtensionAPI } from "@earendil-works/pi-coding-agent"
import { spawn } from "node:child_process"
import { existsSync } from "node:fs"
import { homedir } from "node:os"
import { join } from "node:path"
import { createFigureMarkdownTransformer, FIGURE_HINT } from "../src/figure.ts"
import type { FigureTheme } from "../src/figure.ts"
import { createAlertMarkdownTransformer, createDiagramMarkdownTransformer } from "../src/diagrams.ts"
import type { DiagramTheme } from "../src/diagrams.ts"

// Written by install-prismantis-pi.sh; absent on machines that never installed the updater.
const UPDATE_SCRIPT = join(homedir(), ".pi", "agent", "prismantis-pi-update", "update.sh")

type ThemeUI = { readonly theme: FigureTheme & DiagramTheme }

const FIGURE_HINT_SECTION = "prismantis_figure_hint"

const helpText = (themes: readonly string[]): string =>
  [
    "prismantis for pi",
    "",
    "Commands:",
    "  /prismantis  Show this help.",
    "",
    "Figure blocks:",
    '  Ask the model for a ```figure block (for example: "draw the deploy timeline as a ```figure").',
    "  Each row renders in color using the role markup {accent:...}, {warn:...}, {ok:...}, {note:...}, {dim:...}, {strong:...}.",
    "  A figure hint is added to the system prompt before each run so the model knows when a picture helps.",
    "",
    "Themes:",
    ...(themes.length ? [`  Installed: ${themes.join(", ")}`] : []),
    "  Themes are installed as prismantis-<preset> and selected in /settings Theme.",
  ].join("\n")

export default function prismantis(pi: ExtensionAPI): void {
  let ui: ThemeUI | undefined

  // pi keeps ONE markdown transformer per extension (registering again replaces the old
  // one), so compose the figure, mermaid/diagram and GitHub-alert passes into one chain.
  // Patched pi runs extension transformers before its built-in mermaid transformer, so
  // the diagram pass takes over mermaid blocks there; on stock pi the built-in mermaid
  // transformer runs first and the diagram pass sees no fence.
  const figure = createFigureMarkdownTransformer(() => ui?.theme)
  const diagrams = createDiagramMarkdownTransformer(() => ui?.theme)
  const alerts = createAlertMarkdownTransformer(() => ui?.theme)
  pi.registerMarkdownTransformer((markdown, context) => alerts(diagrams(figure(markdown, context), context), context), {
    messageTypes: ["user", "assistant", "summary"],
  })

  // pi's ExtensionUIContext.theme is a getter (interactive-mode.js / runner.js: `get theme() { return theme }`)
  // over the live global theme proxy, so reading ui.theme lazily in the transformer picks up
  // theme changes from /settings without another session_start.
  pi.on("session_start", (_event, ctx) => {
    ui = ctx.ui
    try {
      if (ctx.mode === "tui" && process.env.PRISMANTIS_PI_NO_UPDATE !== "1" && existsSync(UPDATE_SCRIPT)) {
        const child = spawn("/bin/bash", [UPDATE_SCRIPT, "--hook"], {
          detached: true,
          stdio: "ignore",
          env: process.env,
        })
        child.unref()
      }
    } catch {
      // Auto-update is best-effort and must never block or fail a session.
    }
  })

  pi.on("before_agent_start", (event) => {
    event.systemPromptOptions.sections[FIGURE_HINT_SECTION] = FIGURE_HINT
  })

  pi.registerCommand("prismantis", {
    description: "Show prismantis help",
    handler: async (_args, ctx) => {
      const names = typeof ctx.ui.getAllThemes === "function" ? ctx.ui.getAllThemes().map((theme) => theme.name) : []
      const themes = names.filter((name) => name.startsWith("prismantis-") || name === "morning-haze").sort()
      ctx.ui.notify(helpText(themes), "info")
    },
  })
}
