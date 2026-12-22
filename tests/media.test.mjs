import test from "node:test"
import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { homedir, tmpdir } from "node:os"
import { delimiter, join, resolve } from "node:path"
import { pathToFileURL } from "node:url"
import {
  buildGoogleRequest,
  buildOpenAiAudioRequest,
  detectMediaFromBytes,
  googleMimeType,
  MAX_INLINE_MEDIA_BYTES,
  openAiMimeType,
  readMedia,
  resolveMediaPath,
  selectMediaTarget,
} from "../src/media.ts"
import prismantis from "../extensions/prismantis.ts"

const makeRegistry = (entries = []) => {
  const map = new Map(entries.map((e) => [`${e.provider}/${e.id}`, e]))
  return {
    find: (provider, id) => map.get(`${provider}/${id}`),
    hasConfiguredAuth: (model) => Boolean(map.get(`${model.provider}/${model.id}`)?.authed ?? true),
    getApiKeyAndHeaders: async (model) => {
      const entry = map.get(`${model.provider}/${model.id}`)
      if (!entry?.auth) return { ok: false, error: `No auth for ${model.provider}` }
      return entry.auth
    },
  }
}

const fakeJwt = (accountId) => {
  const head = Buffer.from(JSON.stringify({ alg: "none" })).toString("base64url")
  const body = Buffer.from(JSON.stringify({ "https://api.openai.com/auth": { chatgpt_account_id: accountId } })).toString("base64url")
  return `${head}.${body}.sig`
}

test("detectMediaFromBytes identifies common audio and video containers", () => {
  assert.deepEqual(detectMediaFromBytes(Buffer.from("RIFF\x00\x00\x00\x00WAVEfmt ")), { kind: "audio", mimeType: "audio/wav" })
  assert.deepEqual(detectMediaFromBytes(Buffer.from("RIFF\x00\x00\x00\x00AVI LIST")), { kind: "video", mimeType: "video/avi" })
  assert.deepEqual(detectMediaFromBytes(Buffer.from("ID3\x03\x00\x00")), { kind: "audio", mimeType: "audio/mpeg" })
  assert.deepEqual(detectMediaFromBytes(Buffer.from([0xff, 0xfb, 0x90, 0x00])), { kind: "audio", mimeType: "audio/mpeg" })
  assert.deepEqual(detectMediaFromBytes(Buffer.from([0xff, 0xf1, 0x50, 0x80])), { kind: "audio", mimeType: "audio/aac" })
  assert.deepEqual(detectMediaFromBytes(Buffer.from("fLaC\x00\x00\x00\x22")), { kind: "audio", mimeType: "audio/flac" })
  assert.deepEqual(detectMediaFromBytes(Buffer.from("OggS\x00\x02")), { kind: "audio", mimeType: "audio/ogg" })
  assert.deepEqual(detectMediaFromBytes(Buffer.from("FORM\x00\x00\x00\x00AIFF")), { kind: "audio", mimeType: "audio/aiff" })
  assert.deepEqual(detectMediaFromBytes(Buffer.from("\x00\x00\x00\x18ftypM4A ")), { kind: "audio", mimeType: "audio/mp4" })
  assert.deepEqual(detectMediaFromBytes(Buffer.from("\x00\x00\x00\x18ftypisom")), { kind: "video", mimeType: "video/mp4" })
  assert.deepEqual(detectMediaFromBytes(Buffer.from("\x00\x00\x00\x14ftypqt  ")), { kind: "video", mimeType: "video/mov" })
  assert.deepEqual(detectMediaFromBytes(Buffer.from("\x00\x00\x00\x18ftyp3gp4")), { kind: "video", mimeType: "video/3gpp" })
  assert.deepEqual(detectMediaFromBytes(Buffer.from([0x1a, 0x45, 0xdf, 0xa3])), { kind: "video", mimeType: "video/webm" })
  assert.deepEqual(detectMediaFromBytes(Buffer.from([0x1a, 0x45, 0xdf, 0xa3]), "note.weba"), { kind: "audio", mimeType: "audio/webm" })
  assert.deepEqual(detectMediaFromBytes(Buffer.from("FLV\x01")), { kind: "video", mimeType: "video/x-flv" })
  assert.deepEqual(detectMediaFromBytes(Buffer.from("unknown"), "clip.mp4"), { kind: "video", mimeType: "video/mp4" })
  assert.equal(detectMediaFromBytes(Buffer.from("hello world"), "notes.txt"), undefined)
})

test("mime normalization maps mp3/mpeg per provider", () => {
  assert.equal(googleMimeType("audio/mpeg"), "audio/mp3")
  assert.equal(googleMimeType("audio/wav"), "audio/wav")
  assert.equal(openAiMimeType("audio/mp3"), "audio/mpeg")
  assert.equal(openAiMimeType("audio/wav"), "audio/wav")
})

test("selectMediaTarget routes video to google and audio across google/codex", () => {
  const reg = makeRegistry([
    { provider: "google-ai-ultra", id: "gemini-4-helium", authed: true },
    { provider: "openai-codex", id: "gpt-6.3-astra", authed: true },
    { provider: "openai-codex", id: "gpt-6.2-astra", authed: true },
  ])
  assert.equal(selectMediaTarget(reg, "video", "auto").model.id, "gemini-4-helium")
  assert.throws(() => selectMediaTarget(reg, "video", "openai-codex"), /does not support inline video/i)
  assert.throws(() => selectMediaTarget(reg, "audio", "openai-codex", "gpt-6.2-astra"), /only supported on gpt-6\.3-astra/i)
  assert.equal(
    selectMediaTarget(reg, "audio", "auto", undefined, { provider: "openai-codex", id: "gpt-6.3-astra" }).provider,
    "openai-codex",
  )
  assert.equal(selectMediaTarget(reg, "audio", "auto").provider, "google-ai-ultra")

  const codexOnly = makeRegistry([{ provider: "openai-codex", id: "gpt-6.3-astra", authed: true }])
  assert.equal(selectMediaTarget(codexOnly, "audio", "auto").provider, "openai-codex")
  assert.throws(() => selectMediaTarget(codexOnly, "video", "auto"), /google-ai-ultra/i)

  // Regression: explicit Gemini model in auto mode must NOT route to OpenAI or throw OpenAI-only error.
  assert.equal(
    selectMediaTarget(reg, "audio", "auto", "gemini-4-helium", { provider: "openai-codex", id: "gpt-6.3-astra" }).provider,
    "google-ai-ultra",
  )
  assert.throws(
    () => selectMediaTarget(codexOnly, "audio", "auto", "gemini-4-helium"),
    /gemini-4-helium.*not authenticated or not supported/i,
  )
  assert.equal(detectMediaFromBytes(Buffer.from([0xff, 0xe0])), undefined)
})

test("readMedia rejects non-SSE 200 body, auth.ok=false, and empty files", async () => {
  const reg = makeRegistry([
    {
      provider: "google-ai-ultra",
      id: "gemini-4-helium",
      auth: { ok: false, apiKey: "stale", error: "expired token" },
    },
  ])
  await assert.rejects(
    () =>
      readMedia({ path: "clip.mp4" }, "/work", reg, undefined, undefined, {
        exists: () => true,
        statSize: () => 100,
        readHeader: () => Buffer.from("\x00\x00\x00\x18ftypisom"),
        readFile: () => Buffer.from("VIDEO"),
      }),
    /expired token/i,
  )
  const okReg = makeRegistry([
    { provider: "google-ai-ultra", id: "gemini-4-helium", auth: { ok: true, apiKey: "tok" } },
  ])
  await assert.rejects(
    () =>
      readMedia({ path: "clip.mp4" }, "/work", okReg, undefined, undefined, {
        exists: () => true,
        statSize: () => 100,
        readHeader: () => Buffer.from("\x00\x00\x00\x18ftypisom"),
        readFile: () => Buffer.from("VIDEO"),
        fetchFn: async () => new Response("<html>oops</html>", { status: 200 }),
      }),
    /non-SSE/i,
  )
  await assert.rejects(
    () =>
      readMedia({ path: "empty.mp4" }, "/work", okReg, undefined, undefined, {
        exists: () => true,
        statSize: () => 0,
      }),
    /empty/i,
  )
})

test("request builders emit exact live-verified wire shapes", () => {
  const gReq = buildGoogleRequest("gemini-4-helium", { kind: "video", mimeType: "video/mp4" }, "AAA", "desc", "agentic")
  assert.equal(gReq.model, "gemini-4-helium")
  assert.deepEqual(gReq.input[0].content[0], {
    type: "video",
    data: "AAA",
    mime_type: "video/mp4",
    processing: "agentic",
  })

  const oReq = buildOpenAiAudioRequest("gpt-6.3-astra", "audio/mp3", "BBB", "listen")
  assert.deepEqual(oReq.input[0].content[0], {
    type: "input_audio",
    audio_url: "data:audio/mpeg;base64,BBB",
  })
  assert.equal("input_audio" in oReq.input[0].content[0], false)
})

test("readMedia parses Google SSE including processing_call steps and only reads header for sniff", async () => {
  let readFullCount = 0
  let capturedUrl = ""
  let capturedBody = null
  const reg = makeRegistry([
    {
      provider: "google-ai-ultra",
      id: "gemini-4-helium",
      baseUrl: "https://generativelanguage.googleapis.com/v1beta",
      auth: { ok: true, headers: { Authorization: "Bearer test-token" } },
    },
  ])
  const sse = [
    `data: ${JSON.stringify({ event_type: "step.start", index: 0, step: { type: "processing_call", id: "p1" } })}`,
    `data: ${JSON.stringify({ event_type: "step.start", index: 1, step: { type: "model_output" } })}`,
    `data: ${JSON.stringify({ event_type: "step.delta", index: 1, delta: { type: "text", text: "Red then blue." } })}`,
    `data: ${JSON.stringify({ event_type: "interaction.completed", interaction: { status: "completed", usage: { total_input_tokens: 200, total_output_tokens: 10, total_thought_tokens: 5 } } })}`,
    "data: [DONE]",
  ].join("\n")

  const result = await readMedia(
    { path: "clip.mp4", processing: "agentic", prompt: "colors?" },
    "/work",
    reg,
    undefined,
    undefined,
    {
      exists: () => true,
      statSize: () => 1234,
      readHeader: () => Buffer.from("\x00\x00\x00\x18ftypisom"),
      readFile: () => {
        readFullCount++
        return Buffer.from("VIDEO")
      },
      fetchFn: async (url, init) => {
        capturedUrl = String(url)
        capturedBody = JSON.parse(String(init.body))
        return new Response(sse, { status: 200 })
      },
    },
  )
  assert.equal(readFullCount, 1)
  assert.equal(capturedUrl, "https://generativelanguage.googleapis.com/v1beta/interactions:createPerUserQuota")
  assert.equal(capturedBody.input[0].content[0].processing, "agentic")
  assert.equal(result.text, "Red then blue.")
  assert.equal(result.details.agenticSteps, 1)
  assert.deepEqual(result.details.usage, { input: 200, output: 10, thought: 5 })
})

test("readMedia sends OpenAI Codex audio_url with chatgpt-account-id header", async () => {
  let capturedHeaders = null
  let capturedBody = null
  const jwt = fakeJwt("acct-test-123")
  const reg = makeRegistry([
    {
      provider: "openai-codex",
      id: "gpt-6.3-astra",
      baseUrl: "https://chatgpt.com/backend-api",
      auth: { ok: true, apiKey: jwt },
    },
  ])
  const sse = [
    `data: ${JSON.stringify({ type: "response.output_text.delta", delta: "A pure tone." })}`,
    `data: ${JSON.stringify({ type: "response.completed", response: { status: "completed", usage: { input_tokens: 50, output_tokens: 5 } } })}`,
    "data: [DONE]",
  ].join("\n")

  const result = await readMedia(
    { path: "tone.mp3", provider: "openai-codex" },
    "/work",
    reg,
    undefined,
    undefined,
    {
      exists: () => true,
      statSize: () => 500,
      readHeader: () => Buffer.from("ID3\x03\x00\x00"),
      readFile: () => Buffer.from("AUDIO"),
      fetchFn: async (_url, init) => {
        capturedHeaders = init.headers
        capturedBody = JSON.parse(String(init.body))
        return new Response(sse, { status: 200 })
      },
    },
  )
  assert.equal(capturedHeaders["chatgpt-account-id"], "acct-test-123")
  assert.equal(capturedBody.input[0].content[0].type, "input_audio")
  assert.equal(capturedBody.input[0].content[0].audio_url, `data:audio/mpeg;base64,${Buffer.from("AUDIO").toString("base64")}`)
  assert.equal(result.text, "A pure tone.")
})

test("readMedia fails clearly without ffmpeg when oversized or trimmed (without full file read)", async () => {
  let readFullCalled = false
  const reg = makeRegistry([{ provider: "google-ai-ultra", id: "gemini-4-helium", auth: { ok: true, apiKey: "tok" } }])
  await assert.rejects(
    () =>
      readMedia({ path: "big.mp4" }, "/work", reg, undefined, undefined, {
        exists: () => true,
        statSize: () => MAX_INLINE_MEDIA_BYTES + 1024,
        readHeader: () => Buffer.from("\x00\x00\x00\x18ftypisom"),
        readFile: () => {
          readFullCalled = true
          return Buffer.alloc(0)
        },
        hasFfmpeg: () => false,
      }),
    /ffmpeg is required/i,
  )
  assert.equal(readFullCalled, false)
})

const sseOf = (...events) => events.map((e) => `data: ${JSON.stringify(e)}`).join("\n")

const askWith = (provider, sse) => {
  const google = provider === "google-ai-ultra"
  const reg = makeRegistry([{ provider, id: google ? "gemini-4-helium" : "gpt-6.3-astra", auth: { ok: true, apiKey: "tok" } }])
  return readMedia({ path: "a.mp3", provider }, "/work", reg, undefined, undefined, {
    exists: () => true,
    statSize: () => 500,
    readHeader: () => Buffer.from("ID3\x03\x00\x00"),
    readFile: () => Buffer.from("AUDIO"),
    fetchFn: async () => new Response(sse, { status: 200 }),
  })
}

test("readMedia rejects a stream that closes early and marks a truncated answer", async () => {
  const gText = { event_type: "step.delta", delta: { type: "text", text: "The speaker says that" } }
  const oText = { type: "response.output_text.delta", delta: "The speaker says that" }
  await assert.rejects(() => askWith("google-ai-ultra", sseOf(gText)), /ended before interaction\.completed/)
  await assert.rejects(() => askWith("openai-codex", sseOf(oText)), /ended before response\.completed/)

  const google = await askWith("google-ai-ultra", sseOf(gText, { event_type: "interaction.completed", interaction: { status: "incomplete" } }))
  const openai = await askWith("openai-codex", sseOf(oText, { type: "response.incomplete", response: { status: "incomplete" } }))
  for (const result of [google, openai]) {
    assert.match(result.text, /^The speaker says that\n\n\[Truncated:/)
    assert.equal(result.details.truncated, true)
  }
  const done = await askWith("openai-codex", sseOf(oText, { type: "response.done", response: {} }))
  assert.equal(done.text, "The speaker says that")
  assert.equal("truncated" in done.details, false)
})

test("readMedia checks the login before transcoding", async () => {
  let ran = false
  const reg = makeRegistry([{ provider: "google-ai-ultra", id: "gemini-4-helium", auth: { ok: false, error: "expired token" } }])
  await assert.rejects(
    () =>
      readMedia({ path: "big.mp4" }, "/work", reg, undefined, undefined, {
        exists: () => true,
        statSize: () => MAX_INLINE_MEDIA_BYTES + 1024,
        readHeader: () => Buffer.from("\x00\x00\x00\x18ftypisom"),
        hasFfmpeg: () => true,
        runFfmpeg: () => {
          ran = true
          return { ok: false, error: "unexpected" }
        },
      }),
    /expired token/,
  )
  assert.equal(ran, false)
})

test("readMedia keeps the event loop free during ffmpeg and stops it on abort", { skip: process.platform === "win32" }, async () => {
  const dir = mkdtempSync(join(tmpdir(), "prismantis-ffmpeg-"))
  const oldPath = process.env.PATH
  try {
    writeFileSync(join(dir, "ffmpeg"), '#!/bin/sh\n[ "$1" = "-version" ] && exit 0\nsleep 6\n')
    chmodSync(join(dir, "ffmpeg"), 0o755)
    process.env.PATH = `${dir}${delimiter}${oldPath}`
    const reg = makeRegistry([{ provider: "google-ai-ultra", id: "gemini-4-helium", auth: { ok: true, apiKey: "tok" } }])
    const controller = new AbortController()
    let ticks = 0
    const ticker = setInterval(() => ticks++, 20)
    const started = Date.now()
    setTimeout(() => controller.abort(new Error("stopped by user")), 600)
    await assert.rejects(
      () =>
        readMedia({ path: "big.mp4" }, "/work", reg, undefined, controller.signal, {
          exists: () => true,
          statSize: () => MAX_INLINE_MEDIA_BYTES + 1024,
          readHeader: () => Buffer.from("\x00\x00\x00\x18ftypisom"),
        }),
      /stopped by user/,
    )
    clearInterval(ticker)
    // The fake ffmpeg is a wrapper whose 6 s child outlives the kill and keeps stderr open.
    assert.ok(Date.now() - started < 3000)
    assert.ok(ticks >= 5, `event loop ticked ${ticks} times`)
  } finally {
    process.env.PATH = oldPath
    rmSync(dir, { recursive: true, force: true })
  }
})

test("resolveMediaPath finds the file behind the spellings a model types", () => {
  const only = (...names) => (candidate) => names.some((name) => resolve("/work", name) === candidate)
  const find = (input, ...names) => resolveMediaPath(input, "/work", only(...names))
  assert.equal(find("clip.mp4", "clip.mp4"), resolve("/work/clip.mp4"))
  assert.equal(find("@clip.mp4", "clip.mp4"), resolve("/work/clip.mp4"))
  assert.equal(find("@clip.mp4", "clip.mp4", "@clip.mp4"), resolve("/work/@clip.mp4"))
  assert.equal(find("Rec at 9.41.00 AM.mov", "Rec at 9.41.00\u202fAM.mov"), resolve("/work/Rec at 9.41.00\u202fAM.mov"))
  assert.equal(find("my\u00a0clip.mp4", "my clip.mp4"), resolve("/work/my clip.mp4"))
  assert.equal(find("my\u3000clip.mp4", "my\u3000clip.mp4", "my clip.mp4"), resolve("/work/my\u3000clip.mp4"))
  assert.equal(find("caf\u00e9.mp4", "cafe\u0301.mp4"), resolve("/work/cafe\u0301.mp4"))
  assert.equal(find("Sam's.mp4", "Sam\u2019s.mp4"), resolve("/work/Sam\u2019s.mp4"))
  assert.equal(find("Sam's 9.41 AM.mov", "Sam\u2019s 9.41\u202fAM.mov"), resolve("/work/Sam\u2019s 9.41\u202fAM.mov"))
  assert.equal(find(pathToFileURL(resolve("/work/a b.mp4")).href, "a b.mp4"), resolve("/work/a b.mp4"))
  assert.equal(find("@~/a.mp4", join(homedir(), "a.mp4")), join(homedir(), "a.mp4"))
  assert.equal(find("@gone.mp4"), resolve("/work/gone.mp4"))
  assert.equal(find("file://%"), "file://%")
})

test("readMedia passes the provider's extra auth headers without overriding its own", async () => {
  const seen = {}
  const ask = (provider, id, sse) =>
    readMedia({ path: "a.mp3", provider }, "/work",
      makeRegistry([{ provider, id, auth: { ok: true, headers: { authorization: "Bearer tok", "X-Goog-User-Project": "p1", "content-type": "text/plain", "x-unset": null } } }]),
      undefined, undefined, {
        exists: () => true,
        statSize: () => 500,
        readHeader: () => Buffer.from("ID3\x03\x00\x00"),
        readFile: () => Buffer.from("AUDIO"),
        fetchFn: async (_url, init) => {
          seen[provider] = init.headers
          return new Response(sse, { status: 200 })
        },
      })
  await ask("google-ai-ultra", "gemini-4-helium", sseOf({ event_type: "interaction.completed", interaction: { status: "completed" } }))
  await ask("openai-codex", "gpt-6.3-astra", sseOf({ type: "response.completed", response: {} }))
  for (const headers of Object.values(seen)) {
    const sent = new Headers(headers)
    assert.equal(sent.get("x-goog-user-project"), "p1")
    assert.equal(sent.get("authorization"), "Bearer tok")
    assert.equal(sent.get("content-type"), "application/json")
    assert.equal(sent.has("x-unset"), false)
  }
})

/** Runs readMedia on a video with a fake ffmpeg; `answer(args, signal)` decides each run, `bytes(path)` each file size. */
const transcodeWith = (params, answer, bytes = () => 100, signal) => {
  const runs = []
  const reg = makeRegistry([{ provider: "google-ai-ultra", id: "gemini-4-helium", auth: { ok: true, apiKey: "tok" } }])
  const result = readMedia({ path: "a.mp4", ...params }, "/work", reg, undefined, signal, {
    exists: () => true,
    statSize: () => MAX_INLINE_MEDIA_BYTES + 1024,
    readHeader: () => Buffer.from("\x00\x00\x00\x18ftypisom"),
    readFile: (file) => Buffer.alloc(bytes(file)),
    hasFfmpeg: () => true,
    runFfmpeg: (args, runSignal) => {
      runs.push(args)
      return answer(args, runSignal)
    },
    fetchFn: async () => new Response(sseOf({ event_type: "interaction.completed", interaction: { status: "completed" } }), { status: 200 }),
  })
  return { runs, result }
}
const outputOf = (args) => args.at(-1).split(/[\\/]/u).at(-1)

test("readMedia tries a trimmed video at full quality first and shrinks it only when it is too large", async () => {
  const short = transcodeWith({ start: "1", end: "3" }, () => ({ ok: true }))
  assert.equal((await short.result).details.trimmed, true)
  assert.deepEqual(short.runs.map(outputOf), ["clip.mp4"])
  assert.doesNotMatch(short.runs[0].join(" "), /fps=/)

  const long = transcodeWith({ start: "1" }, () => ({ ok: true }), (file) => (file.endsWith("clip.mp4") ? MAX_INLINE_MEDIA_BYTES + 1 : 100))
  await long.result
  assert.deepEqual(long.runs.map(outputOf), ["clip.mp4", "v1.mp4"])

  const whole = transcodeWith({}, () => ({ ok: true }))
  await whole.result
  assert.deepEqual(whole.runs.map(outputOf), ["v1.mp4"])

  const failedThenLarge = transcodeWith({}, (args) => (outputOf(args) === "v1.mp4" ? { ok: false, error: "boom" } : { ok: true }), () => MAX_INLINE_MEDIA_BYTES + 1)
  await assert.rejects(failedThenLarge.result, /still exceeds/)
})

test("readMedia goes on after the full-quality time budget but not after the user's abort", async () => {
  const realTimeout = AbortSignal.timeout
  AbortSignal.timeout = () => realTimeout.call(AbortSignal, 20)
  try {
    const untilAborted = (args, signal) =>
      outputOf(args) === "clip.mp4"
        ? new Promise((_, reject) => signal.addEventListener("abort", () => reject(signal.reason)))
        : { ok: true }
    const slow = transcodeWith({ start: "1" }, untilAborted)
    const keepAlive = setTimeout(() => {}, 2000)
    await slow.result
    clearTimeout(keepAlive)
    assert.deepEqual(slow.runs.map(outputOf), ["clip.mp4", "v1.mp4"])

    const controller = new AbortController()
    const stopped = transcodeWith({ start: "1" }, (args, signal) => {
      controller.abort(new Error("stopped by user"))
      return untilAborted(args, { addEventListener: (_type, run) => run(), reason: signal.reason })
    }, undefined, controller.signal)
    await assert.rejects(stopped.result, /stopped by user/)
    assert.equal(stopped.runs.length, 1)
  } finally {
    AbortSignal.timeout = realTimeout
  }
})

const ffmpegHere = spawnSync("ffmpeg", ["-version"]).status === 0

test("readMedia trims real files and refuses a range with nothing in it", { skip: !ffmpegHere && "needs ffmpeg" }, async () => {
  const dir = mkdtempSync(join(tmpdir(), "prismantis-clip-"))
  try {
    const make = (file, video, audio) => {
      const run = spawnSync("ffmpeg", ["-v", "error", "-y", "-f", "lavfi", "-i", `testsrc=size=321x241:rate=10:duration=${video}`, "-f", "lavfi", "-i", `sine=duration=${audio}`, ...(file.endsWith(".mp3") ? ["-map", "1:a"] : ["-pix_fmt", "yuv444p"]), join(dir, file)])
      assert.equal(run.status, 0, String(run.stderr))
    }
    make("av.mp4", 3, 3)
    make("longaudio.mp4", 1, 4)
    make("a.mp3", 3, 3)
    assert.equal(spawnSync("ffmpeg", ["-v", "error", "-i", join(dir, "a.mp3"), "-c:a", "aac", join(dir, "sound.mp4")]).status, 0)
    const reg = makeRegistry([{ provider: "google-ai-ultra", id: "gemini-4-helium", auth: { ok: true, apiKey: "tok" } }])
    const ask = async (path, start, end) => {
      let body
      const result = await readMedia({ path, start, end }, dir, reg, undefined, undefined, {
        fetchFn: async (_url, init) => {
          body = JSON.parse(String(init.body))
          return new Response(sseOf({ event_type: "interaction.completed", interaction: { status: "completed" } }), { status: 200 })
        },
      })
      const out = join(dir, `sent-${path}`)
      writeFileSync(out, Buffer.from(body.input[0].content[0].data, "base64"))
      return { result, out }
    }
    const { out } = await ask("av.mp4", "1", "1.4")
    const frames = spawnSync("ffmpeg", ["-hide_banner", "-i", out, "-map", "0:v:0", "-f", "null", "-"], { encoding: "utf8" })
    assert.match(frames.stderr, /320x240/)
    assert.match(frames.stderr, /frame=\s*4\b/)
    assert.equal((await ask("a.mp3", "1", "2")).result.details.trimmed, true)
    await assert.rejects(ask("av.mp4", "10", "12"), /No video between start=10 and end=12/)
    await assert.rejects(ask("a.mp3", "10"), /No audio between start=10 and end=the end of the file/)
    // The picture stands still or has ended, but there is sound to send.
    assert.equal((await ask("longaudio.mp4", "2", "3")).result.details.trimmed, true)
    // ffmpeg seeks past the end of an Ogg file to its last second.
    const ogg = spawnSync("ffmpeg", ["-v", "error", "-i", join(dir, "a.mp3"), "-c:a", "libopus", join(dir, "a.ogg")])
    if (ogg.status === 0) {
      await assert.rejects(ask("a.ogg", "10", "12"), /No audio between start=10 and end=12/)
      const { out: cut } = await ask("a.ogg", "1", "2")
      const length = spawnSync("ffmpeg", ["-hide_banner", "-i", cut, "-f", "null", "-"], { encoding: "utf8" })
      assert.match(length.stderr, /time=00:00:0(0\.9|1\.0)/)
    }
    assert.equal((await ask("sound.mp4", "1", "2")).result.details.trimmed, true)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test("extension registers read_media tool when registerTool is available", () => {
  let tool = undefined
  const pi = {
    registerMarkdownTransformer() {},
    on() {},
    registerCommand() {},
    registerTool(def) {
      tool = def
    },
  }
  prismantis(pi)
  assert.ok(tool)
  assert.equal(tool.name, "read_media")
  assert.equal(typeof tool.execute, "function")
})
