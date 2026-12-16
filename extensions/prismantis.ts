import type { ExtensionAPI } from "@earendil-works/pi-coding-agent"
import { createFigureMarkdownTransformer, FIGURE_HINT } from "../src/figure.ts"
import type { FigureTheme } from "../src/figure.ts"

type ThemeUI = { readonly theme: FigureTheme }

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

  pi.registerMarkdownTransformer(createFigureMarkdownTransformer(() => ui?.theme), {
    messageTypes: ["user", "assistant", "summary"],
  })

  // pi's ExtensionUIContext.theme is a getter (interactive-mode.js / runner.js: `get theme() { return theme }`)
  // over the live global theme proxy, so reading ui.theme lazily in the transformer picks up
  // theme changes from /settings without another session_start.
  pi.on("session_start", (_event, ctx) => {
    ui = ctx.ui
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
