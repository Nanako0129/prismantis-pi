/**
 * Minimal terminal cell layout primitives ported from prismantis plugin/hooks/layout.ts
 * (fork of NahumLitvin/prismantis, MIT). Figures measure columns, not UTF-16 code units.
 */

const WIDE =
  /[\u1100-\u115F\u2E80-\uA4CF\uAC00-\uD7A3\uF900-\uFAFF\uFE30-\uFE4F\uFF00-\uFF60\uFFE0-\uFFE6\u{20000}-\u{3FFFD}\u20E3]|\p{Emoji_Presentation}|\p{Extended_Pictographic}\uFE0F/u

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
