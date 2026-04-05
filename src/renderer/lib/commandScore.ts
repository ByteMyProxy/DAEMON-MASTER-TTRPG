// Vendored from command-score@0.1.2 (MIT) — https://github.com/cirwin/command-score
// Vendored to avoid supply chain risk from unmaintained npm package (last published 2016).
// License: MIT — Copyright (c) 2013 Clayton Norris
// Algorithm: recursive memoized scoring with word-boundary and consecutive-char bonuses.

const SCORE_CONTINUE_MATCH = 1
const SCORE_SPACE_WORD_JUMP = 0.9
const SCORE_NON_SPACE_WORD_JUMP = 0.8
const SCORE_CHARACTER_JUMP = 0.17
const PENALTY_SKIPPED = 0.999
const PENALTY_CASE_MISMATCH = 0.9999
const PENALTY_NOT_COMPLETE = 0.99
const IS_GAP_REGEXP = /[\\\/_+.#"@\[({&]/
const IS_SPACE_REGEXP = /[\s-]/

function commandScoreInner(
  string: string,
  abbreviation: string,
  lowerString: string,
  lowerAbbreviation: string,
  stringIndex: number,
  abbreviationIndex: number,
  memo: Map<number, number>
): number {
  if (abbreviationIndex === abbreviation.length) return PENALTY_NOT_COMPLETE

  const memoKey = stringIndex * 1024 + abbreviationIndex
  const cached = memo.get(memoKey)
  if (cached !== undefined) return cached

  const abbreviationChar = lowerAbbreviation[abbreviationIndex]
  let index = lowerString.indexOf(abbreviationChar, stringIndex)
  let highScore = 0

  while (index >= 0) {
    const nextScore = commandScoreInner(
      string,
      abbreviation,
      lowerString,
      lowerAbbreviation,
      index + 1,
      abbreviationIndex + 1,
      memo
    )

    if (nextScore > 0) {
      let score = nextScore

      if (index === stringIndex) {
        score *= SCORE_CONTINUE_MATCH
      } else if (IS_SPACE_REGEXP.test(string[index - 1]) || IS_GAP_REGEXP.test(string[index - 1])) {
        // Word boundary after space or gap character
        score *= SCORE_SPACE_WORD_JUMP
        for (let i = stringIndex; i < index - 1; i++) {
          if (!IS_SPACE_REGEXP.test(string[i]) && !IS_GAP_REGEXP.test(string[i])) {
            score *= PENALTY_SKIPPED
          }
        }
      } else if (
        string[index] === string[index].toUpperCase() &&
        string[index] !== string[index].toLowerCase() &&
        string[index - 1] === string[index - 1].toLowerCase()
      ) {
        // CamelCase boundary
        score *= SCORE_NON_SPACE_WORD_JUMP
        for (let i = stringIndex; i < index - 1; i++) {
          score *= PENALTY_SKIPPED
        }
      } else {
        score *= SCORE_CHARACTER_JUMP
        for (let i = stringIndex; i < index; i++) {
          score *= PENALTY_SKIPPED
        }
      }

      if (string[index] !== abbreviation[abbreviationIndex]) {
        score *= PENALTY_CASE_MISMATCH
      }

      if (score > highScore) highScore = score
    }

    index = lowerString.indexOf(abbreviationChar, index + 1)
  }

  memo.set(memoKey, highScore)
  return highScore
}

export default function commandScore(string: string, abbreviation: string, aliases?: string[]): number {
  if (abbreviation.length === 0) return 1
  if (string.length === 0) return 0

  const candidates = aliases ? [string, ...aliases] : [string]
  let best = 0

  for (const candidate of candidates) {
    if (candidate.length === 0) continue
    if (candidate === abbreviation) return 1.0

    const score = commandScoreInner(
      candidate,
      abbreviation,
      candidate.toLowerCase(),
      abbreviation.toLowerCase(),
      0,
      0,
      new Map()
    )
    if (score > best) best = score
  }

  return best
}
