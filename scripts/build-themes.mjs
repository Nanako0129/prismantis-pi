/**
 * Build pi theme JSON files from prismantis presets.
 *
 * Usage: node scripts/build-themes.mjs
 * Reads PRESETS / PRESET_BACKGROUNDS / PRESET_NAMES from the read-only upstream
 * checkout at ../../prismantis/plugin/hooks/presets.ts (Node 24 native TS import)
 * and writes themes/prismantis-<preset>.json for all 17 presets.
 *
 * Token mapping (preset token -> pi token), per docs/DESIGN.md §1:
 *   accent        -> accent, borderAccent, customMessageLabel
 *   heading       -> mdHeading
 *   tableHeader   -> warning
 *   strong        -> text, userMessageText, customMessageText, toolTitle, searchMatchText
 *   emphasis      -> syntaxVariable, syntaxType
 *   inlineCode    -> mdCode
 *   codeText      -> mdCodeBlock, toolOutput, toolDiffContext, syntaxPunctuation
 *   codeCommand   -> syntaxFunction
 *   codeFlag      -> syntaxKeyword, syntaxOperator, error, toolDiffRemoved
 *   codeString    -> success, syntaxString, bashMode
 *   codeComment   -> muted, dim, mdQuoteBorder, mdCodeBlockBorder, mdLinkUrl,
 *                    syntaxComment, thinkingText, thinkingOff
 *   link          -> mdLink
 *   quote         -> mdQuote
 *   rule          -> mdHr, borderMuted
 *   tableRule     -> border
 *   bullet        -> mdListBullet
 *   diffAdded     -> toolDiffAdded
 *   diffRemoved   -> toolDiffRemoved
 *   number        -> syntaxNumber
 *
 * Derived from PRESET_BACKGROUNDS bg and preset codeText fg via mix(a, b, share)
 * (linear RGB interpolation, share = weight of b):
 *   panel   = mix(bg, fg, 0.06) -> customMessageBg, toolPendingBg, toolSuccessBg
 *   element = mix(bg, fg, 0.12) -> selectedBg, userMessageBg, toolErrorBg,
 *                                  searchMatchBg, scrollbarTrack
 *   lighter = mix(bg, fg, 0.22) -> scrollbarThumb
 *   export.pageBg = bg, export.cardBg = panel, export.infoBg = element
 *
 * Remaining pi tokens:
 *   thinkingMinimal = mix(bg, accent, 0.30)
 *   thinkingLow     = mix(bg, accent, 0.50)
 *   thinkingMedium  = mix(bg, accent, 0.65)
 *   thinkingHigh    = accent
 *   thinkingXhigh   = emphasis
 *   thinkingMax     = heading
 *   appearance      = "light" when preset name matches /latte|light|dawn/, else "dark"
 *
 * mono has no palette: every color token is "" (terminal default), appearance is
 * "dark", and export is omitted.
 */
import { mkdir, writeFile } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const SCRIPT_DIR = dirname(fileURLToPath(import.meta.url))
const REPO_ROOT = resolve(SCRIPT_DIR, '..')
const PRESETS_PATH = resolve(SCRIPT_DIR, '../../prismantis/plugin/hooks/presets.ts')
const THEMES_DIR = join(REPO_ROOT, 'themes')
const SCHEMA_URL = 'https://pi.dev/schemas/theme.schema.json'

// pi 1.10.0 THEME_TOKENS order (dist/modes/interactive/theme/theme-tokens.js).
const TOKEN_ORDER = [
  'accent', 'border', 'borderAccent', 'borderMuted', 'success', 'error', 'warning',
  'muted', 'dim', 'text', 'thinkingText', 'scrollbarTrack', 'scrollbarThumb',
  'selectedBg', 'searchMatchBg', 'searchMatchText', 'userMessageBg', 'userMessageText',
  'customMessageBg', 'customMessageText', 'customMessageLabel', 'toolPendingBg',
  'toolSuccessBg', 'toolErrorBg', 'toolTitle', 'toolOutput', 'mdHeading', 'mdLink',
  'mdLinkUrl', 'mdCode', 'mdCodeBlock', 'mdCodeBlockBorder', 'mdQuote', 'mdQuoteBorder',
  'mdHr', 'mdListBullet', 'toolDiffAdded', 'toolDiffRemoved', 'toolDiffContext',
  'syntaxComment', 'syntaxKeyword', 'syntaxFunction', 'syntaxVariable', 'syntaxString',
  'syntaxNumber', 'syntaxType', 'syntaxOperator', 'syntaxPunctuation', 'thinkingOff',
  'thinkingMinimal', 'thinkingLow', 'thinkingMedium', 'thinkingHigh', 'thinkingXhigh',
  'thinkingMax', 'bashMode',
]

const { PRESETS, PRESET_BACKGROUNDS, PRESET_NAMES } = await import(pathToFileURL(PRESETS_PATH).href)

function parseHex(hex) {
  const match = /^#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(hex)
  if (!match) throw new Error(`Expected #rrggbb color, got ${JSON.stringify(hex)}`)
  return [parseInt(match[1], 16), parseInt(match[2], 16), parseInt(match[3], 16)]
}

function toHex([r, g, b]) {
  return '#' + [r, g, b].map((v) => v.toString(16).padStart(2, '0')).join('')
}

/** Linear RGB blend: mix(a, b, share) = a*(1-share) + b*share. */
function mix(a, b, share) {
  const ca = parseHex(a)
  const cb = parseHex(b)
  return toHex(ca.map((v, i) => Math.round(v * (1 - share) + cb[i] * share)))
}

function coloredTheme(name, preset, bg) {
  const fg = preset.codeText
  const accent = preset.accent
  const comment = preset.codeComment
  const text = preset.strong
  const panel = mix(bg, fg, 0.06)
  const element = mix(bg, fg, 0.12)
  const lighter = mix(bg, fg, 0.22)

  const colors = {
    accent: preset.accent,
    border: preset.tableRule,
    borderAccent: preset.accent,
    borderMuted: preset.rule,
    success: preset.codeString,
    error: preset.codeFlag,
    warning: preset.tableHeader,
    muted: comment,
    dim: comment,
    text,
    thinkingText: comment,
    scrollbarTrack: element,
    scrollbarThumb: lighter,
    selectedBg: element,
    searchMatchBg: element,
    searchMatchText: text,
    userMessageBg: element,
    userMessageText: text,
    customMessageBg: panel,
    customMessageText: text,
    customMessageLabel: accent,
    toolPendingBg: panel,
    toolSuccessBg: panel,
    toolErrorBg: element,
    toolTitle: text,
    toolOutput: preset.codeText,
    mdHeading: preset.heading,
    mdLink: preset.link,
    mdLinkUrl: comment,
    mdCode: preset.inlineCode,
    mdCodeBlock: preset.codeText,
    mdCodeBlockBorder: comment,
    mdQuote: preset.quote,
    mdQuoteBorder: comment,
    mdHr: preset.rule,
    mdListBullet: preset.bullet,
    toolDiffAdded: preset.diffAdded,
    toolDiffRemoved: preset.diffRemoved,
    toolDiffContext: preset.codeText,
    syntaxComment: comment,
    syntaxKeyword: preset.codeFlag,
    syntaxFunction: preset.codeCommand,
    syntaxVariable: preset.emphasis,
    syntaxString: preset.codeString,
    syntaxNumber: preset.number,
    syntaxType: preset.emphasis,
    syntaxOperator: preset.codeFlag,
    syntaxPunctuation: preset.codeText,
    thinkingOff: comment,
    thinkingMinimal: mix(bg, accent, 0.30),
    thinkingLow: mix(bg, accent, 0.50),
    thinkingMedium: mix(bg, accent, 0.65),
    thinkingHigh: accent,
    thinkingXhigh: preset.emphasis,
    thinkingMax: preset.heading,
    bashMode: preset.codeString,
  }

  const appearance = /latte|light|dawn/.test(name) ? 'light' : 'dark'
  return {
    $schema: SCHEMA_URL,
    name: `prismantis-${name}`,
    appearance,
    colors,
    export: { pageBg: bg, cardBg: panel, infoBg: element },
  }
}

function monoTheme() {
  return {
    $schema: SCHEMA_URL,
    name: 'prismantis-mono',
    appearance: 'dark',
    colors: Object.fromEntries(TOKEN_ORDER.map((token) => [token, ''])),
  }
}

function buildTheme(name) {
  if (name === 'mono') return monoTheme()
  const preset = PRESETS[name]
  const bg = PRESET_BACKGROUNDS[name]
  if (!preset) throw new Error(`Unknown preset: ${name}`)
  if (!bg) throw new Error(`Missing PRESET_BACKGROUNDS entry for preset: ${name}`)
  return coloredTheme(name, preset, bg)
}

await mkdir(THEMES_DIR, { recursive: true })
for (const name of PRESET_NAMES) {
  const theme = buildTheme(name)
  const missing = TOKEN_ORDER.filter((token) => !(token in theme.colors))
  if (missing.length > 0) throw new Error(`Theme ${theme.name} is missing tokens: ${missing.join(', ')}`)
  await writeFile(join(THEMES_DIR, `${theme.name}.json`), JSON.stringify(theme, null, 2) + '\n')
}
