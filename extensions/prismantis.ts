import type { ExtensionAPI } from "@earendil-works/pi-coding-agent"
import { spawn, spawnSync } from "node:child_process"
import { existsSync } from "node:fs"
import { homedir } from "node:os"
import { join } from "node:path"
import { createFigureMarkdownTransformer, FIGURE_HINT } from "../src/figure.ts"
import type { FigureTheme } from "../src/figure.ts"
import { createAlertMarkdownTransformer, createDiagramMarkdownTransformer } from "../src/diagrams.ts"
import type { DiagramTheme } from "../src/diagrams.ts"
import { READ_MEDIA_PARAMETERS, readMedia } from "../src/media.ts"
import type { MediaModelRegistry, ReadMediaParams } from "../src/media.ts"

// Written by install-prismantis-pi.sh; absent on machines that never installed the updater.
const UPDATE_SCRIPT = join(homedir(), ".pi", "agent", "prismantis-pi-update", "update.sh")

type ThemeUI = { readonly theme: FigureTheme & DiagramTheme }

const FIGURE_HINT_SECTION = "prismantis_figure_hint"

const helpText = (themes: readonly string[]): string =>
  [
    "prismantis for pi",
    "",
    "Commands:",
    "  /prismantis            Show this help.",
    "  /prismantis copy       Copy the last assistant reply.",
    "  /prismantis copy code  Copy the last code block from the last reply.",
    "",
    "Figure blocks:",
    '  Ask the model for a ```figure block (for example: "draw the deploy timeline as a ```figure").',
    "  Each row renders in color using the role markup {accent:...}, {warn:...}, {ok:...}, {note:...}, {dim:...}, {strong:...}.",
    "  A figure hint is added to the system prompt before each run so the model knows when a picture helps.",
    "",
    "Media tool:",
    "  read_media reads local audio/video via google-ai-ultra (Gemini 4) or audio via openai-codex/gpt-6.3-astra.",
    "  Large files (>14 MiB) and start/end trims use ffmpeg when installed.",
    "",
    "Themes:",
    ...(themes.length ? [`  Installed: ${themes.join(", ")}`] : []),
    "  Themes are installed as prismantis-<preset> and selected in /settings Theme.",
  ].join("\n")

const writeClipboard = (text: string): boolean => {
  const candidates: [string, string[]][] =
    process.platform === "darwin"
      ? [["pbcopy", []]]
      : process.platform === "win32"
        ? [["clip", []]]
        : [
            ["wl-copy", []],
            ["xclip", ["-selection", "clipboard"]],
            ["xsel", ["--clipboard", "--input"]],
          ]
  for (const [cmd, args] of candidates) {
    // wl-copy and xclip leave a process behind to serve the clipboard. It inherits our stdout and stderr, so piping
    // those would make spawnSync wait for it until the timeout and report a failure.
    const res = spawnSync(cmd, args, { input: text, stdio: ["pipe", "ignore", "ignore"], timeout: 4000 })
    if (!res.error && res.status === 0) return true
  }
  return false
}

const lastAssistantText = (entries: readonly unknown[]): string | undefined => {
  for (let i = entries.length - 1; i >= 0; i--) {
    const entry = entries[i] as { type?: string; message?: { role?: string; content?: unknown } } | undefined
    const msg = entry?.type === "message" ? entry.message : undefined
    if (msg?.role !== "assistant") continue
    if (typeof msg.content === "string" && msg.content.trim()) return msg.content.trim()
    if (Array.isArray(msg.content)) {
      const parts = msg.content
        .filter((b): b is { type?: string; text?: string } => Boolean(b && typeof b === "object"))
        .filter((b) => b.type === "text" && typeof b.text === "string" && b.text.trim())
        .map((b) => b.text!.trim())
      if (parts.length > 0) return parts.join("\n\n")
    }
  }
  return undefined
}

const lastCodeBlock = (markdown: string): string | undefined => {
  const matches = [...markdown.matchAll(/^ {0,3}(`{3,}|~{3,})[^\n]*\n([\s\S]*?)^ {0,3}\1[ \t]*$/gm)]
  const last = matches.at(-1)
  return last?.[2]?.replace(/\n$/, "")
}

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

  if (typeof (pi as { registerTool?: unknown }).registerTool === "function") {
    pi.registerTool({
      name: "read_media",
      label: "read_media",
      description:
        "Analyze a local audio or video file. Video uses google-ai-ultra (Gemini 4, supports auto/static/agentic processing). Audio uses google-ai-ultra (Gemini 4) or openai-codex/gpt-6.3-astra. Files exceeding the inline limit or specifying start/end are trimmed/compressed with ffmpeg if installed.",
      promptSnippet: "Analyze local audio or video files",
      promptGuidelines: [
        "Use read_media (not read) for audio and video files (mp3, wav, m4a, ogg, flac, mp4, mov, webm, etc.).",
      ],
      parameters: READ_MEDIA_PARAMETERS as never,
      async execute(_toolCallId, rawParams, signal, _onUpdate, ctx) {
        const params = rawParams as ReadMediaParams
        const registry = ctx.modelRegistry as unknown as MediaModelRegistry
        const result = await readMedia(params, ctx.cwd, registry, ctx.model, signal)
        const d = result.details
        const metaParts = [
          `${d.kind} ${d.mimeType}`,
          `${d.provider}/${d.model}`,
          d.transcoded ? `transcoded ${(d.originalBytes / 1024).toFixed(0)}KB→${(d.sentBytes / 1024).toFixed(0)}KB` : `${(d.sentBytes / 1024).toFixed(0)}KB`,
          ...(d.trimmed ? ["trimmed"] : []),
          ...(d.processing ? [`processing=${d.processing}`] : []),
          ...(d.truncated ? ["truncated"] : []),
          ...(d.agenticSteps ? [`agentic_steps=${d.agenticSteps}`] : []),
        ]
        return {
          content: [{ type: "text", text: `[read_media: ${metaParts.join(" · ")}]\n\n${result.text}` }],
          details: d,
        }
      },
    })
  }

  pi.registerCommand("prismantis", {
    description: "Show prismantis help or copy last reply (/prismantis copy [code])",
    handler: async (args, ctx) => {
      const sub = (args ?? "").trim().toLowerCase().replace(/\s+/g, " ")
      if (sub === "copy" || sub === "copy code") {
        const entries =
          typeof (ctx as { sessionManager?: { getBranch?: () => unknown[] } }).sessionManager?.getBranch === "function"
            ? (ctx as { sessionManager: { getBranch: () => unknown[] } }).sessionManager.getBranch()
            : []
        const reply = lastAssistantText(entries)
        if (!reply) {
          ctx.ui.notify("No assistant reply found to copy.", "warning")
          return
        }
        const target = sub === "copy code" ? lastCodeBlock(reply) : reply
        if (target === undefined) {
          ctx.ui.notify("No fenced code block found in the last reply.", "warning")
          return
        }
        const ok = writeClipboard(target)
        ctx.ui.notify(
          ok
            ? sub === "copy code"
              ? "Copied last code block to clipboard."
              : "Copied last reply to clipboard."
            : "Clipboard copy failed.",
          ok ? "info" : "error",
        )
        return
      }
      const names = typeof ctx.ui.getAllThemes === "function" ? ctx.ui.getAllThemes().map((theme) => theme.name) : []
      const themes = names.filter((name) => name.startsWith("prismantis-") || name === "morning-haze").sort()
      ctx.ui.notify(helpText(themes), "info")
    },
  })
}
