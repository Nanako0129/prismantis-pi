import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import { existsSync, readFileSync, readdirSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'

const TEST_DIR = dirname(fileURLToPath(import.meta.url))
const REPO_ROOT = resolve(TEST_DIR, '..')
const THEMES_DIR = join(REPO_ROOT, 'themes')
function locatePiPackage() {
  const candidates = []
  if (process.env.PI_PKG_DIR) candidates.push(process.env.PI_PKG_DIR)
  candidates.push('/Users/nanako/.nvm/versions/node/v24.21.0/lib/node_modules/@earendil-works/pi-coding-agent')
  try {
    const root = execFileSync('npm', ['root', '-g'], { encoding: 'utf8' }).trim()
    candidates.push(join(root, '@earendil-works/pi-coding-agent'))
  } catch {}
  return candidates.find((candidate) => existsSync(join(candidate, 'dist/modes/interactive/theme/theme-tokens.js')))
}
const PI_PKG_DIR = locatePiPackage()
if (!PI_PKG_DIR) {
  throw new Error('pi-coding-agent package not found; set PI_PKG_DIR or install @earendil-works/pi-coding-agent globally')
}
const PI_THEME_TOKENS_PATH = join(PI_PKG_DIR, 'dist/modes/interactive/theme/theme-tokens.js')
const PI_THEME_SCHEMA_JS_PATH = join(PI_PKG_DIR, 'dist/modes/interactive/theme/theme-schema.js')
const PI_THEME_SCHEMA_JSON_PATH = join(PI_PKG_DIR, 'schemas/theme.schema.json')
const EXPECTED_SCHEMA_URL = 'https://pi.dev/schemas/theme.schema.json'
const HEX_COLOR = /^#[0-9a-f]{6}$/

const { THEME_TOKENS } = await import(pathToFileURL(PI_THEME_TOKENS_PATH).href)
const { validateThemeJson } = await import(pathToFileURL(PI_THEME_SCHEMA_JS_PATH).href)
const schema = JSON.parse(readFileSync(PI_THEME_SCHEMA_JSON_PATH, 'utf8'))
const { PRESET_NAMES, PI_THEME_NAMES } = await import(pathToFileURL(join(REPO_ROOT, 'src/themes.ts')).href)

const ALLOWED_COLOR_TOKENS = Object.keys(THEME_TOKENS)
const REQUIRED_COLOR_TOKENS = schema.properties.colors.required
const ALLOWED_TOP_LEVEL_KEYS = new Set(['$schema', 'name', 'appearance', 'vars', 'colors', 'export'])
const ALLOWED_EXPORT_KEYS = new Set(['pageBg', 'cardBg', 'infoBg'])

function readTheme(themeName) {
  return JSON.parse(readFileSync(join(THEMES_DIR, `${themeName}.json`), 'utf8'))
}

test('src/themes.ts exports the 17 preset and pi theme names', () => {
  assert.equal(PRESET_NAMES.length, 17)
  assert.ok(PRESET_NAMES.includes('mono'))
  assert.deepEqual(
    PI_THEME_NAMES,
    PRESET_NAMES.map((preset) => `prismantis-${preset}`),
  )
  for (const name of PI_THEME_NAMES) {
    assert.match(name, /^prismantis-[a-z0-9-]+$/)
  }
})

test('all 17 generated theme JSON files exist, plus the optional personal theme morning-haze.json', () => {
  const files = readdirSync(THEMES_DIR).filter((file) => file.endsWith('.json')).sort()
  const expected = PI_THEME_NAMES.map((name) => `${name}.json`).sort()
  const extra = files.filter((file) => !expected.includes(file))
  assert.deepEqual(extra.filter((file) => file !== 'morning-haze.json'), [], 'unexpected theme files')
  assert.deepEqual(files.filter((file) => file !== 'morning-haze.json'), expected)
  for (const file of expected) {
    assert.ok(existsSync(join(THEMES_DIR, file)), `${file} should exist`)
  }
})

test('the personal theme, when present, is valid per pi schema and pi theme validator', () => {
  const file = join(THEMES_DIR, 'morning-haze.json')
  if (!existsSync(file)) return
  const theme = JSON.parse(readFileSync(file, 'utf8'))
  assert.equal(theme.name, 'morning-haze')
  assert.doesNotThrow(() => validateThemeJson('morning-haze', theme))
  const allowed = new Set(ALLOWED_COLOR_TOKENS)
  assert.deepEqual(Object.keys(theme.colors).filter((key) => !allowed.has(key)), [])
  assert.deepEqual(ALLOWED_COLOR_TOKENS.filter((key) => !(key in theme.colors)), [])
  assert.ok(['dark', 'light'].includes(theme.appearance))
})

test('every theme is valid per pi schema and pi theme validator', () => {
  const allowed = new Set(ALLOWED_COLOR_TOKENS)
  for (const themeName of PI_THEME_NAMES) {
    const theme = readTheme(themeName)
    assert.equal(theme.name, themeName)
    assert.equal(theme.$schema, EXPECTED_SCHEMA_URL)
    assert.doesNotThrow(() => validateThemeJson(themeName, theme), `${themeName} fails pi validation`)

    const unknownTopLevel = Object.keys(theme).filter((key) => !ALLOWED_TOP_LEVEL_KEYS.has(key))
    assert.deepEqual(unknownTopLevel, [], `${themeName} has unknown top-level keys`)

    const colorKeys = Object.keys(theme.colors)
    const unknownColors = colorKeys.filter((key) => !allowed.has(key))
    assert.deepEqual(unknownColors, [], `${themeName} has unknown color tokens`)
    const missingColors = ALLOWED_COLOR_TOKENS.filter((key) => !(key in theme.colors))
    assert.deepEqual(missingColors, [], `${themeName} is missing pi color tokens`)
    for (const token of REQUIRED_COLOR_TOKENS) {
      assert.equal(typeof theme.colors[token], 'string', `${themeName}.${token} must be a string`)
    }

    if (theme.export !== undefined) {
      const unknownExport = Object.keys(theme.export).filter((key) => !ALLOWED_EXPORT_KEYS.has(key))
      assert.deepEqual(unknownExport, [], `${themeName} has unknown export keys`)
    }
  }
})

test('colored themes have non-empty hex colors and mono uses terminal defaults', () => {
  for (const themeName of PI_THEME_NAMES) {
    const theme = readTheme(themeName)
    const isMono = themeName === 'prismantis-mono'
    for (const token of ALLOWED_COLOR_TOKENS) {
      const value = theme.colors[token]
      if (isMono) {
        assert.equal(value, '', `${themeName}.${token} should be empty string`)
      } else {
        assert.equal(typeof value, 'string', `${themeName}.${token} must be a string`)
        assert.notEqual(value, '', `${themeName}.${token} must not be empty`)
        assert.match(value, HEX_COLOR, `${themeName}.${token} should be #rrggbb`)
      }
    }
    if (isMono) {
      assert.equal(theme.export, undefined, 'mono theme must omit export')
    } else {
      assert.ok(theme.export, `${themeName} should have export colors`)
      assert.deepEqual(Object.keys(theme.export).sort(), ['cardBg', 'infoBg', 'pageBg'])
      for (const key of ['pageBg', 'cardBg', 'infoBg']) {
        assert.match(theme.export[key], HEX_COLOR, `${themeName}.export.${key} should be #rrggbb`)
      }
    }
  }
})

test('appearance is light for latte/light/dawn presets and dark otherwise', () => {
  for (const preset of PRESET_NAMES) {
    const theme = readTheme(`prismantis-${preset}`)
    const expected = /latte|light|dawn/.test(preset) ? 'light' : 'dark'
    assert.equal(theme.appearance, expected, `${preset} appearance`)
  }
  assert.equal(readTheme('prismantis-catppuccin-latte').appearance, 'light')
  assert.equal(readTheme('prismantis-mono').appearance, 'dark')
})

test('catppuccin-mocha maps the expected accent, heading, and code block colors', () => {
  const mocha = readTheme('prismantis-catppuccin-mocha')
  assert.equal(mocha.colors.accent, '#cba6f7')
  assert.equal(mocha.colors.mdHeading, '#f9e2af')
  assert.equal(mocha.colors.mdCodeBlock, '#cdd6f4')
})

test('re-running the build script reproduces identical bytes', () => {
  const before = new Map(
    PI_THEME_NAMES.map((name) => [name, readFileSync(join(THEMES_DIR, `${name}.json`))]),
  )
  const result = spawnSync(process.execPath, [join(REPO_ROOT, 'scripts/build-themes.mjs')], {
    cwd: REPO_ROOT,
    encoding: 'utf8',
  })
  assert.equal(result.status, 0, `build script failed: ${result.stderr}`)
  for (const name of PI_THEME_NAMES) {
    const after = readFileSync(join(THEMES_DIR, `${name}.json`))
    assert.deepEqual(after, before.get(name), `${name}.json changed after rebuild`)
    assert.deepEqual(JSON.parse(after.toString('utf8')), JSON.parse(before.get(name).toString('utf8')))
  }
})
