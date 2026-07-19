/**
 * 候補の等価判定（自動分類）
 *
 * エンジン読みと解析器読みの不一致のうち、「どちらも誤りではない」体系的な差分を
 * 分類し、ユーザ確認から自動的に外す。sudachi比較で確定した残FPの2クラスに対応する。
 *
 *  - 音韻等価: 合成時の音変化で、辞書の読みには現れない
 *      促音化: ジュッコ(engine) vs ジューコ(analyzer)  … ッ ↔ ー/ウ の1箇所差
 *      連濁:   ギミ(engine)   vs キミ(analyzer)        … 語頭の清濁1箇所差
 *  - 読み異形: どちらも正しい読みの自由変異（合成されるのはエンジン側）
 *      アシタ/アス（明日）、ワタシ/ワタクシ（私） … テーブル照合
 *
 * 注意: 異形テーブルは「意味の変わらない自由変異」専用。カタ/ホウ（方）のような
 * 意味・用法が変わる多義はここに入れてはならない（それは検出すべき本命の差分）。
 *
 * 本PoCでは表層・品詞条件を付けない保守的な文字列規則に留める。本実装では
 * 促音化に数詞+助数詞の品詞条件、連濁に接尾辞的形態素の条件を付けて精度を上げる。
 */

import type { Candidate } from "./types.js";

export type CandidateClass =
  | "unclassified" // 本命の差分（ユーザ確認対象）
  | "phonological_sokuon" // 促音化等価
  | "phonological_rendaku" // 連濁等価
  | "variant"; // 読み異形

export interface VariantEntry {
  /** 表層条件（省略時は読みペアのみで判定） */
  surface?: string;
  /** 等価とみなす読みペア（正規化済みカナ、順不同） */
  readings: [string, string];
}

/** 清音→濁音の対応（連濁判定用） */
const DAKU: Record<string, string> = {
  カ: "ガ", キ: "ギ", ク: "グ", ケ: "ゲ", コ: "ゴ",
  サ: "ザ", シ: "ジ", ス: "ズ", セ: "ゼ", ソ: "ゾ",
  タ: "ダ", チ: "ジ", ツ: "ズ", テ: "デ", ト: "ド",
  ハ: "バ", ヒ: "ビ", フ: "ブ", ヘ: "ベ", ホ: "ボ",
};

/** 促音化: 同長・1箇所のみ engine=ッ / analyzer=ー or ウ */
export function isSokuonEquivalent(engine: string, analyzer: string): boolean {
  const e = [...engine];
  const a = [...analyzer];
  if (e.length !== a.length || e.length === 0) return false;
  let diff = -1;
  for (let i = 0; i < e.length; i++) {
    if (e[i] !== a[i]) {
      if (diff >= 0) return false;
      diff = i;
    }
  }
  if (diff < 0) return false;
  return e[diff] === "ッ" && (a[diff] === "ー" || a[diff] === "ウ");
}

/** 連濁: 同長・語頭1箇所のみの清濁差（engine側が濁音） */
export function isRendakuEquivalent(engine: string, analyzer: string): boolean {
  const e = [...engine];
  const a = [...analyzer];
  if (e.length !== a.length || e.length === 0) return false;
  if (e[0] === a[0]) return false;
  if (DAKU[a[0]] !== e[0]) return false;
  for (let i = 1; i < e.length; i++) if (e[i] !== a[i]) return false;
  return true;
}

/** 異形テーブル照合（順不同・表層条件は任意） */
export function isVariant(
  table: VariantEntry[],
  surface: string,
  engine: string,
  analyzer: string
): boolean {
  return table.some((v) => {
    if (v.surface && v.surface !== surface) return false;
    const [r1, r2] = v.readings;
    return (engine === r1 && analyzer === r2) || (engine === r2 && analyzer === r1);
  });
}

/** 候補を分類する。判定にはトークン範囲の完全な読み（engineReading/analyzerReading）を使う */
export function classifyCandidate(c: Candidate, variantTable: VariantEntry[]): CandidateClass {
  const e = c.engineReading;
  const a = c.analyzerReading;
  if (!e || !a) return "unclassified";
  if (isVariant(variantTable, c.surface, e, a)) return "variant";
  if (isSokuonEquivalent(e, a)) return "phonological_sokuon";
  if (isRendakuEquivalent(e, a)) return "phonological_rendaku";
  return "unclassified";
}
