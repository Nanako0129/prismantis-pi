/**
 * Theme names shipped by this pi package (dependency-free, no disk reads).
 * Keep PRESET_NAMES in sync with prismantis/plugin/hooks/presets.ts; the
 * theme JSON files are generated from that file by scripts/build-themes.mjs.
 */
export const PRESET_NAMES: string[] = [
  'catppuccin-mocha',
  'catppuccin-latte',
  'dracula',
  'nord',
  'tokyo-night',
  'gruvbox-dark',
  'gruvbox-light',
  'rose-pine',
  'rose-pine-dawn',
  'everforest',
  'github-dark',
  'github-light',
  'one-dark',
  'solarized-dark',
  'solarized-light',
  'neon',
  'mono',
]

export const PI_THEME_NAMES: string[] = PRESET_NAMES.map((preset) => `prismantis-${preset}`)
