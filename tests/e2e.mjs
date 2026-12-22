#!/usr/bin/env node
// End-to-end check against the real pi binary, in tmux with an isolated agent dir.
// No model calls: it replays a synthetic session JSONL containing a ```figure block, a heading,
// code and a table, so rendering is deterministic and offline.
//
// Run: node tests/e2e.mjs
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const piBin = process.env.PI_BIN || "pi";
// pi runs with the real HOME, so keep the extension from starting an installed auto-updater.
const piCmd = `env PRISMANTIS_PI_NO_UPDATE=1 ${piBin}`;
const extPath = join(root, "extensions", "prismantis.ts");
const themesDir = join(root, "themes");
let patchedPi = false;
try { patchedPi = execFileSync(piBin, ["--version"], { encoding: "utf8" }).includes("(prismantis)"); } catch {}

const results = [];
const pass = (name, detail) => { results.push({ name, ok: true, detail }); console.log(`PASS ${name}${detail ? ` — ${detail}` : ""}`); };
const fail = (name, detail) => { results.push({ name, ok: false, detail }); console.log(`FAIL ${name}${detail ? ` — ${detail}` : ""}`); };

const work = mkdtempSync(join(tmpdir(), "prismantis-pi-e2e-"));
const agentDir = join(work, "agent");
mkdirSync(agentDir, { recursive: true });

const now = Date.now();
const session = {
  header: { type: "session", version: 3, id: "11111111-2222-3333-4444-555555555555", timestamp: new Date(now).toISOString(), cwd: work },
  user: { type: "message", id: "a1", parentId: null, timestamp: new Date(now).toISOString(), message: { role: "user", content: "show a figure", timestamp: now } },
  assistant: {
    type: "message", id: "b1", parentId: "a1", timestamp: new Date(now + 1000).toISOString(),
    message: {
      role: "assistant",
      content: [{
        type: "text",
        text: [
          "# Release notes",
          "",
          "A **bold** line, *soft* note, 250ms in ~/src/app.ts and `inline code`.",
          "",
          "| Check | Result |",
          "|:------|-------:|",
          "| unit | ✓ |",
          "",
          "- [x] Build",
          "- [ ] Ship",
          "",
          "```figure",
          "{accent:┌─ box ─────┐}",
          "{accent:│} {ok:● ok}    {accent:│}",
          "{accent:└──────────┘}",
          "```",
          "",
          "```bash",
          "echo hi",
          "```",
          "",
          "```mermaid",
          "erDiagram",
          "  USER ||--o{ ORDER : places",
          "```",
          "",
          "> [!NOTE]",
          "> alert rendered here",
          "",
        ].join("\n"),
      }],
      api: "anthropic-messages", provider: "bazaarlink", model: "x",
      usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
      stopReason: "stop", timestamp: now + 1000,
    },
  },
};
const sessionPath = join(work, "session.jsonl");
writeFileSync(sessionPath, [session.header, session.user, session.assistant].map((o) => JSON.stringify(o)).join("\n") + "\n");

const tmux = (args) => execFileSync("tmux", args, { encoding: "utf8" });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const sessionName = `prism-e2e-${process.pid}`;

function startPi(extraArgs) {
  try { tmux(["kill-session", "-t", sessionName]); } catch {}
  const args = [
    "new-session", "-d", "-s", sessionName, "-x", "110", "-y", "65",
    `${piCmd} --no-extensions --no-skills --no-prompt-templates --no-context-files --agent-dir ${agentDir} -e ${extPath} --theme ${themesDir} --session ${sessionPath} ${extraArgs}`,
  ];
  tmux(args);
}

const screen = (...flags) => { try { return tmux(["capture-pane", "-t", sessionName, ...flags, "-p"]).toString(); } catch { return ""; } };

/** The screen once it shows `ready` and has stopped changing. A fixed wait failed whenever the machine was busy. */
async function capture(ready = "● ok") {
  const deadline = Date.now() + 40_000;
  let last = "";
  let still = 0;
  while (Date.now() < deadline && still < 4) {
    await sleep(300);
    const now = screen("-e");
    still = now === last && now.includes(ready) ? still + 1 : 0;
    last = now;
  }
  return { plain: screen(), ansi: screen("-e") };
}

function stopPi() { try { tmux(["kill-session", "-t", sessionName]); } catch {} }

try {
  // 1. Theme + extension render the figure colored, with no raw markup left.
  startPi("--use-theme prismantis-nord");
  const first = await capture();
  if (first.plain.includes("{accent:")) fail("figure rendered", "raw {accent: markup is still on screen");
  else if (!/● ok/.test(first.plain)) fail("figure rendered", "figure text missing (expected '● ok' row)");
  else pass("figure rendered", "the ```figure block drew as picture rows, markup consumed");

  const nordLink = "38;2;136;192;208"; // #88c0d0 = nord link → figure accent role (mdLink)
  const nordOk = "38;2;163;190;140";   // #a3be8c = nord codeString → ok role (success)
  const nordPanelBg = "48;2;56;62;74"; // toolPendingBg = mix(#2e3440,#d8dee9,0.06) = #383e4a
  const ansiLines = first.ansi.split("\n");
  const boxTop = ansiLines.find((line) => line.includes("box"));
  const okRow = ansiLines.find((line) => line.includes("● ok"));
  const boxBottom = ansiLines.find((line) => line.includes("└────────"));
  if (!boxTop || !boxTop.includes(nordLink)) fail("figure colored with theme", `box top row lacks SGR ${nordLink} (nord link)`);
  else if (!okRow || !okRow.includes(nordOk)) fail("figure colored with theme", `ok row lacks SGR ${nordOk} (nord success)`);
  else if (!boxBottom || !boxBottom.includes(nordLink)) fail("figure colored with theme", `box bottom row lacks SGR ${nordLink} on its own line (hard breaks)`);
  else if (!first.ansi.includes(nordPanelBg)) fail("figure background card", `rendered ANSI lacks ${nordPanelBg} (toolPendingBg)`);
  else pass("figure colored with theme", "box top/bottom (link), ok row (success), and toolPendingBg card present");

  if (!/USER/.test(first.plain) || !/ORDER/.test(first.plain) || /\|\|--o\{/.test(first.plain)) fail("mermaid ER diagram", "ER diagram did not render via prismantis diagram transformer");
  else pass("mermaid ER diagram", "ER diagram rendered (source fence consumed)");
  if (!/alert rendered here/.test(first.plain) || /\[!NOTE\]/.test(first.plain)) fail("github alert", "alert blockquote rendered literally");
  else pass("github alert", "GitHub alert rendered as colored alert rows");
  if (patchedPi) {
    if (!/⧉ copy/.test(first.plain)) fail("copy buttons", "patched pi rendered no ⧉ copy button");
    else if (!first.ansi.includes("pi-copy:")) fail("copy buttons", "OSC8 pi-copy link missing");
    else if (!/⧉ source/.test(first.plain) || !/⧉ art/.test(first.plain)) fail("copy buttons", "diagram/figure source/art copy labels missing");
    else pass("copy buttons", "⧉ copy labels with pi-copy OSC8 links rendered (source/art variants present)");
    if (!first.ansi.includes("48;2;56;62;74")) fail("assistant reply background", "patched pi assistant background SGR missing");
    else pass("assistant reply background", "toolPendingBg background applied to the assistant reply");
    if (!first.plain.includes("┏") || !first.plain.includes("── bash") || !first.plain.includes("╞═") || !first.plain.includes("1/2 done")) {
      fail("markdown beautify", "expected banner H1, ── bash header, double-line table, or task progress bar");
    } else if (!first.ansi.includes("pi-html:")) {
      fail("markdown beautify", "expected pi-html link on table");
    } else {
      pass("markdown beautify", "banner H1, ── bash, double-line table + pi-html, and task progress rendered");
    }
  } else {
    console.log("SKIP patched-pi checks (running stock pi)");
  }
  if (/Invalid theme|Unknown theme color|theme error/i.test(first.plain + first.ansi)) fail("theme loaded", "pi reported a theme error");
  else pass("theme loaded", "--use-theme prismantis-nord booted without a theme error");
  stopPi();

  // 1b. The personal theme built from Claude Code settings (themes/morning-haze.json, skipped if absent).
  if (existsSync(join(themesDir, "morning-haze.json"))) {
    startPi("--use-theme morning-haze");
    const personal = await capture();
    const claudeHeading = "38;2;196;183;220"; // #c4b7dc = headingColor/accentColor in ~/.claude/settings.json
    const claudeLink = "38;2;143;184;214";    // #8fb8d6 = linkColor → figure accent role (mdLink)
    const personalLines = personal.ansi.split("\n");
    const headingLine = personalLines.find((line) => line.includes("Release notes"));
    const personalBox = personalLines.find((line) => line.includes("box"));
    if (/Invalid theme|Unknown theme color|theme error/i.test(personal.plain + personal.ansi)) fail("morning-haze loaded", "pi reported a theme error");
    else if (!headingLine || !headingLine.includes(claudeHeading)) fail("morning-haze loaded", `heading row lacks SGR ${claudeHeading} (Claude heading #c4b7dc)`);
    else if (!personalBox || !personalBox.includes(claudeLink)) fail("morning-haze loaded", `figure box row lacks SGR ${claudeLink} (Claude link #8fb8d6)`);
    else pass("morning-haze loaded", "--use-theme morning-haze rendered heading and link colors");
    stopPi();
  }

  // 2. /prismantis slash command shows the help text.
  startPi("--use-theme prismantis-nord");
  await capture();
  tmux(["send-keys", "-t", sessionName, "/prismantis", "Enter"]);
  const second = await capture("Commands:");
  if (!second.plain.includes("prismantis for pi")) fail("/prismantis command", "help header 'prismantis for pi' not shown");
  else if (!second.plain.includes("Commands:") || !second.plain.includes("Figure blocks:")) fail("/prismantis command", "help body missing Commands:/Figure blocks:");
  else if (!second.plain.includes("Installed:") || !second.plain.includes("morning-haze")) fail("/prismantis command", "help missing installed theme list");
  else pass("/prismantis command", "help text rendered (header, Commands:, Figure blocks:, Installed:)");
  stopPi();

  // 3. messageStyle: "framed" renders borderless rounded frames with dual-tone border colors.
  if (patchedPi && existsSync(join(themesDir, "morning-haze.json"))) {
    const framedDir = join(work, "agent-framed");
    mkdirSync(framedDir, { recursive: true });
    writeFileSync(join(framedDir, "settings.json"), JSON.stringify({ messageStyle: "framed" }));
    try { tmux(["kill-session", "-t", sessionName]); } catch {}
    tmux([
      "new-session", "-d", "-s", sessionName, "-x", "110", "-y", "65",
      `${piCmd} --no-extensions --no-skills --no-prompt-templates --no-context-files --agent-dir ${framedDir} -e ${extPath} --theme ${themesDir} --use-theme morning-haze --session ${sessionPath}`,
    ]);
    const framed = await capture();
    const lines = framed.ansi.split("\n");
    const userLine = lines.find((line) => line.includes("show a figure"));
    const assistantTop = lines.find((line) => line.includes("╭") && line.includes("38;2;129;145;173"));
    const userTop = lines.find((line) => line.includes("╭") && line.includes("38;2;196;183;220"));
    if (!userTop) fail("framed message style", "missing user rounded frame in borderAccent (#c4b7dc)");
    else if (!assistantTop) fail("framed message style", "missing assistant rounded frame in border (#8191ad)");
    else if (!userLine || !userLine.includes("│")) fail("framed message style", "user message not wrapped in vertical frame");
    else if (userLine.includes("38;2;233;204;151")) fail("framed message style", "user message in framed mode should match assistant default prose color, not userMessageText");
    else if (framed.ansi.includes("48;2;55;62;74") || framed.ansi.includes("48;2;65;72;85")) {
      fail("framed message style", "unexpected card background SGR present in framed mode");
    } else if (!framed.ansi.includes("pi-copy:")) {
      fail("framed message style", "OSC8 pi-copy link missing inside framed assistant box");
    } else {
      pass("framed message style", "rounded frames rendered (borderAccent user + border assistant, no bg fill)");
    }
    stopPi();
  }

  // 3b. Regular (non-fullscreen) mode: clicks never reach pi, so no dead buttons, and links show where they lead.
  if (patchedPi) {
    const dir = join(work, "agent-regular");
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, "settings.json"), JSON.stringify({ tuiMode: "regular" }));
    const regularSession = join(work, "regular-session.jsonl");
    const withLink = structuredClone(session.assistant);
    withLink.message.content[0].text += "\nSee [the docs](https://example.com/regular).\n";
    writeFileSync(regularSession, [session.header, session.user, withLink].map((o) => JSON.stringify(o)).join("\n") + "\n");
    try { tmux(["kill-session", "-t", sessionName]); } catch {}
    tmux([
      "new-session", "-d", "-s", sessionName, "-x", "110", "-y", "75",
      `${piCmd} --no-extensions --no-skills --no-prompt-templates --no-context-files --agent-dir ${dir} -e ${extPath} --theme ${themesDir} --use-theme prismantis-nord --session ${regularSession}`,
    ]);
    const regular = await capture("https://example.com/regular");
    stopPi();
    if (!/● ok/.test(regular.plain) || !/── bash/.test(regular.plain)) fail("regular mode", "session did not render");
    else if (/⧉/.test(regular.plain) || /pi-(copy|html|png):/.test(regular.ansi)) fail("regular mode", "buttons that nothing handles are drawn");
    else if (!regular.plain.includes("(https://example.com/regular)")) fail("regular mode", "link target is not shown");
    else pass("regular mode", "no dead buttons, link targets shown");
  }

  // 4. ToolUse styles: bar (default), classic (dot + tree), framed (box), card (solid bg).
  if (patchedPi && existsSync(join(themesDir, "morning-haze.json"))) {
    const toolSessionPath = join(work, "tool-session.jsonl");
    const toolRecords = [
      { type: "session", version: 3, id: "22222222-2222-3333-4444-555555555555", timestamp: new Date(now).toISOString(), cwd: work },
      { type: "message", id: "tu1", parentId: null, timestamp: new Date(now).toISOString(), message: { role: "user", content: "run check", timestamp: now } },
      {
        type: "message",
        id: "ta1",
        parentId: "tu1",
        timestamp: new Date(now + 100).toISOString(),
        message: {
          role: "assistant",
          content: [
            { type: "toolCall", id: "tc1", name: "bash", arguments: { command: "echo ok --verbose" } },
          ],
          api: "anthropic-messages",
          provider: "bazaarlink",
          model: "x",
          usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
          stopReason: "toolUse",
          timestamp: now + 100,
        },
      },
      {
        type: "message",
        id: "tr1",
        parentId: "ta1",
        timestamp: new Date(now + 200).toISOString(),
        message: {
          role: "toolResult",
          toolCallId: "tc1",
          toolName: "bash",
          content: [{ type: "text", text: "ok" }],
          isError: false,
          timestamp: now + 200,
        },
      },
      {
        type: "message",
        id: "ta2",
        parentId: "tr1",
        timestamp: new Date(now + 300).toISOString(),
        message: {
          role: "assistant",
          content: [{ type: "text", text: "Done." }],
          api: "anthropic-messages",
          provider: "bazaarlink",
          model: "x",
          usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
          stopReason: "stop",
          timestamp: now + 300,
        },
      },
    ];
    writeFileSync(toolSessionPath, toolRecords.map((o) => JSON.stringify(o)).join("\n") + "\n");

    const runToolStyle = async (styleName, settingsObj) => {
      const dir = join(work, `agent-tool-${styleName}`);
      mkdirSync(dir, { recursive: true });
      writeFileSync(join(dir, "settings.json"), JSON.stringify(settingsObj));
      try { tmux(["kill-session", "-t", sessionName]); } catch {}
      tmux([
        "new-session", "-d", "-s", sessionName, "-x", "110", "-y", "40",
        `${piCmd} --no-extensions --no-skills --no-prompt-templates --no-context-files --agent-dir ${dir} -e ${extPath} --theme ${themesDir} --use-theme morning-haze --session ${toolSessionPath}`,
      ]);
      const res = await capture("--verbose");
      stopPi();
      return res;
    };

    const barOut = await runToolStyle("bar-default", { messageStyle: "framed" });
    if (!barOut.plain.includes("▌ $ echo ok --verbose") || barOut.ansi.includes("48;2;55;62;74")) {
      fail("toolStyle bar", "expected ▌ status bar with no background fill");
    } else {
      pass("toolStyle bar", "default bar renders ▌ left accent with shell highlighting and no bg fill");
    }

    const classicOut = await runToolStyle("classic", { messageStyle: "framed", toolStyle: "classic" });
    if (!classicOut.plain.includes("● $ echo ok --verbose") || !classicOut.plain.includes("  ⎿  ok") || classicOut.ansi.includes("48;2;55;62;74")) {
      fail("toolStyle classic", "expected ● dot + ⎿ branch output with no background fill");
    } else {
      pass("toolStyle classic", "classic renders ● status dot + ⎿ tree output with no bg fill");
    }

    const framedToolOut = await runToolStyle("framed", { messageStyle: "framed", toolStyle: "framed" });
    if (!framedToolOut.plain.includes("│ $ echo ok --verbose") || framedToolOut.ansi.includes("48;2;55;62;74")) {
      fail("toolStyle framed", "expected rounded frame │ around tool execution with no bg fill");
    } else {
      pass("toolStyle framed", "framed renders rounded box around tool execution with no bg fill");
    }

    const cardToolOut = await runToolStyle("card", { messageStyle: "framed", toolStyle: "card" });
    if (!cardToolOut.ansi.includes("48;2;55;62;74")) {
      fail("toolStyle card", "expected toolSuccessBg (48;2;55;62;74) when toolStyle=card");
    } else {
      pass("toolStyle card", "card restores solid background panel");
    }
  }
} finally {
  stopPi();
  if (!process.env.KEEP_E2E) rmSync(work, { recursive: true, force: true });
  else console.log(`kept ${work}`);
}

const failed = results.filter((r) => !r.ok);
console.log(`\n${results.length - failed.length}/${results.length} e2e checks passed`);
process.exit(failed.length ? 1 : 0);
