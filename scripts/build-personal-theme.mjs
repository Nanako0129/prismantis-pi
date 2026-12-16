#!/usr/bin/env node
// Build a pi theme from the user's live Claude Code prismantis settings.
//
// Reads ~/.claude/settings.json -> pluginConfigs["prismantis@prismantis"].options.
// The prismantis preset named by options.theme is used as the base palette, then every
// `<token>Color` override in the options replaces that preset token before the pi token
// mapping from scripts/build-themes.mjs is applied. The result is written to
// themes/prismantis-claude.json so the pi session looks like the Claude Code session.
//
// Usage: node scripts/build-personal-theme.mjs [--settings <path>] [--out <file>]
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const SCRIPT_DIR = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(SCRIPT_DIR, "..");
const PRESETS_PATH = resolve(SCRIPT_DIR, "../../prismantis/plugin/hooks/presets.ts");

const args = process.argv.slice(2);
const argOf = (flag, fallback) => {
  const i = args.indexOf(flag);
  return i >= 0 && args[i + 1] ? args[i + 1] : fallback;
};
const settingsPath = resolve(argOf("--settings", join(homedir(), ".claude", "settings.json")));
const outPath = resolve(argOf("--out", join(ROOT, "themes", "prismantis-claude.json")));

const { PRESETS, PRESET_BACKGROUNDS, PRESET_NAMES } = await import(pathToFileURL(PRESETS_PATH).href);

const settings = JSON.parse(await readFile(settingsPath, "utf8"));
const options = settings?.pluginConfigs?.["prismantis@prismantis"]?.options ?? {};
const presetName = PRESET_NAMES.includes(options.theme) ? options.theme : "catppuccin-mocha";

// The preset tokens prismantis lets a user override with `<token>Color`.
// Preset tokens that feed at least one pi theme token (see scripts/build-themes.mjs).
const MAPPED = [
  "accent", "heading", "tableHeader", "strong", "emphasis", "inlineCode", "codeText", "codeCommand",
  "codeFlag", "codeString", "codeComment", "link", "number", "quote", "rule", "tableRule",
  "bullet", "diffAdded", "diffRemoved",
];
// Prismantis has these slots, but pi's theme schema has no matching token (pi has no diagram,
// path, alert or bubble tokens). They are listed in the output so a silent drop is visible.
// In particular figure accent uses pi's mdLink (the closest match), not diagramColor.
const IGNORED = [
  "path", "diagram", "diagramText", "replyBorder", "alertNote", "alertTip", "alertImportant",
  "alertWarning", "alertCaution", "tableText", "pngBackground", "replyFill", "replyText",
  "promptFill", "promptBorder", "promptText", "codeFill", "codeBorder",
];
const HEX = /^#(?:[0-9a-f]{3}|[0-9a-f]{6})$/i;
const longHex = (hex) => hex.replace(/^#([0-9a-f])([0-9a-f])([0-9a-f])$/i, "#$1$1$2$2$3$3");

const preset = { ...PRESETS[presetName] };
const applied = [];
for (const token of MAPPED) {
  const value = options[`${token}Color`];
  if (typeof value === "string" && HEX.test(value.trim())) {
    preset[token] = longHex(value.trim());
    applied.push(token);
  }
}
const ignored = IGNORED.filter((token) => typeof options[`${token}Color`] === "string" && HEX.test(options[`${token}Color`].trim()));
const bg = PRESET_BACKGROUNDS[presetName];
if (!bg) throw new Error(`Missing PRESET_BACKGROUNDS entry for preset: ${presetName}`);

const parseHex = (hex) => {
  const m = /^#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(hex);
  if (!m) throw new Error(`Expected #rrggbb, got ${hex}`);
  return [parseInt(m[1], 16), parseInt(m[2], 16), parseInt(m[3], 16)];
};
const toHex = ([r, g, b]) => "#" + [r, g, b].map((v) => v.toString(16).padStart(2, "0")).join("");
const mix = (a, b, share) => {
  const ca = parseHex(a), cb = parseHex(b);
  return toHex(ca.map((v, i) => Math.round(v * (1 - share) + cb[i] * share)));
};

// Same mapping as scripts/build-themes.mjs (see the comment block there / docs/DESIGN.md §1).
function coloredTheme(name, t, background) {
  const fg = t.codeText;
  const panel = mix(background, fg, 0.06);
  const element = mix(background, fg, 0.12);
  const lighter = mix(background, fg, 0.22);
  const comment = t.codeComment;
  const text = t.strong;
  const accent = t.accent;
  return {
    $schema: "https://pi.dev/schemas/theme.schema.json",
    name,
    appearance: /latte|light|dawn/.test(presetName) ? "light" : "dark",
    colors: {
      accent: t.accent,
      border: t.tableRule,
      borderAccent: t.accent,
      borderMuted: t.rule,
      success: t.codeString,
      error: t.codeFlag,
      warning: t.tableHeader,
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
      toolOutput: t.codeText,
      mdHeading: t.heading,
      mdLink: t.link,
      mdLinkUrl: comment,
      mdCode: t.inlineCode,
      mdCodeBlock: t.codeText,
      mdCodeBlockBorder: comment,
      mdQuote: t.quote,
      mdQuoteBorder: comment,
      mdHr: t.rule,
      mdListBullet: t.bullet,
      toolDiffAdded: t.diffAdded,
      toolDiffRemoved: t.diffRemoved,
      toolDiffContext: t.codeText,
      syntaxComment: comment,
      syntaxKeyword: t.codeFlag,
      syntaxFunction: t.codeCommand,
      syntaxVariable: t.emphasis,
      syntaxString: t.codeString,
      syntaxNumber: t.number,
      syntaxType: t.emphasis,
      syntaxOperator: t.codeFlag,
      syntaxPunctuation: t.codeText,
      thinkingOff: comment,
      thinkingMinimal: mix(background, accent, 0.30),
      thinkingLow: mix(background, accent, 0.50),
      thinkingMedium: mix(background, accent, 0.65),
      thinkingHigh: accent,
      thinkingXhigh: t.emphasis,
      thinkingMax: t.heading,
      bashMode: t.codeString,
    },
    export: { pageBg: background, cardBg: panel, infoBg: element },
  };
}

const theme = coloredTheme("prismantis-claude", preset, bg);
await mkdir(dirname(outPath), { recursive: true });
await writeFile(outPath, JSON.stringify(theme, null, 2) + "\n");
console.log(`wrote ${outPath} (base preset: ${presetName}, mapped overrides: ${applied.length}${ignored.length ? `, ignored (no pi token): ${ignored.join(", ")}` : ""})`);
