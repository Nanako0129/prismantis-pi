/**
 * Mermaid diagram renderer ported from prismantis plugin/hooks/mermaid.tsx
 * (fork of NahumLitvin/prismantis, MIT). Draws ```mermaid fenced blocks as ANSI-colored
 * inline code spans for pi's Markdown renderer, using the vendored beautiful-mermaid ASCII
 * renderer plus the prismantis pie, gantt, quadrant, mindmap, journey, kanban and gitGraph art.
 *
 * No runtime import from pi packages: theme colors arrive as a structural DiagramTheme whose
 * fg()/bold()/italic()/underline()/strikethrough() methods return styled text. Every style comes
 * from that object; this module emits no escape sequences of its own.
 *
 * Upstream prismantis theme token -> pi theme token:
 *   diagram     -> mdLink          (pi has no diagram token; most presets set it to link)
 *   diagramText -> mdCodeBlock
 *   accent      -> accent
 *   heading     -> mdHeading
 *   link        -> mdLink
 *   number      -> syntaxNumber
 *   emphasis    -> syntaxVariable
 *   path        -> syntaxVariable
 *   codeCommand -> syntaxFunction
 *   codeFlag    -> error
 *   codeString  -> success
 *   codeComment -> muted
 *   quote       -> mdQuote
 *   bullet      -> mdListBullet
 *   rule        -> borderMuted
 *   tableHeader -> warning
 *   diffAdded   -> success
 *   diffRemoved -> error
 *   strong      -> text
 *   inlineCode  -> mdCode
 *
 * Simplifications from the upstream Ink renderer:
 *   - No RTL reordering, terminal engine shaping or PNG pie image: rows are emitted left to right
 *     as plain art (prismantis' own asIs path).
 *   - Round text pies are always attempted (upstream default pieStyle "round"); the pie palette has
 *     the six distinct pi tokens above, so pies with up to six slices draw round, more draw bars.
 *   - Inline marks keep bold; italic, underline and strikethrough are applied only when the theme
 *     exposes those optional methods (pi's Theme does).
 */

import type { ChartArt } from "./charts.ts"
import { ganttText, pieText } from "./charts.ts"
import {
  ARROW_HUE,
  BAD_HUE,
  GOOD_HUE,
  LINE_HUE,
  gitGraphText,
  journeyText,
  kanbanText,
  mindmapText,
  oneLine,
  quadrantText,
} from "./graph-text.ts"
import { cells, createBlockCache, graphemes, width, workingButtons } from "./layout.ts"
import type { PrismantisHost } from "./layout.ts"
import { renderMermaidAscii, setChartSize } from "./vendor/mermaid-text.js"

/** The part of pi's Theme the diagram renderers use. Kept structural so tests need no pi import. */
export type DiagramTheme = {
  fg(token: string, text: string): string
  bold(text: string): string
  italic?(text: string): string
  underline?(text: string): string
  strikethrough?(text: string): string
}

/** The part of pi's MarkdownTransformContext the transformer uses (same shape as src/figure.ts). */
export type MarkdownTransformContext = {
  messageType: string
  isStreaming: boolean
  availableWidth: number
  messageId?: string
  timestamp?: string
  prismantis?: PrismantisHost
}

export type MarkdownTransformer = (markdown: string, context: MarkdownTransformContext) => string

export const DIAGRAM_TOKENS = {
  diagram: "mdLink",
  diagramText: "mdCodeBlock",
  accent: "accent",
  heading: "mdHeading",
  link: "mdLink",
  number: "syntaxNumber",
  emphasis: "syntaxVariable",
  path: "syntaxVariable",
  codeCommand: "syntaxFunction",
  codeFlag: "error",
  codeString: "success",
  codeComment: "muted",
  quote: "mdQuote",
  bullet: "mdListBullet",
  rule: "borderMuted",
  tableHeader: "warning",
  diffAdded: "success",
  diffRemoved: "error",
  strong: "text",
  inlineCode: "mdCode",
} as const

/**
 * Upstream diagramPalette(): link, number, heading, emphasis, path, codeFlag, accent, deduped.
 * In pi emphasis and path share syntaxVariable, leaving six distinct tokens.
 */
export const DIAGRAM_PALETTE: readonly string[] = [
  ...new Set([
    DIAGRAM_TOKENS.link,
    DIAGRAM_TOKENS.number,
    DIAGRAM_TOKENS.heading,
    DIAGRAM_TOKENS.emphasis,
    DIAGRAM_TOKENS.path,
    DIAGRAM_TOKENS.codeFlag,
    DIAGRAM_TOKENS.accent,
  ]),
]

const PIE_COLORS = DIAGRAM_PALETTE.length

const DIAGRAM_SURFACES = new Set(["user", "assistant", "summary"])

const DEFAULT_COLUMNS = 100

const MAX_LINES = 80

const PAD = "\uFDD0"

// ---- bounded LRU cache (ported from prismantis render.tsx remember()) ----

const KEPT_CHARS = 1000000
const keptTotals = new WeakMap<Map<string, unknown>, { size: number; chars: number }>()

const keptChars = (cache: Map<string, unknown>): number => {
  const known = keptTotals.get(cache)
  if (known?.size === cache.size) return known.chars
  let chars = 0
  for (const key of cache.keys()) chars += key.length
  return chars
}

const remember = <T>(cache: Map<string, T>, key: string, make: () => T, limit = 200): T => {
  const hit = cache.get(key)
  if (hit !== undefined) {
    cache.delete(key)
    cache.set(key, hit)
    return hit
  }
  const value = make()
  let chars = keptChars(cache) + (cache.has(key) ? 0 : key.length)
  cache.set(key, value)
  for (const old of cache.keys()) {
    if (cache.size <= limit && (chars <= KEPT_CHARS || old === key)) break
    chars -= old.length
    cache.delete(old)
  }
  keptTotals.set(cache, { size: cache.size, chars })
  return value
}

// ---- entity decoding (the part of prismantis markdown.ts mermaid needs) ----

const NAMED: Record<string, string> = {
  amp: "&", AMP: "&", lt: "<", LT: "<", gt: ">", GT: ">", quot: '"', QUOT: '"', apos: "'", nbsp: "\u00a0", COPY: "©", REG: "®", copy: "©", reg: "®", trade: "™", mdash: "—", ndash: "–", hellip: "…", minus: "−",
  times: "×", divide: "÷", plusmn: "±", deg: "°", middot: "·", bull: "•", sect: "§", para: "¶", micro: "µ", laquo: "«", raquo: "»",
  lsquo: "‘", rsquo: "’", ldquo: "“", rdquo: "”", sbquo: "‚", bdquo: "„", euro: "€", pound: "£", yen: "¥", cent: "¢", frac12: "½", frac14: "¼", frac34: "¾", sup2: "²", sup3: "³",
  larr: "←", rarr: "→", uarr: "↑", darr: "↓", harr: "↔", lArr: "⇐", rArr: "⇒", hArr: "⇔", le: "≤", ge: "≥", ne: "≠", asymp: "≈", infin: "∞", check: "✓", cross: "✗", star: "☆", hearts: "♥", ensp: "\u2002", emsp: "\u2003", thinsp: "\u2009",
}

const ENTITY = /&(?:#(\d{1,7})|#[xX]([\da-fA-F]{1,6})|([A-Za-z][A-Za-z\d]{1,31}));/g
// Parsing only: strips control sequences from decoded entities, as upstream decodeEntities does.
const CONTROL =
  /\u001b\][^\u0007\u001b\n]{0,1024}(?:\u0007|\u001b\\)?|\u001b\[[0-?]*[ -/]*[@-~]|\u001b[@-_]?|[\u0000-\u0008\u000b-\u001f\u007f-\u009f]/g
const codePoint = (n: number) => String.fromCodePoint(n > 0 && n <= 0x10ffff && (n < 0xd800 || n > 0xdfff) ? n : 0xfffd)

const decodeEntities = (text: string): string =>
  text.includes("&")
    ? text
        .replace(ENTITY, (m, dec?: string, hex?: string, name?: string) =>
          name ? (Object.hasOwn(NAMED, name) ? NAMED[name]! : m) : codePoint(dec ? Number(dec) : parseInt(hex!, 16)),
        )
        .replace(CONTROL, "")
    : text

// ---- mermaid source preparation (ported from mermaid.tsx) ----

const INLINE_TAG = /<\/?(?:b|i|u|s|em|strong|del|code|small|sub|sup|span|mark)\b[^<>\n]*>/gi

type Mark = { italic?: boolean; bold?: boolean; underline?: boolean; strikethrough?: boolean }
const TAG_MARK: Record<string, keyof Mark> = {
  i: "italic",
  em: "italic",
  b: "bold",
  strong: "bold",
  u: "underline",
  s: "strikethrough",
  del: "strikethrough",
}

export const inlineMarks = (source: string): [string[], Mark][] =>
  [...source.matchAll(/<(i|em|b|strong|u|s|del)\b[^<>\n]*>([^<\n]+)<\/\1\s*>/gi)].map(
    (m) => [cells(m[2]!.trim()), { [TAG_MARK[m[1]!.toLowerCase()]!]: true }] as [string[], Mark],
  )

const chartSize = (columns: number, source = "") => {
  const labels = (/^\s*x-axis\b[^[\n]*\[([^\]\n]*)\]/m.exec(source)?.[1] ?? "")
    .split(",")
    .map((s) => s.trim().replace(/^"|"$/g, ""))
  const fit = labels.length * (Math.max(...labels.map((l) => l.length)) + 2)
  const width_ = Math.max(24, Math.min(60, Math.max(Math.floor(columns / 6), fit), columns - 12))
  return { width: width_, height: Math.max(8, Math.min(20, Math.round(width_ * 0.3))) }
}

const padWide = (source: string) =>
  /^[\x00-\x7F]*$/.test(source)
    ? source
    : graphemes(source)
        .map((g) => (g.length === 1 && width(g) === 2 ? g + PAD : g))
        .join("")

const unquoteCategories = (source: string) =>
  source.replace(
    /^(\s*x-axis\b[^[\n]*\[)([^\]\n]*)\]/m,
    (_match, head: string, items: string) => `${head}${items.replace(/"([^"]*)"/g, (_q, s: string) => s.replaceAll(",", " "))}]`,
  )

const BLOCK = /[█▀▄]/
const PART = /[▐▏▎▍▌▋▊▉]/

const labelBars = (art: string, source: string): string => {
  const series = source.match(/^\s*(bar|line)\b.*$/gm) ?? []
  const values = /^\s*bar\b[^[\n]*\[([^\]\n]*)\]/m.exec(source)?.[1]?.split(",").map((v) => v.trim())
  if (series.length !== 1 || !values || /^\s*xychart(-beta)?\s+horizontal/m.test(source)) return art
  const grid = ["", ...art.split("\n")].map((l) => [...l])
  const gutter = (r: number) => /^\s*(-?[\d.]+)[┤┼]/.exec(grid[r]?.join("") ?? "")?.[1]
  const axis = grid.findLastIndex((_, r) => gutter(r) !== undefined)
  const ticks = [...(grid[axis]?.join("") ?? "").matchAll(/┬|▀+/g)].map((m) => m.index + Math.floor(m[0].length / 2))
  if (ticks.length !== values.length) return art
  const zero = grid.findIndex((_, r) => gutter(r) === "0")
  const top = grid.findIndex((_, r) => gutter(r) !== undefined)
  const base = zero !== -1 ? zero : gutter(top)?.startsWith("-") ? top : axis
  ticks.forEach((x, k) => {
    const filled = grid.flatMap((row, r) => (BLOCK.test(row[x] ?? "") ? [r] : []))
    const y = Number(values[k]) < 0 ? (filled.at(-1) ?? base) + 1 : (filled[0] ?? base) - 1
    const text = [...values[k]!]
    const bar = grid[filled[0] ?? -1] ?? []
    let [left, right] = [x, x]
    while (BLOCK.test(bar[left - 1] ?? "")) left--
    while (BLOCK.test(bar[right + 1] ?? "")) right++
    const from = left + Math.ceil((right - left + 1 - text.length) / 2)
    const row = y < axis ? grid[y] : undefined
    if (!row) return
    while (row.length < from + text.length) row.push(" ")
    if (!text.every((_, i) => /[ ·]/.test(row[from + i] ?? ""))) return
    text.forEach((ch, i) => (row[from + i] = ch))
  })
  return grid
    .map((row) => row.join("").trimEnd())
    .join("\n")
    .replace(/^\n/, "")
}

const SIDEWAYS = /^(\s*(?:flowchart|graph)[ \t]+)(LR|RL)\b/

const SUPPORTED =
  /^(flowchart|graph|statediagram(-v2)?|xychart(-beta)?|sequencediagram|classdiagram|erdiagram|pie|gantt|quadrantchart|mindmap|journey|kanban|gitgraph)$/i

const kindOf = (source: string) => source.replace(/^(\s*%%[^\n]*\n)+/, "").trim().split(/[\s:]/)[0] ?? ""

const unsupportedKind = (source: string): string | undefined => {
  const kind = kindOf(source)
  return kind && !SUPPORTED.test(kind) ? kind : undefined
}

type ChartRenderer = (source: string, ascii: boolean, columns: number, pieColors: number) => ChartArt | null

const OWN: Record<string, ChartRenderer> = {
  pie: pieText,
  gantt: (source, ascii, columns) => {
    const text = ganttText(source, ascii, columns)
    return text === null ? null : { text }
  },
  quadrantchart: quadrantText,
  mindmap: mindmapText,
  journey: journeyText,
  kanban: kanbanText,
  gitgraph: gitGraphText,
}

const MERMAID_ENTITY = /#(\d{1,7}|[A-Za-z][A-Za-z\d]{1,31});/g
const SHIELD = "[]{}()|<>\""
const SHIELDED = /[\uf100-\uf109]/g
const STYLE_LINE = /^\s*(?:style|classDef|linkStyle)\b/
const shielded = (ch: string) =>
  [...ch].map((c) => (SHIELD.includes(c) ? String.fromCharCode(0xf100 + SHIELD.indexOf(c)) : c)).join("")
const entityChar = (m: string, e: string, shield: boolean): string => {
  const ch = decodeEntities(/^\d/.test(e) ? `&#${e};` : `&${e};`)
  if (ch === `&${e};` || ch.includes("\n")) return m
  return shield ? shielded(ch) : ch
}
const labelEntities = (source: string, shield: boolean): string =>
  !source.includes("#")
    ? source
    : source
        .split("\n")
        .map((line) => (STYLE_LINE.test(line) ? line : line.replace(MERMAID_ENTITY, (m, e: string) => entityChar(m, e, shield))))
        .join("\n")
const unshield = (text: string) => text.replace(SHIELDED, (c) => SHIELD[c.charCodeAt(0) - 0xf100]!)

const prepared = (padded: string) =>
  labelEntities(
    unquoteCategories(padded.replace(/^(\s*%%[^\n]*\n)+/, "")).replace(/(-->|-\.->|==>|---|-\.-|===)[ \t]+\|/g, "$1|"),
    true,
  )

const NEUTRAL = "#808080"
const PROBE = {
  fg: NEUTRAL,
  border: NEUTRAL,
  line: NEUTRAL,
  arrow: NEUTRAL,
  corner: NEUTRAL,
  junction: NEUTRAL,
  accent: "#ff0000",
  bg: "#000000",
}
// Parsing only: reads the truecolor SGR runs beautiful-mermaid emits for multi-series charts;
// this module never writes escape sequences itself.
const SGR = /\x1b\[([\d;]*)m/g

const seriesOf = (colored: string): number[][] => {
  const hues = colored.split("\n").map((line) => {
    const row: (string | undefined)[] = []
    let hue: string | undefined
    let at = 0
    const take = (text: string) => graphemes(text).forEach(() => row.push(hue))
    for (const m of line.matchAll(SGR)) {
      take(line.slice(at, m.index))
      hue = m[1]!.startsWith("38;2;") && m[1] !== "38;2;128;128;128" ? m[1] : undefined
      at = m.index + m[0].length
    }
    take(line.slice(at))
    return row
  })
  const legend = hues.find((row) => row.some(Boolean)) ?? []
  const order = [...new Set(legend.filter((code): code is string => code !== undefined))]
  return hues.map((row) => row.map((code) => (code === undefined ? -1 : order.indexOf(code))))
}

// ---- memoized drawing (ported from mermaid.tsx) ----

const fitted = new Map<string, ChartArt | null>()
const artWidths = new Map<string, number>()
const textCache = new Map<string, string | null>()
const seriesCache = new Map<string, number[][] | null>()

const artWidth = (art: string) => remember(artWidths, art, () => Math.max(...art.split("\n").map(width)))

const chartSeries = (source: string, ascii: boolean, columns: number): number[][] | undefined => {
  if (!/^\s*xychart/.test(source) || (source.match(/^\s*(bar|line)\b/gm) ?? []).length < 2) return undefined
  const padded = padWide(source)
  const size = chartSize(columns, padded)
  return (
    remember(seriesCache, `${ascii}:${size.width}:${source}`, () => {
      try {
        setChartSize(size.width, size.height)
        return seriesOf(
          renderMermaidAscii(prepared(padded), {
            useAscii: ascii,
            colorMode: "truecolor",
            theme: PROBE,
            paddingX: 3,
            paddingY: 1,
          }),
        )
      } catch {
        return null
      }
    }) ?? undefined
  )
}

const draw = (source: string, ascii: boolean, columns: number): string | null => {
  const isChart = /^\s*xychart/.test(source)
  const padded = padWide(source)
  const size = chartSize(columns, isChart ? padded : "")
  const key = `${ascii}:${isChart ? size.width : 0}:${source}`
  return remember(textCache, key, () => {
    try {
      if (isChart) setChartSize(size.width, size.height)
      const art = renderMermaidAscii(prepared(padded), { useAscii: ascii, colorMode: "none", paddingX: 3, paddingY: 1 })
        .replace(/[ \t]+$/gm, "")
        .trimEnd()
        .replace(/▶/g, "►")
        .replace(/◀/g, "◄")
      return unshield(
        (isChart ? labelBars(art, padded) : art.split("\n").filter((l) => !/^[\s│|]*$/.test(l)).join("\n")).replaceAll(PAD, ""),
      )
    } catch {
      return null
    }
  })
}

const mermaidArt = (source: string, ascii: boolean, columns: number, pieColors: number): ChartArt | null =>
  remember(fitted, `${ascii}:${columns}:${pieColors}:${source}`, () => {
    source = source.replace(INLINE_TAG, "")
    if (source.length > 8000 || source.split("\n").length > MAX_LINES) return null
    const own = OWN[kindOf(source).toLowerCase()]
    if (own) return own(labelEntities(source, false), ascii, columns, pieColors)
    const art = draw(source, ascii, columns)
    const text =
      art === null || artWidth(art) <= columns - 2 || !SIDEWAYS.test(source)
        ? art
        : (draw(source.replace(SIDEWAYS, "$1TD"), ascii, columns) ?? art)
    return text === null ? null : { text, series: chartSeries(source, ascii, columns) }
  })

/** Plain art text for a mermaid source, as upstream mermaidText (unicode art, default column width). */
export const mermaidText = (source: string, columns = DEFAULT_COLUMNS): string | null =>
  mermaidArt(source, false, columns, PIE_COLORS)?.text ?? null

// ---- color assignment (ported from mermaid.tsx paint / paintPie) ----

type Painted = { grid: string[][]; colors: (string | undefined)[][] }

const LINE = /[─-╿◇▏]/
const ARROW = /[►◄▲▼]/

const barStart = (row: string[], c: number): number => {
  const ch = row[c] ?? ""
  const solid = BLOCK.test(ch) ? ch : PART.test(ch) && row[c + 1] === "█" ? "█" : PART.test(ch) && row[c - 1] === "█" ? "█" : ""
  if (!solid) return -1
  let start = BLOCK.test(ch) ? c : row[c + 1] === "█" ? c + 1 : c - 1
  while (row[start - 1] === solid) start--
  return start
}

const paint = (art: string, series?: number[][]): Painted => {
  const token = DIAGRAM_TOKENS
  const grid = art.split("\n").map(cells)
  const cell = (r: number, c: number) => grid[r]?.[c] ?? ""
  const color: (string | undefined)[][] = grid.map((row) => row.map(() => undefined))
  const palette = DIAGRAM_PALETTE
  const next = (i: number): string | undefined => palette[i % palette.length]
  const labels = new Map<string, string | undefined>()

  const rects: { r: number; c: number; r2: number; c2: number }[] = []
  for (let r = 0; r < grid.length; r++) {
    for (let c = 0; c < (grid[r]?.length ?? 0); c++) {
      if (!/[┌╭(]/.test(cell(r, c))) continue
      let c2 = c + 1
      while (/[─┬┴┼▲▼]/.test(cell(r, c2))) c2++
      if (!/[┐╮)]/.test(cell(r, c2)) || c2 === c + 1) continue
      let r2 = r + 1
      while (/[│├┤┼►◄]/.test(cell(r2, c))) r2++
      if (!/[└╰(]/.test(cell(r2, c)) || !/[┘╯)]/.test(cell(r2, c2))) continue
      rects.push({ r, c, r2, c2 })
    }
  }
  const inside = (a: (typeof rects)[number], b: (typeof rects)[number]) =>
    a !== b && b.r > a.r && b.r2 < a.r2 && b.c > a.c && b.c2 < a.c2
  for (const box of rects.filter((a) => !rects.some((b) => inside(a, b)))) {
    const { r, c, r2, c2 } = box
    const label = grid
      .slice(r + 1, r2)
      .map((row) => row.slice(c + 1, c2).join(""))
      .join(" ")
      .trim()
    if (!labels.has(label)) labels.set(label, next(labels.size))
    const hue = labels.get(label)
    for (let y = r; y <= r2; y++) for (let x = c; x <= c2; x++) if (cell(y, x).trim()) color[y]![x] = hue
  }

  const bars = [...new Set(grid.flatMap((row) => row.flatMap((ch, c) => (BLOCK.test(ch) && row[c - 1] !== ch ? [c] : []))))].sort(
    (a, b) => a - b,
  )
  const ends = bars.map((x) => {
    const row = grid.find((candidate) => BLOCK.test(candidate[x] ?? ""))!
    let end = x
    while (row[end + 1] === row[x]) end++
    return end
  })
  const tops = bars.map((x) => {
    const r = grid.findIndex((candidate) => BLOCK.test(candidate[x] ?? ""))
    return r * 2 + (grid[r]![x] === "▄" ? 1 : 0)
  })
  const single = bars.length > 1 && bars.every((x, i) => i === 0 || x - ends[i - 1]! > 2)
  const barColor = (i: number): string | undefined =>
    single ? (tops[i] === Math.min(...tops) ? token.emphasis : token.quote) : next(i)
  series?.forEach((row, r) =>
    row.forEach((owner, c) => owner >= 0 && grid[r]?.[c]?.trim() && (color[r]![c] = next(owner))),
  )
  grid.forEach((row, r) =>
    row.forEach((ch, c) => {
      if (color[r]![c] !== undefined) return
      const start = barStart(row, c)
      if (start >= 0) color[r]![c] = barColor(bars.indexOf(start))
      else if (ch === "·") color[r]![c] = token.rule
      else if (ARROW.test(ch)) color[r]![c] = token.accent
      else if (LINE.test(ch)) color[r]![c] = token.diagram
      else if (/^\d+[┤┼]/.test(row.slice(c).join(""))) color[r]![c] = token.number
      else color[r]![c] = token.diagramText
    }),
  )
  return { grid, colors: color }
}

const paintPie = (art: string, slices: number[][]): Painted => {
  const token = DIAGRAM_TOKENS
  const palette = DIAGRAM_PALETTE
  const grid = art.split("\n").map(cells)
  const named = new Map<number, string>([
    [LINE_HUE, token.diagram],
    [ARROW_HUE, token.accent],
    [GOOD_HUE, token.diffAdded],
    [BAD_HUE, token.diffRemoved],
  ])
  const hue = (slice: number): string | undefined =>
    named.get(slice) ?? (slice < 0 ? token.diagramText : palette[slice % palette.length])
  return { grid, colors: grid.map((row, r) => row.map((_, c) => hue(slices[r]?.[c] ?? -1))) }
}

const painted = new WeakMap<ChartArt, Painted>()

const painting = (art: ChartArt): Painted => {
  const hit = painted.get(art)
  if (hit) return hit
  const done = art.slices ? paintPie(art.text, art.slices) : paint(art.text, art.series)
  painted.set(art, done)
  return done
}

// ---- ANSI row rendering (ported from boxArt) ----

const styledText = (theme: DiagramTheme, token: string, text: string, mark?: Mark): string => {
  let out = text
  if (mark?.bold) out = theme.bold(out)
  if (mark?.italic && theme.italic) out = theme.italic(out)
  if (mark?.underline && theme.underline) out = theme.underline(out)
  if (mark?.strikethrough && theme.strikethrough) out = theme.strikethrough(out)
  return theme.fg(token, out)
}

const artRows = (art: ChartArt, source: string, theme: DiagramTheme): string[] => {
  const { grid, colors } = painting(art)
  const marks = inlineMarks(source)
  return grid.map((row, i) => {
    const marked: (Mark | undefined)[] = row.map(() => undefined)
    for (const [phrase, mark] of marks)
      for (let c = 0; c + phrase.length <= row.length; c++)
        if (phrase.every((ch, k) => row[c + k] === ch)) for (let k = 0; k < phrase.length; k++) marked[c + k] = mark
    const hueAt = (p: number) => colors[i]?.[p] ?? DIAGRAM_TOKENS.diagramText
    const markAt = (p: number) => marked[p]
    const parts: string[] = []
    let at = 0
    while (at < row.length) {
      const hue = hueAt(at)
      const mark = markAt(at)
      let end = at + 1
      while (end < row.length && hueAt(end) === hue && markAt(end) === mark) end++
      const text = row.slice(at, end).join("")
      if (text) parts.push(styledText(theme, hue, text, mark))
      at = end
    }
    return parts.join("")
  })
}

// Same inline-code encoding pi's mermaid transformer uses (identical to src/figure.ts).
const codeSpan = (line: string): string => {
  const content = line || "\u00a0"
  const longestBacktickRun = Math.max(0, ...Array.from(content.matchAll(/`+/g), (match) => match[0].length))
  const fence = "`".repeat(longestBacktickRun + 1)
  const padding = content.startsWith("`") || content.endsWith("`") ? " " : ""
  return `${fence}${padding}${content}${padding}${fence}`
}

const copyLink = (theme: DiagramTheme, label: string, text?: string, url?: string): string => {
  const href = url ?? `pi-copy:${Buffer.from(text ?? "", "utf8").toString("base64url")}`
  return `\x1b]8;;${href}\x07${theme.fg("muted", label)}\x1b]8;;\x07`
}

const pngUrl = (lines: readonly string[], columns: number, open = false): string =>
  `${open ? "pi-png-open" : "pi-png"}:${Buffer.from(JSON.stringify({ lines, columns }), "utf8").toString("base64url")}`
const isOrcaSession = (): boolean => Boolean(process.env.ORCA_WORKTREE_ID || process.env.ORCA_WORKSPACE_ID || process.env.ORCA_TERMINAL_HANDLE)

// Right-aligned button row above the art, like prismantis: ⧉ source  ⧉ art.
const copyLinksRow = (
  theme: DiagramTheme,
  parts: readonly { label: string; text?: string; url?: string }[],
  artWidth: number,
  indent: string,
): string | null => {
  if (parts.length === 0) return null
  const plain = parts.map((part) => part.label).join(" ")
  const pad = " ".repeat(Math.max(0, artWidth - width(plain)))
  return `${indent}${codeSpan(pad + parts.map((part) => copyLink(theme, part.label, part.text, part.url)).join(" "))}`
}

const renderRows = (art: ChartArt, source: string, theme: DiagramTheme, indent: string, host?: PrismantisHost): string => {
  const styledRows = artRows(art, source, theme)
  const rows = styledRows.map((row) => `${indent}${codeSpan(row)}`)
  const artWidth = Math.max(0, ...art.text.split("\n").map(width))
  const parts: { label: string; text?: string; url?: string }[] = [
    { label: "⧉ source", text: source },
    { label: "⧉ art", text: art.text },
  ]
  if (process.platform === "darwin") {
    parts.push({ label: "▣ png", url: pngUrl(styledRows, artWidth) })
    if (isOrcaSession()) parts.push({ label: "▣ open", url: pngUrl(styledRows, artWidth, true) })
  }
  const links = copyLinksRow(theme, workingButtons(parts, host), artWidth, indent)
  return [...(links ? [links] : []), ...rows].join("  \n") + "\n"
}

const withWarning = (raw: string, theme: DiagramTheme, warning: string, indent = ""): string => {
  const gap = raw.endsWith("\n") ? "" : "\n"
  return `${raw}${gap}${indent}${codeSpan(theme.fg("warning", warning))}  \n`
}

// ---- markdown fence scanning (same shape as figure.ts) ----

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

const isMermaidLang = (lang: string): boolean => lang.toLowerCase() === "mermaid"

// Ported from mermaid.tsx shortenEdgeLabels. Exported for tests.
const EDGE_LABEL = /(-[-.=]+\s*)"([^"\n]+)"(\s*[-.=]+>)|\|([^|\n]+)\|/g

const cap = (label: string, max: number) => {
  const text = oneLine(label)
  const chars = graphemes(text)
  return chars.length > max ? `${chars.slice(0, max - 1).join("").trimEnd()}…` : text
}

export const shortenEdgeLabels = (source: string, max: number): string =>
  source.replace(EDGE_LABEL, (_, open: string, quoted: string | undefined, close: string, piped: string | undefined) =>
    quoted !== undefined ? `${open}"${cap(quoted, max)}"${close}` : `|${cap(piped!, max)}|`,
  )

/**
 * Replace top-level ```mermaid fenced blocks with ANSI-colored inline code spans (one per art row,
 * joined by markdown hard breaks). Too-wide, unsupported or failing diagrams stay as the raw fence
 * with a warning code span appended, mirroring upstream drawDiagrams notes.
 */
export const createDiagramMarkdownTransformer =
  (getTheme: () => DiagramTheme | undefined): MarkdownTransformer => {
  const cached = createBlockCache()
  return (markdown, context) => {
    if (!DIAGRAM_SURFACES.has(context.messageType)) return markdown
    if (!/mermaid/i.test(markdown)) return markdown
    const host = context.prismantis
    if (host?.mermaid === "off" || (host?.mermaid === "final" && context.isStreaming)) return markdown
    const theme = getTheme()
    if (!theme) return markdown
    const lookNow = () => [
      ...[...new Set(Object.values(DIAGRAM_TOKENS))].map((token) => theme.fg(token, "")),
      workingButtons([{ url: "pi-copy:" }, { url: "pi-png-open:" }], host).length,
      isOrcaSession(),
    ].join()
    let look: string | undefined
    const columns = Number.isFinite(context.availableWidth) ? context.availableWidth : DEFAULT_COLUMNS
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
      if (end >= lines.length || !isMermaidLang(lang)) {
        const stop = end < lines.length ? end + 1 : end
        out.push(lines.slice(at, stop).join(""))
        at = stop
        continue
      }
      const raw = lines.slice(at, end + 1).join("")
      const indent = /^ {0,3}/.exec(lines[at]!)?.[0] ?? ""
      // CommonMark strips up to the fence's indentation from each content line.
      const body = lines.slice(at + 1, end).map((line) => {
        const text = stripEol(line)
        return text.slice(Math.min(indent.length, /^ */.exec(text)![0].length))
      })
      const source = body.join("\n")
      look ??= lookNow()
      out.push(cached(look, `${columns}\0${context.isStreaming}\0${raw}`, () => {
        let narrowest = Infinity
        for (const max of [Infinity, 24, 12]) {
          const candidate = mermaidArt(max === Infinity ? source : shortenEdgeLabels(source, max), false, columns, PIE_COLORS)
          const wide = candidate === null ? Infinity : artWidth(candidate.text)
          narrowest = Math.min(narrowest, wide)
          if (candidate !== null && wide <= columns - 2) return renderRows(candidate, source, theme, indent, host)
        }
        if (context.isStreaming) return raw
        const builtIn = host?.renderMermaid(raw)
        if (builtIn !== undefined) return builtIn
        const kind = unsupportedKind(source)
        const warning = kind
          ? `${kind} diagrams draw as source for now`
          : narrowest === Infinity
            ? "diagram failed to render"
            : `diagram is ${narrowest} cols, ${columns - 2} fit`
        // The zero-width space keeps pi's own Mermaid pass, which runs next, from adding a second warning.
        return withWarning(host ? raw.replace(/mermaid/i, "$&\u200b") : raw, theme, warning, indent)
      }))
      at = end + 1
    }
    return out.join("")
  }
}

// ---- GitHub alerts ----

export type AlertLevel = "note" | "tip" | "important" | "warning" | "caution"

export const ALERT_TOKENS: Record<AlertLevel, string> = {
  note: "mdLink",
  tip: "success",
  important: "accent",
  warning: "warning",
  caution: "error",
}

const ALERT_HEADER = /^\[!(NOTE|TIP|IMPORTANT|WARNING|CAUTION)\][ \t]*(.*)$/i
const QUOTE_LINE = /^ {0,3}> ?(.*)$/

const renderAlert = (level: AlertLevel, title: string, body: string[], theme: DiagramTheme, indent: string): string => {
  const token = ALERT_TOKENS[level]
  const label = level.toUpperCase()
  const bar = theme.fg(token, "▌")
  const header = `${bar} ${theme.fg(token, theme.bold(title ? `${label} ${title}` : label))}`
  const rows = [header, ...body.map((text) => (text ? `${bar} ${theme.fg("mdQuote", text)}` : bar))]
  return `${rows.map((row) => `${indent}${codeSpan(row)}`).join("  \n")}\n`
}

/**
 * Optional companion transformer: top-level GitHub alert blockquotes (> [!NOTE] etc.) draw as
 * colored code-span rows with a ▌ bar and an uppercase label. Kept separate so
 * createDiagramMarkdownTransformer stays mermaid-only (non-mermaid markdown stays byte-identical).
 */
export const createAlertMarkdownTransformer =
  (getTheme: () => DiagramTheme | undefined): MarkdownTransformer =>
  (markdown, context) => {
    if (!DIAGRAM_SURFACES.has(context.messageType)) return markdown
    // Patched pi draws alerts with their lists, code and links; code-span rows are for the ones that do not.
    if (context.prismantis?.alerts || !markdown.includes("[!")) return markdown
    const theme = getTheme()
    if (!theme) return markdown
    const lines = splitLines(markdown)
    const out: string[] = []
    let at = 0
    while (at < lines.length) {
      const fence = FENCE.exec(stripEol(lines[at]!))
      if (fence) {
        const closer = closerOf(fence[1]!)
        let end = at + 1
        while (end < lines.length && !closer.test(stripEol(lines[end]!))) end++
        const stop = end < lines.length ? end + 1 : end
        out.push(lines.slice(at, stop).join(""))
        at = stop
        continue
      }
      const priorIsQuote = at > 0 && QUOTE_LINE.test(stripEol(lines[at - 1]!))
      const quote = QUOTE_LINE.exec(stripEol(lines[at]!))
      const head = !priorIsQuote && quote ? ALERT_HEADER.exec(quote[1]!) : null
      if (!head) {
        out.push(lines[at]!)
        at++
        continue
      }
      const level = head[1]!.toLowerCase() as AlertLevel
      const title = head[2]!.trim()
      const indent = /^ {0,3}/.exec(lines[at]!)?.[0] ?? ""
      const body: string[] = []
      let end = at + 1
      while (end < lines.length) {
        const next = QUOTE_LINE.exec(stripEol(lines[end]!))
        if (!next) break
        body.push(next[1]!)
        end++
      }
      out.push(renderAlert(level, title, body, theme, indent))
      at = end
    }
    return out.join("")
  }
