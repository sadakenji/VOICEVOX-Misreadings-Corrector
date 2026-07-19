/**
 * エンジン読みの取得
 *  - engineモード: VOICEVOX Engine の /audio_query から accent_phrases のモーラを抽出
 *  - mockモード:   解析器読みを土台に、台本アノテーションの mockMisread を注入して
 *                  「エンジンが誤読した」状況を決定的に再現する（エンジン不要の自己検証用）
 */

import { normalizeKana } from "./normalize.js";
import type { AnalyzedSentence, TestSentence } from "./types.js";

interface Mora {
  text: string;
}
interface AccentPhrase {
  moras: Mora[];
  pause_mora?: Mora | null;
}
interface AudioQuery {
  accent_phrases: AccentPhrase[];
}

/** VOICEVOX Engine からエンジン読み（正規化済みカナ）を取得する */
export async function fetchEngineKana(
  baseUrl: string,
  speaker: number,
  text: string
): Promise<string> {
  const url = `${baseUrl}/audio_query?speaker=${speaker}&text=${encodeURIComponent(text)}`;
  const res = await fetch(url, { method: "POST" });
  if (!res.ok) {
    throw new Error(`audio_query 失敗: HTTP ${res.status} ${await res.text()}`);
  }
  const query = (await res.json()) as AudioQuery;
  const kana = query.accent_phrases
    .map((ap) => ap.moras.map((m) => m.text).join(""))
    .join("");
  // pause_mora は無音であり読みに含めない
  return normalizeKana(kana);
}

/**
 * mockエンジン読みの生成:
 * 解析器の出所付きカナ列をベースに、riskSpans の mockMisread を該当トークン区間へ注入する。
 * 解析器読みと注入区間以外は一致するため、パイプラインの検出結果は注入区間と
 * 正確に一致するはず — これがアライメント＋逆写像の自己検証になる。
 */
export function buildMockEngineKana(sentence: TestSentence, analyzed: AnalyzedSentence): {
  kana: string;
  injected: Array<{ surface: string; start: number; end: number }>;
} {
  const injected: Array<{ surface: string; start: number; end: number }> = [];

  // 注入対象: riskSpan.surface の最初の出現位置に重なるトークン集合
  const plans: Array<{ tokenIdxs: Set<number>; misread: string; surface: string; start: number; end: number }> = [];
  for (const span of sentence.riskSpans) {
    if (!span.mockMisread) continue;
    const s = sentence.text.indexOf(span.surface);
    if (s < 0) continue;
    const e = s + [...span.surface].length;
    const tokenIdxs = new Set<number>();
    analyzed.tokens.forEach((tok, idx) => {
      if (tok.start < e && tok.end > s) tokenIdxs.add(idx);
    });
    if (tokenIdxs.size === 0) continue;
    plans.push({ tokenIdxs, misread: normalizeKana(span.mockMisread), surface: span.surface, start: s, end: e });
    injected.push({ surface: span.surface, start: s, end: e });
  }

  // 出所付きカナ列をトークン単位に走査し、注入対象トークン群を誤読カナへ置換
  let out = "";
  let i = 0;
  while (i < analyzed.chars.length) {
    const tIdx = analyzed.chars[i].tokenIndex;
    const plan = plans.find((p) => p.tokenIdxs.has(tIdx));
    if (!plan) {
      out += analyzed.chars[i].ch;
      i++;
      continue;
    }
    // このplanに属する連続区間をまとめて置換（1回だけ出力）
    while (i < analyzed.chars.length && plan.tokenIdxs.has(analyzed.chars[i].tokenIndex)) i++;
    out += plan.misread;
    plan.tokenIdxs.clear(); // 二重出力防止
  }
  // 注入により生じた境界の母音連続も含め、最終形を一括正規化して正準空間を揃える
  return { kana: normalizeKana(out), injected };
}
