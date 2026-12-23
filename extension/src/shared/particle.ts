// Korean postpositions (docs/extension.md section 6.13). A particle follows the sound that ends the
// word before it: 이/가, 을/를, 은/는, 와/과, (으)로 and a few more are written in a catalog as one
// placeholder, `{by|이/가}`, which stands for the argument `by` followed by the right particle.
// Pure: no VS Code, no DOM; the webview and the extension format a key the same way.
//
// How the end of a word is read (the same everywhere):
//   * Trailing characters that are neither a letter nor a digit (quotes, brackets, `.`, `/`, spaces)
//     are skipped, so `"src/a.ts"` and `(Claude Code)` end in their last letter.
//   * A Hangul syllable has a final consonant (batchim) when its jongseong is not empty. `ㄹ` is the
//     one batchim that takes the vowel form of (으)로.
//   * A digit is read as its Sino-Korean name: 0 영, 1 일, 2 이, 3 삼, 4 사, 5 오, 6 육, 7 칠,
//     8 팔, 9 구. Final consonant: 0 1 3 6 7 8. `ㄹ` ending (like vowels for (으)로): 1 7 8.
//   * A product or tool name that Korean readers say as a word is read by its spoken form from
//     `SPOKEN_NAMES`, matched case-insensitively on the whole value or its trailing words (longest
//     match first, so `Claude Code` and `VS Code` match before a single last word).
//   * Otherwise, a Latin letter is read as its Korean letter name (에이, 비, 씨, ...). Four names
//     end in a consonant: l 엘, r 알 (both `ㄹ`), m 엠, n 엔. Every other letter name ends in a
//     vowel. Case does not matter. This follows the letter, not the pronunciation of the word.
//   * Any other letter (Han characters, Cyrillic, ...) counts as ending in a vowel.
//   * A word with no letter or digit at all, and the empty word, ends in a vowel.

/** One particle family: the form after a final consonant and the form after a vowel. */
export interface ParticlePair {
  /** After a final consonant. */
  readonly consonant: string;
  /** After a vowel. */
  readonly vowel: string;
  /** The vowel form also follows a final `ㄹ` ((으)로). */
  readonly rieulLikeVowel?: boolean;
}

const pair = (consonant: string, vowel: string, rieulLikeVowel = false): ParticlePair => ({
  consonant,
  vowel,
  rieulLikeVowel,
});

/** The pairs a catalog may write, by the text between `|` and `}`. Each is written `A/B`. */
export const PARTICLE_PAIRS: Readonly<Record<string, ParticlePair>> = {
  "이/가": pair("이", "가"),
  "을/를": pair("을", "를"),
  "은/는": pair("은", "는"),
  "와/과": pair("과", "와"),
  "과/와": pair("과", "와"),
  "으로/로": pair("으로", "로", true),
  "으로서/로서": pair("으로서", "로서", true),
  "으로써/로써": pair("으로써", "로써", true),
  "이나/나": pair("이나", "나"),
  "이란/란": pair("이란", "란"),
  "이랑/랑": pair("이랑", "랑"),
  "이라고/라고": pair("이라고", "라고"),
  "이든/든": pair("이든", "든"),
  "이에요/예요": pair("이에요", "예요"),
  "아/야": pair("아", "야"),
};

type Ending = "vowel" | "consonant" | "rieul";

const DIGITS: Readonly<Record<string, Ending>> = {
  "0": "consonant", // 영
  "1": "rieul", // 일
  "2": "vowel", // 이
  "3": "consonant", // 삼
  "4": "vowel", // 사
  "5": "vowel", // 오
  "6": "consonant", // 육
  "7": "rieul", // 칠
  "8": "rieul", // 팔
  "9": "vowel", // 구
};

/** Korean letter names that end in a consonant: 엘, 알 (ㄹ), 엠, 엔. */
const LATIN: Readonly<Record<string, Ending>> = {
  l: "rieul",
  r: "rieul",
  m: "consonant",
  n: "consonant",
};

/**
 * Product and tool names Korean readers pronounce as words (docs/extension.md section 6.13),
 * mapped from lowercase name to spoken Korean form.
 */
export const SPOKEN_NAMES: Readonly<Record<string, string>> = {
  cursor: "커서",
  codex: "코덱스",
  "claude code": "클로드 코드",
  claude: "클로드",
  copilot: "코파일럿",
  git: "깃",
  github: "깃허브",
  "vs code": "브이에스 코드",
  lemon: "레몬",
  node: "노드",
  rust: "러스트",
  python: "파이썬",
  docker: "도커",
  budget: "버짓",
  reset: "리셋",
  report: "리포트",
  export: "익스포트",
  import: "임포트",
  test: "테스트",
  limit: "리밋",
  format: "포맷",
  cache: "캐시",
  route: "라우트",
  input: "인풋",
  output: "아웃풋",
};

const MAX_SPOKEN_WORDS = Math.max(...Object.keys(SPOKEN_NAMES).map((k) => k.split(" ").length));

const LETTER_OR_DIGIT = /[\p{L}\p{N}]/u;
const OUTER_PUNCT = /^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu;
const WORD_SPLIT = /[\s/\\()[\]{}"'“”‘’]+/;

/** The spoken Korean form of `word` when it (or its trailing words) matches `SPOKEN_NAMES`. */
function spokenFormOf(word: string): string | undefined {
  const tokens = word
    .split(WORD_SPLIT)
    .map((part) => part.replace(OUTER_PUNCT, ""))
    .filter(Boolean);
  if (tokens.length === 0) return undefined;
  const max = Math.min(MAX_SPOKEN_WORDS, tokens.length);
  for (let count = max; count >= 1; count--) {
    const key = tokens.slice(-count).join(" ").toLowerCase();
    if (Object.prototype.hasOwnProperty.call(SPOKEN_NAMES, key)) {
      return SPOKEN_NAMES[key];
    }
  }
  return undefined;
}

/** Ending of the last letter or digit of `word`, without consulting `SPOKEN_NAMES`. */
function lastSoundEnding(word: string): Ending {
  const chars = [...word];
  for (let i = chars.length - 1; i >= 0; i--) {
    const ch = chars[i] as string;
    if (!LETTER_OR_DIGIT.test(ch)) continue;
    const code = ch.codePointAt(0) as number;
    if (code >= 0xac00 && code <= 0xd7a3) {
      const jongseong = (code - 0xac00) % 28;
      return jongseong === 0 ? "vowel" : jongseong === 8 ? "rieul" : "consonant";
    }
    // Compatibility jamo: consonants ㄱ..ㅎ end in a consonant, vowels ㅏ..ㅣ do not.
    if (code >= 0x3131 && code <= 0x314e) return code === 0x3139 ? "rieul" : "consonant";
    if (code >= 0x314f && code <= 0x3163) return "vowel";
    if (ch in DIGITS) return DIGITS[ch] as Ending;
    return LATIN[ch.toLowerCase()] ?? "vowel";
  }
  return "vowel";
}

/** How the last letter or digit of `word` ends. */
export function endingOf(word: string): Ending {
  const spoken = spokenFormOf(word);
  return lastSoundEnding(spoken ?? word);
}

/** True when the word ends in a final consonant (batchim), including `ㄹ`. */
export function hasFinalConsonant(word: string): boolean {
  return endingOf(word) !== "vowel";
}

/** Whether `text` (the part after `|`) is a pair this module knows. */
export function isParticlePair(text: string): boolean {
  return Object.prototype.hasOwnProperty.call(PARTICLE_PAIRS, text);
}

/**
 * The particle of `pairText` (`이/가`) that follows `word`. A pair this module does not know is
 * returned as its first form, so that a typo in a catalog shows instead of vanishing.
 */
export function particle(word: string, pairText: string): string {
  if (!isParticlePair(pairText)) return pairText.split("/")[0] ?? pairText;
  const forms = PARTICLE_PAIRS[pairText] as ParticlePair;
  const ending = endingOf(word);
  if (ending === "vowel" || (ending === "rieul" && forms.rieulLikeVowel === true)) {
    return forms.vowel;
  }
  return forms.consonant;
}
