import { spawn } from "node:child_process"
import { closeSync, existsSync, mkdtempSync, openSync, readFileSync, readSync, rmSync, statSync } from "node:fs"
import { homedir, tmpdir } from "node:os"
import { extname, isAbsolute, join, resolve } from "node:path"
import { fileURLToPath } from "node:url"

export const MAX_INLINE_MEDIA_BYTES = 14 * 1024 * 1024 // ~14 MiB raw (~18.7 MiB base64, safely under 20 MB body cap)
export const MAX_OPENAI_AUDIO_BYTES = 35 * 1024 * 1024 // ~35 MiB raw (~47 MiB data URL, under 50 MiB OpenAI cap)
const DEFAULT_FETCH_TIMEOUT_MS = 120_000
const DEFAULT_GOOGLE_BASE_URL = "https://generativelanguage.googleapis.com/v1beta"
const DEFAULT_CODEX_BASE_URL = "https://chatgpt.com/backend-api"
const OPENAI_AUDIO_MODELS = new Set(["gpt-6.3-astra"])
const GOOGLE_MODEL_PREFERENCE = ["gemini-4-helium", "gemini-4-hydrogen", "gemini-4-neon", "gemini-4-carbon"]
const OPENAI_NATIVE_AUDIO_MIMES = new Set(["audio/mpeg", "audio/wav", "audio/mp4", "audio/webm", "audio/ogg"])

export type MediaKind = "audio" | "video"
export type VideoProcessingMode = "auto" | "static" | "agentic"
export type MediaProviderChoice = "auto" | "google-ai-ultra" | "openai-codex"

export interface MediaInfo {
  kind: MediaKind
  mimeType: string
}

export interface MediaModelRef {
  id: string
  provider: string
  baseUrl?: string
}

export interface MediaAuthResult {
  ok?: boolean
  apiKey?: string
  headers?: Record<string, string>
  error?: string
}

export interface MediaModelRegistry {
  find(provider: string, id: string): MediaModelRef | undefined
  getApiKeyAndHeaders(model: MediaModelRef): Promise<MediaAuthResult>
  hasConfiguredAuth?(model: MediaModelRef): boolean
}

export interface ReadMediaParams {
  path: string
  prompt?: string
  provider?: MediaProviderChoice
  model?: string
  processing?: VideoProcessingMode
  start?: string
  end?: string
}

export interface ReadMediaTarget {
  provider: "google-ai-ultra" | "openai-codex"
  model: MediaModelRef
}

export interface ReadMediaResult {
  text: string
  details: {
    path: string
    kind: MediaKind
    mimeType: string
    provider: "google-ai-ultra" | "openai-codex"
    model: string
    originalBytes: number
    sentBytes: number
    transcoded: boolean
    trimmed: boolean
    processing?: VideoProcessingMode
    agenticSteps?: number
    truncated?: boolean
    usage?: { input: number; output: number; thought?: number }
  }
}

export interface FfmpegResult {
  ok: boolean
  error?: string
}

export interface ReadMediaDeps {
  fetchFn?: typeof fetch
  hasFfmpeg?: () => boolean | Promise<boolean>
  runFfmpeg?: (args: readonly string[], signal?: AbortSignal) => FfmpegResult | Promise<FfmpegResult>
  readFile?: (filePath: string) => Buffer
  readHeader?: (filePath: string, length: number) => Buffer
  statSize?: (filePath: string) => number
  exists?: (filePath: string) => boolean
}

const defaultReadHeader = (filePath: string, length: number): Buffer => {
  const fd = openSync(filePath, "r")
  try {
    const buf = Buffer.alloc(length)
    const bytesRead = readSync(fd, buf, 0, length, 0)
    return buf.subarray(0, bytesRead)
  } finally {
    closeSync(fd)
  }
}

const EXT_MIME_MAP: Record<string, MediaInfo> = {
  ".mp3": { kind: "audio", mimeType: "audio/mpeg" },
  ".wav": { kind: "audio", mimeType: "audio/wav" },
  ".m4a": { kind: "audio", mimeType: "audio/mp4" },
  ".aac": { kind: "audio", mimeType: "audio/aac" },
  ".ogg": { kind: "audio", mimeType: "audio/ogg" },
  ".opus": { kind: "audio", mimeType: "audio/opus" },
  ".flac": { kind: "audio", mimeType: "audio/flac" },
  ".aiff": { kind: "audio", mimeType: "audio/aiff" },
  ".aif": { kind: "audio", mimeType: "audio/aiff" },
  ".mp4": { kind: "video", mimeType: "video/mp4" },
  ".m4v": { kind: "video", mimeType: "video/mp4" },
  ".mov": { kind: "video", mimeType: "video/mov" },
  ".webm": { kind: "video", mimeType: "video/webm" },
  ".avi": { kind: "video", mimeType: "video/avi" },
  ".mpeg": { kind: "video", mimeType: "video/mpeg" },
  ".mpg": { kind: "video", mimeType: "video/mpeg" },
  ".flv": { kind: "video", mimeType: "video/x-flv" },
  ".wmv": { kind: "video", mimeType: "video/wmv" },
  ".3gp": { kind: "video", mimeType: "video/3gpp" },
  ".mkv": { kind: "video", mimeType: "video/webm" },
}

const ascii = (buf: Uint8Array, offset: number, text: string): boolean => {
  if (buf.length < offset + text.length) return false
  for (let i = 0; i < text.length; i++) {
    if (buf[offset + i] !== text.charCodeAt(i)) return false
  }
  return true
}

export const detectMediaFromBytes = (header: Uint8Array, filePath = ""): MediaInfo | undefined => {
  const ext = extname(filePath).toLowerCase()
  // RIFF containers: WAV or AVI
  if (header.length >= 12 && ascii(header, 0, "RIFF")) {
    if (ascii(header, 8, "WAVE")) return { kind: "audio", mimeType: "audio/wav" }
    if (ascii(header, 8, "AVI ")) return { kind: "video", mimeType: "video/avi" }
  }
  if (ascii(header, 0, "fLaC")) return { kind: "audio", mimeType: "audio/flac" }
  if (ascii(header, 0, "OggS")) return { kind: "audio", mimeType: "audio/ogg" }
  if (ascii(header, 0, "ID3")) return { kind: "audio", mimeType: "audio/mpeg" }
  if (header.length >= 2 && header[0] === 0xff && (header[1]! & 0xf0) === 0xf0) {
    // Distinguish ADTS AAC (layer === 0) vs MP3 frame sync (12-bit ADTS syncword 0xfff).
    if ((header[1]! & 0x06) === 0x00) return { kind: "audio", mimeType: "audio/aac" }
    return { kind: "audio", mimeType: "audio/mpeg" }
  }
  if (header.length >= 12 && ascii(header, 0, "FORM") && (ascii(header, 8, "AIFF") || ascii(header, 8, "AIFC"))) {
    return { kind: "audio", mimeType: "audio/aiff" }
  }
  if (ascii(header, 0, "FLV")) return { kind: "video", mimeType: "video/x-flv" }
  // ISO BMFF (ftyp): M4A, MP4, MOV, 3GP
  if (header.length >= 12 && ascii(header, 4, "ftyp")) {
    const brand = String.fromCharCode(header[8]!, header[9]!, header[10]!, header[11]!)
    if (brand === "M4A " || brand === "M4B " || ext === ".m4a") return { kind: "audio", mimeType: "audio/mp4" }
    if (brand === "qt  " || ext === ".mov") return { kind: "video", mimeType: "video/mov" }
    if (brand.startsWith("3gp") || ext === ".3gp") return { kind: "video", mimeType: "video/3gpp" }
    return { kind: "video", mimeType: "video/mp4" }
  }
  // EBML (WebM / Matroska)
  if (header.length >= 4 && header[0] === 0x1a && header[1] === 0x45 && header[2] === 0xdf && header[3] === 0xa3) {
    if (ext === ".weba") return { kind: "audio", mimeType: "audio/webm" }
    return { kind: "video", mimeType: "video/webm" }
  }
  return EXT_MIME_MAP[ext]
}

const UNICODE_SPACES = /[\u00a0\u2000-\u200a\u202f\u205f\u3000]/gu

const placePath = (spelling: string, cwd: string): string => {
  if (spelling.startsWith("file://")) {
    try {
      return fileURLToPath(spelling)
    } catch {
      return spelling
    }
  }
  const expanded =
    spelling === "~" ? homedir() : spelling.startsWith("~/") ? join(homedir(), spelling.slice(2)) : spelling
  return isAbsolute(expanded) ? expanded : resolve(cwd, expanded)
}

/** The first spelling of a path that exists, tried like pi's own read tool does; else the path without its `@`. */
export const resolveMediaPath = (
  inputPath: string,
  cwd: string,
  exists: (filePath: string) => boolean = existsSync,
): string => {
  const trimmed = inputPath.trim()
  // Models copy the "@" of an "@file" mention into the path; a name that really starts with "@" is tried first.
  const bare = trimmed.replace(/^@(?=.)/u, "")
  const placed = [...new Set([trimmed, bare])].map((spelling) => placePath(spelling, cwd))
  const plain = placePath(bare, cwd)
  const forms = (value: string): string[] => {
    // macOS screenshots: U+202F before AM/PM, decomposed accents, a curly apostrophe.
    const narrow = value.replace(/ (AM|PM)\./giu, "\u202f$1.")
    const curly = value.replaceAll("'", "\u2019")
    const both = narrow.replaceAll("'", "\u2019")
    return [value, narrow, curly, both].flatMap((form) => [form, form.normalize("NFD")])
  }
  const candidates = new Set([...placed, ...forms(plain), ...forms(plain.replace(UNICODE_SPACES, " "))])
  return [...candidates].find((candidate) => exists(candidate)) ?? plain
}

export const googleMimeType = (mimeType: string): string =>
  mimeType === "audio/mpeg" ? "audio/mp3" : mimeType

export const openAiMimeType = (mimeType: string): string =>
  mimeType === "audio/mp3" ? "audio/mpeg" : mimeType

/** Longest wait for ffmpeg to exit after it was killed. */
const KILL_WAIT_MS = 1000

// Never spawnSync here: a transcode takes seconds to minutes and would freeze the whole TUI, Esc included.
const spawnFfmpeg = (args: readonly string[], timeoutMs: number, signal?: AbortSignal): Promise<FfmpegResult> =>
  new Promise((resolvePromise, reject) => {
    if (signal?.aborted) {
      reject(signal.reason)
      return
    }
    // Not detached: Ctrl+C in print mode must reach ffmpeg along with pi.
    const child = spawn("ffmpeg", args, { stdio: ["ignore", "ignore", "pipe"] })
    let stderr = ""
    let timedOut = false
    let killWait: NodeJS.Timeout | undefined
    const kill = () => {
      child.kill("SIGKILL")
      // Behind a wrapper the real ffmpeg survives and keeps stderr open, which would hold back "close".
      killWait ??= setTimeout(() => finish(null), KILL_WAIT_MS)
    }
    const timer = setTimeout(() => {
      timedOut = true
      kill()
    }, timeoutMs)
    signal?.addEventListener("abort", kill, { once: true })
    const settle = (result: FfmpegResult) => {
      clearTimeout(timer)
      clearTimeout(killWait)
      child.stderr.destroy()
      signal?.removeEventListener("abort", kill)
      if (signal?.aborted) reject(signal.reason)
      else resolvePromise(result)
    }
    child.stderr.setEncoding("utf8")
    child.stderr.on("data", (chunk: string) => {
      stderr = (stderr + chunk).slice(-4000)
    })
    child.on("error", (error) => settle({ ok: false, error: error.message }))
    // "close" comes after the exit, so nothing holds the output file when the caller removes the temp directory.
    const finish = (code: number | null) => {
      if (timedOut) settle({ ok: false, error: `ffmpeg timed out after ${timeoutMs / 1000}s` })
      else if (code !== 0) settle({ ok: false, error: stderr.trim() || `ffmpeg exited ${code}` })
      else settle({ ok: true })
    }
    child.on("close", finish)
  })

export const isFfmpegAvailable = async (): Promise<boolean> => (await spawnFfmpeg(["-version"], 4000)).ok

const defaultRunFfmpeg = (args: readonly string[], signal?: AbortSignal): Promise<FfmpegResult> =>
  spawnFfmpeg(["-y", "-hide_banner", "-loglevel", "error", ...args], 120_000, signal)

const formatMiB = (bytes: number): string => `${(bytes / (1024 * 1024)).toFixed(2)} MiB`

const extractChatGptAccountId = (authHeader: string): string | undefined => {
  try {
    const token = authHeader.replace(/^Bearer\s+/i, "")
    const parts = token.split(".")
    if (parts.length !== 3) return undefined
    const payload = JSON.parse(Buffer.from(parts[1]!, "base64url").toString("utf8")) as {
      "https://api.openai.com/auth"?: { chatgpt_account_id?: string }
    }
    return payload["https://api.openai.com/auth"]?.chatgpt_account_id
  } catch {
    return undefined
  }
}

const hasAuth = (registry: MediaModelRegistry, model: MediaModelRef): boolean =>
  typeof registry.hasConfiguredAuth === "function" ? registry.hasConfiguredAuth(model) : true

const resolveGoogleModel = (
  registry: MediaModelRegistry,
  preferredId: string | undefined,
  activeModel: MediaModelRef | undefined,
): MediaModelRef | undefined => {
  const candidates: string[] = []
  if (preferredId) candidates.push(preferredId)
  else {
    if (activeModel?.provider === "google-ai-ultra" && activeModel.id.startsWith("gemini-4-")) {
      candidates.push(activeModel.id)
    }
    candidates.push(...GOOGLE_MODEL_PREFERENCE)
  }
  for (const id of new Set(candidates)) {
    const model = registry.find("google-ai-ultra", id)
    if (model && hasAuth(registry, model)) return model
  }
  return undefined
}

const resolveOpenAiAudioModel = (
  registry: MediaModelRegistry,
  preferredId: string | undefined,
): MediaModelRef | undefined => {
  const id = preferredId ?? "gpt-6.3-astra"
  if (!OPENAI_AUDIO_MODELS.has(id)) {
    throw new Error(
      `OpenAI audio input is only supported on gpt-6.3-astra (got "${id}"). Use provider="google-ai-ultra" or model="gpt-6.3-astra".`,
    )
  }
  const model = registry.find("openai-codex", id)
  return model && hasAuth(registry, model) ? model : undefined
}

export const selectMediaTarget = (
  registry: MediaModelRegistry,
  kind: MediaKind,
  providerChoice: MediaProviderChoice = "auto",
  preferredModel?: string,
  activeModel?: MediaModelRef,
): ReadMediaTarget => {
  if (providerChoice === "openai-codex") {
    if (kind === "video") {
      throw new Error("openai-codex does not support inline video input. Use provider=\"google-ai-ultra\" for video.")
    }
    const model = resolveOpenAiAudioModel(registry, preferredModel)
    if (!model) {
      throw new Error("No authenticated openai-codex/gpt-6.3-astra model found. Run /login for openai-codex.")
    }
    return { provider: "openai-codex", model }
  }

  if (providerChoice === "google-ai-ultra") {
    const model = resolveGoogleModel(registry, preferredModel, activeModel)
    if (!model) {
      throw new Error(
        `No authenticated google-ai-ultra model found${preferredModel ? ` for "${preferredModel}"` : ""}. Run /login for google-ai-ultra.`,
      )
    }
    return { provider: "google-ai-ultra", model }
  }

  // Auto routing
  const allowOpenAi = !preferredModel || OPENAI_AUDIO_MODELS.has(preferredModel)
  if (
    kind === "audio" &&
    allowOpenAi &&
    activeModel?.provider === "openai-codex" &&
    OPENAI_AUDIO_MODELS.has(activeModel.id)
  ) {
    const model = resolveOpenAiAudioModel(registry, preferredModel ?? activeModel.id)
    if (model) return { provider: "openai-codex", model }
  }
  const googleModel = resolveGoogleModel(registry, preferredModel, activeModel)
  if (googleModel) return { provider: "google-ai-ultra", model: googleModel }

  if (kind === "audio" && allowOpenAi) {
    const openAiModel = resolveOpenAiAudioModel(registry, preferredModel)
    if (openAiModel) return { provider: "openai-codex", model: openAiModel }
  }
  if (preferredModel) {
    throw new Error(
      `Requested model "${preferredModel}" is not authenticated or not supported for ${kind} input.`,
    )
  }
  throw new Error(
    kind === "video"
      ? "No authenticated google-ai-ultra model available for video input. Run /login for google-ai-ultra."
      : "No authenticated audio-capable model available (google-ai-ultra Gemini 4 or openai-codex/gpt-6.3-astra).",
  )
}

export const buildGoogleRequest = (
  modelId: string,
  info: MediaInfo,
  base64Data: string,
  prompt: string,
  processing: VideoProcessingMode = "auto",
) => ({
  model: modelId,
  store: false,
  stream: true,
  input: [
    {
      type: "user_input",
      content: [
        {
          type: info.kind,
          data: base64Data,
          mime_type: googleMimeType(info.mimeType),
          ...(info.kind === "video" ? { processing } : {}),
        },
        { type: "text", text: prompt },
      ],
    },
  ],
})

export const buildOpenAiAudioRequest = (
  modelId: string,
  mimeType: string,
  base64Data: string,
  prompt: string,
) => ({
  model: modelId,
  instructions: "Analyze the attached audio carefully and answer the user's request concisely and accurately.",
  store: false,
  stream: true,
  input: [
    {
      role: "user",
      content: [
        { type: "input_audio", audio_url: `data:${openAiMimeType(mimeType)};base64,${base64Data}` },
        { type: "input_text", text: prompt },
      ],
    },
  ],
})

const parseGoogleSse = (bodyText: string) => {
  let text = ""
  let status = ""
  let agenticSteps = 0
  let sawEvent = false
  let usage: { input: number; output: number; thought?: number } | undefined
  for (const line of bodyText.split("\n")) {
    if (!line.startsWith("data:")) continue
    const raw = line.slice(5).trim()
    if (!raw || raw === "[DONE]") continue
    let evt: {
      event_type?: string
      step?: { type?: string }
      delta?: { type?: string; text?: string }
      error?: { message?: string }
      interaction?: {
        status?: string
        usage?: { total_input_tokens?: number; total_output_tokens?: number; total_thought_tokens?: number }
      }
    }
    try {
      evt = JSON.parse(raw)
    } catch {
      throw new Error(`Malformed Google Interactions SSE chunk: ${raw.slice(0, 120)}`)
    }
    sawEvent = true
    if (evt.event_type === "step.start" && evt.step?.type === "processing_call") {
      agenticSteps++
    } else if (evt.event_type === "step.delta" && evt.delta?.type === "text" && evt.delta.text) {
      text += evt.delta.text
    } else if (evt.event_type === "interaction.completed") {
      status = evt.interaction?.status ?? "completed"
      const u = evt.interaction?.usage
      if (u) {
        usage = {
          input: u.total_input_tokens ?? 0,
          output: u.total_output_tokens ?? 0,
          ...(u.total_thought_tokens !== undefined ? { thought: u.total_thought_tokens } : {}),
        }
      }
    } else if (evt.event_type === "error") {
      throw new Error(evt.error?.message ?? "Google Interactions stream error")
    }
  }
  if (!sawEvent) {
    throw new Error(`Unexpected non-SSE Google response: ${bodyText.slice(0, 160).replace(/\s+/g, " ")}`)
  }
  // A stream that closes early is an interrupted answer; returning it would pass half a transcript off as complete.
  if (!status) throw new Error("Google stream ended before interaction.completed")
  if (status !== "completed" && status !== "incomplete") {
    throw new Error(`Google interaction ended with status "${status}"`)
  }
  return { text: text.trim(), agenticSteps, usage, truncated: status === "incomplete" }
}

const parseOpenAiSse = (bodyText: string) => {
  let text = ""
  let sawEvent = false
  let status = ""
  let usage: { input: number; output: number; thought?: number } | undefined
  for (const line of bodyText.split("\n")) {
    if (!line.startsWith("data:")) continue
    const raw = line.slice(5).trim()
    if (!raw || raw === "[DONE]") continue
    let evt: {
      type?: string
      delta?: string
      error?: { message?: string }
      response?: {
        status?: string
        error?: { message?: string }
        usage?: {
          input_tokens?: number
          output_tokens?: number
          output_tokens_details?: { reasoning_tokens?: number }
        }
      }
    }
    try {
      evt = JSON.parse(raw)
    } catch {
      throw new Error(`Malformed OpenAI Responses SSE chunk: ${raw.slice(0, 120)}`)
    }
    sawEvent = true
    if (evt.type === "response.output_text.delta" && evt.delta) {
      text += evt.delta
    } else if (evt.type === "response.completed" || evt.type === "response.done" || evt.type === "response.incomplete") {
      status = evt.response?.status ?? (evt.type === "response.incomplete" ? "incomplete" : "completed")
      const u = evt.response?.usage
      if (u) {
        usage = {
          input: u.input_tokens ?? 0,
          output: u.output_tokens ?? 0,
          ...(u.output_tokens_details?.reasoning_tokens !== undefined
            ? { thought: u.output_tokens_details.reasoning_tokens }
            : {}),
        }
      }
    } else if (evt.type === "error" || evt.type === "response.failed") {
      throw new Error(evt.error?.message ?? evt.response?.error?.message ?? "OpenAI Responses stream error")
    }
  }
  if (!sawEvent) {
    throw new Error(`Unexpected non-SSE OpenAI response: ${bodyText.slice(0, 160).replace(/\s+/g, " ")}`)
  }
  if (!status) throw new Error("OpenAI stream ended before response.completed")
  if (status !== "completed" && status !== "incomplete") {
    throw new Error(`OpenAI response ended with status "${status}"`)
  }
  return { text: text.trim(), usage, truncated: status === "incomplete" }
}

const TRUNCATED_NOTE =
  "[Truncated: the model stopped before finishing this answer. Use start/end to analyze a shorter segment.]"

const answerText = (parsed: { text: string; truncated: boolean }): string =>
  [parsed.text || "(empty response)", ...(parsed.truncated ? [TRUNCATED_NOTE] : [])].join("\n\n")

const getAuthHeader = (auth: MediaAuthResult, provider: string): string => {
  if (auth.ok === false) {
    throw new Error(auth.error || `Authentication failed for "${provider}".`)
  }
  const fromHeaders =
    auth.headers && Object.entries(auth.headers).find(([k]) => k.toLowerCase() === "authorization")?.[1]
  if (fromHeaders) return fromHeaders
  if (auth.apiKey) return `Bearer ${auth.apiKey}`
  throw new Error(auth.error || `No Authorization credential available for "${provider}".`)
}

/** Our own headers over whatever else the provider's auth needs, whose names may differ in case. */
const requestHeaders = (auth: MediaAuthResult, own: Record<string, string>): Record<string, string> => {
  const taken = new Set(Object.keys(own).map((name) => name.toLowerCase()))
  return {
    ...Object.fromEntries(Object.entries(auth.headers ?? {}).filter(([name, value]) => value != null && !taken.has(name.toLowerCase()))),
    ...own,
  }
}

const buildTrimArgs = (start?: string, end?: string): string[] => {
  const args: string[] = []
  if (start) args.push("-ss", start)
  if (end) args.push("-to", end)
  return args
}

/** Longest time spent on a full-quality clip before falling back to the small profiles. */
const CLIP_BUDGET_MS = 30_000
const EMPTY_OUTPUT = /output file is empty|empty output/iu

const videoArgs = (vf: string, crf: string): string[] => ["-vf", vf, "-c:v", "libx264", "-preset", "veryfast", "-crf", crf]

const prepareMediaPayload = async (
  filePath: string,
  info: MediaInfo,
  targetProvider: "google-ai-ultra" | "openai-codex",
  start: string | undefined,
  end: string | undefined,
  deps: Required<Pick<ReadMediaDeps, "hasFfmpeg" | "runFfmpeg" | "readFile" | "statSize">>,
  signal: AbortSignal | undefined,
): Promise<{ data: Buffer; mimeType: string; sentBytes: number; originalBytes: number; transcoded: boolean; trimmed: boolean }> => {
  const originalBytes = deps.statSize(filePath)
  const limit = targetProvider === "openai-codex" ? MAX_OPENAI_AUDIO_BYTES : MAX_INLINE_MEDIA_BYTES
  const needsTrim = Boolean(start || end)
  const needsOpenAiConvert =
    targetProvider === "openai-codex" && !OPENAI_NATIVE_AUDIO_MIMES.has(openAiMimeType(info.mimeType))
  const needsTranscode = originalBytes > limit || needsOpenAiConvert

  if (!needsTrim && !needsTranscode) {
    const data = deps.readFile(filePath)
    return { data, mimeType: info.mimeType, sentBytes: data.length, originalBytes, transcoded: false, trimmed: false }
  }

  if (!(await deps.hasFfmpeg())) {
    const reason = needsTrim
      ? "trimming with start/end"
      : needsOpenAiConvert
        ? `converting ${info.mimeType} for OpenAI Responses`
        : `compressing ${formatMiB(originalBytes)} to fit the ${formatMiB(limit)} inline limit`
    throw new Error(
      `ffmpeg is required for ${reason}. Install it (macOS: brew install ffmpeg, or re-run install-prismantis-pi.sh --with-ffmpeg).`,
    )
  }

  const outputs: { file: string; mimeType: string; args: string[]; budgetMs?: number }[] =
    info.kind === "audio"
      ? ["32k", "16k"].map((bitrate) => ({
          file: `audio-${bitrate}.mp3`,
          mimeType: "audio/mpeg",
          args: ["-vn", "-ac", "1", "-ar", "16000", "-c:a", "libmp3lame", "-b:a", bitrate],
        }))
      : [
          // A trimmed clip is often short enough to keep every frame; long ones run into the size or time bound.
          ...(needsTrim
            ? [
                {
                  file: "clip.mp4",
                  mimeType: "video/mp4",
                  args: [
                    ...videoArgs("scale=trunc(iw/2)*2:trunc(ih/2)*2,format=yuv420p", "23"),
                    ...["-c:a", "aac", "-b:a", "96k", "-movflags", "+faststart", "-fs", String(limit + 1024 * 1024)],
                  ],
                  budgetMs: CLIP_BUDGET_MS,
                },
              ]
            : []),
          // Then 640px @ 1fps, then 480px @ 0.5fps.
          ...[
            { file: "v1.mp4", vf: "scale='min(640,iw)':-2,fps=1,format=yuv420p", crf: "32", abr: "32k" },
            { file: "v2.mp4", vf: "scale='min(480,iw)':-2,fps=0.5,format=yuv420p", crf: "36", abr: "24k" },
          ].map(({ file, vf, crf, abr }) => ({
            file,
            mimeType: "video/mp4",
            args: [
              ...videoArgs(vf, crf),
              ...["-c:a", "aac", "-ac", "1", "-ar", "16000", "-b:a", abr, "-movflags", "+faststart"],
            ],
          })),
        ]

  const emptyRange = (what: string) =>
    new Error(
      `No ${what} between start=${start ?? "0"} and end=${end ?? "the end of the file"}. The file may be shorter than that${info.kind === "video" ? ", or its picture may not change there" : ""}; pass other times.`,
    )
  // A seek past the end of an Ogg file lands on its last second, so its range is cut after decoding instead.
  const isOgg = info.mimeType === "audio/ogg" || info.mimeType === "audio/opus"
  const range = buildTrimArgs(start, end)
  const input = isOgg ? ["-i", filePath, ...range] : [...range, "-i", filePath]
  const tmpDir = mkdtempSync(join(tmpdir(), "prismantis-media-"))
  try {
    let lastError = ""
    for (const { file, mimeType, args, budgetMs } of outputs) {
      const outPath = join(tmpDir, file)
      const budget = budgetMs === undefined ? undefined : AbortSignal.timeout(budgetMs)
      let res: FfmpegResult
      try {
        res = await deps.runFfmpeg(
          // Without the flag ffmpeg reports success for a range past the end and writes a file with no media in it.
          [...input, "-abort_on", "empty_output", ...args, outPath],
          budget && signal ? AbortSignal.any([signal, budget]) : (budget ?? signal),
        )
      } catch (error) {
        if (signal?.aborted || !budget?.aborted) throw error
        continue
      }
      if (!res.ok) {
        lastError = res.error ?? "unknown ffmpeg error"
        if (needsTrim && EMPTY_OUTPUT.test(lastError)) throw emptyRange(info.kind)
        continue
      }
      const data = deps.readFile(outPath)
      if (data.length > limit) {
        lastError = ""
        continue
      }
      return { data, mimeType, sentBytes: data.length, originalBytes, transcoded: true, trimmed: needsTrim }
    }
    throw new Error(
      lastError
        ? `ffmpeg ${info.kind} transcode failed: ${lastError}`
        : `${info.kind === "audio" ? "Audio" : "Video"} still exceeds ${formatMiB(limit)} after compression. Pass start/end to analyze a shorter segment.`,
    )
  } finally {
    try {
      rmSync(tmpDir, { recursive: true, force: true, maxRetries: 3 })
    } catch {
      // Windows refuses while ffmpeg still holds the file; a leftover temp directory must not hide the result.
    }
  }
}

export const readMedia = async (
  params: ReadMediaParams,
  cwd: string,
  registry: MediaModelRegistry,
  activeModel?: MediaModelRef,
  signal?: AbortSignal,
  deps: ReadMediaDeps = {},
): Promise<ReadMediaResult> => {
  const fetchFn = deps.fetchFn ?? globalThis.fetch
  const fileOps = {
    hasFfmpeg: deps.hasFfmpeg ?? isFfmpegAvailable,
    runFfmpeg: deps.runFfmpeg ?? defaultRunFfmpeg,
    readFile: deps.readFile ?? ((p: string) => readFileSync(p)),
    readHeader: deps.readHeader ?? defaultReadHeader,
    statSize: deps.statSize ?? ((p: string) => statSync(p).size),
    exists: deps.exists ?? existsSync,
  }

  const filePath = resolveMediaPath(params.path, cwd, fileOps.exists)
  if (!fileOps.exists(filePath)) {
    throw new Error(`Media file not found: ${filePath}`)
  }
  if (!deps.statSize) {
    const st = statSync(filePath)
    if (!st.isFile()) throw new Error(`Media path is not a regular file: ${filePath}`)
    if (st.size === 0) throw new Error(`Media file is empty: ${filePath}`)
  } else if (fileOps.statSize(filePath) === 0) {
    throw new Error(`Media file is empty: ${filePath}`)
  }

  const rawHeader = fileOps.readHeader(filePath, 64)
  const info = detectMediaFromBytes(rawHeader, filePath)
  if (!info) {
    throw new Error(`Unsupported or unrecognized audio/video file: ${filePath}`)
  }

  const target = selectMediaTarget(registry, info.kind, params.provider ?? "auto", params.model, activeModel)
  // Before the transcode, so an expired login fails at once.
  const auth = await registry.getApiKeyAndHeaders(target.model)
  const authHeader = getAuthHeader(auth, target.provider)
  const prepared = await prepareMediaPayload(filePath, info, target.provider, params.start, params.end, fileOps, signal)
  const base64Data = prepared.data.toString("base64")
  const defaultPrompt =
    info.kind === "video"
      ? "Describe the key visual events, on-screen text, and any speech/audio in this video with timestamps."
      : "Transcribe speech if present and describe the key sounds or tone in this audio clip."
  const prompt = params.prompt?.trim() || defaultPrompt
  const processing: VideoProcessingMode = params.processing ?? "auto"

  const timeoutController = new AbortController()
  const timer = setTimeout(() => timeoutController.abort(new Error("read_media request timed out")), DEFAULT_FETCH_TIMEOUT_MS)
  const combinedSignal = signal ? AbortSignal.any([signal, timeoutController.signal]) : timeoutController.signal

  try {
    if (target.provider === "google-ai-ultra") {
      const baseUrl = (target.model.baseUrl || DEFAULT_GOOGLE_BASE_URL).replace(/\/+$/u, "")
      const res = await fetchFn(`${baseUrl}/interactions:createPerUserQuota`, {
        method: "POST",
        headers: requestHeaders(auth, {
          Authorization: authHeader,
          Accept: "text/event-stream",
          "Content-Type": "application/json",
        }),
        body: JSON.stringify(buildGoogleRequest(target.model.id, { kind: info.kind, mimeType: prepared.mimeType }, base64Data, prompt, processing)),
        signal: combinedSignal,
      })
      const bodyText = await res.text()
      if (!res.ok) {
        throw new Error(`google-ai-ultra request failed (HTTP ${res.status}): ${bodyText.slice(0, 400).replace(/\s+/g, " ")}`)
      }
      const parsed = parseGoogleSse(bodyText)
      return {
        text: answerText(parsed),
        details: {
          path: filePath,
          kind: info.kind,
          mimeType: prepared.mimeType,
          provider: "google-ai-ultra",
          model: target.model.id,
          originalBytes: prepared.originalBytes,
          sentBytes: prepared.sentBytes,
          transcoded: prepared.transcoded,
          trimmed: prepared.trimmed,
          ...(info.kind === "video" ? { processing } : {}),
          ...(parsed.agenticSteps > 0 ? { agenticSteps: parsed.agenticSteps } : {}),
          ...(parsed.truncated ? { truncated: true } : {}),
          ...(parsed.usage ? { usage: parsed.usage } : {}),
        },
      }
    }

    const baseUrl = (target.model.baseUrl || DEFAULT_CODEX_BASE_URL).replace(/\/+$/u, "")
    const accountId = extractChatGptAccountId(authHeader)
    const res = await fetchFn(`${baseUrl}/codex/responses`, {
      method: "POST",
      headers: requestHeaders(auth, {
        Authorization: authHeader,
        Accept: "text/event-stream",
        "Content-Type": "application/json",
        ...(accountId ? { "chatgpt-account-id": accountId } : {}),
        "OpenAI-Beta": "responses=experimental",
        originator: "pi",
      }),
      body: JSON.stringify(buildOpenAiAudioRequest(target.model.id, prepared.mimeType, base64Data, prompt)),
      signal: combinedSignal,
    })
    const bodyText = await res.text()
    if (!res.ok) {
      throw new Error(`openai-codex request failed (HTTP ${res.status}): ${bodyText.slice(0, 400).replace(/\s+/g, " ")}`)
    }
    const parsed = parseOpenAiSse(bodyText)
    return {
      text: answerText(parsed),
      details: {
        path: filePath,
        kind: info.kind,
        mimeType: openAiMimeType(prepared.mimeType),
        provider: "openai-codex",
        model: target.model.id,
        originalBytes: prepared.originalBytes,
        sentBytes: prepared.sentBytes,
        transcoded: prepared.transcoded,
        trimmed: prepared.trimmed,
        ...(parsed.truncated ? { truncated: true } : {}),
        ...(parsed.usage ? { usage: parsed.usage } : {}),
      },
    }
  } finally {
    clearTimeout(timer)
  }
}

export const READ_MEDIA_PARAMETERS = {
  type: "object",
  additionalProperties: false,
  required: ["path"],
  properties: {
    path: { type: "string", description: "Path to a local audio or video file (relative or absolute)." },
    prompt: { type: "string", description: "Question or instruction for analyzing the media." },
    provider: {
      type: "string",
      enum: ["auto", "google-ai-ultra", "openai-codex"],
      description: "Target backend. Video uses google-ai-ultra; audio works on google-ai-ultra Gemini 4 and openai-codex/gpt-6.3-astra.",
    },
    model: { type: "string", description: "Optional explicit model ID (e.g. gemini-4-helium, gpt-6.3-astra)." },
    processing: {
      type: "string",
      enum: ["auto", "static", "agentic"],
      description: "Video processing mode on google-ai-ultra (default: auto).",
    },
    start: { type: "string", description: "Optional ffmpeg trim start time (e.g. 00:10 or 10.5)." },
    end: { type: "string", description: "Optional ffmpeg trim end time (e.g. 00:30 or 30)." },
  },
} as const
