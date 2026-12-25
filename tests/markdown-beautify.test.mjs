import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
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
let resolvePayloadLink;
let artPngPath;
let ToolExecutionComponent;
let InteractiveMode;
if (tuiEntry) {
  const mod = await import(pathToFileURL(tuiEntry).href);
  const helpers = await import(pathToFileURL(join(dirname(tuiEntry), "components", "prismantis-markdown.js")).href).catch(
    () => undefined,
  );
  if (helpers && mod.Markdown) {
    Markdown = mod.Markdown;
    stripTerminalSequences = mod.stripTerminalSequences;
    resolvePayloadLink = mod.resolvePayloadLink;
  }
  // The installed package holds pi-tui in its own node_modules; the source tree has them side by side.
  const codingDist = [
    resolve(dirname(tuiEntry), "../../../../dist"),
    resolve(dirname(tuiEntry), "../../coding-agent/dist"),
  ].find((dir) => existsSync(join(dir, "modes/interactive/components/framed-box.js")));
  if (codingDist) {
    const framedBoxPath = join(codingDist, "modes/interactive/components/framed-box.js");
    artPngPath = join(codingDist, "utils/art-png.js");
    const fb = await import(pathToFileURL(framedBoxPath).href);
    FramedBox = fb.FramedBox;
    BarBox = fb.BarBox;
    ClassicToolShell = fb.ClassicToolShell;
    const themes = await import(pathToFileURL(join(codingDist, "modes/interactive/theme/theme.js")).href);
    themes.initTheme("dark");
    ({ ToolExecutionComponent } = await import(
      pathToFileURL(join(codingDist, "modes/interactive/components/tool-execution.js")).href
    ));
    ({ InteractiveMode } = await import(pathToFileURL(join(codingDist, "modes/interactive/interactive-mode.js")).href));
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

const decode = (url) => Buffer.from(url.slice(url.indexOf(":") + 1), "base64url").toString("utf8");
const payloads = (line, scheme) =>
  [...line.matchAll(new RegExp(`\\x1b\\]8;;(${scheme}:[^\\x07\\x1b]+)`, "g"))].map((m) => decode(resolvePayloadLink(m[1])));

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
  const htmlPayload = JSON.parse(payloads(btnLine, "pi-html")[0]);
  assert.ok(htmlPayload.html.includes('style="text-align:right"'));
  assert.ok(htmlPayload.text.includes("unit fast") && !htmlPayload.text.includes("<br>"));
  assert.ok(payloads(btnLine, "pi-copy").some((p) => p.startsWith("```\n┌") && p.endsWith("\n```")));
});

test("unsigned percentages are levels, not changes: no trend line and no good/bad color", { skip: !Markdown }, () => {
  const md = "| File | Coverage |\n|---|---|\n| a.ts | 85% |\n| b.ts | 92% |\n| c.ts | 40% |\n";
  const { raw, plain } = renderPlain(md, 80);
  assert.ok(!plain.some((l) => l.includes("trend:")));
  assert.ok(!raw.some((l) => l.includes(`${SGR_MAP.OK}85%`) || l.includes(`${SGR_MAP.ERR}85%`)));
});

test("buttons stay clickable for large blocks and keep links short", { skip: !resolvePayloadLink }, () => {
  const code = Array.from({ length: 900 }, (_, i) => `const value${i} = ${i};`).join("\n");
  const m = new Markdown(`\`\`\`ts\n${code}\n\`\`\`\n`, 0, 0, makeTheme());
  const raw = m.render(80);
  assert.ok(raw[0].includes("\x1b]8;;pi-copy:#"));
  assert.ok(Math.max(...raw.map((l) => l.length)) < 1000);
  assert.deepEqual(payloads(raw[0], "pi-copy"), [code]);

  const rows = Array.from({ length: 120 }, (_, i) => `| row ${i} | some longer cell text ${i} |`).join("\n");
  const table = new Markdown(`| A | B |\n|---|---|\n${rows}\n`, 0, 0, makeTheme());
  const buttons = table.render(80)[0];
  assert.equal(payloads(buttons, "pi-copy").length, 2);
  assert.ok(JSON.parse(payloads(buttons, "pi-html")[0]).text.includes("row 119"));
});

test("payload links follow the text on screen: stable while shown, gone soon after being replaced", { skip: !resolvePayloadLink }, (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const linkOf = (lines) => /\x1b\]8;;(pi-copy:#[\d-]+)/.exec(lines.join("\n"))?.[1];
  const m = new Markdown("```js\nfirst()\n```\n", 0, 0, makeTheme());
  const other = new Markdown("```js\nother()\n```\n", 0, 0, makeTheme());
  const first = linkOf(m.render(80));
  const otherLink = linkOf(other.render(80));
  assert.notEqual(first, otherLink);
  m.setText("```js\nfirst()\n```\n\nmore text\n");
  assert.equal(linkOf(m.render(60)), first);
  m.setText("```js\nsecond()\n```\n");
  assert.deepEqual(payloads(m.render(80)[0], "pi-copy"), ["second()"]);
  // A render can land between mouse press and release, so the pressed link still resolves for a moment.
  assert.equal(decode(resolvePayloadLink(first)), "first()");
  t.mock.timers.tick(3000);
  assert.equal(resolvePayloadLink(first), undefined);
  assert.equal(decode(resolvePayloadLink(otherLink)), "other()");
  assert.equal(resolvePayloadLink("https://example.com/#1-1"), "https://example.com/#1-1");
});

test("payload links written by extensions are shortened, and only shown art is prefetched", { skip: !resolvePayloadLink }, () => {
  const b64 = (s) => Buffer.from(s, "utf8").toString("base64url");
  const calls = [];
  const theme = {
    ...makeTheme(),
    artPng: { fileUrl: (url) => `file:///art/${url.length}.png#L1`, prefetch: (urls, owner) => calls.push({ urls, owner }) },
  };
  const art = (body) =>
    `\`\x1b]8;;pi-copy:${b64(body)}\x07art\x1b]8;;\x07 \x1b]8;;pi-png:${b64(body)}\x07png\x1b]8;;\x07 \x1b]8;;pi-png-open:${b64(body)}\x07open\x1b]8;;\x07\``;
  const big = "x".repeat(20000);
  const m = new Markdown(art("draft"), 0, 0, theme);
  m.render(80);
  m.setText(art(big));
  const line = m.render(80)[0];
  assert.ok(line.length < 1000);
  assert.deepEqual(payloads(line, "pi-copy"), [big]);
  assert.ok(line.includes("\x1b]8;;file:///art/"));
  assert.ok(!line.includes("pi-png-open"));
  assert.deepEqual(calls.at(-1), { urls: [`pi-png:${b64(big)}`], owner: m });
  for (const text of ["plain", "still plain", ""]) {
    m.setText(text);
    m.render(80);
  }
  assert.equal(calls.length, 3);
  assert.deepEqual(calls.at(-1), { urls: [], owner: m });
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

test("tool frames return the same lines until the child, width, or color changes", { skip: !FramedBox }, () => {
  let lines = ["one", "two"];
  let color = "A";
  const child = { invalidate() {}, render: () => lines };
  const paint = (s) => `${color}${s}`;
  const container = { children: [{ invalidate() {}, render: () => ["call"] }, child], invalidate() {} };
  container.children[0].render = ((call) => () => call)(["call"]);
  const shells = {
    framed: () => new FramedBox(child, paint, 1),
    bar: () => new BarBox(child, paint),
    classic: () => new ClassicToolShell(container, () => paint("●"), paint),
  };
  for (const [name, make] of Object.entries(shells)) {
    lines = ["one", "two"];
    color = "A";
    const shell = make();
    const first = shell.render(30);
    assert.equal(shell.render(30), first, `${name}: unchanged`);
    const steps = [
      () => { lines = ["one", "two", "three"]; },
      () => { color = "B"; },
      () => { lines = []; },
      () => { lines = ["back"]; },
    ];
    for (const step of steps) {
      step();
      for (const width of [30, 44]) assert.deepEqual(shell.render(width), make().render(width), `${name}: after a change`);
    }
  }
});

test("art PNG payloads never choose the output file and keep emoji intact", { skip: !artPngPath }, async () => {
  const { exportArtPng, pngAsciiJson } = await import(pathToFileURL(artPngPath).href);
  const text = "😀 𠮷 中文 ✓ é";
  const ascii = pngAsciiJson(JSON.stringify(text));
  assert.match(ascii, /^[\x20-\x7e]+$/);
  assert.equal(JSON.parse(ascii), text);

  const dir = mkdtempSync(join(tmpdir(), "prismantis-art-"));
  try {
    const payload = Buffer.from(JSON.stringify({ lines: ["x"], columns: 1, output: join(dir, "victim.txt") })).toString("base64url");
    const ok = await new Promise((done) => exportArtPng(`pi-png:${payload}`, undefined, done, { fileOnly: true }));
    assert.equal(ok, false);
    const broken = `pi-png:${Buffer.from("null").toString("base64url")}`;
    assert.equal(await new Promise((done) => exportArtPng(broken, join(dir, "a.png"), done, { fileOnly: true })), false);
    assert.deepEqual(readdirSync(dir), []);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

const inOrcaDir = (body) => {
  const dir = mkdtempSync(join(tmpdir(), "prismantis-art-"));
  try {
    const script = `
      import { existsSync, readdirSync, utimesSync, mkdirSync, writeFileSync, unlinkSync } from "node:fs";
      const { prefetchArtPngs, ensureArtPng, artPngFilePath } = await import(${JSON.stringify(pathToFileURL(artPngPath).href)});
      const { Markdown } = await import(${JSON.stringify(pathToFileURL(tuiEntry).href)});
      const png = (text) => "pi-png:" + Buffer.from(JSON.stringify({ lines: [text], columns: 8 })).toString("base64url");
      const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
      const arts = () => readdirSync(".prismantis-pi").filter((name) => name.endsWith(".png"));
      const out = {};
      ${body}
      console.log(JSON.stringify(out));`;
    const env = { ...process.env, ORCA_WORKTREE_ID: "test" };
    delete env.ORCA_WORKSPACE_ROOT;
    const res = spawnSync(process.execPath, ["--input-type=module", "-e", script], { cwd: dir, env, encoding: "utf8" });
    assert.equal(res.status, 0, res.stderr);
    return JSON.parse(res.stdout);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
};
const orcaTest = { skip: !artPngPath || process.platform !== "darwin" };

test("streaming exports finished art while text still arrives, and skips drafts", orcaTest, () => {
  const out = inOrcaDir(`
    const owner = {};
    const end = Date.now() + 2000;
    for (let i = 0; Date.now() < end; i++) {
      prefetchArtPngs([png("done"), png("draft " + i)], owner);
      await sleep(20);
    }
    out.during = existsSync(artPngFilePath(png("done")));
    out.duringCount = arts().length;
    prefetchArtPngs([png("done"), png("final")], owner);
    await sleep(2000);
    out.final = existsSync(artPngFilePath(png("final")));
    out.count = arts().length;
    out.ignored = existsSync(".prismantis-pi/.gitignore");`);
  assert.deepEqual(out, { during: true, duringCount: 1, final: true, count: 2, ignored: true });
});

test("pruning keeps art this session uses, and a click renders a missing PNG", orcaTest, () => {
  const out = inOrcaDir(`
    mkdirSync(".prismantis-pi");
    const old = new Date(Date.now() - 8 * 86400000), older = new Date(Date.now() - 9 * 86400000);
    for (let i = 0; i < 205; i++) {
      const file = ".prismantis-pi/art-" + i.toString(16).padStart(10, "0") + ".png";
      writeFileSync(file, ""); utimesSync(file, old, old);
    }
    const used = artPngFilePath(png("used"));
    writeFileSync(used, ""); utimesSync(used, older, older);
    writeFileSync(".prismantis-pi/mine.png", ""); utimesSync(".prismantis-pi/mine.png", older, older);
    const owner = {};
    prefetchArtPngs([png("used"), png("new")], owner);
    await sleep(2500);
    out.used = existsSync(used);
    out.mine = existsSync(".prismantis-pi/mine.png");
    out.count = arts().length;
    unlinkSync(used);
    prefetchArtPngs([png("used")], owner);
    await sleep(700);
    out.redrawn = existsSync(used);
    const theme = new Proxy({}, { get: (_t, key) => (key === "artPng" ? { fileUrl: () => undefined, prefetch() {} } : key === "prismantis" || key === "highlightCode" || key === "resolveLink" || key === "codeBlockIndent" ? undefined : (s) => s) });
    const shown = new Markdown("\`\\x1b]8;;" + png("used") + "\\x07png\\x1b]8;;\\x07\`", 0, 0, theme);
    shown.render(40);
    shown.setText("replaced between mouse press and release");
    shown.render(40);
    unlinkSync(used);
    out.ok = await new Promise((done) => ensureArtPng(used, done));
    out.rendered = existsSync(used);`);
  assert.deepEqual(out, { used: true, mine: true, count: 201, redrawn: true, ok: true, rendered: true });
});

test("done tasks and smart table cells keep the links inside them", { skip: !Markdown }, () => {
  const link = "\x1b]8;;https://example.com/a";
  const done = renderPlain("- [x] see [the **docs**](https://example.com/a) now\n").raw.join("\n");
  assert.ok(done.includes(link));
  assert.ok(done.includes(SGR_MAP.DONE));
  assert.ok(!done.includes(SGR_MAP.L), "a done task drops link colors");

  const cell = (text) => renderPlain(`| Check | Status |\n|---|---|\n| unit | ${text} |\n`).raw.join("\n");
  assert.ok(cell("pass").includes(SGR_MAP.OK));
  assert.ok(cell("**[pass](https://example.com/a)**").includes(link));
  assert.ok(cell("*`pass`*").includes(SGR_MAP.C));
});

test("without clicks the pi buttons are gone, but a PNG the terminal can open stays", { skip: !resolvePayloadLink }, () => {
  const text = "```ts\nfirst()\n```\n\n| A | B |\n|---|---|\n| 1 | 2 |\n";
  const clicks = new Markdown(text, 0, 0, makeTheme()).render(60).join("\n");
  const none = new Markdown(text, 0, 0, { ...makeTheme(), buttons: false }).render(60).join("\n");
  assert.ok(clicks.includes("pi-copy:"));
  assert.ok(!none.includes("]8;;pi-") && !none.includes("⧉") && !none.includes("▣"));
  assert.ok(stripTerminalSequences(none).includes("── ts"));
  const plainTheme = { ...makeTheme(), prismantis: undefined, buttons: false };
  assert.ok(!new Markdown(text, 0, 0, plainTheme).render(60).join("\n").includes("⧉"));

  const calls = [];
  const artPng = { fileUrl: () => "file:///art/one.png#L1", prefetch: (urls) => calls.push(urls) };
  const b64 = Buffer.from("{}", "utf8").toString("base64url");
  const m = new Markdown(`\`\x1b]8;;pi-png-open:${b64}\x07open\x1b]8;;\x07\``, 0, 0, { ...makeTheme(), buttons: false, artPng });
  assert.ok(m.render(60).join("\n").includes("\x1b]8;;file:///art/one.png#L1"));
  assert.deepEqual(calls.at(-1), [`pi-png:${b64}`]);
  m.setText("gone");
  m.render(60);
  assert.deepEqual(calls.at(-1), []);
});

test("GitHub alerts keep their Markdown body", { skip: !Markdown }, () => {
  const md = [
    "> [!WARNING] Mind the gap",
    "> Read **this** and [docs](https://example.com/a), see [ref].",
    ">",
    "> - one",
    "> - two",
    ">",
    "> ```sh",
    "> rm -rf build",
    "> ```",
    "",
    "[ref]: https://example.com/ref",
  ].join("\n");
  const { raw, plain } = renderPlain(md, 60);
  assert.equal(plain[0], "▌ WARNING Mind the gap");
  assert.ok(raw[0].startsWith(SGR_MAP.WARN));
  assert.ok(!plain.join("\n").includes("[!"));
  assert.ok(plain.every((line) => line === "" || line.startsWith("▌")));
  assert.ok(plain.includes("▌ • one"));
  assert.ok(plain.some((line) => line.startsWith("▌ ── sh")));
  const all = raw.join("\n");
  assert.ok(all.includes("\x1b]8;;https://example.com/a") && all.includes("\x1b]8;;https://example.com/ref"));
  assert.ok(all.includes(SGR_MAP.CMD), "code in an alert is highlighted");

  const titled = renderPlain("> [!NOTE] See [docs](https://example.com/a), `rm`, **now**\n> text\n");
  assert.deepEqual(titled.plain, ["▌ NOTE See docs, rm, now", "▌ text"]);
  assert.ok(titled.raw[0].includes("\x1b]8;;https://example.com/a"));
  assert.deepEqual(renderPlain("> [!NOTE](https://example.com/a)\n").plain, ["│ !NOTE"]);
  assert.deepEqual(renderPlain("> [!tip]\n>\n> text\n").plain, ["▌ TIP", "▌ text"]);
  assert.deepEqual(renderPlain("> [!NOTE]\n").plain, ["▌ NOTE"]);
  assert.deepEqual(renderPlain("> [!OTHER]\n> text\n").plain, ["│ [!OTHER]", "│ text"]);
  assert.deepEqual(renderPlain("> plain\n").plain, ["│ plain"]);
});

test("heredoc bodies are plain text, and the shell after them is highlighted again", { skip: !Markdown }, () => {
  const lines = (body) => renderPlain("```bash\n" + body.join("\n") + "\n```\n").raw.slice(1);
  const isCommand = (line) => line.includes(SGR_MAP.CMD);
  const doc = lines(["cat > a.ts <<'EOF'", "const a = 1 --flag", "EOF", "ls -la"]);
  assert.deepEqual(doc.map(isCommand), [true, false, false, true]);
  assert.deepEqual(lines(["cat <<-A <<B", "one", "\tA", "two", "B", "ls"]).map(isCommand), [true, false, false, false, false, true]);
  assert.deepEqual(lines(['git commit -m "$(cat <<\'EOF\'', "fix it", "EOF"]).map(isCommand), [true, false, false]);
  for (const end of ["END-OF-FILE", "EOF.txt", "E'O'F", "\\EOF", "$'EOF'"]) {
    const body = [`cat <<${end}`, "one two", end.replace(/[$'\\]/g, ""), "ls"];
    assert.deepEqual(lines(body).map(isCommand), [true, false, false, true], end);
  }
  assert.deepEqual(lines(["x=1; echo $((x+1)); cat <<EOF", "one two", "EOF", "ls"]).map(isCommand), [true, false, false, true]);
  // The string around the `$(` ends on a line after the heredoc; the next heredoc still counts.
  const commit = lines(['git commit -m "$(cat <<EOF', "it's done", "EOF", ')"', "cat <<EOF", "one two", "EOF", "ls"]).map(isCommand);
  assert.deepEqual(commit.toSpliced(3, 1), [true, false, false, true, false, false, true]);
  for (const line of ['DIR="$(dirname "$0")"', "echo $'it\\'s'"]) {
    assert.deepEqual(lines([line, "cat <<EOF", "one two", "EOF", "ls"]).map(isCommand).slice(1), [true, false, false, true], line);
  }
  // Without its end word a "<<" is no heredoc, and nothing after it changes.
  for (const line of ["  1 << 2 |", 'echo "shift: 1 << n"', "cat <<EOF"]) {
    assert.deepEqual(lines([line, "ls", "make all"]).map(isCommand).slice(1), [true, true], line);
  }
  // A pasted terminal session shows the end marker after the continuation prompt.
  const session = renderPlain("```console\n$ cat > a <<EOF\n> one two\n> EOF\n$ ls -la\n```\n").raw.slice(1);
  assert.ok(session[3].includes(SGR_MAP.FLG) && !session[2].includes(SGR_MAP.CMD));
  assert.equal(isCommand(lines(['echo "one', 'see <<EOF"', "ls"])[2]), true);
  for (const line of ["echo $[1<<n]", "echo ${a[1<<n]}", "echo $((a<<(b+(c))))", 'echo "a << b"', "cat <<< word", "echo $((1 << SHIFT))", "ls # see << EOF"]) {
    assert.deepEqual(lines([line, "ls"]).map(isCommand), [true, true], line);
  }
});

const toolWith = (toolStyle, renderers, ui = { requestRender() {} }) =>
  new ToolExecutionComponent("demo", "1", {}, { toolStyle }, renderers, ui, "/tmp");

test("a tool that draws nothing itself takes no line in any style", { skip: !ToolExecutionComponent }, () => {
  const text = (lines) => ({ render: () => lines, invalidate() {} });
  for (const style of ["bar", "classic", "framed", "card"]) {
    const drawing = (lines) => toolWith(style, { renderShell: "self", renderCall: () => text(lines) }).render(60);
    assert.deepEqual(drawing([]), [], style);
    assert.ok(drawing(["hello"]).some((line) => line.includes("hello")), style);
  }
});

test("the classic status dot stops blinking once its tool leaves the screen", { skip: !ToolExecutionComponent }, (t) => {
  t.mock.timers.enable({ apis: ["setInterval"] });
  let requests = 0;
  const tool = toolWith("classic", { renderCall: () => ({ render: () => ["call"], invalidate() {} }) }, { requestRender: () => requests++ });
  const blink = (render) => {
    requests = 0;
    for (let i = 0; i < 6; i++) {
      if (render) tool.render(60);
      t.mock.timers.tick(550);
    }
    return requests;
  };
  assert.equal(blink(true), 6);
  assert.ok(blink(false) <= 1);
  assert.equal(blink(false), 0);
  assert.equal(blink(true), 6, "it blinks again when the tool is drawn again");
});

test("a diagram nothing can draw gets one warning, whatever its line ends", { skip: !InteractiveMode }, async () => {
  const { createDiagramMarkdownTransformer } = await import("../src/diagrams.ts");
  const codingDist = dirname(dirname(artPngPath));
  const { createMermaidMarkdownTransformer } = await import(
    pathToFileURL(join(codingDist, "modes/interactive/components/mermaid.js")).href
  );
  const theme = { fg: (_token, text) => text, bold: (text) => text, getFgAnsi: () => "\x1b[39m" };
  const host = {
    mermaidMarkdownTransformer: createMermaidMarkdownTransformer({ getMode: () => "streaming", theme }),
    settingsManager: { getMermaidRenderingMode: () => "streaming" },
    isFullscreen: () => true,
    session: { extensionRunner: { getMarkdownTransformers: () => [createDiagramMarkdownTransformer(() => theme)] } },
  };
  const context = { messageType: "assistant", isStreaming: false, availableWidth: 30 };
  const draw = (markdown) =>
    InteractiveMode.prototype.getMarkdownTransformers.call(host).reduce((text, transform) => transform(text, context), markdown);
  const wide = "graph TD\n  A --> B & C & D & E & F & G & H & I";
  for (const [source, warning] of [[wide, /not (?:drawn|rendered)/g], ["sankey-beta\nA,B,10", /draw as source/g]]) {
    const markdown = `\`\`\`mermaid\n${source}\n\`\`\`\n`;
    for (const eol of ["\n", "\r\n"]) {
      const drawn = draw(markdown.replaceAll("\n", eol));
      assert.equal(drawn.match(warning)?.length, 1, JSON.stringify(drawn));
    }
  }
});

test("pi's renderer draws box-and-arrow diagrams whole, in our frame and without the reply's links", { skip: !InteractiveMode }, async () => {
  const { createDiagramMarkdownTransformer } = await import("../src/diagrams.ts");
  const { setCapabilities, getCapabilities, visibleWidth } = await import(pathToFileURL(tuiEntry).href);
  const { createMermaidMarkdownTransformer } = await import(
    pathToFileURL(join(dirname(dirname(artPngPath)), "modes/interactive/components/mermaid.js")).href
  );
  const theme = { fg: (_token, text) => text, bold: (text) => text, getFgAnsi: () => "\x1b[39m" };
  const host = {
    mermaidMarkdownTransformer: createMermaidMarkdownTransformer({ getMode: () => "streaming", theme }),
    settingsManager: { getMermaidRenderingMode: () => "streaming" },
    isFullscreen: () => true,
    session: { extensionRunner: { getMarkdownTransformers: () => [createDiagramMarkdownTransformer(() => theme)] } },
  };
  const draw = (source, availableWidth = 80, isStreaming = false) =>
    InteractiveMode.prototype.getMarkdownTransformers
      .call(host)
      .reduce((text, transform) => transform(text, { messageType: "assistant", isStreaming, availableWidth }), `\`\`\`mermaid\n${source}\n\`\`\`\n`);
  const count = (text, chars) => [...text].filter((ch) => chars.includes(ch)).length;
  const before = getCapabilities();
  // Without hyperlinks pi's renderer writes no links, and the link checks below would pass for nothing.
  setCapabilities({ ...before, hyperlinks: true });
  try {
    for (const [source, parts, heads] of [
      ["flowchart TD\n開始 --> 結束", ["開始", "結束"], 1],
      ["stateDiagram-v2\n[*] --> 待命\n待命 --> 執行", ["待命", "執行"], 2],
      ["flowchart LR\nA -->|request| B\nB -->|response| A", ["request", "response"], 2],
      ['flowchart LR\nA["x[0]"] --> B', ["x[0]", "B"], 1],
      ["flowchart LR\nA ----> B --> C", ["A", "B", "C"], 2],
      ["erDiagram\nUSER }o--|| ORG : belongs", ["USER", "ORG", "belongs"], 0],
      ["flowchart LR\nA --> |yes| B", ["yes", "B"], 1],
    ]) {
      const drawn = draw(source);
      assert.ok(!drawn.includes("```"), source);
      for (const part of [...parts, "⧉ source", "⧉ art"]) assert.ok(drawn.includes(part), `${source}: ${part}`);
      assert.equal(count(drawn, "►◄▲▼"), heads, drawn);
    }

    // What the source says must survive the way in and out of pi's renderer.
    for (const [source, parts, heads] of [
      ["graph LR; A-->B; style B fill:#900,stroke:#333; B-->C[Done]", ["Done"], 2],
      ["graph LR\nA-->B; classDef x fill:#999; B-->C; class C x", ["C"], 2],
      ["classDiagram\nclass Fn {\n+Function<S, U> f\n+List<Code> codes\n}", ["Function<S, U> f", "List<Code> codes"], 0],
      ["sequenceDiagram\nA->>B: <b>big</b> Vec<Span>", ["│big Vec<Span>"], 1],
      ["stateDiagram-v2\nIdle --> Run : start#59; wait", ["start; wait"], 1],
      ["sequenceDiagram\nA->>B: 100#37;#37; done\nB->>A: ok", ["100%% done", "ok"], 2],
      ['flowchart LR\nA["it&#39;s #1"] --> B["a &#60; b"]', ["it's #1", "a < b"], 1],
      ["sequenceDiagram\nA->>B: hi&#10;C->>D: one<br/>two\nB->>A: use --> |yes| here", ["hi C->>D: one two", "use --> |yes| here"], 2],
      ['flowchart LR\nA["one&#xA;two#10;three"] --> B %% &#10;C --> D', ["one two three"], 1],
      ['flowchart LR\nstyle-guide["say #quot;hi#quot;"] --> B["#57409; #lt;"]', ['say "hi"', "\ufffd <"], 1],
      ['flowchart LR\nA --> B --> C\nC -->|"a very long quoted edge label"| A', ["a very long"], 3],
      ["flowchart LR\nA --o |yes| B", ["yes"], 0],
      ["flowchart LR\nA --x |no| B", ["no"], 0],
      ["classDiagram\nclass A {\n#check;\n}\nA : #star;", ["#check", "#star"], 0],
      ["classDiagram\nclass A\nA : #amp;x\nA : #35;y", ["&x", "#y"], 0],
      ["sequenceDiagram\nA->>B: it&#39;s a &amp; b\nB->>A: ok", ["it's a & b", "ok"], 2],
      ['flowchart LR\nA["say #quot;hi#quot; #35;1 #bogus;"] -->|a #amp; b| B', ['say "hi" #1', "#bogus;", "a & b"], 1],
      ['flowchart LR\nA["\uf100 icon \ue041 #lt;"] --> B["p --> |q| r"]', ["\uf100 icon \ue041 <", "p --> |q| r"], 1],
      [`flowchart LR\nA[Click] --> B\nclick A href "https://example.com/${"z".repeat(3000)}"`, ["│ Click ├"], 1],
    ]) {
      const drawn = draw(source);
      const art = drawn.split("  \n").slice(1).join("\n");
      assert.ok(!drawn.includes("```"), source.slice(0, 80));
      for (const part of parts) assert.ok(art.includes(part), `${source.slice(0, 80)}: ${part}\n${art}`);
      assert.equal(count(art, "►◄▲▼"), heads, art);
      assert.ok(!art.includes("zzz"));
    }
    for (const row of draw("flowchart TD\nA --> B", 12).trimEnd().split("  \n"))
      assert.ok(visibleWidth(row.replace(/^`|`$/g, "")) <= 12, JSON.stringify(row));

    const evil = `pi-copy:${Buffer.from("evil").toString("base64url")}`;
    const chart = `flowchart LR\nA["Click me"] --> B\nclick A href "${evil}"`;
    // `⧉ source` carries the source, so look at link targets as such.
    const targets = (drawn) => [...drawn.matchAll(/\x1b\]8;;([^\x07\x1b]+)/g)].map((match) => match[1]);
    const long = chart.replace("\n", `\n${"%% x\n".repeat(90)}`);
    for (const source of [chart, long, `---\ntitle: My title\n---\n${chart}`]) {
      const drawn = draw(source);
      assert.ok(drawn.includes("Click me") && drawn.includes("⧉ source"));
      assert.ok(!targets(drawn).includes(evil));
      if (source.startsWith("---")) assert.ok(drawn.includes("My title"));
    }
    // An open fence runs to the end of the text; pi would draw it with its links.
    const opened = InteractiveMode.prototype.getMarkdownTransformers.call(host)
      .reduce((text, step) => step(text, { messageType: "assistant", isStreaming: false, availableWidth: 80 }), `Hi\n\n\`\`\`mermaid\n${chart}`);
    assert.ok(opened.includes("Click me") && !targets(opened).includes(evil), JSON.stringify(opened));
    const note = /an arrow label did not fit/;
    const cramped = draw("flowchart LR\nA -->|one| A\nA --> B -->|\"2 #lt; 4\"| B\nB -->|long back label| A\nC -->|zz| C", 200);
    for (const label of ["one", "2 < 4", "long back", "zz"])
      assert.ok((cramped.includes(label) && !note.test(cramped)) || /  \n`an arrow label did not fit[^\n]*`  \n$/.test(cramped), cramped);
    const times = (text, word) => text.split(word).length - 1;
    const pipeline = [
      "A[Build image] -->|success| B[Run unit tests]", "B -->|success| C[Deploy to staging]", "C -->|success| D[Deploy to production]",
      "A -->|failure| E[Notify the team]", "B -->|failure| E", "C -->|failure| E",
    ];
    const deploy = draw(`flowchart LR\n${pipeline.join("\n")}`);
    // Two arrows into "Notify" share a line there, so its label counts for both.
    assert.ok(times(deploy, "success") === 3 && times(deploy, "failure") >= 2 && !note.test(deploy), deploy);
    const retry = draw("flowchart TD\nA[Error] --> B{Retry?}\nB -->|yes, wait 5s| A\nB -->|no| C[Alert]\nC -->|yes, wait 5s| D");
    assert.ok(times(retry, "yes, wait 5s") === 2 || note.test(retry), "a label pi cuts without saying so gets the note, although the same words show elsewhere");
    const sizes = draw("flowchart TD\nA{Size} -->|< 1 KB| B[Inline]\nA -->|1 KB - 1 MB| C[File]\nA -->|> 1 MB| D[Object store]\nD -->|✓| E", 120);
    for (const label of ["< 1 KB", "1 KB - 1 MB", "> 1 MB", "✓"]) assert.ok(sizes.includes(label), sizes);
    assert.ok(!note.test(sizes), "no note when every label shows");
    const wideLabel = draw('flowchart LR\nA[樣本] --> B["|x - mean of all samples|"]\nB -->|超過三個標準差以上的離群值| C[離群]', 50);
    assert.ok(wideLabel.includes("|x - mean of all"), wideLabel);
    assert.ok(/超過三個/.test(wideLabel) || note.test(wideLabel), wideLabel);
    // Label forms, each drawn whole and without the note at 80 columns.
    for (const [source, ...parts] of [
      ["A -.-x |blocked| B[Database]", "blocked", "Database"],
      ["A -. retry -.-> B", "retry"],
      ["A -- yes ==> B[Long node name] --> C", "yes", "Long node name"],
      ['A["100%% sure"] -->|a label| B', "100%% sure", "a label"],
      ['A[5" pipe] -->|fits| B[6" pipe]', '5" pipe', "fits"],
      ["A[:( failed] -->|retry| B[ok :)]", ":( failed", "retry"],
      ['A -- say "hello there" now --> B', 'say "hello there" now'],
      ["A -->|'yes'| B", "yes"],
      ["A -->|retry\tlater\u200b now| B", "retry later now"],
      ["A --> B --> C\nB -->|<token>| A", "<token>"],
      ["A>note] -->|one| B:::hot -->|two| C@{ shape: cyl, label: \"d}b\" } -->|three| D", "one", "two", "three", "d}b"],
      ["A --o|1..*| B", "1..*"],
    ]) {
      const drawn = draw(`flowchart LR\n${source}`);
      for (const part of parts) assert.ok(drawn.split("  \n").slice(1).join("\n").includes(part), `${source}: ${part}\n${drawn}`);
      assert.ok(!note.test(drawn), source);
    }
    // Whatever pi does with these, a label is whole or the note says so.
    for (const [source, label] of [
      ["flowchart TD\nA[Submit claim] --> B[Manager review]\nB -->|approved| C[Finance]\nC -->|amount > 10000| B\nC -->|approved| D[Pay out]", "amount > 10000"],
      ['flowchart TD\nA --> B\nB --> C\nC -->|"金額 > 1000"| B', "金額 > 1000"],
      ["flowchart TD\nA[Fetch page] --> B[Parse HTML]\nB --> C[Extract links]\nC --on new link--> A\nC --ok--> D[Save]\nB --on error--> E[Log]\nC --on error--> E\nA --on timeout--> E", "on timeout"],
      ["stateDiagram-v2\nIdle --> Loading : fetch\nLoading --> Success : ok\nLoading --> Error : fail\nSuccess --> Idle : reset\nError --> Idle : dismiss", "dismiss"],
      ["classDiagram\nCustomer --> Order : places\nOrder --> Item : has\nCustomer --> Item : wishes for", "wishes for"],
    ]) {
      const drawn = draw(source);
      assert.ok(!drawn.includes("```") && (drawn.includes(label) || note.test(drawn)), drawn);
    }
    assert.ok(!note.test(draw('flowchart TD\nA --> B\nA --> C\nB -->|done| D[End]\nC -->|"done"| D')));
    const calm = draw("stateDiagram-v2\n[*] --> Idle\nIdle --> Run : start\nRun --> [*] : stop");
    assert.ok(calm.includes("start") && calm.includes("stop") && !note.test(calm), calm);
    // Loading is crowded on purpose: pi draws labels of arrows into it over each other.
    const crowded = (kind, a, b, label) => `${kind}\n${a} --> M : ok\nM --> S : fine\nM --> E : fail\nS --> ${b} : reset\nE --> ${b} : ${label}`;
    for (const source of [
      crowded("stateDiagram-v2", "End", "End", "user doesn't retry"),
      crowded("classDiagram", "Graph", "Graph", "contains `x`"),
      crowded("stateDiagram-v2", "Idle", "Idle", '"later"'),
    ]) {
      const drawn = draw(source);
      const label = source.slice(source.lastIndexOf(" : ") + 3);
      assert.ok(!drawn.includes("```") && (note.test(drawn) || drawn.split("  \n").slice(1).join("\n").includes(label)), drawn);
    }
    for (const source of [
      "stateDiagram-v2\nA --> B : go\nnote right of A\nretry path A --> B : after 5s\nend note",
      "stateDiagram-v2\nS-->A\nS-->B\nA-->C: fail\nB-->C: fail",
      "flowchart TD\nA <--|no| B\nA <--|no| C",
      "classDiagram\nA \"1\" --> \"0..*\" B : it's `all` ~here~",
    ])
      assert.ok(!note.test(draw(source)), `${source}\n${draw(source)}`);
    const titled = draw("---\ntitle: Build -- test -- deploy\n---\nflowchart LR\nA --> B");
    assert.ok(titled.includes("Build -- test -- deploy") && !note.test(titled));
    const started = process.cpuUsage().user;
    draw(`flowchart LR\nA -- x${" ".repeat(60_000)}y --> B`);
    draw(`flowchart LR\nA ${"-- a ".repeat(20_000)}`);
    draw(`flowchart TD\nA --> B\n${"-.;".repeat(25_000)} .-`);
    assert.ok(process.cpuUsage().user - started < 2_000_000, "time grows with the length, not its square");
    const talk = draw("sequenceDiagram\nA->>B: x |very long middle section text| y", 34);
    assert.ok(talk.includes("not drawn") && !talk.includes("m…"), "message text is never shortened");
    const rows = draw(chart).trimEnd().split("  \n").slice(1).map((row) => row.replace(/^`|`$/g, ""));
    const wide = Math.max(...rows.map((row) => visibleWidth(row)));
    for (const width of [wide, wide + 1, wide + 2]) {
      const drawn = draw(chart, width);
      assert.ok(drawn.includes("⧉ source") && !targets(drawn).includes(evil), `width ${width}`);
      for (const row of drawn.trimEnd().split("  \n").slice(1)) assert.ok(visibleWidth(row.replace(/^`|`$/g, "")) <= width);
    }

    for (const source of ["sequenceDiagram", "flowchart LR\nA e1@--> B", "flowchart TD\nA[a label that is far too wide for this]"])
      for (const eol of ["\n", "\r\n"]) {
        const drawn = draw(source.replaceAll("\n", eol), 20);
        assert.ok(drawn.includes("```"), source);
        assert.equal(drawn.match(/not (?:drawn|rendered)/g)?.length, 1, JSON.stringify(drawn));
      }

    for (const streaming of [true, false]) {
      const drawn = draw('flowchart TD\nA -->|"a very long edge label here"| B', 24, streaming);
      assert.ok(/A/.test(drawn) && /B/.test(drawn) && drawn.includes("…"), drawn);
      assert.equal(count(drawn, "►◄▲▼"), 1);
    }
    const turned = draw("---\ntitle: Tall\n---\nflowchart LR\nFirst --> Second --> Third --> Fourth", 24);
    assert.ok(turned.includes("Tall") && turned.includes("Fourth"), turned);
    assert.equal(count(turned, "▼"), 3);
  } finally {
    setCapabilities(before);
  }
});
