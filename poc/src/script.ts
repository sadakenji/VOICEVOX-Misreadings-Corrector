/**
 * 実台本の読み込みと文分割
 *
 * 第二段検証用: 注釈のないプレーンテキスト台本（UTF-8）を文単位に分割する。
 * 分割規則は「。！？!?の直後」および改行。空行・空白のみの行は除外する。
 * ※ 括弧内の句点などの厳密な扱いは本実装で詰める。PoCでは単純規則とする。
 */

import { readFileSync } from "node:fs";

export function splitSentences(text: string): string[] {
  return text
    .split(/\r?\n/)
    .flatMap((line) => line.split(/(?<=[。！？!?])/))
    .map((s) => s.trim())
    .filter((s) => s.length > 0);
}

export function loadScriptFile(path: string): string[] {
  return splitSentences(readFileSync(path, "utf-8"));
}

/** fetch-kana モードの出力形式 */
export interface KanaFile {
  engine_url: string;
  speaker: number;
  engine_version: string | null;
  fetched_at: string;
  sentences: Array<{ index: number; text: string; engineKana: string }>;
}
