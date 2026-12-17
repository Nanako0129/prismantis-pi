import test from "node:test"
import assert from "node:assert/strict"
import prismantis from "../extensions/prismantis.ts"
import { FIGURE_HINT } from "../src/figure.ts"

// Running tests inside a patched pi process inherits PRISMANTIS_PI_PATCHED=1;
// keep default expectations free of the patched-pi copy button row.
delete process.env.PRISMANTIS_PI_PATCHED

const makeTheme = (red) => {
  const calls = []
  return {
    calls,
    fg(token, text) {
      calls.push({ type: "fg", token, text })
      return `\x1b[38;2;${red};0;0m${text}\x1b[39m`
    },
    bold(text) {
      calls.push({ type: "bold", text })
      return `\x1b[1m${text}\x1b[22m`
    },
  }
}

const createPi = () => {
  const state = {
    transformer: undefined,
    transformerOptions: undefined,
    handlers: new Map(),
    commands: new Map(),
  }
  const pi = {
    registerMarkdownTransformer(transformer, options) {
      state.transformers ??= []
      state.transformers.push(transformer)
      state.transformerOptions = options
      state.transformer = (markdown, context) => state.transformers.reduce((md, run) => run(md, context), markdown)
    },
    on(event, handler) {
      state.handlers.set(event, handler)
    },
    registerCommand(name, options) {
      state.commands.set(name, options)
    },
  }
  return { pi, state }
}

const FIGURE_MARKDOWN = "```figure\n{ok:done}\n```\n"

const CONTEXT = { messageType: "assistant", isStreaming: false, availableWidth: 80 }

test("extension registers the figure transformer, hook handlers and /prismantis command", () => {
  const { pi, state } = createPi()
  prismantis(pi)
  assert.equal(typeof state.transformer, "function")
  assert.deepEqual(state.transformerOptions.messageTypes, ["user", "assistant", "summary"])
  assert.equal(typeof state.handlers.get("session_start"), "function")
  assert.equal(typeof state.handlers.get("before_agent_start"), "function")
  const command = state.commands.get("prismantis")
  assert.ok(command)
  assert.equal(typeof command.description, "string")
  assert.match(command.description, /prismantis/i)
  assert.equal(typeof command.handler, "function")
})

test("session_start captures ctx.ui.theme for the transformer", () => {
  const { pi, state } = createPi()
  prismantis(pi)
  assert.equal(state.transformer(FIGURE_MARKDOWN, CONTEXT), FIGURE_MARKDOWN)
  const firstTheme = makeTheme(1)
  state.handlers.get("session_start")({ type: "session_start" }, { ui: { theme: firstTheme } })
  const out = state.transformer(FIGURE_MARKDOWN, CONTEXT)
  assert.notEqual(out, FIGURE_MARKDOWN)
  assert.ok(out.includes("\x1b[38;2;1;0;0m"))
  assert.ok(out.includes("done"))
  assert.ok(firstTheme.calls.some((call) => call.type === "fg" && call.token === "success"))
  const secondTheme = makeTheme(2)
  state.handlers.get("session_start")({ type: "session_start" }, { ui: { theme: secondTheme } })
  assert.ok(state.transformer(FIGURE_MARKDOWN, CONTEXT).includes("\x1b[38;2;2;0;0m"))
})

test("theme stays live after a /settings theme switch (ui.theme is a getter)", () => {
  const { pi, state } = createPi()
  prismantis(pi)
  let active = makeTheme(1)
  const ui = {
    get theme() {
      return active
    },
  }
  state.handlers.get("session_start")({ type: "session_start" }, { ui })
  assert.ok(state.transformer(FIGURE_MARKDOWN, CONTEXT).includes("\x1b[38;2;1;0;0m"))
  // Switch theme without another session_start: same ui object, new theme from the getter.
  active = makeTheme(2)
  assert.ok(state.transformer(FIGURE_MARKDOWN, CONTEXT).includes("\x1b[38;2;2;0;0m"))
})

test("before_agent_start adds FIGURE_HINT as the prismantis_figure_hint section", () => {
  const { pi, state } = createPi()
  prismantis(pi)
  const event = {
    type: "before_agent_start",
    messageType: "user",
    prompt: "hi",
    systemPrompt: "",
    systemPromptOptions: { sections: { keep: "kept" } },
  }
  state.handlers.get("before_agent_start")(event, {})
  assert.equal(event.systemPromptOptions.sections.prismantis_figure_hint, FIGURE_HINT)
  assert.equal(event.systemPromptOptions.sections.keep, "kept")
})

test("/prismantis notifies with help text", async () => {
  const { pi, state } = createPi()
  prismantis(pi)
  const notifications = []
  const command = state.commands.get("prismantis")
  await command.handler("", {
    ui: {
      getAllThemes: () => [
        { name: "dark", path: undefined },
        { name: "prismantis-nord", path: undefined },
        { name: "prismantis-mono", path: undefined },
      ],
      notify(message, type) {
        notifications.push({ message, type })
      },
    },
  })
  assert.equal(notifications.length, 1)
  const { message, type } = notifications[0]
  assert.equal(type, "info")
  assert.match(message, /^prismantis for pi/)
  assert.match(message, /\/prismantis/)
  assert.match(message, /prismantis-<preset>/)
  assert.match(message, /\/settings Theme/)
  assert.match(message, /Installed: prismantis-mono, prismantis-nord/)
  assert.match(message, /```figure/)
  assert.match(message, /\{accent:/)
  assert.match(message, /\/prismantis copy/)
})

test("/prismantis copy handles empty branch cleanly", async () => {
  const { pi, state } = createPi()
  prismantis(pi)
  const notifications = []
  const command = state.commands.get("prismantis")
  await command.handler("copy", {
    sessionManager: { getBranch: () => [] },
    ui: { notify: (message, type) => notifications.push({ message, type }) },
  })
  assert.deepEqual(notifications, [{ message: "No assistant reply found to copy.", type: "warning" }])

  notifications.length = 0
  await command.handler("copy  code", {
    sessionManager: {
      getBranch: () => [{ type: "message", message: { role: "assistant", content: "plain reply without code" } }],
    },
    ui: { notify: (message, type) => notifications.push({ message, type }) },
  })
  assert.deepEqual(notifications, [{ message: "No fenced code block found in the last reply.", type: "warning" }])
})
