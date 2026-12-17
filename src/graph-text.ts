/**
 * Graph text art ported from prismantis plugin/hooks/textart.ts, gitgraph.ts, journey.ts, kanban.ts,
 * mindmap.ts and quadrant.ts (fork of NahumLitvin/prismantis, MIT).
 *
 * Every renderer returns a ChartArt whose rows are plain text plus per-cell hue indexes; diagrams.ts
 * maps those hues to ANSI theme tokens. Kept free of pi imports so node --test can load it directly.
 */

import type { ChartArt } from "./charts.ts"
import { cells, graphemes, width } from "./layout.ts"

export type Line = { text: string; hue: number[] }
export type Canvas = { grid: string[][]; hues: number[][] }

export const LINE_HUE = -2
export const ARROW_HUE = -3
export const GOOD_HUE = -4
export const BAD_HUE = -5

export const fit = (label: string, max: number) => {
  if (width(label) <= max) return label
  let out = ""
  for (const g of graphemes(label)) {
    if (width(out + g) > max - 1) break
    out += g
  }
  return `${out.trimEnd()}…`
}

export const oneLine = (label: string) => label.replace(/<br\s*\/?>/gi, " ").replace(/\s+/g, " ").trim()

export const unquote = (text: string) => text.trim().replace(/^"(.*)"$/, "$1")

export const line = (...parts: [string, number][]): Line => ({
  text: parts.map(([t]) => t).join(""),
  hue: parts.flatMap(([t, h]) => cells(t).map(() => h)),
})

export const blank = (rows: number, cols: number): Canvas => ({
  grid: Array.from({ length: rows }, () => Array<string>(cols).fill(" ")),
  hues: Array.from({ length: rows }, () => Array<number>(cols).fill(-1)),
})

export const paint = (c: Canvas, row: number, col: number, text: string, hue: number) =>
  cells(text).forEach((ch, k) => {
    c.grid[row]![col + k] = ch
    c.hues[row]![col + k] = hue
  })

export const rows = (c: Canvas): Line[] => c.grid.map((row, r) => ({ text: row.join(""), hue: c.hues[r]! }))

export const art = (lines: Line[]) => ({ text: lines.map((l) => l.text.trimEnd()).join("\n"), slices: lines.map((l) => l.hue) })

const wrapRanges = (text: string, w: number): [number, number][] => {
  const br = text.indexOf("\n")
  if (br >= 0)
    return [
      ...wrapRanges(text.slice(0, br), w),
      ...wrapRanges(text.slice(br + 1), w).map(([a, b]): [number, number] => [a + br + 1, b + br + 1]),
    ]
  if (width(text) <= w) return [[0, text.length]]
  const out: [number, number][] = []
  let current: [number, number] | undefined
  let used = 0
  for (const word of text.matchAll(/\S+/g)) {
    let start = word.index
    const end = start + word[0].length
    let size = width(word[0])
    if (size > w) {
      if (current) out.push(current)
      current = undefined
      let cut = start
      let taken = 0
      for (const g of graphemes(text.slice(start, end))) {
        const step = width(g)
        if (cut > start && taken + step > w) {
          out.push([start, cut])
          start = cut
          size -= taken
          taken = 0
          if (size <= w) break
        }
        cut += g.length
        taken += step
      }
    }
    if (start === end) continue
    const joined = current ? used + width(text.slice(current[1], start)) + size : Infinity
    if (current && joined <= w) {
      current = [current[0], end]
      used = joined
    } else {
      if (current) out.push(current)
      current = [start, end]
      used = size
    }
  }
  if (current) out.push(current)
  return out.length ? out : [[0, 0]]
}

export const wrap = (text: string, w: number, most: number) => {
  const lines = wrapRanges(text, w).map(([a, b]) => text.slice(a, b).trim())
  return lines.length > most ? [...lines.slice(0, most - 1), fit(lines.slice(most - 1).join(" "), w)] : lines
}

export const withoutBlocks = (lines: string[]) => {
  let open = false
  return lines.filter((l) => {
    const starts = /^accDescr\s*\{/i.test(l)
    const keep = !open && !starts
    if (starts || open) open = !l.includes("}")
    return keep
  })
}

// ---- gitGraph (ported from gitgraph.ts) ----

type GitMark = "normal" | "highlight" | "reverse"
type GitRow =
  | { kind: "commit"; lane: number; label: string; tag?: string; mark: GitMark }
  | { kind: "fork"; from: number; to: number }
  | { kind: "merge"; from: number; to: number; label: string; tag?: string; mark: GitMark }
type GitGraphState = { names: string[]; current: number; ids: Map<string, number>; rows: GitRow[]; upward: boolean }
type Glyphs = { h: string; v: string; cross: string; tee: [string, string]; end: [string, string]; open: string; dots: Record<GitMark, string> }
type JourneyGlyphs = { h: string; v: string; fall: [string, string]; rise: [string, string]; dot: string }
type BoxGlyphs = { h: string; v: string; corners: [string, string, string, string]; dot: string }
type TreeGlyphs = { h: string; v: string; top: string; mid: string; bottom: string; down: string; cross: string; side: string }

const GIT_BOX: Glyphs = {
  h: "─",
  v: "│",
  cross: "┼",
  tee: ["├", "┤"],
  end: ["╰", "╯"],
  open: "╮",
  dots: { normal: "●", highlight: "■", reverse: "✗" },
}
const GIT_PLAIN: Glyphs = {
  h: "-",
  v: "|",
  cross: "+",
  tee: ["+", "+"],
  end: ["+", "+"],
  open: "+",
  dots: { normal: "*", highlight: "#", reverse: "x" },
}
const GIT_IGNORED = /^(accTitle|accDescr|title)\b/i
const GIT_FLIP: Record<string, string> = { "╮": "╯", "╯": "╮", "╰": "╭", "╭": "╰" }
const GIT_STEP = 3

const optionsOf = (text: string) =>
  Object.fromEntries([...text.matchAll(/(\w+):\s*("([^"]*)"|[^\s"]+)/g)].map((m) => [m[1]!.toLowerCase(), m[3] ?? m[2]!]))

const gitMarkOf = (type?: string): GitMark | null => {
  const mark = (type ?? "normal").toLowerCase()
  return mark === "normal" || mark === "highlight" || mark === "reverse" ? mark : null
}

const gitCommit = (g: GitGraphState, rest: string, label?: string): boolean => {
  const o = optionsOf(rest)
  const mark = gitMarkOf(o.type)
  if (!mark || (o.id && g.ids.has(o.id))) return false
  if (o.id) g.ids.set(o.id, g.current)
  g.rows.push({ kind: "commit", lane: g.current, label: label ?? o.id ?? "", tag: o.tag, mark })
  return true
}

const gitMerge = (g: GitGraphState, rest: string): boolean => {
  const [, name = "", more = ""] = /^("[^"]*"|\S+)\s*(.*)$/.exec(rest) ?? []
  const from = g.names.indexOf(unquote(name))
  const o = optionsOf(more)
  const mark = gitMarkOf(o.type)
  if (from < 0 || from === g.current || !mark || (o.id && g.ids.has(o.id))) return false
  if (o.id) g.ids.set(o.id, g.current)
  g.rows.push({ kind: "merge", from, to: g.current, label: o.id ?? "", tag: o.tag, mark })
  return true
}

const gitBranch = (g: GitGraphState, rest: string): boolean => {
  const name = unquote(rest.replace(/\s+order:\s*\d+\s*$/i, ""))
  if (!name || g.names.includes(name)) return false
  g.names.push(name)
  g.rows.push({ kind: "fork", from: g.current, to: g.names.length - 1 })
  g.current = g.names.length - 1
  return true
}

const gitCheckout = (g: GitGraphState, rest: string): boolean => {
  g.current = g.names.indexOf(unquote(rest))
  return g.current >= 0
}

const gitPick = (g: GitGraphState, rest: string): boolean => {
  const id = optionsOf(rest).id
  return !!id && g.ids.has(id) && g.ids.get(id) !== g.current && gitCommit(g, rest.replace(/\bid:\s*("[^"]*"|\S+)/, ""), `pick ${id}`)
}

const GIT_COMMANDS: Record<string, (g: GitGraphState, rest: string) => boolean> = {
  commit: gitCommit,
  merge: gitMerge,
  branch: gitBranch,
  checkout: gitCheckout,
  switch: gitCheckout,
  "cherry-pick": gitPick,
}

const parseGitGraph = (source: string): GitGraphState | null => {
  const [first = "", ...rest] = withoutBlocks(
    source.split("\n").map((l) => l.trim()).filter((l) => l && !l.startsWith("%%")),
  )
  const head = /^gitGraph(?:\s+(LR|TB|BT))?\s*:?$/i.exec(first)
  if (!head) return null
  const g: GitGraphState = { names: ["main"], current: 0, ids: new Map(), rows: [], upward: head[1]?.toUpperCase() === "BT" }
  for (const text of rest) {
    if (GIT_IGNORED.test(text)) continue
    const [, word = "", args = ""] = /^(\S+)\s*(.*)$/.exec(text) ?? []
    const key = word.toLowerCase()
    if (!Object.hasOwn(GIT_COMMANDS, key) || !GIT_COMMANDS[key]!(g, args)) return null
  }
  return g.rows.some((r) => r.kind !== "fork") ? g : null
}

const gitLanesOf = (row: GitRow) => (row.kind === "commit" ? [row.lane] : [row.from, row.to])

const gitSpans = (g: GitGraphState) => {
  const span = g.names.map((_, i): [number, number] => [i ? Infinity : 0, 0])
  g.rows.forEach((row, r) => {
    if (row.kind === "fork") span[row.to]![0] = r
    for (const lane of gitLanesOf(row)) span[lane]![1] = r
  })
  return span
}

const gitAcross = (
  c: Canvas,
  glyph: Glyphs,
  r: number,
  [from, to]: [number, number],
  hue: number,
  alive: (lane: number, at: number) => boolean,
) => {
  const [low, high] = [Math.min(from, to), Math.max(from, to)]
  for (let x = low * GIT_STEP + 1; x < high * GIT_STEP; x++) {
    const crossed = x % GIT_STEP === 0 && alive(x / GIT_STEP, r)
    paint(c, r, x, crossed ? glyph.cross : glyph.h, crossed ? x / GIT_STEP : hue)
  }
}

const gitDrawRow = (c: Canvas, glyph: Glyphs, row: GitRow, r: number, alive: (lane: number, at: number) => boolean) => {
  if (row.kind === "commit") return paint(c, r, row.lane * GIT_STEP, glyph.dots[row.mark], row.lane)
  const hue = row.kind === "fork" ? row.to : row.from
  gitAcross(c, glyph, r, [row.from, row.to], hue, alive)
  const side = row.from < row.to ? 0 : 1
  paint(c, r, row.from * GIT_STEP, (alive(row.from, r + 1) ? glyph.tee : glyph.end)[side]!, row.from)
  if (row.kind === "fork") paint(c, r, row.to * GIT_STEP, glyph.open, row.to)
  else paint(c, r, row.to * GIT_STEP, glyph.dots[row.mark], row.to)
}

const gitLabelOf = (g: GitGraphState, row: GitRow, room: number): [string, number][] => {
  if (row.kind === "fork") return [[fit(g.names[row.to]!, room), row.to]]
  const tag = row.tag ? fit(` [${row.tag}]`, Math.max(1, room - 2)) : ""
  const auto = row.kind === "merge" && !row.label
  const label = fit(auto ? `merge ${g.names[row.from]}` : row.label, Math.max(1, room - width(tag)))
  return [
    [label, auto ? LINE_HUE : -1],
    [tag, ARROW_HUE],
  ]
}

const gitLegend = (names: string[], cols: number): Line[] => {
  const out: Line[] = []
  names.forEach((name, i) => {
    const last = out.at(-1)
    const next = fit(name, cols)
    if (last && width(last.text) + 3 + width(next) <= cols)
      out[out.length - 1] = { text: `${last.text}   ${next}`, hue: [...last.hue, -1, -1, -1, ...line([next, i]).hue] }
    else out.push(line([next, i]))
  })
  return out
}

export const gitGraphText = (source: string, ascii: boolean, columns: number): ChartArt | null => {
  const g = parseGitGraph(source)
  if (!g) return null
  const glyph = ascii ? GIT_PLAIN : GIT_BOX
  const cols = Math.max(24, columns - 4)
  const span = gitSpans(g)
  const alive = (lane: number, at: number) => span[lane]![0] <= at && at <= span[lane]![1]
  const width_ = g.names.length * GIT_STEP - 2
  const c = blank(g.rows.length, width_)
  g.rows.forEach((row, r) => {
    g.names.forEach((_, lane) => alive(lane, r) && paint(c, r, lane * GIT_STEP, glyph.v, lane))
    gitDrawRow(c, glyph, row, r, alive)
  })
  if (g.upward) c.grid.forEach((row) => row.forEach((ch, x) => (row[x] = GIT_FLIP[ch] ?? ch)))
  const room = Math.max(1, cols - width_ - 2)
  const drawn = rows(c).map((l, r) => {
    const parts = gitLabelOf(g, g.rows[r]!, room)
    const rest = line(["  ", -1], ...parts)
    return { text: l.text + rest.text, hue: [...l.hue, ...rest.hue] }
  })
  return art([...(g.upward ? drawn.reverse() : drawn), line(["", -1]), ...gitLegend(g.names, cols)])
}

// ---- journey (ported from journey.ts) ----

type JourneyTask = { name: string; score: number; actors: string[]; section: number }
type Journey = { title?: string; sections: string[]; tasks: JourneyTask[] }
type JourneyCell = [number, number]

const JOURNEY_ROUND: JourneyGlyphs = { h: "─", v: "│", fall: ["╮", "╰"], rise: ["╯", "╭"], dot: "●" }
const JOURNEY_PLAIN: JourneyGlyphs = { h: "-", v: "|", fall: ["+", "+"], rise: ["+", "+"], dot: "o" }
const JOURNEY_IGNORED = /^(accTitle|accDescr)\b/i
const JOURNEY_TASK = /^(.+?)\s*:\s*(\d+(?:\.\d+)?)\s*(?::(.*))?$/
const JOURNEY_GUTTER = 2
const JOURNEY_MIN_STEP = 8
const JOURNEY_MAX_STEP = 16

const journeyReadLine = (j: Journey, text: string): boolean => {
  const title = /^title\s+(.*)$/i.exec(text)
  const section = /^section\s+([^:]*)$/i.exec(text)
  if (title) j.title = unquote(title[1]!)
  if (section) j.sections.push(unquote(section[1]!))
  if (title || section) return true
  if (JOURNEY_IGNORED.test(text)) return true
  const m = JOURNEY_TASK.exec(text)
  const score = Number(m?.[2])
  if (!m || score < 1 || score > 5) return false
  const actors = (m[3] ?? "").split(",").map((a) => a.trim()).filter(Boolean)
  j.tasks.push({ name: oneLine(unquote(m[1]!)), score, actors, section: j.sections.length - 1 })
  return true
}

const parseJourney = (source: string): Journey | null => {
  const lines = source.split("\n").map((l) => l.replace(/#.*$/, "").trim()).filter((l) => l && !l.startsWith("%%"))
  const [first = "", ...rest] = withoutBlocks(lines)
  if (!/^journey$/i.test(first)) return null
  const j: Journey = { sections: [], tasks: [] }
  for (const text of rest) if (!journeyReadLine(j, text)) return null
  return j.tasks.length ? j : null
}

const journeyLevel = (score: number) => 5 - Math.round(score)

const journeyMood = (score: number) => (score >= 4 ? GOOD_HUE : score <= 2 ? BAD_HUE : -1)

const journeyLink = (c: Canvas, g: JourneyGlyphs, [r1, c1]: JourneyCell, [r2, c2]: JourneyCell) => {
  if (r1 === r2) return paint(c, r1, c1 + 1, g.h.repeat(c2 - c1 - 1), LINE_HUE)
  const m = Math.floor((c1 + c2) / 2)
  const [turn, land] = r2 > r1 ? g.fall : g.rise
  paint(c, r1, c1 + 1, g.h.repeat(m - c1 - 1) + turn, LINE_HUE)
  for (let r = Math.min(r1, r2) + 1; r < Math.max(r1, r2); r++) paint(c, r, m, g.v, LINE_HUE)
  paint(c, r2, m, land + g.h.repeat(c2 - m - 1), LINE_HUE)
}

const journeySpans = (tasks: JourneyTask[]) =>
  tasks.reduce<[number, number, number][]>((out, t, i) => {
    const last = out.at(-1)
    if (last && last[0] === t.section) last[1]++
    else out.push([t.section, 1, i])
    return out
  }, [])

const journeySectionLine = (j: Journey, g: JourneyGlyphs, step: number): Line[] => {
  if (!j.sections.length) return []
  const parts = journeySpans(j.tasks).map(([section, count]): [string, number] => {
    const room = count * step - 1
    const name = section < 0 ? "" : fit(j.sections[section]!, room)
    const gap = room - width(name)
    const rule = name && gap >= 2 ? ` ${g.h.repeat(gap - 1)}` : " ".repeat(gap)
    return [`${name}${rule} `, section]
  })
  return [line([" ".repeat(JOURNEY_GUTTER), -1], ...parts)]
}

const journeyLabels = (texts: string[], step: number, hue: number): Line[] => {
  const wrapped = texts.map((t) => (t ? wrap(t, step - 1, 2) : []))
  return Array.from({ length: Math.max(0, ...wrapped.map((w) => w.length)) }, (_, r) =>
    line(
      [" ".repeat(JOURNEY_GUTTER), -1],
      ...wrapped.map((w): [string, number] => {
        const text = w[r] ?? ""
        const left = Math.floor((step - 1 - width(text)) / 2)
        return [" ".repeat(left) + text + " ".repeat(step - left - width(text)), hue]
      }),
    ),
  )
}

const journeyAcross = (j: Journey, g: JourneyGlyphs, cols: number): Line[] | null => {
  const step = Math.min(JOURNEY_MAX_STEP, Math.floor((cols - JOURNEY_GUTTER) / j.tasks.length))
  if (step < JOURNEY_MIN_STEP) return null
  const centre = (i: number) => JOURNEY_GUTTER + i * step + Math.floor((step - 1) / 2)
  const c = blank(5, JOURNEY_GUTTER + j.tasks.length * step)
  paint(c, 0, 0, "5", LINE_HUE)
  paint(c, 4, 0, "1", LINE_HUE)
  j.tasks.forEach((t, i) => {
    const next = j.tasks[i + 1]
    if (next) journeyLink(c, g, [journeyLevel(t.score), centre(i)], [journeyLevel(next.score), centre(i + 1)])
    paint(c, journeyLevel(t.score), centre(i), g.dot, journeyMood(t.score))
  })
  return [
    ...journeySectionLine(j, g, step),
    ...rows(c),
    ...journeyLabels(j.tasks.map((t) => t.name), step, -1),
    ...journeyLabels(j.tasks.map((t) => t.actors.join(", ")), step, LINE_HUE),
  ]
}

const journeyDown = (j: Journey, g: JourneyGlyphs, cols: number): Line[] => {
  const indent = j.sections.length ? "  " : ""
  const nameWidth = Math.max(6, Math.min(Math.max(...j.tasks.map((t) => width(t.name))), cols - indent.length - 18))
  const scoreWidth = Math.max(...j.tasks.map((t) => String(t.score).length))
  return journeySpans(j.tasks).flatMap(([section, count, start]) => {
    const head = section < 0 ? [] : [line([fit(j.sections[section]!, cols), section])]
    return [
      ...head,
      ...j.tasks.slice(start, start + count).map((t) => {
        const name = fit(t.name, nameWidth)
        const used = indent.length + nameWidth + 13 + scoreWidth
        const filled = 4 - journeyLevel(t.score)
        return line(
          [indent + name + " ".repeat(nameWidth - width(name) + 1), -1],
          [g.h.repeat(2 * filled), LINE_HUE],
          [g.dot, journeyMood(t.score)],
          [" ".repeat(2 * (4 - filled) + 1), -1],
          [String(t.score).padEnd(scoreWidth), journeyMood(t.score)],
          [t.actors.length ? `  ${fit(t.actors.join(", "), Math.max(1, cols - used))}` : "", LINE_HUE],
        )
      }),
    ]
  })
}

export const journeyText = (source: string, ascii: boolean, columns: number): ChartArt | null => {
  const j = parseJourney(source)
  if (!j) return null
  const g = ascii ? JOURNEY_PLAIN : JOURNEY_ROUND
  const cols = Math.max(24, columns - 4)
  const title = j.title ? [line([fit(j.title, cols), -1])] : []
  return art([...title, ...(journeyAcross(j, g, cols) ?? journeyDown(j, g, cols))])
}

// ---- kanban (ported from kanban.ts) ----

type KanbanCard = { text: string; meta: Record<string, string> }
type KanbanColumn = { name: string; cards: KanbanCard[] }

const KANBAN_ROUND: BoxGlyphs = { h: "─", v: "│", corners: ["╭", "╮", "╰", "╯"], dot: "·" }
const KANBAN_PLAIN: BoxGlyphs = { h: "-", v: "|", corners: ["+", "+", "+", "+"], dot: "-" }
const KANBAN_GAP = 2
const KANBAN_MIN_WIDTH = 16
const KANBAN_MAX_WIDTH = 32
const KANBAN_MOST_LINES = 4
const KANBAN_URGENT = /^(very )?high$/i

const kanbanTextOf = (body: string) => oneLine(unquote(/^[^\s[\]]*\[(.*)\]$/.exec(body)?.[1] ?? body))

const kanbanMetaOf = (body: string) =>
  Object.fromEntries(
    [...body.matchAll(/(\w+)\s*:\s*('[^']*'|"[^"]*"|[^,}]+)/g)].map((m) => [
      m[1]!.toLowerCase(),
      m[2]!.trim().replace(/^(['"])(.*)\1$/, "$2"),
    ]),
  )

const kanbanNodeOf = (text: string): KanbanCard | null => {
  const at = text.indexOf("@{", Math.max(0, text.lastIndexOf("]")))
  const card = { text: kanbanTextOf((at < 0 ? text : text.slice(0, at)).trim()), meta: at < 0 ? {} : kanbanMetaOf(text.slice(at + 2)) }
  return card.text ? card : null
}

const kanbanJoined = (lines: string[]) =>
  lines.reduce<string[]>((out, l) => {
    const last = out.at(-1)
    if (last !== undefined && /@\{[^}]*$/.test(last)) out[out.length - 1] = `${last} ${l.trim()}`
    else out.push(l)
    return out
  }, [])

const parseKanban = (source: string): KanbanColumn[] | null => {
  const [first = "", ...rest] = kanbanJoined(source.split("\n").filter((l) => l.trim() && !l.trim().startsWith("%%")))
  if (!/^kanban$/i.test(first.trim())) return null
  const columns: KanbanColumn[] = []
  let indent = -1
  for (const raw of rest) {
    const node = kanbanNodeOf(raw.trim())
    const at = raw.replace(/\t/g, "    ").search(/\S/)
    if (!node) return null
    if (columns.length && at > indent) columns.at(-1)!.cards.push(node)
    else {
      columns.push({ name: node.text, cards: [] })
      indent = at
    }
  }
  return columns.length ? columns : null
}

const kanbanMetaRows = (card: KanbanCard, room: number, dot: string): [string, number][][] => {
  const { assigned, ticket, priority } = card.meta
  const plain = [assigned, ticket].filter(Boolean).join(` ${dot} `)
  const urgency = KANBAN_URGENT.test(priority ?? "") ? BAD_HUE : LINE_HUE
  const tail = plain && priority ? ` ${dot} ${priority}` : (priority ?? "")
  if (width(plain) + width(tail) <= room) return plain || tail ? [[[plain, LINE_HUE], [tail, urgency]]] : []
  return [plain, priority].flatMap((text, i) => (text ? [[[fit(text, room), i ? urgency : LINE_HUE] as [string, number]]] : []))
}

const kanbanCardLines = (card: KanbanCard, size: number, hue: number, g: BoxGlyphs): Line[] => {
  const room = size - 4
  const edge = (l: string, r: string) => line([l + g.h.repeat(size - 2) + r, hue])
  const row = (parts: [string, number][]) => {
    const used = parts.reduce((sum, [t]) => sum + width(t), 0)
    return line([`${g.v} `, hue], ...parts, [`${" ".repeat(Math.max(0, room - used))} ${g.v}`, hue])
  }
  return [
    edge(g.corners[0], g.corners[1]),
    ...wrap(card.text, room, KANBAN_MOST_LINES).map((t) => row([[t, -1]])),
    ...kanbanMetaRows(card, room, g.dot).map(row),
    edge(g.corners[2], g.corners[3]),
  ]
}

const kanbanColumnLines = (column: KanbanColumn, i: number, size: number, g: BoxGlyphs): Line[] => {
  const count = ` ${g.dot} ${column.cards.length}`
  const head = line([fit(column.name, size - width(count)), i], [count, i])
  return [head, ...column.cards.flatMap((card) => kanbanCardLines(card, size, i, g))]
}

const kanbanJoin = (a: Line, b: Line): Line => ({ text: a.text + b.text, hue: [...a.hue, ...b.hue] })

const kanbanPad = (l: Line | undefined, size: number): Line => {
  const text = l?.text ?? ""
  return kanbanJoin(l ?? line(["", -1]), line([" ".repeat(Math.max(0, size - width(text))), -1]))
}

const kanbanSide = (columns: KanbanColumn[], g: BoxGlyphs, cols: number): Line[] | null => {
  const size = Math.min(KANBAN_MAX_WIDTH, Math.floor((cols + KANBAN_GAP) / columns.length) - KANBAN_GAP)
  if (size < KANBAN_MIN_WIDTH) return null
  const drawn = columns.map((c, i) => kanbanColumnLines(c, i, size, g))
  const gap = line([" ".repeat(KANBAN_GAP), -1])
  return Array.from({ length: Math.max(...drawn.map((d) => d.length)) }, (_, r) =>
    drawn
      .map((d) => kanbanPad(d[r], size))
      .reduce((row, cell) => kanbanJoin(kanbanJoin(row, gap), cell)),
  )
}

const kanbanStacked = (columns: KanbanColumn[], g: BoxGlyphs, cols: number): Line[] =>
  columns.flatMap((c, i) => [
    ...(i ? [line(["", -1])] : []),
    ...kanbanColumnLines(c, i, Math.min(cols, KANBAN_MAX_WIDTH * 2), g),
  ])

export const kanbanText = (source: string, ascii: boolean, columns: number): ChartArt | null => {
  const board = parseKanban(source)
  if (!board) return null
  const g = ascii ? KANBAN_PLAIN : KANBAN_ROUND
  const cols = Math.max(KANBAN_MIN_WIDTH, columns - 4)
  return art(kanbanSide(board, g, cols) ?? kanbanStacked(board, g, cols))
}

// ---- mindmap (ported from mindmap.ts) ----

type MindNode = { label: string; kids: MindNode[]; row: number }

const MIND_BOX: TreeGlyphs = { h: "─", v: "│", top: "┌", mid: "├", bottom: "└", down: "┬", cross: "┼", side: "┤" }
const MIND_PLAIN: TreeGlyphs = { h: "-", v: "|", top: "+", mid: "+", bottom: "`", down: "+", cross: "+", side: "+" }
const MIND_SHAPES = [
  ["((", "))"],
  ["))", "(("],
  ["{{", "}}"],
  ["(", ")"],
  [")", "("],
  ["[", "]"],
] as const

const mindShaped = (body: string) => {
  for (const [open, close] of MIND_SHAPES) {
    const at = body.indexOf(open)
    if (at < 0 || /\s/.test(body.slice(0, at)) || !body.endsWith(close) || body.length < at + open.length + close.length) continue
    return body.slice(at + open.length, body.length - close.length)
  }
  return body
}

const mindUnmark = (text: string) => text.replace(/(\*\*|__)(.+?)\1|([*_])(.+?)\3/g, "$2$4")

const mindLabelOf = (text: string) => {
  const body = unquote(mindShaped(text.replace(/\s*:::[\w\s-]*$/, "")))
  const markdown = /^`(.*)`$/.exec(body)
  return oneLine(markdown ? mindUnmark(markdown[1]!) : body)
}

const mindAttach = (stack: [number, MindNode][], indent: number, node: MindNode) => {
  while (stack.length && stack.at(-1)![0] >= indent) stack.pop()
  stack.at(-1)?.[1].kids.push(node)
  const root = !stack.length
  stack.push([indent, node])
  return root
}

const parseMindmap = (source: string): MindNode | null => {
  const lines = source.split("\n").filter((l) => l.trim() && !l.trim().startsWith("%%"))
  if (!/^mindmap$/i.test(lines.shift()?.trim() ?? "")) return null
  const stack: [number, MindNode][] = []
  let root: MindNode | undefined
  for (const raw of lines) {
    if (/^::icon\(|^:::/.test(raw.trim())) continue
    const label = mindLabelOf(raw.trim())
    if (!label) return null
    const node: MindNode = { label, kids: [], row: 0 }
    if (!mindAttach(stack, raw.replace(/\t/g, "    ").search(/\S/), node)) continue
    if (root) return null
    root = node
  }
  return root ?? null
}

const mindPlaceRows = (n: MindNode, next: { row: number }): number => {
  if (!n.kids.length) return (n.row = next.row++)
  const placed = n.kids.map((k) => mindPlaceRows(k, next))
  return (n.row = Math.floor((placed[0]! + placed.at(-1)!) / 2))
}

const mindWidths = (n: MindNode, depth = 0, out: number[] = []): number[] => {
  out[depth] = Math.max(out[depth] ?? 0, width(n.label))
  for (const k of n.kids) mindWidths(k, depth + 1, out)
  return out
}

const mindJoint = (g: TreeGlyphs, r: number, kid: boolean, [first, last, at]: number[]) => {
  if (first === last) return g.h
  if (r === first) return r === at ? g.down : g.top
  if (r === last) return g.bottom
  if (kid) return r === at ? g.cross : g.mid
  return r === at ? g.side : g.v
}

const mindDrawNode = (c: Canvas, g: TreeGlyphs, x: number[], n: MindNode, depth: number, hue: number) => {
  const left = x[depth]!
  paint(c, n.row, left, n.label, depth === 0 ? ARROW_HUE : depth === 1 ? hue : -1)
  if (!n.kids.length) return
  const arm = depth === 0 ? LINE_HUE : hue
  const spine = x[depth + 1]! - 3
  const span = [n.kids[0]!.row, n.kids.at(-1)!.row, n.row]
  const kidRows = new Set(n.kids.map((k) => k.row))
  paint(c, n.row, left + width(n.label), ` ${g.h.repeat(spine - left - width(n.label) - 1)}`, arm)
  for (let r = span[0]!; r <= span[1]!; r++) paint(c, r, spine, mindJoint(g, r, kidRows.has(r), span), arm)
  n.kids.forEach((k, i) => {
    const own = depth === 0 ? i : hue
    paint(c, k.row, spine + 1, `${g.h} `, own)
    mindDrawNode(c, g, x, k, depth + 1, own)
  })
}

const mindFlat = (n: MindNode, depth = 0): [MindNode, number][] => [[n, depth], ...n.kids.flatMap((k) => mindFlat(k, depth + 1))]

const mindAcross = (root: MindNode, g: TreeGlyphs, cols: number): Line[] | null => {
  const x = mindWidths(root).reduce<number[]>((at, size, d) => [...at, at[d]! + size + 5], [0])
  const span = Math.max(...mindFlat(root).map(([n, d]) => x[d]! + width(n.label)))
  if (span > cols) return null
  const next = { row: 0 }
  mindPlaceRows(root, next)
  const c = blank(next.row, span)
  mindDrawNode(c, g, x, root, 0, 0)
  return rows(c)
}

const mindOutline = (root: MindNode, g: TreeGlyphs, cols: number): Line[] => {
  const out: Line[] = [line([fit(root.label, cols), ARROW_HUE])]
  const walk = (kids: MindNode[], prefix: [string, number][], depth: number, hue?: number) =>
    kids.forEach((k, i) => {
      const last = i === kids.length - 1
      const own = hue ?? i
      const glyph = depth === 1 ? LINE_HUE : own
      const room = cols - prefix.reduce((sum, [t]) => sum + width(t), 0) - 3
      out.push(line(...prefix, [last ? g.bottom : g.mid, glyph], [`${g.h} `, own], [fit(k.label, Math.max(1, room)), depth === 1 ? own : -1]))
      walk(k.kids, [...prefix, [last ? "   " : `${g.v}  `, glyph]], depth + 1, own)
    })
  walk(root.kids, [], 1)
  return out
}

export const mindmapText = (source: string, ascii: boolean, columns: number): ChartArt | null => {
  const root = parseMindmap(source)
  if (!root) return null
  const g = ascii ? MIND_PLAIN : MIND_BOX
  const cols = Math.max(20, columns - 4)
  return art(mindAcross(root, g, cols) ?? mindOutline(root, g, cols))
}

// ---- quadrantChart (ported from quadrant.ts) ----

type QuadPoint = { name: string; x: number; y: number }
type QuadAxis = [string, string | undefined]
type Quadrant = { title?: string; x?: QuadAxis; y?: QuadAxis; names: string[]; points: QuadPoint[] }
type QuadrantCanvas = { grid: string[][]; hues: number[][]; taken: boolean[][] }

const QUAD_MARKS = "123456789abcdefghijklmnopqrstuvwxyz"
const QUAD_IGNORED = /^(classDef|accTitle|accDescr)\b/i
const QUAD_POINT = /^(.+?)(?::::[\w-]+)?\s*:\s*\[\s*(-?[\d.]+)\s*,\s*(-?[\d.]+)\s*\]/

const quadAxisOf = (text: string): QuadAxis => {
  const [from = "", to] = text.split("-->").map(unquote)
  return [from, to || undefined]
}

const quadPointOf = (line: string): QuadPoint | null | undefined => {
  const m = QUAD_POINT.exec(line)
  if (!m) return undefined
  const [x, y] = [Number(m[2]), Number(m[3])]
  return x >= 0 && x <= 1 && y >= 0 && y <= 1 ? { name: unquote(m[1]!), x, y } : null
}

const quadReadLine = (q: Quadrant, text: string): boolean => {
  const named = /^(title|x-axis|y-axis|quadrant-([1-4]))\s+(.*)$/i.exec(text)
  if (named) {
    const [key, slot, value] = [named[1]!.toLowerCase(), named[2], named[3]!]
    if (slot) q.names[Number(slot) - 1] = unquote(value)
    else if (key === "title") q.title = unquote(value)
    else q[key === "x-axis" ? "x" : "y"] = quadAxisOf(value)
    return true
  }
  if (QUAD_IGNORED.test(text)) return true
  const point = quadPointOf(text)
  if (point) q.points.push(point)
  return !!point
}

const parseQuadrant = (source: string): Quadrant | null => {
  const [first = "", ...rest] = source.split("\n").map((l) => l.trim()).filter((l) => l && !l.startsWith("%%"))
  if (!/^quadrantChart$/i.test(first)) return null
  const q: Quadrant = { names: [], points: [] }
  for (const line of rest) if (!quadReadLine(q, line)) return null
  return q.points.length <= QUAD_MARKS.length && (q.points.length || q.names.some(Boolean)) ? q : null
}

const quadCanvas = (rowCount: number, cols: number): QuadrantCanvas => ({
  grid: Array.from({ length: rowCount }, () => Array<string>(cols).fill(" ")),
  hues: Array.from({ length: rowCount }, () => Array<number>(cols).fill(-1)),
  taken: Array.from({ length: rowCount }, () => Array<boolean>(cols).fill(false)),
})

const quadPut = (c: QuadrantCanvas, row: number, col: number, text: string, hue = -1) =>
  cells(text).forEach((ch, k) => {
    if (col + k < 0 || col + k >= c.grid[row]!.length) return
    c.grid[row]![col + k] = ch
    c.hues[row]![col + k] = hue
    c.taken[row]![col + k] = true
  })

const quadDrawAxes = (c: QuadrantCanvas, mid: number, middle: number, ascii: boolean) => {
  c.grid[middle]!.fill(ascii ? "-" : "─")
  c.hues[middle]!.fill(LINE_HUE)
  c.grid.forEach((row, r) => {
    row[mid] = ascii ? "|" : "│"
    c.hues[r]![mid] = LINE_HUE
  })
  c.grid[middle]![mid] = ascii ? "+" : "┼"
}

const quadDrawNames = (c: QuadrantCanvas, names: string[], mid: number) => {
  const [rowCount, cols] = [c.grid.length, c.grid[0]!.length]
  const room = mid - 3
  const [q1, q2, q3, q4] = [0, 1, 2, 3].map((i) => fit(names[i] ?? "", room))
  quadPut(c, 0, 1, q2!)
  quadPut(c, 0, cols - 1 - width(q1!), q1!)
  quadPut(c, rowCount - 1, 1, q3!)
  quadPut(c, rowCount - 1, cols - 1 - width(q4!), q4!)
}

const quadSameSide = (at: number, axis: number, side: number) => at !== axis && (side === 0 || Math.sign(at - axis) === side)

const quadNearest = (
  c: QuadrantCanvas,
  [row, col]: [number, number],
  [middle, mid]: [number, number],
  [down, right]: [number, number],
): [number, number] | undefined => {
  let best: [number, number] | undefined
  let far = Infinity
  c.taken.forEach((gridLine, r) => {
    if (!quadSameSide(r, middle, down)) return
    gridLine.forEach((taken, k) => {
      const d = 4 * (r - row) ** 2 + (k - col) ** 2
      if (d >= far || taken || gridLine[k - 1] || gridLine[k + 1] || !quadSameSide(k, mid, right)) return
      best = [r, k]
      far = d
    })
  })
  return best
}

const quadPlace = (c: QuadrantCanvas, p: QuadPoint, i: number, middle: number, mid: number) => {
  const [rowCount, cols] = [c.grid.length, c.grid[0]!.length]
  const spot = quadNearest(
    c,
    [Math.round((1 - p.y) * (rowCount - 1)), Math.round(p.x * (cols - 1))],
    [middle, mid],
    [Math.sign(0.5 - p.y), Math.sign(p.x - 0.5)],
  )
  if (spot) quadPut(c, spot[0], spot[1], QUAD_MARKS[i]!, i)
  return !!spot
}

const quadCentred = (text: string, at: number, cols: number) => Math.max(0, Math.min(at, cols - width(text)))

const quadPointing = (arrow: string, text: string, mid: number, cols: number) =>
  line([" ".repeat(quadCentred(`${arrow} ${text}`, mid, cols)), -1], [arrow, ARROW_HUE], [` ${text}`, -1])

const quadYLines = (y: QuadAxis | undefined, mid: number, cols: number, ascii: boolean): (Line | undefined)[] => {
  if (!y) return []
  const low = fit(y[0], cols - 2)
  if (!y[1]) return [undefined, line([" ".repeat(quadCentred(low, mid - Math.floor(width(low) / 2), cols)) + low, -1])]
  return [quadPointing(ascii ? "^" : "▲", fit(y[1], cols - 2), mid, cols), quadPointing(ascii ? "v" : "▼", low, mid, cols)]
}

const quadXLine = (x: QuadAxis | undefined, cols: number, ascii: boolean): Line | undefined => {
  if (!x) return undefined
  if (!x[1]) return line([" ".repeat(Math.max(0, Math.floor((cols - width(x[0])) / 2))) + fit(x[0], cols), -1])
  const half = Math.floor(cols / 2) - 1
  const [left, right] = [` ${fit(x[0], half - 2)}`, `${fit(x[1], half - 2)} `]
  return line(
    [ascii ? "<" : "◄", ARROW_HUE],
    [left + " ".repeat(cols - 2 - width(left) - width(right)) + right, -1],
    [ascii ? ">" : "►", ARROW_HUE],
  )
}

const quadLegend = (points: QuadPoint[], cols: number): Line[] => {
  const lines: Line[] = []
  let row: Line = { text: "", hue: [] }
  points.forEach((p, i) => {
    const name = ` ${fit(p.name, cols - 2)}`
    if (row.text && width(`${row.text}   ${QUAD_MARKS[i]}${name}`) > cols) {
      lines.push(row)
      row = { text: "", hue: [] }
    }
    const next = line([row.text ? "   " : "", -1], [QUAD_MARKS[i]!, i], [name, -1])
    row = { text: row.text + next.text, hue: [...row.hue, ...next.hue] }
  })
  return row.text ? [...lines, row] : lines
}

export const quadrantText = (source: string, ascii: boolean, columns: number): ChartArt | null => {
  const q = parseQuadrant(source)
  const cols = Math.max(24, Math.min(64, columns - 4))
  if (!q) return null
  const rowCount = Math.max(9, Math.min(15, Math.round(cols * 0.35) | 1))
  const [mid, middle] = [Math.floor(cols / 2), Math.floor(rowCount / 2)]
  const c = quadCanvas(rowCount, cols)
  quadDrawAxes(c, mid, middle, ascii)
  quadDrawNames(c, q.names, mid)
  if (!q.points.every((p, i) => quadPlace(c, p, i, middle, mid))) return null
  const [top, bottom] = quadYLines(q.y, mid, cols, ascii)
  const plot = rows(c)
  const out = [
    q.title ? line([fit(q.title, cols), -1]) : undefined,
    top,
    ...plot,
    bottom,
    quadXLine(q.x, cols, ascii),
    ...quadLegend(q.points, cols),
  ].filter((l): l is Line => !!l)
  return art(out)
}
