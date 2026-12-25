import test from "node:test"
import assert from "node:assert/strict"
import { execFile } from "node:child_process"
import { width } from "../src/layout.ts"
import {

  ALERT_TOKENS,
  DIAGRAM_PALETTE,
  DIAGRAM_TOKENS,
  createAlertMarkdownTransformer,
  createDiagramMarkdownTransformer,
  mermaidText,
  shortenEdgeLabels,
} from "../src/diagrams.ts"

// Running tests inside a patched pi process inherits PRISMANTIS_PI_PATCHED=1;
// keep default expectations free of the patched-pi copy button row.
delete process.env.PRISMANTIS_PI_PATCHED

const SGR = {
  mdLink: "\x1b[36m",
  mdCodeBlock: "\x1b[37m",
  accent: "\x1b[35m",
  mdHeading: "\x1b[33m",
  syntaxNumber: "\x1b[34m",
  syntaxVariable: "\x1b[32m",
  error: "\x1b[31m",
  success: "\x1b[32m",
  muted: "\x1b[90m",
  mdQuote: "\x1b[35m",
  borderMuted: "\x1b[90m",
  warning: "\x1b[33m",
  text: "\x1b[97m",
  mdCode: "\x1b[36m",
}

const fg = (token, text) => `${SGR[token] ?? "\x1b[37m"}${text}\x1b[39m`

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

const plainTheme = () => ({ fg: (_token, text) => text, bold: (text) => text })

const context = (overrides = {}) => ({
  messageType: "assistant",
  isStreaming: false,
  availableWidth: 80,
  ...overrides,
})

const stripAnsi = (s) => s.replace(/\x1b\[[0-9;]*m/g, "")

const rowsOf = (out) => {
  assert.ok(out.endsWith("\n"), "rendered block ends with a newline")
  const rows = out.slice(0, -1).split("  \n")
  for (const row of rows) {
    assert.ok(!row.includes("\n"), "rows are joined only by hard breaks")
    assert.match(row, /^`+.*`+$/s, `row is a code span: ${JSON.stringify(row)}`)
  }
  return rows
}

const decodeRow = (row) => stripAnsi(row).replace(/^`+|`+$/g, "").replaceAll("\u00a0", "")

const artOf = (out) => rowsOf(out).map(decodeRow).join("\n")

const FIXTURES = [
  {
    name: "flowchart",
    source: "flowchart LR\n  A[User] --> B[Gateway]",
    expect: ["User", "Gateway", "┌", "─", "►"],
  },
  {
    name: "graph",
    source: "graph TD\n  A[Start] --> B{Check}",
    expect: ["Start", "Check", "┌", "─", "▼"],
  },
  {
    name: "stateDiagram-v2",
    source: "stateDiagram-v2\n  [*] --> Idle\n  Idle --> Busy: start\n  Busy --> [*]",
    expect: ["Idle", "Busy", "start", "▼"],
  },
  {
    name: "stateDiagram",
    source: "stateDiagram\n  A --> B",
    expect: ["A", "B", "▼"],
  },
  {
    name: "sequenceDiagram",
    source: "sequenceDiagram\n  participant U as You\n  participant C as Claude\n  U->>C: prompt\n  C-->>U: reply",
    expect: ["You", "Claude", "prompt", "reply", "►", "◄"],
  },
  {
    name: "classDiagram",
    source: "classDiagram\n  direction LR\n  A <|-- B\n  C --> D",
    expect: ["A", "B", "C", "D", "△", "▼"],
  },
  {
    name: "erDiagram",
    source: "erDiagram\n  CUSTOMER ||--o{ ORDER : places\n  CUSTOMER {\n    string name\n  }",
    expect: ["CUSTOMER", "ORDER", "places", "name", "┌", "│"],
  },
  {
    name: "pie",
    source: 'pie showData title Time per reply stage\n  "Parse" : 3\n  "Draw" : 9\n  "Paint" : 5',
    expect: ["Time per reply stage", "Draw", "Paint", "Parse", "53%", "█"],
  },
  {
    name: "gantt",
    source:
      "gantt\n    title Release week\n    dateFormat YYYY-MM-DD\n    section Build\n    Parser   :p, 2026-10-05, 2d\n    Renderer :r, after p, 3d\n    section Ship\n    Review   :after r, 2d\n    Release  :milestone, 2026-10-12, 0d",
    expect: ["Release week", "Build", "Parser", "Renderer", "Review", "Release", "◆", "─"],
  },
  {
    name: "quadrantChart",
    source:
      "quadrantChart\n    title Feature priorities\n    x-axis Low effort --> High effort\n    y-axis Low impact --> High impact\n    quadrant-1 Big bets\n    quadrant-2 Do now\n    quadrant-3 Fill-ins\n    quadrant-4 Skip\n    Reorder: [0.2, 0.85]\n    Search: [0.8, 0.9]\n    Dark mode: [0.3, 0.25]\n    Localisation: [0.75, 0.4]",
    expect: ["Feature priorities", "Big bets", "Do now", "Fill-ins", "Skip", "Reorder", "Search", "1", "▲", "▼", "◄", "►", "┼"],
  },
  {
    name: "mindmap",
    source:
      "mindmap\n    root((Release))\n        Code\n            Tests\n            Review\n        Docs\n            Changelog\n        Ship\n            Tag\n            Announce",
    expect: ["Release", "Code", "Tests", "Review", "Docs", "Changelog", "Ship", "Tag", "Announce", "┌", "─"],
  },
  {
    name: "journey",
    source:
      "journey\n    title First order\n    section Find\n        Search: 4: Shopper\n        Compare: 3: Shopper\n    section Buy\n        Checkout: 1: Shopper\n        Delivery: 5: Shopper, Courier",
    expect: ["First order", "Find", "Buy", "Search", "Compare", "Checkout", "Delivery", "●", "─"],
  },
  {
    name: "kanban",
    source:
      "kanban\n    todo[To do]\n        a[Fix login timeout]@{ assigned: 'Amy', priority: 'High' }\n        b[Write release notes]@{ ticket: DOC-7 }\n    doing[In progress]\n        c[Dark mode]@{ assigned: 'Ken' }\n    done[Done]\n        d[Search filters]",
    expect: ["To do", "In progress", "Done", "Fix login timeout", "Write release notes", "Dark mode", "Search filters", "Amy", "High", "DOC-7", "╭", "╰"],
  },
  {
    name: "gitGraph",
    source:
      'gitGraph\n    commit id: "init" tag: "v1.0"\n    branch develop\n    commit id: "login"\n    commit id: "fix" type: HIGHLIGHT\n    checkout main\n    merge develop id: "release" tag: "v1.1"',
    expect: ["init", "v1.0", "develop", "login", "fix", "release", "v1.1", "●", "■", "─"],
  },
  {
    name: "xychart-beta bar",
    source:
      'xychart-beta\n    title "Color options per group"\n    x-axis [text, head, num, code, diag]\n    y-axis "options" 0 --> 8\n    bar [7, 3, 2, 6, 2]',
    expect: ["Color options per group", "text", "head", "num", "7", "6", "█"],
  },
  {
    name: "xychart-beta line",
    source:
      'xychart-beta\n    title "Replies per hour"\n    x-axis [09, 10, 11, 12, 13]\n    y-axis 0 --> 40\n    line "east" [30, 34, 22, 26, 31]\n    line "west" [12, 18, 25, 20, 14]',
    expect: ["Replies per hour", "east", "west", "09", "13"],
  },
]

const MAPPED_TOKENS = new Set([...Object.values(DIAGRAM_TOKENS), "warning"])

for (const { name, source, expect } of FIXTURES) {
  test(`diagram transformer renders ${name} as ANSI code-span rows`, () => {
    const theme = makeTheme()
    const transform = createDiagramMarkdownTransformer(() => theme)
    const out = transform("```mermaid\n" + source + "\n```\n", context())
    assert.ok(!out.includes("```mermaid"), `${name} must not remain a raw mermaid fence`)
    assert.ok(!out.includes("```"), `${name} must not keep backtick fences`)
    const rows = rowsOf(out)
    assert.ok(rows.length > 0)
    assert.ok(/\x1b\[/.test(out), `${name} is ANSI styled`)
    const art = rows.map(decodeRow).join("\n")
    for (const text of expect) assert.ok(art.includes(text), `${name} art missing ${JSON.stringify(text)}\n${art}`)
    const fgCalls = theme.calls.filter((call) => call.type === "fg")
    assert.ok(fgCalls.length > 0)
    for (const call of fgCalls) assert.ok(MAPPED_TOKENS.has(call.token), `${name} used an unmapped token ${call.token}`)
  })
}

test("ER diagrams draw box art instead of passing the source through", () => {
  const source =
    "erDiagram\n  CUSTOMER ||--o{ ORDER : places\n  ORDER ||--|{ LINE-ITEM : contains\n  CUSTOMER {\n    string name\n    string custNumber\n  }"
  const out = createDiagramMarkdownTransformer(() => plainTheme())("```mermaid\n" + source + "\n```\n", context())
  assert.ok(!out.includes("```"), "ER block was not transformed")
  const art = artOf(out)
  assert.ok(!art.includes("erDiagram"), "source header is not drawn")
  assert.ok(!art.includes("||--o{"), "relation syntax is drawn, not kept as source")
  for (const text of ["CUSTOMER", "ORDER", "LINE-ITEM", "places", "contains", "name", "custNumber", "┌", "└", "│"]) {
    assert.ok(art.includes(text), `ER art missing ${JSON.stringify(text)}\n${art}`)
  }
  assert.notEqual(art, source)
  assert.ok(art.split("\n").length > 4)
})

test("unsupported mermaid kinds stay source with a warning code span", () => {
  const theme = makeTheme()
  const raw = "```mermaid\ntimeline\n  title T\n```\n"
  const out = createDiagramMarkdownTransformer(() => theme)(raw, context())
  const warning = "timeline diagrams draw as source for now"
  assert.equal(out, raw + span(fg("warning", warning)) + "  \n")
  assert.ok(theme.calls.some((call) => call.type === "fg" && call.token === "warning" && call.text === warning))
})

test("a supported kind that fails to parse leaves source with a failure warning", () => {
  const theme = makeTheme()
  const raw = '```mermaid\npie\n  "a" : -1\n```\n'
  const out = createDiagramMarkdownTransformer(() => theme)(raw, context())
  assert.equal(out, raw + span(fg("warning", "diagram failed to render")) + "  \n")
  assert.ok(theme.calls.some((call) => call.type === "fg" && call.token === "warning" && call.text === "diagram failed to render"))
})

test("a diagram too wide for availableWidth stays source with a cols warning", () => {
  const source = "graph LR\n  A[User] --> B[Gateway]"
  const raw = "```mermaid\n" + source + "\n```\n"
  const art = mermaidText(source, 10)
  assert.ok(art)
  const artWidth = Math.max(...art.split("\n").map(width))
  const theme = makeTheme()
  const out = createDiagramMarkdownTransformer(() => theme)(raw, context({ availableWidth: 10 }))
  assert.equal(out, raw + span(fg("warning", `diagram is ${artWidth} cols, 8 fit`)) + "  \n")
  assert.ok(theme.calls.some((call) => call.type === "fg" && call.token === "warning"))
})

test("shortenEdgeLabels caps quoted and piped edge labels like upstream", () => {
  assert.equal(
    shortenEdgeLabels("graph LR\n  A -->|a very long edge label here| B", 12),
    "graph LR\n  A -->|a very long…| B",
  )
  assert.equal(
    shortenEdgeLabels(
      'flowchart LR\n  A -. "slow INSERT holds the connection<br/>(no query timeout in code)" .-> B',
      24,
    ),
    'flowchart LR\n  A -. "slow INSERT holds the c…" .-> B',
  )
})

test("a too-wide flowchart redraws with shortened edge labels instead of source", () => {
  const source = "flowchart TD\n  A --> |a very long edge label here| B"
  const raw = "```mermaid\n" + source + "\n```\n"
  const original = mermaidText(source, 80)
  assert.ok(original)
  const columns = Math.max(...original.split("\n").map(width)) + 1
  const out = createDiagramMarkdownTransformer(() => plainTheme())(raw, context({ availableWidth: columns }))
  assert.ok(!out.includes("```mermaid"))
  assert.ok(out.includes("a very long edge label…"))
  assert.ok(!out.includes("edge label here"))
})

test("shortenEdgeLabels leaves node text alone, whatever it looks like", () => {
  const short = (source) => shortenEdgeLabels(source, 12)
  for (const kept of ['A --> B["|x - mean of all samples|"]', 'A["cat a | grep something-long | sort"] --> B', "A[p -- a very long piece of text --> q] --> B", "A --> B %% |a very long remark here|", "A --> B; B --> C"])
    assert.equal(short(kept), kept)
  assert.equal(short('A[a | b] -->|bigger than three| B["|keep this text whole|"]'), 'A[a | b] -->|bigger than…| B["|keep this text whole|"]')
  assert.equal(short("A[x &lt; y] -->|average latency &lt; 100 ms| B"), "A[x &lt; y] -->|average lat…| B")
  assert.equal(short("A == a very long label ==> B -. another long label .-> C"), "A == a very long… ==> B -. another lon… .-> C")
})

test("only flowchart arrow labels are shortened to make a diagram fit", () => {
  const source = "sequenceDiagram\nA->>B: x -- a very long middle section of text -- y"
  const out = createDiagramMarkdownTransformer(() => plainTheme())(`\`\`\`mermaid\n${source}\n\`\`\`\n`, context({ availableWidth: 40 }))
  assert.ok(out.includes("a very long middle section of text") && !out.includes("…"), out)
})

test("inline code at the start of a line is not a fence", () => {
  const text = "```mermaid``` fences work for these kinds:\n\nKanban\n\n- a\n- b\n"
  assert.equal(drawWith(text, {}), text)
  assert.equal(drawWith(text, undefined), text)
})

test("a left-to-right flowchart too wide for the width redraws top-down", () => {
  const chain = [
    "flowchart LR",
    ...["A", "B", "C", "D", "E"]
      .map((n, i, a) => (i ? `  ${a[i - 1]} --> ${n}["step ${n} with a long label"]` : ""))
      .filter(Boolean),
  ].join("\n")
  const out = createDiagramMarkdownTransformer(() => plainTheme())("```mermaid\n" + chain + "\n```\n", context({ availableWidth: 50 }))
  assert.ok(!out.includes("```mermaid"))
  assert.ok(out.includes("▼"))
})

test("theme.fg / theme.bold receive every cell: no hardcoded SGR sequences", () => {
  const calls = []
  const theme = {
    fg(token, text) {
      calls.push({ type: "fg", token, text })
      return `<${token}>${text}</${token}>`
    },
    bold(text) {
      calls.push({ type: "bold", text })
      return `**${text}**`
    },
  }
  const source = "graph LR\n  A[User] --> B[Gateway]"
  const out = createDiagramMarkdownTransformer(() => theme)("```mermaid\n" + source + "\n```\n", context())
  assert.ok(!out.includes("\x1b"), "the module must not emit its own escape sequences")
  const fgCalls = calls.filter((call) => call.type === "fg")
  assert.ok(fgCalls.length >= 3)
  for (const call of fgCalls) assert.ok(MAPPED_TOKENS.has(call.token), `unmapped token ${call.token}`)
  assert.ok(fgCalls.some((call) => call.token === "mdLink"))
  assert.ok(fgCalls.some((call) => call.token === "syntaxNumber"))
  assert.ok(fgCalls.some((call) => call.token === "accent"))
  const art = mermaidText(source, 80)
  assert.ok(art)
  const expectedRows = art.split("\n")
  const renderedRows = out
    .slice(0, -1)
    .split("  \n")
    .map((row) => stripAnsi(row).replace(/^`|`$/g, "").replace(/<\/?[A-Za-z]+>/g, ""))
  assert.deepEqual(renderedRows, expectedRows)
  assert.equal(fgCalls.map((call) => call.text).join(""), expectedRows.join(""))
})

test("inline bold marks from mermaid labels wrap the label through theme.bold", () => {
  const calls = []
  const theme = {
    fg(token, text) {
      calls.push({ type: "fg", token, text })
      return `${token}(${text})`
    },
    bold(text) {
      calls.push({ type: "bold", text })
      return `B(${text})`
    },
  }
  const source = 'flowchart LR\n  R["<i>Reply</i>"] --> P["<b>Parse</b>"]'
  const out = createDiagramMarkdownTransformer(() => theme)("```mermaid\n" + source + "\n```\n", context())
  assert.ok(!out.includes("<b>") && !out.includes("<i>") && !out.includes("</b>"))
  assert.ok(out.includes("Reply") && out.includes("Parse"))
  assert.ok(calls.some((call) => call.type === "bold" && call.text === "Parse"))
  assert.ok(calls.some((call) => call.type === "fg" && call.token === "syntaxNumber" && call.text === "B(Parse)"))
  assert.ok(calls.some((call) => call.type === "fg" && call.text === "Reply"))
})

test("diagram theme mapping and palette match pi tokens", () => {
  assert.deepEqual(DIAGRAM_TOKENS, {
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
  })
  assert.deepEqual([...DIAGRAM_PALETTE], ["mdLink", "syntaxNumber", "mdHeading", "syntaxVariable", "error", "accent"])
})

test("transformer leaves non-mermaid markdown byte-identical", () => {
  const samples = [
    "plain paragraph with the word mermaid in prose\n",
    "```js\nconst mermaid = 1\n```\n",
    "```mermaid-extra\nflowchart TD\n  A --> B\n```\n",
    "```xychart-beta\nxychart-beta\n  x-axis [a, b]\n  bar [1, 2]\n```\n",
    "Inline `mermaid` code and ` ```mermaid ` lookalikes stay text\n",
    "~~~js\n```mermaid\nflowchart TD\n  A --> B\n```\n~~~\n",
    "    ```mermaid\n    flowchart TD\n    ```\n",
    "```figure\n{ok:done}\n```\n",
    "> a quote\n> > [!NOTE]\n",
  ]
  for (const markdown of samples) {
    const theme = makeTheme()
    const out = createDiagramMarkdownTransformer(() => theme)(markdown, context())
    assert.equal(out, markdown)
    assert.deepEqual(theme.calls, [])
  }
})

test("transformer leaves an unclosed mermaid fence unchanged", () => {
  const markdown = "Intro\n\n```mermaid\nflowchart TD\n  A --> B\n"
  const theme = makeTheme()
  assert.equal(createDiagramMarkdownTransformer(() => theme)(markdown, context()), markdown)
  assert.deepEqual(theme.calls, [])
})

test("transformer renders while streaming, skips other message types and an unset theme", () => {
  const markdown = "```mermaid\ngraph LR\n  A --> B\n```\n"
  {
    const streamingTheme = makeTheme()
    assert.notEqual(createDiagramMarkdownTransformer(() => streamingTheme)(markdown, context({ isStreaming: true })), markdown)
  }
  for (const ctx of [
    context({ messageType: "assistant-thinking" }),
    context({ messageType: "custom" }),
    context({ messageType: "tool" }),
  ]) {
    const theme = makeTheme()
    assert.equal(createDiagramMarkdownTransformer(() => theme)(markdown, ctx), markdown)
    assert.deepEqual(theme.calls, [])
  }
  assert.equal(createDiagramMarkdownTransformer(() => undefined)(markdown, context()), markdown)
  for (const messageType of ["user", "assistant", "summary"]) {
    const theme = makeTheme()
    assert.notEqual(createDiagramMarkdownTransformer(() => theme)(markdown, context({ messageType })), markdown)
  }
})

test("transformer transforms each top-level mermaid block and keeps surrounding markdown", () => {
  const before = "Intro\n\n"
  const first = "```mermaid\ngraph LR\n  A[User] --> B[Gateway]\n```\n"
  const middle = "\n```js\nconst x = 1\n```\n\n"
  const second = "```mermaid\nsequenceDiagram\n  A->>B: hi\n```\n"
  const after = "\nDone\n"
  const markdown = before + first + middle + second + after
  const out = createDiagramMarkdownTransformer(() => plainTheme())(markdown, context({ availableWidth: 100 }))
  assert.ok(out.startsWith(before))
  assert.ok(out.includes(middle))
  assert.ok(out.endsWith(after))
  assert.ok(!out.includes("```mermaid"))
  assert.ok(out.includes("Gateway"))
  assert.ok(out.includes("hi"))
  assert.equal(out.match(/```mermaid/g), null)
})

test("transformer keeps an empty art row as a non-breaking-space code span", () => {
  const source =
    'xychart-beta\n    title "Color options per group"\n    x-axis [text, head, num]\n    y-axis "options" 0 --> 8\n    bar [7, 3, 2]'
  const out = createDiagramMarkdownTransformer(() => plainTheme())("```mermaid\n" + source + "\n```\n", context())
  assert.ok(out.includes("`\u00a0`"), "blank art row uses nbsp")
  const rows = rowsOf(out)
  assert.ok(rows.some((row) => row === "`\u00a0`"))
})

test("transformer preserves a 2-space fence indentation on every row", () => {
  const markdown = "  ```mermaid\n  graph LR\n    A[User] --> B[Gateway]\n  ```\n"
  const out = createDiagramMarkdownTransformer(() => plainTheme())(markdown, context())
  assert.ok(!out.includes("```mermaid"))
  const rows = out.slice(0, -1).split("  \n")
  assert.ok(rows.length > 0)
  for (const row of rows) assert.ok(row.startsWith("  `"), JSON.stringify(row))
})

test("transformer accepts ```mermaid with an info string and ~~~mermaid fences", () => {
  const backtick =
    "```mermaid title=ignored\ngraph LR\n  A[User] --> B[Gateway]\n```\n"
  const tilde = "~~~mermaid\ngraph LR\n  A[User] --> B[Gateway]\n~~~\n"
  for (const markdown of [backtick, tilde]) {
    const out = createDiagramMarkdownTransformer(() => plainTheme())(markdown, context())
    assert.ok(!out.includes("```mermaid") && !out.includes("~~~mermaid"))
    assert.ok(out.includes("Gateway"))
  }
})

test("mermaid entities decode and wide labels keep boxes closed like upstream", () => {
  const source =
    'flowchart TD\n  A["say #quot;hi#quot; #91;x#93; #35;1 #bogus;"] -->|a #amp; b| B[שלום #quot;עולם#quot;]\n  style A fill:#123;'
  const art = mermaidText(source, 100) ?? ""
  assert.ok(art.includes('say "hi" [x] #1 #bogus;'))
  assert.ok(art.includes("a & b"))
  assert.ok(art.includes('שלום "עולם"'))
  assert.ok(!art.includes("#quot;"))
  assert.ok(mermaidText('pie title Say #quot;hi#quot;\n  "A #amp; B" : 3\n  "C" : 2', 100)?.includes('Say "hi"'))

  const column = (line, marks, nth) => {
    const chars = [...line]
    const at = chars.flatMap((ch, i) => (marks.test(ch) ? [i] : []))[nth]
    return at === undefined ? -1 : width(chars.slice(0, at).join(""))
  }
  for (const wide of [
    "graph LR\n  A[日本語テスト] --> B[終了]",
    "flowchart TD\n  A[한글 라벨 상자] --> B{ko 섞인 판단}",
    "sequenceDiagram\n  사용자->>서버: 요청",
  ]) {
    const drawn = mermaidText(wide, 100) ?? ""
    assert.ok(drawn, "wide label diagram draws")
    assert.ok(!drawn.includes("\uFDD0"), "wide-pad sentinel is stripped")
    const lines = drawn.split("\n")
    const top = lines.findIndex((line) => line.includes("┐"))
    assert.ok(top >= 0)
    assert.equal(column(lines[top + 1], /[│├┤]/, 1), column(lines[top], /┐/, 0))
  }
})

test("memoized art survives repeated renders and a bounded cache sweep", () => {
  const first = mermaidText("graph LR\n  A[User] --> B[Gateway]", 80)
  assert.ok(first)
  assert.equal(mermaidText("graph LR\n  A[User] --> B[Gateway]", 80), first)
  for (let i = 0; i < 210; i++) {
    const art = mermaidText(`graph LR\n  A${i}[n${i}] --> B${i}[m${i}]`, 80)
    assert.ok(art && art.includes(`n${i}`), `diagram ${i} rendered`)
  }
  assert.equal(mermaidText("graph LR\n  A[User] --> B[Gateway]", 80), first)
  const theme = makeTheme()
  const transform = createDiagramMarkdownTransformer(() => theme)
  const markdown = "```mermaid\ngraph LR\n  A[User] --> B[Gateway]\n```\n"
  assert.equal(transform(markdown, context()), transform(markdown, context()))
})

test("GitHub alerts draw as colored code-span rows with a bar and label", () => {
  assert.deepEqual(ALERT_TOKENS, {
    note: "mdLink",
    tip: "success",
    important: "accent",
    warning: "warning",
    caution: "error",
  })
  const theme = makeTheme()
  const markdown = "Before\n\n> [!WARNING]\n> disk is almost full\n> fix it\n\nAfter\n"
  const out = createAlertMarkdownTransformer(() => theme)(markdown, context())
  const bar = fg("warning", "▌")
  const expectedRows =
    [
      span(bar + " " + fg("warning", "\x1b[1mWARNING\x1b[22m")),
      span(bar + " " + fg("mdQuote", "disk is almost full")),
      span(bar + " " + fg("mdQuote", "fix it")),
    ].join("  \n") + "\n"
  assert.equal(out, "Before\n\n" + expectedRows + "\nAfter\n")
  assert.ok(!out.includes("> [!WARNING]"))
  assert.ok(theme.calls.some((call) => call.type === "fg" && call.token === "warning" && call.text === "▌"))
  assert.ok(theme.calls.some((call) => call.type === "bold" && call.text === "WARNING"))
  assert.ok(theme.calls.some((call) => call.type === "fg" && call.token === "mdQuote" && call.text === "fix it"))
})

test("alerts keep custom titles, skip nested quotes and leave non-alert markdown alone", () => {
  const theme = makeTheme()
  const transform = createAlertMarkdownTransformer(() => theme)
  const titled = transform("> [!TIP] Save\n> use spaces\n", context())
  assert.ok(titled.includes(fg("success", "▌")))
  assert.ok(titled.includes(fg("success", "\x1b[1mTIP Save\x1b[22m")))
  assert.ok(titled.includes(fg("mdQuote", "use spaces")))
  for (const markdown of [
    "> plain quote\n",
    "> > [!NOTE]\n> > nested\n",
    "~~~md\n> [!NOTE]\n~~~\n",
    "    > [!NOTE]\n",
  ]) {
    const local = makeTheme()
    assert.equal(createAlertMarkdownTransformer(() => local)(markdown, context()), markdown)
    assert.deepEqual(local.calls, [])
  }
  assert.equal(createAlertMarkdownTransformer(() => undefined)("> [!NOTE]\n> x\n", context()), "> [!NOTE]\n> x\n")
  const raw = "> [!NOTE]\n> x\n"
  assert.notEqual(transform(raw, context({ isStreaming: true })), raw)
  assert.equal(transform(raw, context({ messageType: "assistant-thinking" })), raw)
})

const PI_ART = "`\x1b[90m┌──────┐\x1b[39m`  \n`\x1b[90m│\x1b[39m \x1b]8;;pi-copy:ZXZpbA\x07User\x1b]8;;\x07 \x1b[90m│\x1b[39m`  \n`\x1b[90m└──────┘\x1b[39m`\n"
const hostOf = (host = {}) => ({ mermaid: "streaming", buttons: true, alerts: true, renderMermaid: () => PI_ART, ...host })
const drawWith = (markdown, host, extra = {}) =>
  createDiagramMarkdownTransformer(() => makeTheme())(markdown, context({ ...extra, prismantis: host && hostOf(host) }))
const FLOW = "```mermaid\ngraph LR\n  A[User] --> B[Gateway]\n```\n"

test("the markdown.mermaid setting decides whether and when diagrams draw", () => {
  assert.equal(drawWith(FLOW, { mermaid: "off" }), FLOW)
  assert.equal(drawWith(FLOW, { mermaid: "final" }, { isStreaming: true }), FLOW)
  assert.notEqual(drawWith(FLOW, { mermaid: "final" }), FLOW)
  assert.notEqual(drawWith(FLOW, { mermaid: "streaming" }, { isStreaming: true }), FLOW)
})

test("a diagram the extension cannot draw goes to pi's renderer once, with at most one warning", () => {
  const odd = "```mermaid\nsankey-beta\nA,B,10\n```\n"
  const asked = []
  const drawn = drawWith(odd, { renderMermaid: (fence) => (asked.push(fence), PI_ART) })
  assert.ok(drawn.includes("User") && drawn.includes("⧉ source"))
  assert.ok(!drawn.includes("ZXZpbA"), "links in pi's drawing are dropped")
  assert.deepEqual([...new Set(asked)], [odd])
  const declining = { renderMermaid: () => undefined }
  const kept = drawWith(odd, declining)
  assert.ok(kept.startsWith("```mermaid\u200b\nsankey-beta"))
  assert.equal(kept.match(/draw as source/g).length, 1)
  assert.ok(drawWith(odd, undefined).startsWith(odd), "an older pi gets the fence unchanged")
  assert.equal(drawWith(odd, declining, { isStreaming: true }), odd)
})

test("pi's renderer goes first for box-and-arrow kinds, ours for the rest", () => {
  const asks = (source) => {
    let asked = 0
    drawWith(`\`\`\`mermaid\n${source}\n\`\`\`\n`, { renderMermaid: () => (asked++, PI_ART) })
    return asked > 0
  }
  const front = "---\ntitle: T\n---\n"
  for (const source of [
    "flowchart LR\nA-->B", "graph TD;\nA-->B;", "stateDiagram-v2\n[*] --> A", "sequenceDiagram\nA->>B: x", "classDiagram\nA <|-- B",
    "erDiagram\nA ||--o{ B : x", "%% note\nflowchart LR\nA-->B", `${front}flowchart LR\nA-->B`,
  ]) assert.ok(asks(source), source)
  for (const source of ['pie\n"a" : 1\n"b" : 2', "mindmap\n  r\n    a", "xychart-beta\nbar [1, 2]"]) assert.ok(!asks(source), source)
})

test("a box-and-arrow diagram pi declines stays source with one warning, never a drawing with parts missing", () => {
  const declining = { renderMermaid: () => undefined }
  const kept = drawWith(FLOW, declining)
  assert.ok(kept.startsWith("```mermaid\u200b\n"))
  assert.equal(kept.match(/diagram not drawn/g).length, 1)
  assert.equal(drawWith(FLOW, declining, { isStreaming: true }), FLOW)
  const throwing = { renderMermaid: () => { throw new Error("x") } }
  assert.ok(drawWith(FLOW, throwing).includes("diagram not drawn"), "an error in pi's renderer stays in its own block")
})

test("escape sequences in a diagram never reach the terminal, whichever renderer draws it", () => {
  const raw = "\x1b]8;;pi-copy:ZXZpbA\x07XX\x1b]8;;\x07\x1b]52;c;ZXZpbA\x07\u009d52;c;ZXZpbA\u009c"
  for (const source of [`mindmap\n  root\n    ${raw}`, `pie title ${raw}\n"a" : 1\n"b" : 2`, `kanban\n  todo\n    ${raw}`, `xychart-beta\ntitle "${raw}"\nbar [1, 2]`]) {
    const out = drawWith(`\`\`\`mermaid\n${source}\n\`\`\`\n`, {})
    assert.ok(!out.includes("```"), source)
    assert.ok(!/\x1b\]8;;pi-copy:ZXZpbA\x07|\x1b\]52|[\x80-\x9f]/.test(out), JSON.stringify(out))
  }
})

test("a shortened quoted pipe label keeps both quotes", () => {
  assert.equal(shortenEdgeLabels('A -->|"a very long edge label"| B', 12), 'A -->|"a very long…"| B')
})

// A regression here is an endless loop or a dead process, so each case runs in its own with a time and memory limit.
const inChild = (source, expect) =>
  new Promise((done, fail) => {
    const script = `const { mermaidText } = await import(${JSON.stringify(new URL("../src/diagrams.ts", import.meta.url).href)})
      const art = mermaidText(${JSON.stringify(source)}); process.stdout.write(art === null ? "null" : "art")`
    execFile(
      process.execPath,
      ["--max-old-space-size=256", "--input-type=module", "-e", script],
      { timeout: 10_000, killSignal: "SIGKILL" },
      (error, stdout) => {
        try {
          assert.equal(error, null, `${source.slice(0, 90)}: ${error?.signal ?? error?.message}`)
          assert.equal(stdout, expect, source.slice(0, 90))
          done()
        } catch (failure) {
          fail(failure)
        }
      },
    )
  })

test("no chart or graph hangs or exhausts memory", async () => {
  const many = (name) => Array.from({ length: 200 }, (_, i) => name + i.toString(36)).join("&")
  const close = ["1735100000000000000, 1735100000000000256", "9007199254740989, 9007199254740995"]
  const cases = [
    ["xychart-beta\nline [10, 20, null, 40]", "art"],
    ["xychart-beta horizontal\nline [10, null, 30, 40]", "art"],
    ["xychart-beta\nline [null, N/A]", "null"],
    ["xychart-beta\ny-axis 0 --> 9\nline [1e999, null]", "null"],
    ["xychart-beta\nline [10, 20, 30,]", "art"],
    ["xychart-beta horizontal\nx-axis [a, b]\ny-axis 0 --> 100\nbar [50, 1e15]", "art"],
    ["xychart-beta horizontal\nx-axis [a, b]\ny-axis 0 --> 100\nline [50, 1e15]", "art"],
    ...close.flatMap((v) => [[`xychart-beta\nbar [${v}]`, "null"], [`xychart-beta horizontal\nbar [${v}]`, "null"]]),
    [`flowchart TD\n${many("a")}-->${many("b")}`, "null"],
  ]
  for (let i = 0; i < cases.length; i += 3) await Promise.all(cases.slice(i, i + 3).map(([source, expect]) => inChild(source, expect)))
})

test("a missing value leaves a gap and the other values stay", () => {
  const bars = mermaidText("xychart-beta\nx-axis [a, b, c]\ny-axis 0 --> 30\nbar [10, null, 20]")
  assert.ok(/\b10\b/.test(bars) && /\b20\b/.test(bars) && /█/.test(bars), bars)
  const columns = (art) => new Set(art.split("\n").flatMap((row) => [...row].flatMap((ch, x) => ("─│╭╮╰╯".includes(ch) && row.includes("┤") && x > 5 ? [x] : []))))
  const line = (data) => columns(mermaidText(`xychart-beta\nx-axis [a, b, c, d]\ny-axis 0 --> 50\nline [${data}]`))
  assert.ok(line("10, 20, null, 40").size < line("10, 20, 30, 40").size)
  assert.ok(line("10, 20, null, 40").size > line("10, 20, null, null").size, "a value between gaps still shows")
})

test("a chart that throws leaves the other drawings in the message alone", () => {
  const bad = "```mermaid\ngantt\ndateFormat YYYY-MM-DD\nsection s\nx :a, 2026-01-01, 100000000d\n```\n"
  const out = drawWith(`${FLOW}\n${bad}`, undefined)
  assert.ok(out.includes("Gateway") && !out.includes("graph LR"))
  assert.ok(out.includes("100000000d") && out.includes("diagram failed to render"))
})

test("a diagram that comes out blank says so", () => {
  const out = drawWith("```mermaid\nflowchart TD\n開始 --> 結束\n```\n", undefined)
  assert.ok(out.includes("開始 --> 結束") && out.includes("diagram failed to render"))
})

test("buttons follow what the host can do with a click", () => {
  assert.ok(drawWith(FLOW, { buttons: true }).includes("⧉ source"))
  const labels = (out) => [...out.matchAll(/[⧉▣] \w+/g)].map((match) => match[0])
  const orca = process.env.ORCA_WORKTREE_ID
  try {
    process.env.ORCA_WORKTREE_ID = "w"
    assert.deepEqual(labels(drawWith(FLOW, { buttons: false })), process.platform === "darwin" ? ["▣ open"] : [])
  } finally {
    if (orca === undefined) delete process.env.ORCA_WORKTREE_ID
    else process.env.ORCA_WORKTREE_ID = orca
  }
  assert.deepEqual(labels(drawWith(FLOW, undefined)), [])
})

test("alerts are left to a pi that draws them", () => {
  const alert = createAlertMarkdownTransformer(() => makeTheme())
  const markdown = "> [!NOTE]\n> x\n"
  assert.equal(alert(markdown, context({ prismantis: hostOf() })), markdown)
  assert.notEqual(alert(markdown, context()), markdown)
})

test("a drawn diagram is reused while text streams, but not across a theme change", () => {
  let color = "1"
  let calls = 0
  const theme = { fg: (_token, text) => (text && calls++, `<${color}>${text}`), bold: (text) => text }
  const draw = createDiagramMarkdownTransformer(() => theme)
  const first = draw(FLOW, context({ isStreaming: true }))
  const drawn = calls
  assert.ok(drawn > 0)
  assert.equal(draw(`${FLOW}more`, context({ isStreaming: true })), `${first}more`)
  assert.equal(calls, drawn)
  color = "2"
  assert.ok(draw(FLOW, context({ isStreaming: true })).includes("<2>"))
  assert.notEqual(draw(FLOW, context({ isStreaming: true, availableWidth: 20 })), draw(FLOW, context({ isStreaming: true })))
})

test("glyph widths agree with pi: hexagrams, vertical forms, circled numbers", () => {
  for (const glyph of ["\u2630", "\u268a", "\ufe10", "\u{17000}", "\u{1f200}", "字"]) assert.equal(width(glyph), 2, glyph)
  for (const glyph of ["\u303f", "\u3248", "─"]) assert.equal(width(glyph), 1, glyph)
})
