import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { test } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";

const TEST_DIR = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(TEST_DIR, "..");

function locatePatchedTui() {
  const candidates = [
    "/private/tmp/pi-src/packages/tui/dist/index.js",
  ];
  if (process.env.PI_TUI_ENTRY) candidates.unshift(process.env.PI_TUI_ENTRY);
  if (process.env.PI_PKG_DIR) {
    candidates.unshift(join(process.env.PI_PKG_DIR, "node_modules/@earendil-works/pi-tui/dist/index.js"));
  }
  return candidates.find((p) => existsSync(p));
}

const tuiEntry = locatePatchedTui();
let Markdown;
let stripTerminalSequences;
let FramedBox;
let BarBox;
let ClassicToolShell;
if (tuiEntry) {
  const mod = await import(pathToFileURL(tuiEntry).href);
  const helpers = await import(pathToFileURL(join(dirname(tuiEntry), "components", "prismantis-markdown.js")).href).catch(
    () => undefined,
  );
  if (helpers && mod.Markdown) {
    Markdown = mod.Markdown;
    stripTerminalSequences = mod.stripTerminalSequences;
  }
  const framedBoxPath = join(dirname(dirname(dirname(tuiEntry))), "coding-agent/dist/modes/interactive/components/framed-box.js");
  if (existsSync(framedBoxPath)) {
    const fb = await import(pathToFileURL(framedBoxPath).href);
    FramedBox = fb.FramedBox;
    BarBox = fb.BarBox;
    ClassicToolShell = fb.ClassicToolShell;
  }
}

const TOKENS = [
  "H", "L", "LU", "C", "CB", "CBB", "Q", "QB", "HR", "LB", "B", "I", "U", "S",
  "EM", "NUM", "PATH", "TH", "TR", "TA", "DONE", "DIM", "STRONG",
  "CH", "CMD", "FLG", "STR", "CMT", "CT", "OK", "ERR", "WARN", "MUT", "ACC",
];
const SGR_MAP = Object.fromEntries(TOKENS.map((name, idx) => [name, `\x1b[38;2;10;20;${10 + idx}m`]));
const tag = (name) => (s) => `${SGR_MAP[name]}${s}\x1b[39m`;

const makeTheme = () => ({
  heading: tag("H"),
  link: tag("L"),
  linkUrl: tag("LU"),
  code: tag("C"),
  codeBlock: tag("CB"),
  codeBlockBorder: tag("CBB"),
  quote: tag("Q"),
  quoteBorder: tag("QB"),
  hr: tag("HR"),
  listBullet: tag("LB"),
  bold: tag("B"),
  italic: tag("I"),
  underline: tag("U"),
  strikethrough: tag("S"),
  prismantis: {
    headingStyle: "banner",
    listMarker: "dots",
    taskStyle: "progress",
    highlightNumbers: true,
    highlightPaths: true,
    emphasis: tag("EM"),
    number: tag("NUM"),
    path: tag("PATH"),
    tableHeader: tag("TH"),
    tableRule: tag("TR"),
    taskAccent: tag("TA"),
    taskDone: (s) => `${SGR_MAP.DONE}${tag("S")(s)}\x1b[39m`,
    dim: tag("DIM"),
    strongColor: tag("STRONG"),
    codeHeader: tag("CH"),
    codeCommand: tag("CMD"),
    codeFlag: tag("FLG"),
    codeString: tag("STR"),
    codeComment: tag("CMT"),
    codeText: tag("CT"),
    success: tag("OK"),
    error: tag("ERR"),
    warning: tag("WARN"),
    muted: tag("MUT"),
    accent: tag("ACC"),
    link: tag("L"),
  },
});

const renderPlain = (md, width = 80, opts = {}, defaultTextStyle) => {
  const m = new Markdown(md, 0, 0, makeTheme(), defaultTextStyle, opts);
  const raw = m.render(width);
  const plain = raw.map((l) => stripTerminalSequences(l).trimEnd());
  return { raw, plain };
};

test("banner headings draw H1 box, H2 underline, and drop ### prefix on H3+", { skip: !Markdown }, () => {
  const { raw, plain } = renderPlain("# Main\n\n## Sub\n\n### Third\n\n#### Fourth\n", 60);
  assert.ok(plain.some((l) => /^┏━+┓$/.test(l)));
  assert.ok(plain.some((l) => l.includes("┃ Main ┃")));
  assert.ok(plain.some((l) => /^┗━+┛$/.test(l)));
  const subIdx = plain.findIndex((l) => l === "Sub");
  assert.ok(subIdx >= 0 && plain[subIdx + 1] === "━━━");
  assert.ok(plain.includes("Third"));
  assert.ok(!plain.some((l) => l.includes("### Third")));
  assert.ok(raw.some((l) => l.includes(SGR_MAP.STRONG) && l.includes("Fourth")));
});

test("lists render •/◦ bullets, task [✓] strikethrough, and progress bar", { skip: !Markdown }, () => {
  const { raw, plain } = renderPlain("- a\n  - b\n\n- [x] done\n- [ ] todo\n", 60);
  assert.ok(plain.some((l) => l.startsWith("• a")));
  assert.ok(plain.some((l) => l.startsWith("    ◦ b")));
  assert.ok(plain.some((l) => l.includes("1/2 done") && l.includes("━") && l.includes("─")));
  assert.ok(plain.some((l) => l.includes("[✓] done")));
  assert.ok(raw.some((l) => l.includes(SGR_MAP.DONE) && l.includes("done")));
  assert.ok(plain.some((l) => l.includes("[ ] todo")));
});

test("inline prose highlights numbers, paths, and *italic* emphasis, while skipping thinking", { skip: !Markdown }, () => {
  const { raw } = renderPlain("Latency 120ms for ~/src/app.ts with *soft* tone.\n", 80);
  const line = raw[0];
  assert.ok(line.includes(`${SGR_MAP.NUM}120ms`));
  assert.ok(line.includes(`${SGR_MAP.PATH}~/src/app.ts`));
  assert.ok(line.includes(`${SGR_MAP.EM}${SGR_MAP.I}soft`));

  const thinking = renderPlain("Latency 120ms in ~/src/app.ts.\n", 80, {}, { italic: true });
  assert.ok(!thinking.raw[0].includes(SGR_MAP.NUM));
  assert.ok(!thinking.raw[0].includes(SGR_MAP.PATH));
});

test("code blocks show ── lang header, no closing fence, shell colors, and line numbers at >=10 lines", { skip: !Markdown }, () => {
  const short = renderPlain("```bash\n# comment\nnode --watch app.ts \"ok\"\n```\n", 80);
  assert.ok(short.plain[0].startsWith("── bash"));
  assert.ok(short.plain[0].endsWith("⧉ copy"));
  assert.ok(!short.plain.some((l) => l.includes("```")));
  assert.ok(short.raw.some((l) => l.includes(`${SGR_MAP.CMT}# comment`)));
  assert.ok(
    short.raw.some(
      (l) =>
        l.includes(`${SGR_MAP.CMD}node`) &&
        l.includes(`${SGR_MAP.FLG}--watch`) &&
        l.includes(`${SGR_MAP.STR}"ok"`),
    ),
  );

  const tenLines = Array.from({ length: 10 }, (_, i) => `echo line-${i + 1}`).join("\n");
  const numbered = renderPlain(`\`\`\`bash\n${tenLines}\n\`\`\`\n`, 80);
  assert.ok(numbered.plain.some((l) => /^\s*1\s+echo line-1/.test(l)));
  assert.ok(numbered.plain.some((l) => /^10\s+echo line-10/.test(l)));
});

test("tables use double-line header rule, alignment, <br> breaks, rich HTML, fenced art, and smart colors", { skip: !Markdown }, () => {
  const md = [
    "| Suite | Time | Result | Change |",
    "|:------|-----:|:------:|-------:|",
    "| unit<br>fast | 120ms | ✓ | -10% |",
    "| e2e | 2s | failed | +15% |",
  ].join("\n");
  const { raw, plain } = renderPlain(md, 90);
  assert.ok(plain.some((l) => l.includes("╞═") && l.includes("═╪═") && l.includes("═╡")));
  assert.ok(raw.some((l) => l.includes(SGR_MAP.TH) && l.includes(SGR_MAP.TR)));
  assert.ok(raw.some((l) => l.includes(`${SGR_MAP.OK}✓`)));
  assert.ok(raw.some((l) => l.includes(`${SGR_MAP.ERR}failed`)));
  assert.ok(raw.some((l) => l.includes(`${SGR_MAP.OK}-10%`)));
  assert.ok(raw.some((l) => l.includes(`${SGR_MAP.ERR}+15%`)));
  assert.ok(plain.some((l) => l.includes("unit") && !l.includes("<br>")));
  assert.ok(plain.some((l) => l.includes("1 of 2 (50%)")));
  assert.ok(plain.some((l) => l.includes("trend:")));
  // Verify right-aligned Time column
  const e2eRow = plain.find((l) => l.includes("e2e"));
  assert.ok(e2eRow && /│\s+2s │/.test(e2eRow));
  // Verify pi-html link and fenced art
  const btnLine = raw[0];
  assert.ok(btnLine.includes("pi-html:"));
  const htmlMatch = /pi-html:([A-Za-z0-9_-]+)/.exec(btnLine);
  const htmlPayload = JSON.parse(Buffer.from(htmlMatch[1], "base64url").toString("utf8"));
  assert.ok(htmlPayload.html.includes('style="text-align:right"'));
  assert.ok(htmlPayload.text.includes("unit fast") && !htmlPayload.text.includes("<br>"));
  const artMatch = /pi-copy:([A-Za-z0-9_-]+)/g;
  const payloads = [...btnLine.matchAll(artMatch)].map((m) => Buffer.from(m[1], "base64url").toString("utf8"));
  assert.ok(payloads.some((p) => p.startsWith("```\n┌") && p.endsWith("\n```")));
});

test("FramedBox, BarBox, and ClassicToolShell wrap content and forward mouse coordinates", { skip: !FramedBox }, () => {
  const clicks = [];
  const child = (text, tagName) => ({
    invalidate() {},
    render(width) {
      return [`${text}(w=${width})`];
    },
    handleMouse(ev) {
      clicks.push({ tagName, x: ev.x, y: ev.y, width: ev.width, height: ev.height });
      return { handled: true, target: this };
    },
  });

  const framed = new FramedBox(child("hello", "framed"), (s) => `[B]${s}[/B]`, 1);
  const fl = framed.render(20);
  assert.equal(fl.length, 3);
  assert.ok(fl[0].includes("╭──────────────────╮"));
  assert.ok(fl[1].includes("hello(w=16)"));
  assert.ok(fl[2].includes("╰──────────────────╯"));
  assert.equal(framed.handleMouse({ type: "click", button: "left", x: 5, y: 0, width: 20, height: 3 }), undefined);
  assert.ok(framed.handleMouse({ type: "click", button: "left", x: 5, y: 1, width: 20, height: 3 })?.handled);
  assert.deepEqual(clicks.at(-1), { tagName: "framed", x: 3, y: 0, width: 16, height: 1 });

  const bar = new BarBox(child("cmd", "bar"), (s) => s);
  const bl = bar.render(20);
  assert.equal(bl.length, 1);
  assert.ok(bl[0].startsWith("▌ cmd(w=18)"));
  assert.ok(bar.handleMouse({ type: "click", button: "left", x: 4, y: 0, width: 20, height: 1 })?.handled);
  assert.deepEqual(clicks.at(-1), { tagName: "bar", x: 2, y: 0, width: 18, height: 1 });

  const container = {
    children: [child("bash ls", "call"), child("file.ts", "res")],
    invalidate() {},
  };
  const classic = new ClassicToolShell(container, () => "●", (s) => s);
  const cl = classic.render(20);
  assert.equal(cl.length, 2);
  assert.ok(cl[0].startsWith("● bash ls(w=18)"));
  assert.ok(cl[1].startsWith("  ⎿  file.ts(w=15)"));
  classic.handleMouse({ type: "click", button: "left", x: 4, y: 0, width: 20, height: 2 });
  assert.deepEqual(clicks.at(-1), { tagName: "call", x: 2, y: 0, width: 18, height: 1 });
  classic.handleMouse({ type: "click", button: "left", x: 8, y: 1, width: 20, height: 2 });
  assert.deepEqual(clicks.at(-1), { tagName: "res", x: 3, y: 0, width: 15, height: 1 });
});
