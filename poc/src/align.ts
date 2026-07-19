/**
 * カナ列アライメント
 *
 * A: エンジン読み（出所不明・正とみなす側）
 * B: 解析器読み（出所＝トークン番号付き）
 * を編集距離ベースのDP（Needleman–Wunsch と同型）で整列し、
 * 不一致区間をB側の出所を通じて表層オフセットへ逆写像する。
 */

import type { AnalyzedSentence, Candidate, ProvenancedChar } from "./types.js";

type Op = "match" | "sub" | "insA" | "insB"; // insA: A側のみ（エンジンに余分な音） / insB: B側のみ

export interface AlignmentResult {
  ops: Array<{ op: Op; a?: string; b?: ProvenancedChar }>;
  distance: number;
}

/** 文字単位のグローバルアライメント（match=0, sub=1, indel=1） */
export function alignKana(a: string, b: ProvenancedChar[]): AlignmentResult {
  const A = [...a];
  const n = A.length;
  const m = b.length;
  // dp[i][j] = A[0..i) と B[0..j) の最小コスト
  const dp: number[][] = Array.from({ length: n + 1 }, () => new Array(m + 1).fill(0));
  for (let i = 1; i <= n; i++) dp[i][0] = i;
  for (let j = 1; j <= m; j++) dp[0][j] = j;
  for (let i = 1; i <= n; i++) {
    for (let j = 1; j <= m; j++) {
      const subCost = dp[i - 1][j - 1] + (A[i - 1] === b[j - 1].ch ? 0 : 1);
      dp[i][j] = Math.min(subCost, dp[i - 1][j] + 1, dp[i][j - 1] + 1);
    }
  }
  // バックトレース（一致を優先して復元し、不一致区間をなるべく凝集させる）
  const ops: AlignmentResult["ops"] = [];
  let i = n;
  let j = m;
  while (i > 0 || j > 0) {
    if (i > 0 && j > 0 && dp[i][j] === dp[i - 1][j - 1] + (A[i - 1] === b[j - 1].ch ? 0 : 1)) {
      ops.push({ op: A[i - 1] === b[j - 1].ch ? "match" : "sub", a: A[i - 1], b: b[j - 1] });
      i--;
      j--;
    } else if (i > 0 && dp[i][j] === dp[i - 1][j] + 1) {
      ops.push({ op: "insA", a: A[i - 1] });
      i--;
    } else {
      ops.push({ op: "insB", b: b[j - 1] });
      j--;
    }
  }
  ops.reverse();
  return { ops, distance: dp[n][m] };
}

/**
 * アライメント結果から不一致区間を抽出し、表層オフセットへ逆写像する。
 * 連続する非match操作を1区間にまとめ、区間内のB側文字が属するトークンの
 * 表層範囲の和集合を候補範囲とする。B側文字を含まない区間（A側のみの挿入）は、
 * 直前のB側文字のトークンに帰属させる。
 */
export function extractCandidates(
  alignment: AlignmentResult,
  analyzed: AnalyzedSentence,
  sentenceText: string
): Candidate[] {
  const { ops } = alignment;
  const candidates: Candidate[] = [];

  let k = 0;
  let lastTokenIndex = -1; // 直前に見たB側文字のトークン
  while (k < ops.length) {
    if (ops[k].op === "match") {
      lastTokenIndex = ops[k].b!.tokenIndex;
      k++;
      continue;
    }
    // 不一致区間の開始
    const start = k;
    let end = k;
    while (end < ops.length && ops[end].op !== "match") end++;

    const engineKana = ops
      .slice(start, end)
      .map((o) => o.a ?? "")
      .join("");
    const analyzerKana = ops
      .slice(start, end)
      .map((o) => o.b?.ch ?? "")
      .join("");
    const tokenIdxSet = new Set<number>();
    for (let t = start; t < end; t++) {
      if (ops[t].b) tokenIdxSet.add(ops[t].b!.tokenIndex);
    }
    if (tokenIdxSet.size === 0 && lastTokenIndex >= 0) tokenIdxSet.add(lastTokenIndex);

    if (tokenIdxSet.size > 0) {
      const idxs = [...tokenIdxSet];
      const s = Math.min(...idxs.map((ti) => analyzed.tokens[ti].start));
      const e = Math.max(...idxs.map((ti) => analyzed.tokens[ti].end));
      candidates.push({
        start: s,
        end: e,
        surface: sentenceText.slice(s, e),
        engineKana,
        analyzerKana,
        engineReading: "",
        analyzerReading: "",
        tokenIdxs: idxs,
      });
    }
    // 区間末尾のB側トークンを更新
    for (let t = end - 1; t >= start; t--) {
      if (ops[t].b) {
        lastTokenIndex = ops[t].b!.tokenIndex;
        break;
      }
    }
    k = end;
  }

  const merged = mergeAdjacent(candidates, sentenceText);
  // 最終パス: 候補ごとに、関与トークンを覆う操作範囲の完全な読みを算出する。
  // 断片（不一致部分のみ）は文脈が欠けて読みにくく、等価判定にも使えないため、
  // 一致部分を含むトークン範囲全体の engine/analyzer 読みを付与する。
  for (const c of merged) {
    const idxSet = new Set(c.tokenIdxs);
    let first = -1;
    let last = -1;
    ops.forEach((o, i) => {
      if (o.b && idxSet.has(o.b.tokenIndex)) {
        if (first < 0) first = i;
        last = i;
      }
    });
    if (first >= 0) {
      const range = ops.slice(first, last + 1);
      c.engineReading = range.map((o) => o.a ?? "").join("");
      c.analyzerReading = range.map((o) => o.b?.ch ?? "").join("");
    }
  }
  return merged;
}

/** 表層上で隣接・重複する候補を1つに統合する */
function mergeAdjacent(cands: Candidate[], text: string): Candidate[] {
  if (cands.length <= 1) return cands;
  const sorted = [...cands].sort((x, y) => x.start - y.start);
  const out: Candidate[] = [sorted[0]];
  for (let i = 1; i < sorted.length; i++) {
    const prev = out[out.length - 1];
    const cur = sorted[i];
    if (cur.start <= prev.end) {
      prev.end = Math.max(prev.end, cur.end);
      prev.surface = text.slice(prev.start, prev.end);
      prev.engineKana += cur.engineKana;
      prev.analyzerKana += cur.analyzerKana;
      prev.tokenIdxs = [...new Set([...prev.tokenIdxs, ...cur.tokenIdxs])];
    } else {
      out.push(cur);
    }
  }
  return out;
}
