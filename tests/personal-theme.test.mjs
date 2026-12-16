// Tests for scripts/build-personal-theme.mjs: the theme built from the user's live
// Claude Code prismantis settings (pluginConfigs["prismantis@prismantis"].options).
// Runs the script against a synthetic settings file in a temp dir so it never reads
// or depends on the real ~/.claude/settings.json.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const SCRIPT = join(ROOT, "scripts", "build-personal-theme.mjs");

function buildWith(options) {
  const dir = mkdtempSync(join(tmpdir(), "prismantis-pi-personal-"));
  const settings = join(dir, "settings.json");
  const out = join(dir, "theme.json");
  writeFileSync(settings, JSON.stringify({ pluginConfigs: { "prismantis@prismantis": { options } } }));
  try {
    execFileSync(process.execPath, [SCRIPT, "--settings", settings, "--out", out], { encoding: "utf8" });
    return JSON.parse(readFileSync(out, "utf8"));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

test("personal theme uses the Claude preset (nord) as base and applies every colour override", () => {
  const theme = buildWith({
    theme: "nord",
    accentColor: "#c4b7dc",
    tableHeaderColor: "#f8e6d2",
    strongColor: "#e9cc97",
    inlineCodeColor: "#9ec3c0",
    codeTextColor: "#ccd9ec",
    codeCommandColor: "#a8c98c",
    codeFlagColor: "#dcc0d2",
    codeStringColor: "#c2d8b9",
    codeCommentColor: "#8191ad",
    linkColor: "#8fb8d6",
    ruleColor: "#394152",
    bulletColor: "#c4b7dc",
    diffAddedColor: "#b7d6a6",
    diffRemovedColor: "#e3968f",
  });
  assert.equal(theme.name, "prismantis-claude");
  assert.equal(theme.appearance, "dark");
  const c = theme.colors;
  assert.equal(c.accent, "#c4b7dc");
  assert.equal(c.borderAccent, "#c4b7dc");
  assert.equal(c.customMessageLabel, "#c4b7dc");
  assert.equal(c.mdListBullet, "#c4b7dc");
  assert.equal(c.warning, "#f8e6d2");
  assert.equal(c.text, "#e9cc97");
  assert.equal(c.mdCode, "#9ec3c0");
  assert.equal(c.mdCodeBlock, "#ccd9ec");
  assert.equal(c.syntaxFunction, "#a8c98c");
  assert.equal(c.syntaxKeyword, "#dcc0d2");
  assert.equal(c.error, "#dcc0d2");
  assert.equal(c.syntaxString, "#c2d8b9");
  assert.equal(c.success, "#c2d8b9");
  assert.equal(c.muted, "#8191ad");
  assert.equal(c.mdLink, "#8fb8d6");
  assert.equal(c.mdHr, "#394152");
  assert.equal(c.toolDiffAdded, "#b7d6a6");
  assert.equal(c.toolDiffRemoved, "#e3968f");
  assert.equal(c.syntaxNumber, "#b48ead"); // nord number, no numberColor override in this fixture
  // Every token slot is filled (56 pi colour tokens, see docs/DESIGN.md).
  assert.equal(Object.keys(c).length, 56);
});

test("personal theme falls back to catppuccin-mocha when the Claude theme is unknown or absent", () => {
  const a = buildWith({ theme: "nope" });
  const b = buildWith({});
  assert.equal(a.colors.accent, "#cba6f7");
  assert.equal(b.colors.accent, "#cba6f7");
});

test("personal theme mapping equals build-themes.mjs for the same preset (no overrides)", async () => {
  const { readFileSync } = await import("node:fs");
  const built = buildWith({ theme: "nord" });
  const stock = JSON.parse(readFileSync(join(ROOT, "themes", "prismantis-nord.json"), "utf8"));
  assert.deepEqual(built.colors, stock.colors);
  assert.deepEqual(built.export, stock.export);
  assert.equal(built.appearance, stock.appearance);
});

test("personal theme appearance follows the base preset (light for a light preset)", () => {
  const theme = buildWith({ theme: "github-light", accentColor: "#123456" });
  assert.equal(theme.appearance, "light");
  assert.equal(theme.colors.accent, "#123456");
});
