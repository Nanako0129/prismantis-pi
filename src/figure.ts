/**
 * Figure logic ported from prismantis plugin/hooks/figure.tsx and plugin/hooks/markdown.ts
 * (fork of NahumLitvin/prismantis, MIT), plus the pi MarkdownTransformer that draws ```figure
 * blocks as ANSI-styled inline code spans.
 *
 * No runtime import from pi packages: this module only depends on ./layout.ts so tests can import
 * it without node_modules. It uses erasable TypeScript syntax only (node native type stripping).
 */

import { cells, createBlockCache, graphemes, width, workingButtons } from "./layout.ts"
import type { PrismantisHost } from "./layout.ts"

export const FIGURE_ROLES = ["accent", "warn", "ok", "note", "dim", "strong"] as const

export type FigureRole = (typeof FIGURE_ROLES)[number]

export type FigureRun = { text: string; role?: FigureRole }

export type FigureFinding = { line: number; message: string }

export const FIGURE_MAX_COLUMNS = 100

export const FIGURE_MAX_LINES = 80

export const FIGURE_SAFE_COLUMNS = 74

export const RAW_MAX_LINE = FIGURE_MAX_COLUMNS * 4

const LISTED_GLYPHS = 8

export const FIGURE_GLYPHS = "─│┌┐└┘├┤┬┴┼═║→←►◄▲▼✓✗●○█▏■□·"

export const FIGURE_HINT = [
  "A fenced block whose opening line is exactly ```figure is drawn as a text picture, as written.",
  "Prefer one over mermaid when position carries meaning: durations racing on a time axis, a screen layout, phases, before/after; mermaid stays for plain flows and charts; none for short answers, code changes or reports. The prose never retells the picture.",
  "When asked to explain, compare or plan something and pictures would help, build the reply around them, with the core on the first screen as a picture or a sentence.",
  "Figures only: color with {role:text}, not nested: accent for lines, warn for risk, ok for healthy, note for time, dim for asides, strong for emphasis.",
  `At most ${FIGURE_SAFE_COLUMNS} columns, glyphs one column wide such as ${FIGURE_GLYPHS}, no emoji or tabs; markup takes no columns, so align on the drawn text and pad box rows to the top border. CJK letters take two columns, count them twice. Draw a time axis with edge ticks like ▏───▏───▏, not ├┼┤: █ fills its cell, ├┼┤ sit mid-cell.`,
].join(" ")

const MARKUP = new RegExp(`\\{(${FIGURE_ROLES.join("|")})(?::([^{}]*)\\}|\\}([^{}]*)\\{\\/\\1\\})`, "g")
const MARKER = /\{([A-Za-z][\w-]*):/g
const TEXT_FORMS: Record<string, string> = { "▶": "►", "◀": "◄" }
const EMOJI_CAPABLE = /\p{Extended_Pictographic}|\p{Emoji_Presentation}|\u20e3/u
const CONTROL = /[\0-\x08\x0b-\x1f\x7f-\x9f]/
const DIRECTION_MARK = /[\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]/
const INVISIBLE = /[\u00ad\u200b-\u200d\u2028\u2029\ufeff]/

const isRole = (name: string | undefined): name is FigureRole => FIGURE_ROLES.some((role) => role === name)

export const isFigureLang = (lang: string): boolean => lang.toLowerCase() === "figure"

const textForm = (text: string): string => text.replace(/[▶◀]/g, (glyph) => TEXT_FORMS[glyph] ?? glyph)

export const figureRuns = (line: string): FigureRun[] => {
  const runs: FigureRun[] = []
  let at = 0
  for (const match of line.matchAll(MARKUP)) {
    const [whole, role, colonText, tagText] = match
    const text = colonText ?? tagText ?? ""
    if (match.index > at) runs.push({ text: textForm(line.slice(at, match.index)) })
    if (text && isRole(role)) runs.push({ text: textForm(text), role })
    at = match.index + whole.length
  }
  if (at < line.length) runs.push({ text: textForm(line.slice(at)) })
  return runs
}

export const figureText = (line: string): string => figureRuns(line).map((run) => run.text).join("")

const swapsTwoLetters = (name: string, role: string): boolean => {
  if (name.length !== role.length) return false
  const differ = [...name].flatMap((letter, i) => (letter === role[i] ? [] : [i]))
  const [first = -1, second = -1] = differ
  return differ.length === 2 && second === first + 1 && name[first] === role[second] && name[second] === role[first]
}

const markupMessage = (marker: RegExpExecArray, drawn: ReadonlySet<number>, lastClose: number): string | undefined => {
  const [written, name = ""] = marker
  if (drawn.has(marker.index)) return undefined
  const lower = name.toLowerCase()
  const role = FIGURE_ROLES.find((candidate) => candidate === lower || swapsTwoLetters(lower, candidate))
  if (!role) return undefined
  if (name !== role) return `"${written}" is not a role, roles are ${FIGURE_ROLES.join(", ")} in lower case`
  if (lastClose < marker.index + written.length) return `"${written}" is not closed, end it with }`
  return `"${written}" holds braces, markup does not nest`
}

const markupMessages = (line: string): string[] => {
  const drawn = new Set([...line.matchAll(MARKUP)].map((match) => match.index))
  const lastClose = line.lastIndexOf("}")
  return [...line.matchAll(MARKER)].flatMap((marker) => markupMessage(marker, drawn, lastClose) ?? [])
}

const quoted = (glyphs: readonly string[]): string => {
  const distinct = [...new Set(glyphs)]
  const listed = distinct
    .slice(0, LISTED_GLYPHS)
    .map((glyph) => `"${glyph}"`)
    .join(", ")
  return distinct.length > LISTED_GLYPHS ? `${listed} and ${distinct.length - LISTED_GLYPHS} more` : listed
}

const lineMessages = (line: string): string[] => {
  const text = figureText(line)
  const glyphs = graphemes(text)
  const emoji = glyphs.filter((glyph) => EMOJI_CAPABLE.test(glyph))
  const columns = width(text)
  return [
    ...(columns > FIGURE_MAX_COLUMNS ? [`${columns} columns wide, at most ${FIGURE_MAX_COLUMNS}`] : []),
    ...(text.includes("\t") ? ["tab, use spaces"] : []),
    ...(CONTROL.test(text) ? ["control character, use plain text"] : []),
    ...(DIRECTION_MARK.test(text) ? ["direction mark, use plain text"] : []),
    ...(INVISIBLE.test(text) ? ["invisible character, use plain text"] : []),
    ...(emoji.length ? [`${quoted(emoji)} may draw as an emoji, use a text glyph`] : []),
    ...markupMessages(line),
  ]
}

const withoutTrailingBlanks = (lines: readonly string[]): readonly string[] => {
  let end = lines.length
  while (end > 0 && !lines[end - 1]?.trim()) end--
  return lines.slice(0, end)
}

export const checkFigure = (lines: readonly string[], first = 0): FigureFinding[] =>
  lines.flatMap((line, index) => lineMessages(line).map((message) => ({ line: first + index + 1, message })))

const leadingBlanks = (lines: readonly string[]): number => {
  const start = lines.findIndex((line) => line.trim())
  return start < 0 ? lines.length : start
}

type Cell = { glyph: string; role?: FigureRole }

type Frame = { top: number; left: number; corner: number; edges: readonly number[] }

const TOP_LEFT = "┌╔╭"
const TOP_RIGHT = "┐╗╮"
const BOTTOM_LEFT = "└╚╰"
const BOTTOM_RIGHT = "┘╝╯"
const SIDE = "│║├┤┼╟╢╠╣"
const RULE = "─═"
const MAX_REFRAMES = 200

const isOf = (set: string, glyph: string | undefined): boolean => !!glyph && set.includes(glyph)

const cellsOf = (runs: readonly FigureRun[]): Cell[] => runs.flatMap((run) => cells(run.text).map((glyph) => ({ glyph, role: run.role })))

const runsOf = (row: readonly Cell[]): FigureRun[] =>
  row.reduce<FigureRun[]>((runs, cell) => {
    const last = runs.at(-1)
    if (last && last.role === cell.role) last.text += cell.glyph
    else runs.push(cell.role ? { text: cell.glyph, role: cell.role } : { text: cell.glyph })
    return runs
  }, [])

const nearest = (row: readonly Cell[], from: number, target: number, set: string): number => {
  let best = -1
  row.forEach((cell, column) => {
    if (column > from && isOf(set, cell.glyph) && (best < 0 || Math.abs(column - target) < Math.abs(best - target))) best = column
  })
  return best
}

const frameAt = (grid: readonly Cell[][], top: number, left: number): Frame | undefined => {
  const row = grid[top]!
  const corner = row.findIndex((cell, column) => column > left && (isOf(TOP_RIGHT, cell.glyph) || isOf(TOP_LEFT, cell.glyph)))
  if (corner < 0 || !isOf(TOP_RIGHT, row[corner]?.glyph)) return undefined
  const edges = [corner]
  for (let line = top + 1; line < grid.length; line++) {
    const cells = grid[line]!
    const start = cells[left]?.glyph
    if (isOf(BOTTOM_LEFT, start)) {
      const end = nearest(cells, left, corner, BOTTOM_RIGHT)
      return end < 0 ? undefined : { top, left, corner, edges: [...edges, end] }
    }
    if (!isOf(SIDE, start)) return undefined
    const edge = nearest(cells, left, corner, SIDE)
    if (edge < 0) return undefined
    edges.push(edge)
  }
  return undefined
}

const framesOf = (grid: readonly Cell[][]): Frame[] =>
  grid
    .flatMap((row, top) => row.flatMap((cell, left) => (isOf(TOP_LEFT, cell.glyph) ? [frameAt(grid, top, left)] : [])))
    .filter((frame): frame is Frame => frame !== undefined)
    .sort((a, b) => a.corner - a.left - (b.corner - b.left))

const fillOf = (row: readonly Cell[], edge: number, border: boolean): string => {
  const before = row[edge - 1]?.glyph
  return before && isOf(RULE, before) ? before : border ? "─" : " "
}

const spareBefore = (row: readonly Cell[], edge: number, fill: string): number => {
  let run = 0
  while (row[edge - 1 - run]?.glyph === fill) run++
  return Math.max(0, run - 1)
}

const blanks = (count: number, glyph: string, role?: FigureRole): Cell[] =>
  Array.from({ length: count }, () => (glyph === " " || !role ? { glyph } : { glyph, role }))

const spacesAfter = (row: readonly Cell[], edge: number, most: number): number => {
  let run = 0
  while (run < most && row[edge + 1 + run]?.glyph === " ") run++
  return run
}

const firstAfter = (row: readonly Cell[], column: number): number =>
  row.findIndex((cell, at) => at > column && cell.glyph !== " " && cell.glyph !== "")

const place = (row: Cell[], edge: number, target: number, shift: number, fill: string): boolean => {
  if (target < edge) row.splice(target, edge - target)
  if (target > edge) row.splice(edge, 0, ...blanks(target - edge, fill, row[edge]?.role))
  if (shift > 0) row.splice(target + 1, 0, ...blanks(shift, " "))
  if (shift < 0) row.splice(target + 1, spacesAfter(row, target, -shift))
  return target !== edge || shift !== 0
}

const pushRight = (grid: Cell[][], frame: Frame, frames: readonly Frame[], by: number): void => {
  const bottom = frame.top + frame.edges.length - 1
  const pushed = new Set(Array.from({ length: frame.edges.length }, (_, i) => frame.top + i))
  for (const other of [...frames].sort((a, b) => a.left - b.left)) {
    const rows = Array.from({ length: other.edges.length }, (_, i) => other.top + i)
    if (other.left <= frame.corner || !rows.some((row) => pushed.has(row))) continue
    if (
      other.top <= bottom &&
      other.top + other.edges.length - 1 >= frame.top &&
      rows.every((row) => row >= frame.top && row <= bottom)
    )
      continue
    for (const row of rows) {
      if (pushed.has(row)) continue
      grid[row]!.splice(other.left, 0, ...blanks(by, " "))
      pushed.add(row)
    }
  }
}

const fit = (grid: Cell[][], frame: Frame, frames: readonly Frame[]): boolean => {
  const last = frame.edges.length - 1
  const rows = frame.edges.map((_, i) => grid[frame.top + i]!)
  const fills = frame.edges.map((edge, i) => fillOf(rows[i]!, edge, i === 0 || i === last))
  const reaches = frame.edges.map((edge, i) => (i === 0 ? edge : edge - spareBefore(rows[i]!, edge, fills[i]!)))
  const target = Math.max(frame.corner, ...reaches)
  const after = firstAfter(rows[0]!, frame.corner)
  const shifts = frame.edges.map((edge, i) => (after >= 0 && firstAfter(rows[i]!, edge) === after ? edge - frame.corner : 0))
  const moved = frame.edges.map((edge, i) => place(rows[i]!, edge, target, shifts[i]!, fills[i]!)).some(Boolean)
  if (target > frame.corner) pushRight(grid, frame, frames, target - frame.corner)
  return moved
}

export const reframe = (rows: readonly (readonly FigureRun[])[]): FigureRun[][] => {
  const grid = rows.map(cellsOf)
  for (let pass = 0; pass < MAX_REFRAMES; pass++) {
    const frames = framesOf(grid)
    if (!frames.some((frame) => fit(grid, frame, frames))) break
  }
  return grid.map(runsOf)
}

export type FigureDecision = { rows: FigureRun[][]; texts: string[]; widest: number } | { note: string }

export const drawable = (lines: readonly string[]): FigureDecision => {
  const rows = reframe(lines.map(figureRuns))
  const texts = rows.map((runs) => runs.map((run) => run.text).join(""))
  return { rows, texts, widest: Math.max(0, ...texts.map(width)) }
}

export const decide = (raw: readonly string[]): FigureDecision => {
  const tooLong = raw.findIndex((line) => line.length > RAW_MAX_LINE)
  if (tooLong >= 0) return { note: `figure line ${tooLong + 1} is ${raw[tooLong]!.length} characters long` }
  if (raw.length > FIGURE_MAX_LINES * 2) return { note: `figure has ${raw.length} lines, at most ${FIGURE_MAX_LINES}` }
  const first = leadingBlanks(raw)
  const lines = withoutTrailingBlanks(raw.slice(first))
  if (lines.length > FIGURE_MAX_LINES) return { note: `figure has ${lines.length} lines, at most ${FIGURE_MAX_LINES}` }
  const [finding] = checkFigure(lines, first)
  return finding ? { note: `figure line ${finding.line}: ${finding.message}` } : drawable(lines)
}

/** The part of pi's Theme the transformer uses. Kept structural so tests need no pi import. */
export type FigureTheme = {
  fg(token: string, text: string): string
  bold(text: string): string
  /** Background style (pi Theme.bg). When present, figure rows are drawn on a full-width card. */
  bg?(token: string, text: string): string
}

/** The part of pi's MarkdownTransformContext the transformer uses. */
export type MarkdownTransformContext = {
  messageType: string
  isStreaming: boolean
  availableWidth: number
  messageId?: string
  timestamp?: string
  prismantis?: PrismantisHost
}

export type MarkdownTransformer = (markdown: string, context: MarkdownTransformContext) => string

const ROLE_TOKENS: Record<FigureRole, string> = {
  // Upstream draws the accent role in theme.diagram; pi has no diagram token, and
  // diagram == link in most presets (matches prismantis' OpenCode port), so use mdLink.
  accent: "mdLink",
  warn: "error",
  ok: "success",
  note: "warning",
  dim: "muted",
  strong: "text",
}

const FIGURE_SURFACES = new Set(["user", "assistant", "summary"])

// CommonMark: up to 3 spaces of indentation start a fence; 4+ is an indented code block.
const FENCE = /^ {0,3}(`{3,}|~{3,})[ \t]*([\w+-]*)/

const closerOf = (run: string): RegExp => new RegExp(`^ {0,3}\\${run[0]}{${run.length},}[ \\t]*$`)

const stripEol = (line: string): string => line.replace(/\r?\n$/, "")

const splitLines = (markdown: string): string[] => {
  const lines: string[] = []
  let at = 0
  while (at < markdown.length) {
    const newline = markdown.indexOf("\n", at)
    if (newline < 0) {
      lines.push(markdown.slice(at))
      break
    }
    lines.push(markdown.slice(at, newline + 1))
    at = newline + 1
  }
  return lines
}

// Same inline-code encoding pi's mermaid transformer uses, so Markdown keeps spacing and
// box-drawing characters.
const codeSpan = (line: string): string => {
  const content = line || "\u00a0"
  const longestBacktickRun = Math.max(0, ...Array.from(content.matchAll(/`+/g), (match) => match[0].length))
  const fence = "`".repeat(longestBacktickRun + 1)
  const padding = content.startsWith("`") || content.endsWith("`") ? " " : ""
  return `${fence}${padding}${content}${padding}${fence}`
}

const styledRun = (theme: FigureTheme, run: FigureRun): string => {
  if (!run.role) return theme.fg("mdCodeBlock", run.text)
  const token = ROLE_TOKENS[run.role]
  return run.role === "strong" ? theme.fg(token, theme.bold(run.text)) : theme.fg(token, run.text)
}

const BG_TOKEN = "toolPendingBg"
const useCardBg = (theme: FigureTheme): boolean =>
  typeof theme.bg === "function" && process.env.PRISMANTIS_PI_MESSAGE_STYLE !== "framed"

const copyLink = (theme: FigureTheme, label: string, text?: string, url?: string): string => {
  const href = url ?? `pi-copy:${Buffer.from(text ?? "", "utf8").toString("base64url")}`
  return `\x1b]8;;${href}\x07${theme.fg("muted", label)}\x1b]8;;\x07`
}

const pngUrl = (lines: readonly string[], columns: number, open = false): string =>
  `${open ? "pi-png-open" : "pi-png"}:${Buffer.from(JSON.stringify({ lines, columns }), "utf8").toString("base64url")}`
const isOrcaSession = (): boolean => Boolean(process.env.ORCA_WORKTREE_ID || process.env.ORCA_WORKSPACE_ID || process.env.ORCA_TERMINAL_HANDLE)

const copyLinksRow = (
  theme: FigureTheme,
  parts: readonly { label: string; text?: string; url?: string }[],
  artWidth: number,
  indent: string,
): string | null => {
  if (parts.length === 0) return null
  const plain = parts.map((part) => part.label).join(" ")
  const pad = " ".repeat(Math.max(0, artWidth - width(plain)))
  return `${indent}${codeSpan(pad + parts.map((part) => copyLink(theme, part.label, part.text, part.url)).join(" "))}`
}

const renderRows = (
  theme: FigureTheme,
  rows: readonly (readonly FigureRun[])[],
  indent = "",
  cardWidth?: number,
  source = "",
  host?: PrismantisHost,
): string => {
  const styledRows = rows.map((row) => row.map((run) => styledRun(theme, run)).join(""))
  const hasCardBg = typeof cardWidth === "number" && useCardBg(theme)
  const rendered = rows.map((row, index) => {
    const styled = styledRows[index]!
    if (!hasCardBg) return indent + codeSpan(styled)
    const text = row.map((run) => run.text).join("")
    const room = Number.isFinite(cardWidth) ? Math.max(0, cardWidth) : 0
    const rowWidth = width(text)
    const left = rowWidth > 0 && room > rowWidth ? 1 : 0
    const right = Math.max(0, room - left - rowWidth)
    const padded = `${" ".repeat(left)}${styled}${" ".repeat(right)}`
    return indent + codeSpan(theme.bg!(BG_TOKEN, padded))
  })
  const art = rows.map((row) => row.map((run) => run.text).join("")).join("\n")
  const artWidth = Math.max(0, ...art.split("\n").map(width))
  const parts: { label: string; text?: string; url?: string }[] = [
    { label: "⧉ source", text: source },
    { label: "⧉ art", text: art },
  ]
  if (process.platform === "darwin") {
    parts.push({ label: "▣ png", url: pngUrl(styledRows, artWidth) })
    if (isOrcaSession()) parts.push({ label: "▣ open", url: pngUrl(styledRows, artWidth, true) })
  }
  const links = copyLinksRow(theme, workingButtons(parts, host), artWidth, indent)
  return [...(links ? [links] : []), ...rendered].join("  \n")
}

const withWarning = (raw: string, theme: FigureTheme, warning: string, indent = ""): string => {
  const gap = raw.endsWith("\n") ? "" : "\n"
  return `${raw}${gap}${indent}${codeSpan(theme.fg("warning", warning))}  \n`
}

/**
 * Replace top-level ```figure fenced blocks with ANSI-styled inline code spans, one per row.
 * Invalid or over-wide figures stay as the raw fence with a warning code span after it.
 */
export const createFigureMarkdownTransformer =
  (getTheme: () => FigureTheme | undefined): MarkdownTransformer => {
  const cached = createBlockCache()
  return (markdown, context) => {
    if (!FIGURE_SURFACES.has(context.messageType)) return markdown
    if (!/figure/i.test(markdown)) return markdown
    const theme = getTheme()
    if (!theme) return markdown
    const lookNow = () => [
      ...["mdCodeBlock", ...Object.values(ROLE_TOKENS)].map((token) => theme.fg(token, "")),
      useCardBg(theme) ? theme.bg!(BG_TOKEN, "") : "",
      workingButtons([{ url: "pi-copy:" }, { url: "pi-png-open:" }], context.prismantis).length,
      isOrcaSession(),
    ].join()
    let look: string | undefined
    const lines = splitLines(markdown)
    const out: string[] = []
    let at = 0
    while (at < lines.length) {
      const fence = FENCE.exec(stripEol(lines[at]!))
      if (!fence) {
        out.push(lines[at]!)
        at++
        continue
      }
      const run = fence[1]!
      const lang = fence[2] ?? ""
      const closer = closerOf(run)
      let end = at + 1
      while (end < lines.length && !closer.test(stripEol(lines[end]!))) end++
      if (end >= lines.length || !isFigureLang(lang)) {
        const stop = end < lines.length ? end + 1 : end
        out.push(lines.slice(at, stop).join(""))
        at = stop
        continue
      }
      const raw = lines.slice(at, end + 1).join("")
      const indent = /^ {0,3}/.exec(lines[at]!)?.[0] ?? ""
      // CommonMark strips up to the fence's indentation from each content line.
      const body = lines.slice(at + 1, end).map((line) => stripEol(line).slice(
        Math.min(indent.length, /^ */.exec(stripEol(line))![0].length),
      ))
      look ??= lookNow()
      out.push(cached(look, `${context.availableWidth}\0${raw}`, () => {
        const decision = decide(body)
        if ("note" in decision) return withWarning(raw, theme, decision.note, indent)
        if (decision.rows.length === 0) return raw
        if (
          typeof context.availableWidth === "number" &&
          Number.isFinite(context.availableWidth) &&
          decision.widest > context.availableWidth
        ) {
          return withWarning(raw, theme, `figure is ${decision.widest} cols, ${context.availableWidth} fit`, indent)
        }
        const cardWidth = useCardBg(theme) && typeof context.availableWidth === "number" && Number.isFinite(context.availableWidth)
          ? context.availableWidth
          : undefined
        return `${renderRows(theme, decision.rows, indent, cardWidth, body.join("\n"), context.prismantis)}\n`
      }))
      at = end + 1
    }
    return out.join("")
  }
}
