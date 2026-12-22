import test from "node:test"
import assert from "node:assert/strict"
import { cells, graphemes, width } from "../src/layout.ts"
import {

  FIGURE_GLYPHS,
  FIGURE_HINT,
  FIGURE_MAX_COLUMNS,
  FIGURE_MAX_LINES,
  FIGURE_ROLES,
  FIGURE_SAFE_COLUMNS,
  RAW_MAX_LINE,
  checkFigure,
  createFigureMarkdownTransformer,
  decide,
  figureRuns,
  figureText,
  reframe,
} from "../src/figure.ts"

// Running tests inside a patched pi process inherits PRISMANTIS_PI_PATCHED=1 and
// PRISMANTIS_PI_MESSAGE_STYLE; keep default expectations deterministic.
delete process.env.PRISMANTIS_PI_PATCHED
delete process.env.PRISMANTIS_PI_MESSAGE_STYLE

const SGR = {
  mdLink: "\x1b[36m",
  error: "\x1b[31m",
  success: "\x1b[32m",
  warning: "\x1b[33m",
  muted: "\x1b[90m",
  text: "\x1b[97m",
  mdCodeBlock: "\x1b[37m",
}

const fg = (token, text) => `${SGR[token]}${text}\x1b[39m`

const span = (content) => "`" + content + "`"

const makeTheme = () => {
  const calls = []
  return {
    calls,
    fg(token, text) {
      calls.push({ type: "fg", token, text })
      return fg(token, text)
    },
    bold(text) {
      calls.push({ type: "bold", text })
      return `\x1b[1m${text}\x1b[22m`
    },
  }
}

const context = (overrides = {}) => ({
  messageType: "assistant",
  isStreaming: false,
  availableWidth: 80,
  ...overrides,
})

const drawn = (picture) => reframe(picture.map(figureRuns)).map((runs) => runs.map((run) => run.text).join(""))

test("figure constants and hint match the prismantis contract", () => {
  assert.deepEqual([...FIGURE_ROLES], ["accent", "warn", "ok", "note", "dim", "strong"])
  assert.equal(FIGURE_MAX_COLUMNS, 100)
  assert.equal(FIGURE_MAX_LINES, 80)
  assert.equal(FIGURE_SAFE_COLUMNS, 74)
  assert.equal(RAW_MAX_LINE, 400)
  assert.equal(FIGURE_GLYPHS, "─│┌┐└┘├┤┬┴┼═║→←►◄▲▼✓✗●○█▏■□·")
  assert.match(FIGURE_HINT, /```figure/)
  for (const role of FIGURE_ROLES) assert.ok(FIGURE_HINT.includes(role))
  assert.ok(FIGURE_HINT.includes(String(FIGURE_SAFE_COLUMNS)))
})

test("layout counts wide letters as two cells and keeps graphemes together", () => {
  assert.equal(width("abc"), 3)
  assert.equal(width("名"), 2)
  assert.equal(width("e\u0301"), 1)
  assert.deepEqual(cells("名"), ["名", ""])
  assert.deepEqual(cells("ab"), ["a", "b"])
  assert.deepEqual(graphemes("e\u0301x"), ["e\u0301", "x"])
})

test("figureRuns splits colon role markup into colored runs", () => {
  assert.deepEqual(figureRuns("Handler {ok:■■} books {warn:twice}"), [
    { text: "Handler " },
    { text: "■■", role: "ok" },
    { text: " books " },
    { text: "twice", role: "warn" },
  ])
  assert.deepEqual(figureText("{accent:┌──┐} {id:42} {nope:x}{ok:y}"), "┌──┐ {id:42} {nope:x}y")
  assert.deepEqual(figureRuns("a{ok:}b"), [{ text: "a" }, { text: "b" }])
  assert.equal(figureText("a ──▶ b ◀── c"), "a ──► b ◄── c")
})

test("figureRuns parses {role}text{/role} tag markup", () => {
  assert.deepEqual(figureRuns("a {ok}good{/ok} b"), [
    { text: "a " },
    { text: "good", role: "ok" },
    { text: " b" },
  ])
  assert.deepEqual(figureRuns("{ok}■■{/ok} {warn:twice}"), [
    { text: "■■", role: "ok" },
    { text: " " },
    { text: "twice", role: "warn" },
  ])
})

test("reframe leaves a clean box unchanged", () => {
  const picture = ["┌─ A ─┐", "│ aa  │", "└─────┘"]
  assert.deepEqual(drawn(picture), picture)
})

test("reframe realigns a box whose rows slip off the top border corner", () => {
  assert.deepEqual(drawn(["┌──────┐", "│ ab     │", "└──────┘"]), ["┌──────┐", "│ ab   │", "└──────┘"])
  assert.deepEqual(drawn(["┌──────┐", "│ {accent:ab} │", "└──────┘"]), ["┌──────┐", "│ ab   │", "└──────┘"])
})

test("reframe widens a lone box and moves a box beside it in one piece", () => {
  assert.deepEqual(drawn(["┌─ A ──┐", "│ abcdef│", "└──────┘"]), ["┌─ A ───┐", "│ abcdef│", "└───────┘"])
  assert.deepEqual(
    drawn([
      "          ┌─ B ─┐",
      "┌─ A ──┐  │ b1  │",
      "│ abcdef│ │ b2  │",
      "└──────┘  │ b3  │",
      "          └─────┘",
    ]),
    [
      "           ┌─ B ─┐",
      "┌─ A ───┐  │ b1  │",
      "│ abcdef│  │ b2  │",
      "└───────┘  │ b3  │",
      "           └─────┘",
    ],
  )
})

test("reframe keeps a clean box beside a reframed box in its columns", () => {
  assert.deepEqual(
    drawn(["┌─ A ─┐  ┌─ B ─┐", "│ aa   │ │ bb  │", "└─────┘  └─────┘"]),
    ["┌─ A ─┐  ┌─ B ─┐", "│ aa  │  │ bb  │", "└─────┘  └─────┘"],
  )
})

test("reframe keeps the border role when widening a frame", () => {
  assert.deepEqual(
    reframe([[{ text: "┌─────┐", role: "accent" }], [{ text: "│ abc │" }], [{ text: "└──┘", role: "accent" }]])[2],
    [{ text: "└─────┘", role: "accent" }],
  )
})

test("reframe pads a slipped Korean box by columns", () => {
  const box = drawn(["┌─ 빌드 ───┐", "│ 실패 │", "└───────┘"])
  assert.equal(new Set(box.map(width)).size, 1)
  assert.equal(box[1], "│ 실패     │")
})

test("checkFigure rejects emoji, tabs, over-wide lines and malformed markup", () => {
  assert.deepEqual(checkFigure(["Deploy 🚀 ok"]), [{ line: 1, message: '"🚀" may draw as an emoji, use a text glyph' }])
  assert.deepEqual(checkFigure(["⚠ check ✔ done ⚠"]), [
    { line: 1, message: '"⚠", "✔" may draw as an emoji, use a text glyph' },
  ])
  assert.deepEqual(checkFigure(["a\tb"]), [{ line: 1, message: "tab, use spaces" }])
  assert.deepEqual(checkFigure(["x".repeat(FIGURE_MAX_COLUMNS + 1)]), [
    { line: 1, message: `${FIGURE_MAX_COLUMNS + 1} columns wide, at most ${FIGURE_MAX_COLUMNS}` },
  ])
  assert.deepEqual(checkFigure([`{accent:${"x".repeat(FIGURE_MAX_COLUMNS)}}`]), [])
  const roles = "accent, warn, ok, note, dim, strong"
  assert.deepEqual(checkFigure(["{OK:done}"]), [
    { line: 1, message: `"{OK:" is not a role, roles are ${roles} in lower case` },
  ])
  assert.deepEqual(checkFigure(["{wran:x}"]), [
    { line: 1, message: `"{wran:" is not a role, roles are ${roles} in lower case` },
  ])
  assert.deepEqual(checkFigure(["{accent:{ok:x}}"]), [
    { line: 1, message: '"{accent:" holds braces, markup does not nest' },
  ])
  assert.deepEqual(checkFigure(["{ok:done"]), [{ line: 1, message: '"{ok:" is not closed, end it with }' }])
  assert.deepEqual(checkFigure(["config {id:42} {a:b} {ok:true}"]), [])
})

test("checkFigure accepts clean glyphs, markup and wide letters", () => {
  assert.deepEqual(checkFigure([[...FIGURE_GLYPHS].join(" ")]), [])
  assert.deepEqual(checkFigure(["{accent:┌──┐} {ok:done}"]), [])
  assert.deepEqual(checkFigure(["名前 ok", "カタカナ ひらがな"]), [])
})

test("decide enforces raw line and line count limits with notes", () => {
  assert.deepEqual(decide(["x".repeat(RAW_MAX_LINE + 1)]), {
    note: `figure line 1 is ${RAW_MAX_LINE + 1} characters long`,
  })
  assert.deepEqual(
    decide(Array.from({ length: FIGURE_MAX_LINES * 2 + 1 }, () => "ok")),
    { note: `figure has ${FIGURE_MAX_LINES * 2 + 1} lines, at most ${FIGURE_MAX_LINES}` },
  )
  const result = decide(["{accent:┌──┐}", "{accent:└──┘}"])
  assert.equal(result.widest, 4)
})

test("transformer renders a figure block as ANSI code spans joined by hard breaks", () => {
  const theme = makeTheme()
  const transform = createFigureMarkdownTransformer(() => theme)
  const markdown = "Before\n\n```figure\n{dim:before} {accent:──▶} {ok:done}\n\n{strong:now}\n```\n\nAfter\n"
  const out = transform(markdown, context())
  assert.ok(out.startsWith("Before\n\n"))
  assert.ok(out.endsWith("\n\nAfter\n"))
  assert.ok(!out.includes("```figure"))
  const rendered = out.slice("Before\n\n".length, out.length - "\n\nAfter\n".length)
  const expectedRow1 = span(
    fg("muted", "before") + fg("mdCodeBlock", " ") + fg("mdLink", "──►") + fg("mdCodeBlock", " ") + fg("success", "done"),
  )
  const expectedRow2 = "`\u00a0`"
  const expectedRow3 = span(fg("text", "\x1b[1mnow\x1b[22m"))
  assert.equal(rendered, [expectedRow1, expectedRow2, expectedRow3].join("  \n"))
  assert.ok(rendered.includes("\x1b["))
  for (const expected of [
    { type: "fg", token: "muted", text: "before" },
    { type: "fg", token: "mdLink", text: "──►" },
    { type: "fg", token: "success", text: "done" },
    { type: "fg", token: "mdCodeBlock", text: " " },
    { type: "bold", text: "now" },
    { type: "fg", token: "text", text: "\x1b[1mnow\x1b[22m" },
  ]) {
    assert.ok(
      theme.calls.some((call) => call.type === expected.type && call.token === expected.token && call.text === expected.text),
      JSON.stringify(expected),
    )
  }
})

test("transformer leaves non-figure markdown byte-identical", () => {
  const samples = [
    "plain paragraph with the word figure in prose\n",
    "```js\nconst figure = 1\n```\n",
    "~~~js\n```figure\nnot a top-level figure\n```\n~~~\n",
    "```mermaid\nflowchart TD\n  A --> B\n```\n",
    "inline `figure` code and {accent:still text}\n",
    "```figures\nnot figure lang\n```\n",
  ]
  for (const markdown of samples) {
    const theme = makeTheme()
    const out = createFigureMarkdownTransformer(() => theme)(markdown, context())
    assert.equal(out, markdown)
    assert.deepEqual(theme.calls, [])
  }
})

test("transformer leaves a 4-space indented fence alone (CommonMark indented code block)", () => {
  const markdown = "    ```figure\n    {ok:done}\n    ```\n"
  const theme = makeTheme()
  assert.equal(createFigureMarkdownTransformer(() => theme)(markdown, context()), markdown)
  assert.deepEqual(theme.calls, [])
})

test("transformer preserves a 2-space fence indentation", () => {
  const theme = makeTheme()
  const markdown = "  ```figure\n  {ok:done}\n  ```\n"
  const out = createFigureMarkdownTransformer(() => theme)(markdown, context())
  assert.ok(!out.includes("```figure"))
  assert.ok(out.startsWith("  " + span(fg("success", "done"))))
})

test("transformer draws figure rows on a full-width background card when theme.bg exists", () => {
  const calls = []
  const theme = {
    fg(token, text) {
      calls.push({ type: "fg", token, text })
      return text
    },
    bold(text) {
      calls.push({ type: "bold", text })
      return text
    },
    bg(token, text) {
      calls.push({ type: "bg", token, text })
      return text
    },
  }
  const markdown = "```figure\n{accent:┌──┐}\n{accent:└──┘}\n```\n"
  const out = createFigureMarkdownTransformer(() => theme)(markdown, context({ availableWidth: 20 }))
  assert.ok(!out.includes("```figure"))
  const bgCalls = calls.filter((call) => call.type === "bg" && call.text !== "")
  assert.equal(bgCalls.length, 2)
  assert.ok(bgCalls.every((call) => call.token === "toolPendingBg"))
  assert.deepEqual(bgCalls.map((call) => call.text.trim()), ["┌──┐", "└──┘"])
  assert.ok(bgCalls.every((call) => call.text.length === 20), JSON.stringify(bgCalls.map((c) => c.text.length)))
  assert.ok(out.startsWith("` ┌──┐"))
})

test("transformer leaves an unclosed figure fence unchanged", () => {
  const markdown = "```figure\n{accent:┌──┐}\n"
  const theme = makeTheme()
  assert.equal(createFigureMarkdownTransformer(() => theme)(markdown, context()), markdown)
  assert.deepEqual(theme.calls, [])
})

test("transformer renders while streaming (markdown transform cache must not keep builtin art), skips other surfaces and an unset theme", () => {
  const markdown = "```figure\n{ok:done}\n```\n"
  {
    const streamingTheme = makeTheme()
    assert.notEqual(createFigureMarkdownTransformer(() => streamingTheme)(markdown, context({ isStreaming: true })), markdown)
  }
  for (const ctx of [
    context({ messageType: "assistant-thinking" }),
    context({ messageType: "custom" }),
    context({ messageType: "changelog" }),
  ]) {
    const theme = makeTheme()
    assert.equal(createFigureMarkdownTransformer(() => theme)(markdown, ctx), markdown)
    assert.deepEqual(theme.calls, [])
  }
  assert.equal(createFigureMarkdownTransformer(() => undefined)(markdown, context()), markdown)
  const userTheme = makeTheme()
  assert.notEqual(createFigureMarkdownTransformer(() => userTheme)(markdown, context({ messageType: "user" })), markdown)
  const summaryTheme = makeTheme()
  assert.notEqual(
    createFigureMarkdownTransformer(() => summaryTheme)(markdown, context({ messageType: "summary" })),
    markdown,
  )
})

test("transformer leaves a figure wider than availableWidth raw with a warning", () => {
  const theme = makeTheme()
  const body = "┌" + "─".repeat(20) + "┐"
  const raw = "```figure\n" + body + "\n```\n"
  const out = createFigureMarkdownTransformer(() => theme)(raw, context({ availableWidth: 10 }))
  assert.equal(out, raw + span(fg("warning", "figure is 22 cols, 10 fit")) + "  \n")
  assert.ok(theme.calls.some((call) => call.type === "fg" && call.token === "warning"))
})

test("transformer leaves an invalid figure raw and appends a warning", () => {
  const cases = [
    ["a\tb", "figure line 1: tab, use spaces"],
    ["Deploy 🚀 ok", 'figure line 1: "🚀" may draw as an emoji, use a text glyph'],
    [
      "{OK:done}",
      'figure line 1: "{OK:" is not a role, roles are accent, warn, ok, note, dim, strong in lower case',
    ],
  ]
  for (const [body, warning] of cases) {
    const theme = makeTheme()
    const raw = "```figure\n" + body + "\n```\n"
    const out = createFigureMarkdownTransformer(() => theme)(raw, context())
    assert.equal(out, raw + span(fg("warning", warning)) + "  \n")
    assert.ok(theme.calls.some((call) => call.type === "fg" && call.token === "warning" && call.text === warning))
  }
})

test("transformer separates a warning from a block that ends without a newline", () => {
  const theme = makeTheme()
  const raw = "```figure\na\tb\n```"
  const out = createFigureMarkdownTransformer(() => theme)(raw, context())
  assert.equal(out, raw + "\n" + span(fg("warning", "figure line 1: tab, use spaces")) + "  \n")
})

test("transformer transforms each top-level figure block and keeps surrounding markdown", () => {
  const theme = makeTheme()
  const before = "Intro\n\n"
  const first = "```figure\n{ok:one}\n```\n"
  const middle = "\n```js\nconst x = 1\n```\n\n"
  const second = "```figure\n{accent:two}\n```\n"
  const after = "Done\n"
  const out = createFigureMarkdownTransformer(() => theme)(before + first + middle + second + after, context())
  assert.ok(out.startsWith(before))
  assert.ok(out.includes(middle))
  assert.ok(out.endsWith("\nDone\n"))
  assert.ok(out.includes(span(fg("success", "one"))))
  assert.ok(out.includes(span(fg("mdLink", "two"))))
  assert.equal(out.match(/```figure/g), null)
})

test("transformer omits card background when PRISMANTIS_PI_MESSAGE_STYLE is framed", () => {
  const prev = process.env.PRISMANTIS_PI_MESSAGE_STYLE
  process.env.PRISMANTIS_PI_MESSAGE_STYLE = "framed"
  try {
    const calls = []
    const theme = {
      fg(token, text) {
        calls.push({ type: "fg", token, text })
        return text
      },
      bold(text) {
        calls.push({ type: "bold", text })
        return text
      },
      bg(token, text) {
        calls.push({ type: "bg", token, text })
        return text
      },
    }
    const out = createFigureMarkdownTransformer(() => theme)("```figure\n{accent:┌──┐}\n```\n", context({ availableWidth: 20 }))
    assert.equal(calls.filter((call) => call.type === "bg").length, 0)
    assert.ok(out.startsWith("`┌──┐`"))
  } finally {
    if (prev === undefined) delete process.env.PRISMANTIS_PI_MESSAGE_STYLE
    else process.env.PRISMANTIS_PI_MESSAGE_STYLE = prev
  }
})
