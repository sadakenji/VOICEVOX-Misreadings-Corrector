/**
 * カナ正規化ルール v0
 *
 * エンジン読み（VOICEVOX audio_query のモーラ）と解析器読み（Sudachi/kuromoji）は
 * 「読みが正しくても」表記が食い違う。両者を共通の正準形に写すのが本モジュール。
 * この検証の主目的は、このルール集の過不足を実データで洗い出すこと。
 *
 * 正準形の定義:
 *  - すべてカタカナ
 *  - 助詞ハ/ヘは発音形ワ/エ（※これは品詞情報が要るため analyzer 側で処理。ここでは扱わない）
 *  - ヲ→オ、ヂ→ジ、ヅ→ズ
 *  - 長音は「ー」に統一（オ段+ウ、エ段+イ、同母音の連続 等）
 */

const HIRA_START = 0x3041;
const HIRA_END = 0x3096;
const KATA_OFFSET = 0x60;

/** ひらがな→カタカナ */
export function hiraToKata(s: string): string {
  let out = "";
  for (const ch of s) {
    const code = ch.codePointAt(0)!;
    out +=
      code >= HIRA_START && code <= HIRA_END
        ? String.fromCodePoint(code + KATA_OFFSET)
        : ch;
  }
  return out;
}

/** カナ1文字の母音クラス（長音判定用）。非カナ・母音なしは null */
const VOWEL: Record<string, "a" | "i" | "u" | "e" | "o"> = {};
{
  const table: Array<[string, "a" | "i" | "u" | "e" | "o"]> = [
    ["アカガサザタダナハバパマヤラワャァヮ", "a"],
    ["イキギシジチヂニヒビピミリィ", "i"],
    ["ウクグスズツヅヌフブプムユルュゥヴ", "u"],
    ["エケゲセゼテデネヘベペメレェ", "e"],
    ["オコゴソゾトドノホボポモヨロヲョォ", "o"],
  ];
  for (const [chars, v] of table) for (const c of chars) VOWEL[c] = v;
}

export interface NormalizeOptions {
  /** オ段+ウ → 長音（コウ→コー）。既定 true */
  ouToLong?: boolean;
  /** エ段+イ → 長音（セイ→セー）。既定 true */
  eiToLong?: boolean;
  /** 同母音連続 → 長音（オオ→オー、クウ→クー）。既定 true */
  sameVowelToLong?: boolean;
}

const DEFAULT_OPTS: Required<NormalizeOptions> = {
  ouToLong: true,
  eiToLong: true,
  sameVowelToLong: true,
};

/**
 * 読みカナ列を正準形へ正規化する。
 * 入力は1文字=1音の粒度を保ったまま変換する（長音化は文字の置換であり削除ではない）ため、
 * 出所（provenance）配列と1:1対応が崩れない。
 */
export function normalizeKana(s: string, opts?: NormalizeOptions): string {
  const o = { ...DEFAULT_OPTS, ...opts };
  const kata = hiraToKata(s)
    .replace(/ヲ/g, "オ")
    .replace(/ヂ/g, "ジ")
    .replace(/ヅ/g, "ズ");

  const chars = [...kata];
  const out: string[] = [];
  for (let i = 0; i < chars.length; i++) {
    const ch = chars[i];
    const prev = out.length > 0 ? out[out.length - 1] : "";
    const prevVowel = prev === "ー" ? lastRealVowel(out) : VOWEL[prev] ?? null;

    if (prevVowel) {
      if (o.ouToLong && ch === "ウ" && prevVowel === "o") {
        out.push("ー");
        continue;
      }
      if (o.eiToLong && ch === "イ" && prevVowel === "e") {
        out.push("ー");
        continue;
      }
      if (
        o.sameVowelToLong &&
        VOWEL[ch] === prevVowel &&
        "アイウエオ".includes(ch)
      ) {
        // 母音字そのものによる引き延ばし（オオ、クウ、チイ 等）のみ長音化。
        // 子音付きカナ（例: ハハ=母）は語であり長音ではないため対象外。
        out.push("ー");
        continue;
      }
    }
    out.push(ch);
  }
  return out.join("");
}

/** 直前の「ー」を遡って実母音を得る */
function lastRealVowel(out: string[]): "a" | "i" | "u" | "e" | "o" | null {
  for (let i = out.length - 1; i >= 0; i--) {
    if (out[i] === "ー") continue;
    return VOWEL[out[i]] ?? null;
  }
  return null;
}

/** カタカナ・長音・促音等、読み文字として扱う文字か */
export function isKanaChar(ch: string): boolean {
  const code = ch.codePointAt(0)!;
  return (code >= 0x30a1 && code <= 0x30fa) || ch === "ー" || ch === "ッ" || ch === "ン";
}
