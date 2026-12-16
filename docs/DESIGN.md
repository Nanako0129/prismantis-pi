/**
 * prismantis-pi — design contract (single source of truth for both implementation lanes).
 *
 * Upstream source: /Users/nanako/side-project/prismantis (fork of NahumLitvin/prismantis, MIT).
 * Target: pi coding agent 1.10.0 (@earendil-works/pi-coding-agent).
 *
 * 1. THEMES (scripts/build-themes.mjs + src/themes.ts)
 *    Reads PRESETS / PRESET_BACKGROUNDS from prismantis/plugin/hooks/presets.ts (dynamic import via node's
 *    native TS support) and emits one pi theme JSON per preset:
 *        themes/prismantis-<preset>.json   with  name: "prismantis-<preset>"
 *    `mono` has an empty preset object: emit it too, using fg='' / bold-only pi tokens (text/accent/muted/dim
 *    map to "" = terminal default; borders/muted stay ""; backgrounds "").
 *    Required pi color tokens (55 required + 6 optional, see pi dist/modes/interactive/theme/theme-tokens.js)
 *    must ALL be present. Final mapping (preset token -> pi token):
 *      accent        -> accent, borderAccent, customMessageLabel
 *      heading       -> mdHeading
 *      tableHeader   -> warning
 *      strong        -> text, userMessageText, toolTitle, searchMatchText, customMessageText
 *      emphasis      -> syntaxVariable, syntaxType
 *      inlineCode    -> mdCode
 *      codeText      -> mdCodeBlock, toolOutput, toolDiffContext, syntaxPunctuation
 *      codeCommand   -> syntaxFunction
 *      codeFlag      -> syntaxKeyword, syntaxOperator, error
 *      codeString    -> success, syntaxString, bashMode
 *      codeComment   -> muted, dim, mdQuoteBorder, mdCodeBlockBorder, mdLinkUrl, syntaxComment, thinkingText
 *      link          -> mdLink
 *      quote         -> mdQuote
 *      rule          -> mdHr, borderMuted
 *      tableRule     -> border
 *      bullet        -> mdListBullet
 *      diffAdded     -> toolDiffAdded
 *      diffRemoved   -> toolDiffRemoved
 *      number        -> syntaxNumber
 *    Derived from PRESET_BACKGROUNDS bg and the preset's codeText fg with mix(a,b,share):
 *      panel   = mix(bg, fg, 0.06)  -> customMessageBg, toolPendingBg, toolSuccessBg
 *      element = mix(bg, fg, 0.12)  -> selectedBg, userMessageBg, toolErrorBg, searchMatchBg, scrollbarTrack
 *      lighter = mix(bg, fg, 0.22)  -> scrollbarThumb
 *      export.pageBg = bg, export.cardBg = panel, export.infoBg = element
 *    Remaining tokens with no prismantis equivalent — use these exact values so tests and both lanes agree:
 *      thinkingOff   = muted         (codeComment)
 *      thinkingMinimal = mix(bg, accent, 0.30)
 *      thinkingLow   = mix(bg, accent, 0.50)
 *      thinkingMedium= mix(bg, accent, 0.65)
 *      thinkingHigh  = accent
 *      thinkingXhigh = emphasis
 *      thinkingMax   = heading
 *      bashMode      = codeString
 *      searchMatchText = strong
 *      scrollbarTrack -> element above
 *      scrollbarThumb -> lighter above
 *      appearance = 'light' when preset name matches /latte|light|dawn/, else 'dark'
 *    For `mono` (no palette): every color token "" (terminal default), bg tokens "", appearance 'dark',
 *    export omitted.
 *    tests/themes.test.mjs validates every generated JSON against pi's schema
 *    (/Users/nanako/.nvm/versions/node/v24.21.0/lib/node_modules/@earendil-works/pi-coding-agent/schemas/theme.schema.json)
 *    and asserts all 55 required tokens exist.
 *
 * 2. FIGURE TRANSFORMER (src/figure.ts + extensions/prismantis.ts)
 *    Port the pure logic from prismantis plugin/hooks/figure.tsx + plugin/hooks/markdown.ts + layout.ts:
 *      - FIGURE_ROLES = accent|warn|ok|note|dim|strong
 *      - figureRuns(line) -> {text, role?}[]  (markup: {role:text} and {role}text{/role})
 *      - reframe(rows) — box-frame realignment algorithm (exact port)
 *      - checkFigure(lines) — validate glyphs/tabs/emoji/columns/markup
 *      - drawable decision: at most FIGURE_MAX_LINES=80 lines, FIGURE_MAX_COLUMNS=100 columns,
 *        FIGURE_SAFE_COLUMNS=74, RAW_MAX_LINE=400
 *    pi integration: registerMarkdownTransformer (messageTypes assistant, user, summary; skip when isStreaming).
 *    A ```figure fenced block is replaced by ANSI-styled inline code spans, ONE PER ROW, joined with "  \n"
 *    (two spaces + newline = markdown hard break) — exactly the technique pi's own mermaid transformer uses
 *    (see pi dist/modes/interactive/components/mermaid.js codeSpan()). Empty rows become a non-breaking space
 *    inside the code span.
 *    Colors: map figure roles to pi theme tokens:
 *      accent -> mdLink (per OpenCode port; pi has no diagram token), warn -> error, ok -> success,
 *      note -> warning, dim -> muted, strong -> text (bold)
 *      default run (no role) -> mdCodeBlock
 *    Coloring is applied ONLY through the theme object: use theme.fg(token, text) and theme.bold(text) — NOT
 *    hardcoded escapes.
 *    Failure modes: an over-wide figure (> context.availableWidth) or an invalid figure leaves the raw fenced
 *    block untouched (match prismantis: invalid says so in a dim warning code span appended after the block).
 *
 * 3. EXTENSION ENTRY (extensions/prismantis.ts)
 *    - default export (pi: ExtensionAPI)
 *    - registerMarkdownTransformer for figures (messageTypes: ["user","assistant","summary"])
 *    - pi.on("before_agent_start") adds FIGURE_HINT text into event.systemPromptOptions.sections.prismantis_figure_hint
 *    - pi.registerCommand("prismantis") -> notifies with help text (title, themes list, command usage)
 *
 * 4. TESTS (tests/*.test.mjs) run with `node --test tests/`
 *    - tests/themes.test.mjs: 17 themes exist, valid JSON, name matches, required 55 tokens, light/dark appearance
 *      right, and catppuccin-mocha's accent=#cba6f7, mdHeading=#f9e2af, mdCodeBlock=#cdd6f4.
 *    - tests/figure.test.mjs: markup parsing, reframe alignment (regression on a box whose rows slip), checkFigure
 *      rejects emoji/tabs/too-wide, transformer leaves non-figure markdown untouched, transformer colors a figure
 *      block with ANSI from a stub theme, streaming returns markdown unchanged, raw fallback for wide figures.
 *
 * 5. E2E (tmux, real `pi` binary 1.10.0, isolated --agent-dir)
 *    - `pi --agent-dir <tmp> --use-theme prismantis-nord` boots without theme error
 *    - `/prismantis` command shows help
 *    - a print-mode prompt that outputs ```figure renders colored ANSI (capture with script/tmux, assert SGR present)
 *
 * Node: v24.21.0 (native TS type stripping works for .ts imports that use only erasable syntax).
 * Do NOT add runtime npm dependencies. No network calls.
 */
export {};
