/**
 * Minimal terminal cell layout primitives ported from prismantis plugin/hooks/layout.ts
 * (fork of NahumLitvin/prismantis, MIT). Figures measure columns, not UTF-16 code units.
 */

// Must agree with pi-tui's visibleWidth, which pads and wraps the rows drawn here.
const WIDE =
  /[\u1100-\u115F\u2329\u232A\u2630-\u2637\u268A-\u268F\u2E80-\u303E\u3040-\u3247\u3250-\uA4CF\uA960-\uA97C\uAC00-\uD7A3\uF900-\uFAFF\uFE10-\uFE19\uFE30-\uFE6B\uFF00-\uFF60\uFFE0-\uFFE6\u{16FE0}-\u{16FE3}\u{16FF2}-\u{16FF6}\u{17000}-\u{18DF2}\u{1AFF0}-\u{1B2FB}\u{1D300}-\u{1D376}\u{1F200}-\u{1F265}\u{20000}-\u{3FFFD}\u20E3]|\p{Emoji_Presentation}|\p{Extended_Pictographic}\uFE0F/u

const segmenter = new Intl.Segmenter()

export const graphemes = (s: string): string[] => [...segmenter.segment(s)].map((g) => g.segment)

export const cells = (s: string): string[] =>
  /^[ -~]*$/.test(s) ? [...s] : graphemes(s).flatMap((g) => (WIDE.test(g) ? [g, ""] : [g]))

const ZERO = /^[\p{M}\p{Default_Ignorable_Code_Point}]+$/u

export const width = (s: string): number =>
  /^[ -~]*$/.test(s)
    ? s.length
    : s.length === 1
      ? ZERO.test(s)
        ? 0
        : WIDE.test(s)
          ? 2
          : 1
      : graphemes(s).reduce((w, g) => (ZERO.test(g) ? w : w + (WIDE.test(g) ? 2 : 1)), 0)

/** What patched pi says about itself in `context.prismantis`; absent on stock pi and older patched releases. */
export type PrismantisHost = {
  mermaid: "off" | "final" | "streaming"
  buttons: boolean
  alerts: boolean
  renderMermaid(fence: string): string | undefined
}

/** The buttons that do something here: clicks on `pi-*:` links need patched pi in fullscreen mode. */
export const workingButtons = <T extends { url?: string }>(parts: readonly T[], host: PrismantisHost | undefined): readonly T[] => {
  if (!host) return process.env.PRISMANTIS_PI_PATCHED === "1" ? parts : []
  // Patched pi turns `pi-png-open:` into a file URL, which the terminal opens by itself.
  return host.buttons ? parts : parts.filter((part) => part.url?.startsWith("pi-png-open:"))
}

const DRAWN_BLOCKS = 64

/**
 * Keeps drawn blocks while a message streams: every update runs the transformers over the whole text again. `look` is
 * everything besides the key that changes the drawing, such as theme colors; a new look drops the old drawings.
 */
export const createBlockCache = () => {
  const drawn = new Map<string, string>()
  let current = ""
  return (look: string, key: string, draw: () => string): string => {
    if (look !== current) drawn.clear()
    current = look
    let block = drawn.get(key)
    if (block === undefined) {
      block = draw()
      if (drawn.size >= DRAWN_BLOCKS) drawn.clear()
      drawn.set(key, block)
    }
    return block
  }
}
