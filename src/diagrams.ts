/**
 * Mermaid diagram renderer ported from prismantis plugin/hooks/mermaid.tsx
 * (fork of NahumLitvin/prismantis, MIT). Draws ```mermaid fenced blocks as ANSI-colored
 * inline code spans for pi's Markdown renderer, using the vendored beautiful-mermaid ASCII
 * renderer plus the prismantis pie, gantt, quadrant, mindmap, journey, kanban and gitGraph art.
 * On patched pi, flowchart, state, sequence, class and ER diagrams are laid out by pi's own renderer
 * and only colored here.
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
  const values = /^\s*bar\b[^[\n]*\[([^\]\n]*)\]/m.exec(source)?.[1]?.replace(/,\s*$/, "").split(",").map((v) => v.trim())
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

// What may stand before the diagram's own first line: comments, %%{init}%% directives and YAML frontmatter.
const PREAMBLE = /^(?:\s*%%[^\n]*\n|\s*---[ \t]*\n[\s\S]*?\n[ \t]*---[ \t]*(?:\n|$))*/
const FRONTMATTER = /^\s*---[ \t]*\n/

const kindOf = (source: string) => source.replace(PREAMBLE, "").trim().split(/[\s:;]/)[0] ?? ""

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

const MERMAID_ENTITY = /(?<!&)#(\d{1,7}|[A-Za-z][A-Za-z\d]{1,31});/g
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

// A regex for this rescans every run of blanks from each of its positions, which is quadratic on wide art.
const trimBlanks = (line: string): string => {
  let end = line.length
  while (end > 0 && (line[end - 1] === " " || line[end - 1] === "\t")) end--
  return line.slice(0, end)
}

const plainHeads = (art: string): string => art.replace(/▶/g, "►").replace(/◀/g, "◄")

const draw = (source: string, ascii: boolean, columns: number): string | null => {
  const isChart = /^\s*xychart/.test(source)
  const padded = padWide(source)
  const size = chartSize(columns, isChart ? padded : "")
  const key = `${ascii}:${isChart ? size.width : 0}:${source}`
  return remember(textCache, key, () => {
    try {
      if (isChart) setChartSize(size.width, size.height)
      const art = plainHeads(
        renderMermaidAscii(prepared(padded), { useAscii: ascii, colorMode: "none", paddingX: 3, paddingY: 1 })
          .split("\n")
          .map(trimBlanks)
          .join("\n")
          .trimEnd(),
      )
      const text = unshield(
        (isChart ? labelBars(art, padded) : art.split("\n").filter((l) => !/^[\s│|]*$/.test(l)).join("\n")).replaceAll(PAD, ""),
      )
      // The vendored parser skips lines it does not know, so a diagram can come out with nothing in it.
      return /\S/.test(text) ? text : null
    } catch {
      return null
    }
  })
}

const mermaidArt = (source: string, ascii: boolean, columns: number, pieColors: number): ChartArt | null =>
  remember(fitted, `${ascii}:${columns}:${pieColors}:${source}`, () => {
    source = source.replace(INLINE_TAG, "")
    // The renderers here do not read frontmatter; pi's does.
    if (source.length > 8000 || source.split("\n").length > MAX_LINES || FRONTMATTER.test(source)) return null
    const own = OWN[kindOf(source).toLowerCase()]
    if (own) {
      try {
        return own(labelEntities(source, false), ascii, columns, pieColors)
      } catch {
        // One bad chart must not keep the rest of the message from being drawn.
        return null
      }
    }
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

const renderRows = (art: ChartArt, source: string, theme: DiagramTheme, indent: string, host: PrismantisHost | undefined, columns: number): string => {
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
  const buttons = [...workingButtons(parts, host)]
  while (buttons.length > 0 && width(buttons.map((part) => part.label).join(" ")) > columns) buttons.pop()
  const links = copyLinksRow(theme, buttons, artWidth, indent)
  return [...(links ? [links] : []), ...rows].join("  \n") + "\n"
}

const withWarning = (raw: string, theme: DiagramTheme, warning: string, indent = ""): string => {
  const gap = raw.endsWith("\n") ? "" : "\n"
  return `${raw}${gap}${indent}${codeSpan(theme.fg("warning", warning))}  \n`
}

// ---- markdown fence scanning (same shape as figure.ts) ----

// CommonMark: up to 3 spaces of indentation start a fence; 4+ is an indented code block.
// Backticks after a backtick run make it inline code: "```mermaid``` blocks are drawn".
const FENCE = /^ {0,3}(`{3,}(?!.*`)|~{3,})[ \t]*([\w+-]*)/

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

const cap = (label: string, max: number) => {
  const text = oneLine(label)
  const chars = graphemes(text)
  return chars.length > max ? `${chars.slice(0, max - 1).join("").trimEnd()}…` : text
}

/**
 * The text of an arrow label is at `start` to `end`. `from` is where the arrow before it ends, `to` the node it leads to.
 * Pi takes quotes and markup off a label unless it is `plain`.
 */
type ArrowLabel = { start: number; end: number; from: number; piped: boolean; plain?: boolean; to: string }

const FLOW_WORDS = /^(?:subgraph|end|direction|style|linkStyle|classDef|class|click)$/i
const NODE_ID = /(?:[\p{Alphabetic}\p{N}_]|-(?=[\p{Alphabetic}\p{N}_]))+/uy
const NODE_CLASS = /:::[\p{Alphabetic}\p{N}_-]*[\p{Alphabetic}\p{N}_]/uy
const BLANKS = /[ \t]*/y
const LINK = /[-.=<>]+/y
const LINK_HEAD = /[ox](?=[ \t|&;]|$)/y
const LINK_TAIL = /[ox](?=[-.=])/y
const SHAPES: readonly (readonly [string, string])[] = [
  ["[[", "]]"], ["[(", ")]"], ["[", "]"], ["((", "))"], ["([", "])"], ["(", ")"], ["{{", "}}"], ["{", "}"], [">", "]"],
]

type LabelReader = (statement: string, offset: number, found: ArrowLabel[]) => void

/** Arrow labels of one flowchart statement, read by the rules of pi's renderer: node group, link, node group, and so on. */
const flowLabels: LabelReader = (text, offset, found) => {
  if (FLOW_WORDS.test(/^\S+/.exec(text)![0])) return
  let i = 0
  const eat = (rule: RegExp): string => {
    rule.lastIndex = i
    const hit = rule.exec(text)?.[0] ?? ""
    i += hit.length
    return hit
  }
  // The first `stop` outside quotes; the end of the text when there is none.
  const skipTo = (stop: string, quotes: boolean): void => {
    for (let quoted = false; i < text.length; i++) {
      if (quotes && text[i] === '"') quoted = !quoted
      else if (!quoted && text.startsWith(stop, i)) return
    }
  }
  const node = (): string => {
    eat(BLANKS)
    const id = eat(NODE_ID)
    if (!id) return ""
    if (text.startsWith("@{", i)) {
      let depth = 0
      for (let quoted = false; i < text.length; i++) {
        if (text[i] === '"') quoted = !quoted
        else if (!quoted && text[i] === "{") depth++
        else if (!quoted && text[i] === "}" && --depth === 0) break
      }
      i++
    } else {
      const shape = SHAPES.find(([open]) => text.startsWith(open, i))
      if (shape) {
        i += shape[0].length
        eat(BLANKS)
        // Quotes count only when the text starts with one: `A[5" pipe]`.
        skipTo(shape[1], text[i] === '"')
        i += shape[1].length
      }
    }
    eat(NODE_CLASS)
    return id
  }
  const group = (): string => {
    const ids = [node()]
    for (eat(BLANKS); ids.at(-1) && text[i] === "&"; eat(BLANKS)) {
      i++
      ids.push(node())
    }
    return ids.every(Boolean) ? ids.join("&") : ""
  }
  let last = group()
  while (last && i < text.length) {
    eat(BLANKS)
    eat(LINK_TAIL)
    const link = eat(LINK)
    if (!link) return
    let forward = link.includes(">")
    const headed = forward || eat(LINK_HEAD) !== ""
    const from = i
    eat(BLANKS)
    let label: ArrowLabel | undefined
    if (text[i] === "|") {
      const start = ++i
      skipTo("|", true)
      label = { start, end: i, from, piped: true, to: "" }
      i++
    } else if (!headed) {
      const start = i
      let end = i
      for (let quoted = false; end < text.length; end++) {
        if (text[end] === '"') quoted = !quoted
        else if (!quoted && /[-.=<>]/.test(text[end]!) && /[-.=<>]/.test(text[end + 1] ?? "")) break
      }
      if (end < text.length && end > start && text[end] !== "<") {
        label = { start, end, from, piped: false, to: "" }
        i = end
        forward = eat(LINK).includes(">")
        if (!forward) eat(LINK_HEAD)
      }
    }
    const next = group()
    // `A <-- B` leads to A.
    const to = link.startsWith("<") && !forward ? last : next
    last = next
    if (label) found.push({ ...label, start: label.start + offset, end: label.end + offset, from: label.from + offset, to })
  }
}

/** The label of one relation, `A --> B : text`, which pi shows as it is written. */
const relationLabel: LabelReader = (text, offset, found) => {
  let colon = text.indexOf(":")
  while (colon >= 0 && text.startsWith(":::", colon)) colon = text.indexOf(":", colon + 3)
  if (colon < 0) return
  // Cardinalities such as "0..*" hold no arrow.
  const before = text.slice(0, colon).slice(-200).replace(/"[^"]*"/g, "")
  const to = /.*(?:--|\.\.)(?:\|>|[>*]|o(?=\s))?\s*([^\s:]*)/.exec(before)?.[1]
  const label = text.slice(colon + 1)
  if (to === undefined || !label.trim()) return
  const start = offset + text.length - label.trimStart().length
  found.push({ start, end: offset + text.length, from: start, piped: false, plain: true, to })
}

const classLabels: LabelReader = (text, offset, found) => {
  if (!/^(?:class|classDef|cssClass|note|callback|style|namespace|link|click|direction)\s|^<</i.test(text)) relationLabel(text, offset, found)
}

const stateLabels = (): LabelReader => {
  let note = false
  return (text, offset, found) => {
    if (note) note = !/^end note$/i.test(text)
    else if (/^note\s/i.test(text)) note = !text.includes(":")
    else if (text.includes("-->") && !/^(?:state|classDef|class|direction|hide|scale)\s/i.test(text)) relationLabel(text, offset, found)
  }
}

/**
 * The arrow labels of a flowchart: `-->|text|` (also with a blank before it), `-- text -->`, `== text ==>`, `-. text .->`,
 * or with `read` those of another kind.
 */
const arrowLabels = (source: string, read: LabelReader = flowLabels): ArrowLabel[] => {
  const found: ArrowLabel[] = []
  const front = FRONTMATTER.test(source) ? /^\s*---[ \t]*\n[\s\S]*?\n[ \t]*---[ \t]*(?:\n|$)/.exec(source)?.[0].length ?? source.length : 0
  let first = true
  const statement = (start: number, end: number) => {
    const text = source.slice(start, end)
    const lead = text.length - text.trimStart().length
    const body = text.trim()
    if (body && !(first && /^(?:flowchart|graph)(?:\s|$)/i.test(body))) read(body, start + lead, found)
    if (body) first = false
  }
  // Statements end at a line end or `;`, and `%%` starts a comment; none of that counts inside quotes.
  let start = front
  let quoted = false
  for (let i = front; i <= source.length; i++) {
    const ch = source[i]
    if (ch === undefined || ch === "\n") {
      statement(start, i)
      start = i + 1
      quoted = false
    } else if (ch === '"') quoted = !quoted
    else if (!quoted && ch === ";") {
      statement(start, i)
      start = i + 1
    } else if (!quoted && ch === "%" && source[i + 1] === "%") {
      statement(start, i)
      const next = source.indexOf("\n", i)
      i = next < 0 ? source.length : next
      start = i + 1
    }
  }
  return found
}

// The `;` of an entity ends no statement. Same length, so positions stay.
const maskEntities = (source: string): string =>
  source.replace(ENTITY_OR_STYLE, (m, style: string | undefined) => (style === undefined ? "_".repeat(m.length) : m))

const editLabels = (source: string, labels: readonly ArrowLabel[], edit: (text: string) => string): string => {
  let out = ""
  let at = 0
  for (const label of labels) {
    out += source.slice(at, label.start) + edit(source.slice(label.start, label.end))
    at = label.end
  }
  return out + source.slice(at)
}

// Quotes stay in pairs: pi's renderer reads an open one to the end of the line and loses the arrow's target.
export const shortenEdgeLabels = (source: string, max: number): string =>
  editLabels(source, arrowLabels(maskEntities(source)), (text) => {
    const [, before, quoted, after] = /^(\s*)"([^"]*)"(\s*)$/.exec(text) ?? []
    if (quoted !== undefined) return `${before}"${cap(quoted, max)}"${after}`
    const blanks = /\s$/.test(text) ? " " : ""
    return `${cap(text, max)}${blanks}`
  })

// ---- pi's built-in renderer ----

/**
 * Kinds pi's own renderer draws first. The vendored one skips syntax it does not know without a word, which loses nodes
 * and arrows, and it only reads ASCII ids.
 */
const FLOW = /^(flowchart|graph)$/i
const BUILT_IN_FIRST = /^(flowchart|graph|statediagram(-v2)?|sequencediagram|classdiagram|erdiagram)$/i

const spanContent = (row: string): string | undefined => {
  const span = /^(`+)([\s\S]*)\1$/.exec(row)
  if (!span) return undefined
  const inner = span[2]!
  const spaced = inner.length > 2 && inner.startsWith(" ") && inner.endsWith(" ") && (inner[1] === "`" || inner.at(-2) === "`")
  return spaced ? inner.slice(1, -1) : inner
}

/** Pairs only: `Vec<Span>` and `Function<S, U>` are types, not markup. */
const TAG_PAIR = /<(b|i|u|s|em|strong|del|code|small|sub|sup|span|mark)\b[^<>\n]*>([^<>\n]*)<\/\1\s*>/gi

// Tried in this order at each position, so quoted text and colors such as `fill:#333;` are passed over.
const ENTITY_OR_STYLE = /((?:^|;)[ \t]*(?:style|classDef|linkStyle)[ \t][^;\n]*)|&(?:#\d{1,7}|#[xX][\da-fA-F]{1,6}|[A-Za-z][A-Za-z\d]{1,31});|#(\d{1,7}|[A-Za-z][A-Za-z\d]{1,31});/gm
// In a class, a line that is only `#name;` is a protected member, not an entity.
const MEMBER_START = /^\s*(?:[^\s:]+\s*:\s*)?$|\{\s*$/

/**
 * The little pi's renderer needs beyond the source itself: it does not read `#quot;` entities, ends a message at the `;` of `&#39;`, and shows tags in messages (`<br>` is a space in its boxes). Decoded ASCII goes in as private-use characters the source does not use, or a
 * decoded `;` or `"` would be read as syntax; `restore` puts the text back into the drawing.
 */
type Prepared = { source: string; shield: (text: string) => string; restore: (art: string) => string }

const forBuiltIn = (source: string): Prepared => {
  let base = 0xe000
  const taken = (at: number) => [...source].some((ch) => ch.charCodeAt(0) >= at && ch.charCodeAt(0) < at + 0x80)
  while (base < 0xef80 && taken(base)) base += 0x80
  const shield = (plain: string) => plain.replace(/[ -~]/g, (c) => String.fromCharCode(base + c.charCodeAt(0)))
  let text = source.replace(/<br\s*\/?>[ \t]*/gi, " ")
  // Each pass opens one level of nesting; labels do not nest deeper than this.
  for (let level = 0; level < 4; level++) text = text.replace(TAG_PAIR, "$2")
  const kind = kindOf(source)
  text = text.replace(ENTITY_OR_STYLE, (m, style: string | undefined, e: string | undefined, at: number, whole: string) => {
    if (style !== undefined) return m
    if (
      e !== undefined && /^classdiagram/i.test(kind) && /^[A-Za-z]/.test(e) &&
      /^[ \t]*(?:[\n}]|$)/.test(whole.slice(at + m.length, at + m.length + 80)) &&
      MEMBER_START.test(whole.slice(Math.max(whole.lastIndexOf("\n", at) + 1, at - 200), at))
    )
      return m
    const entity = e === undefined ? m : /^\d/.test(e) ? `&#${e};` : `&${e};`
    const ch = decodeEntities(entity)
    if (ch === entity) return m
    // A line break would end the statement, and a private-use character could be taken for one of ours.
    return shield(ch.replace(/\s/g, " ").replace(/[\ue000-\uf8ff]/g, "\ufffd"))
  })
  return {
    source: text,
    shield,
    restore: (art) =>
      art.replace(/[\ue000-\uf8ff]/g, (ch) => {
        const code = ch.charCodeAt(0) - base
        return code >= 0x20 && code < 0x7f ? String.fromCharCode(code) : ch
      }),
  }
}

// CONTROL gives up on long sequences, and a link target can be of any length.
const OSC_LINK = /\x1b\]8;[^\x07\x1b]*(?:\x07|\x1b\\)/g

/** The plain art in pi's drawing (one code span per row). Its colors and links are dropped: a reply chooses link targets. */
const builtInArt = (drawn: string | undefined): string | null => {
  if (!drawn) return null
  const rows = drawn.replace(/\n$/, "").split("  \n").map(spanContent)
  if (rows.some((row) => row === undefined)) return null
  const text = rows.map((row) => trimBlanks(row!.replace(OSC_LINK, "").replace(CONTROL, "").replace(/^\u00a0$/, ""))).join("\n").trimEnd()
  return /\S/.test(text) ? plainHeads(text) : null
}

const fenced = (source: string): string => {
  const run = "`".repeat(Math.max(2, ...Array.from(source.matchAll(/`+/g), (match) => match[0].length)) + 1)
  return `${run}mermaid\n${source}\n${run}\n`
}

const turnedDown = (source: string): string => {
  const head = PREAMBLE.exec(source)![0]
  return head + source.slice(head.length).replace(SIDEWAYS, "$1TD")
}

// The formatting tags pi's renderer removes; `<token>` is text to it.
const FORMAT_TAG = /<\/?(?:b|strong|i|em|u|s|strike|del|ins|mark|small|big|sub|sup|code|kbd|samp|var|tt|span|font|q|abbr|cite|pre)\b[^<>]*>/gi
const UNSEEN = /[\u00ad\u061c\u200b\u200c\u200e\u200f\u2060\ufeff]/g

/** The text a label shows, without its quotes and markup. */
const labelText = (raw: string): string => {
  const text = raw.replace(FORMAT_TAG, "").replace(UNSEEN, "").trim()
  const inner = (/^"([\s\S]*)"$/.exec(text) ?? /^'([\s\S]*)'$/.exec(text))?.[1] ?? text
  const markdown = /^`([\s\S]*)`$/.exec(inner.trim())?.[1]
  return oneLine(markdown?.replace(/`|\*\*|__|(?<![\p{L}\p{N}])[*_]|[*_](?![\p{L}\p{N}])/gu, "") ?? inner)
}

/**
 * The source with every arrow label written so that pi draws it as it stands: plain text, signs shielded, cut to
 * `max`. Pi leaves out a label that has no room beside its arrow, or draws over it, and says nothing. So with `marks` the
 * first character of each is one the source does not use, of the same width, and `read` finds out which labels are whole.
 * Labels that say the same on arrows into the same node count together: pi joins such arrows into one line.
 */
const withLabels = (prepared: Prepared, labels: readonly ArrowLabel[], max: number, marks: boolean) => {
  const { source, shield } = prepared
  const used = new Set(source)
  const signs = new Map<string, { first: string; rest: string; group: string }>()
  // Private use is one column wide, Yi syllables are two.
  const next = [0xf8ff, 0xa48c]
  const sign = (columns: number): string | undefined => {
    const [i, last] = columns === 2 ? [1, 0xa000] : [0, 0xf000]
    while (next[i]! >= last && used.has(String.fromCharCode(next[i]!))) next[i]!--
    return next[i]! < last ? undefined : String.fromCharCode(next[i]!--)
  }
  let out = ""
  let at = 0
  for (const { start, end, from, piped, plain: literal, to } of labels) {
    const raw = source.slice(start, end)
    const plain = literal ? raw.replace(UNSEEN, "").replace(/\s/g, " ").trim() : cap(labelText(raw), max)
    out += source.slice(at, from) + (piped ? "|" : literal ? "" : " ")
    at = end
    // Only what pi could read as syntax or markup; letters stay, so words wrap and cut as usual.
    const text = plainHeads(plain).replace(/[!-/:-@[-`{-~]/g, shield)
    const first = graphemes(text.slice(0, 40))[0] ?? ""
    const mark = marks && width(first) > 0 ? sign(width(first)) : undefined
    if (mark) signs.set(mark, { first, rest: text.slice(first.length), group: `${to}\0${text}` })
    out += (mark ? mark + text.slice(first.length) : text || raw) + (piped || literal ? "" : " ")
  }
  const read = (art: string): { text: string; complete: boolean } => {
    const whole = new Set<string>()
    const text = art.replace(/[\ua000-\ua48c\uf000-\uf8ff]/g, (ch, index: number) => {
      const label = signs.get(ch)
      if (!label) return ch
      let same = 0
      while (same < label.rest.length && art[index + 1 + same] === label.rest[same]) same++
      if (same === label.rest.length || art[index + 1 + same] === "…") whole.add(label.group)
      return label.first
    })
    return { text, complete: whole.size === new Set([...signs.values()].map((label) => label.group)).size }
  }
  return { source: out + source.slice(at), read }
}

/**
 * Let pi draw it: as written, then top-down, then with shorter arrow labels. Null when pi declines them all. `partial`
 * marks a drawing in which pi left out an arrow label however short it was made.
 */
const hostArt = (source: string, columns: number, host: PrismantisHost): (ChartArt & { partial?: boolean }) | null => {
  const prepared = forBuiltIn(source)
  const drawn = (text: string): string | null => {
    try {
      return builtInArt(host.renderMermaid(fenced(text)))
    } catch {
      return null
    }
  }
  const kind = kindOf(source)
  const flow = FLOW.test(kind)
  const labels = flow ? arrowLabels(prepared.source) : /^statediagram/i.test(kind) ? arrowLabels(prepared.source, stateLabels()) : /^classdiagram/i.test(kind) ? arrowLabels(prepared.source, classLabels) : []
  const tried = new Set<string>()
  let partial: string | undefined
  for (const max of flow && labels.length > 0 ? [Infinity, 24, 12] : [Infinity]) {
    const marked = withLabels(prepared, labels, max, true)
    for (const turn of [(text: string) => text, turnedDown]) {
      const attempt = turn(marked.source)
      if (tried.has(attempt)) continue
      tried.add(attempt)
      const withMarks = drawn(attempt)
      // Where we read the source differently from pi, a mark can sit where pi expects something else.
      const art = withMarks ?? (labels.length > 0 ? (drawn(turn(withLabels(prepared, labels, max, false).source)) ?? drawn(turn(prepared.source))) : null)
      if (art === null || artWidth(art) > columns) continue
      const { text, complete } = withMarks === null ? { text: art, complete: true } : marked.read(art)
      if (complete) return { text: prepared.restore(text) }
      partial ??= prepared.restore(text)
    }
  }
  return partial === undefined ? null : { text: partial, partial: true }
}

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
      // Markdown ends an open fence with the text, and pi would draw it, links included.
      const open = end >= lines.length && !context.isStreaming && host !== undefined
      if ((end >= lines.length && !open) || !isMermaidLang(lang)) {
        const stop = end < lines.length ? end + 1 : end
        out.push(lines.slice(at, stop).join(""))
        at = stop
        continue
      }
      const raw = open ? `${lines.slice(at).join("").replace(/\n?$/, "\n")}${run}\n` : lines.slice(at, end + 1).join("")
      const indent = /^ {0,3}/.exec(lines[at]!)?.[0] ?? ""
      // CommonMark strips up to the fence's indentation from each content line.
      const body = lines.slice(at + 1, end).map((line) => {
        const text = stripEol(line)
        return text.slice(Math.min(indent.length, /^ */.exec(text)![0].length))
      })
      // Escape sequences in a label would reach the terminal: colors, clipboard writes, links that look like our buttons.
      const source = body.join("\n").replace(/[\x00-\x08\x0b-\x1f\x7f-\x9f]/g, "")
      look ??= lookNow()
      out.push(cached(look, `${columns}\0${context.isStreaming}\0${raw}`, () => {
        // The zero-width space keeps pi's own Mermaid pass, which runs next, from drawing it or adding a second warning.
        const kept = (warning: string) =>
          withWarning(host ? raw.replace(/mermaid/i, "$&\u200b") : raw, theme, warning, indent)
        const pi = typeof host?.renderMermaid === "function" ? host : undefined
        if (pi && BUILT_IN_FIRST.test(kindOf(source))) {
          const art = hostArt(source, columns, pi)
          if (art) {
            const rows = renderRows(art, source, theme, indent, host, columns)
            return art.partial && !context.isStreaming ? withWarning(rows.replace(/\n$/, "  \n"), theme, "an arrow label did not fit; see ⧉ source", indent) : rows
          }
          return context.isStreaming ? raw : kept(`diagram not drawn: unsupported syntax or wider than ${columns} columns`)
        }
        let narrowest = Infinity
        for (const max of FLOW.test(kindOf(source)) ? [Infinity, 24, 12] : [Infinity]) {
          const candidate = mermaidArt(max === Infinity ? source : shortenEdgeLabels(source, max), false, columns, PIE_COLORS)
          const wide = candidate === null ? Infinity : artWidth(candidate.text)
          narrowest = Math.min(narrowest, wide)
          if (candidate !== null && wide <= columns - 2) return renderRows(candidate, source, theme, indent, host, columns)
        }
        if (context.isStreaming) return raw
        const builtIn = pi && hostArt(source, columns, pi)
        if (builtIn) return renderRows(builtIn, source, theme, indent, host, columns)
        const kind = unsupportedKind(source)
        const warning = kind
          ? `${kind} diagrams draw as source for now`
          : narrowest === Infinity
            ? "diagram failed to render"
            : `diagram is ${narrowest} cols, ${columns - 2} fit`
        return kept(warning)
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
