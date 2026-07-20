/**
 * 解析器アダプタ
 *  - sudachi: sudachi.rs CLI をサブプロセス実行（初版本命。要ローカルインストール）
 *  - kuromoji: kuromoji.js（純JS/IPADIC。フォールバック）
 *
 * 共通後処理 buildAnalyzedSentence() で、
 *  - 記号トークンの除去
 *  - 助詞ハ/ヘ→ワ/エ の発音化（品詞情報を使う。文字列正規化では安全にできないため）
 *  - 読みの正準形化と出所（トークン番号）付きカナ列の構築
 * を行う。
 */

import { spawnSync } from "node:child_process";
import { createRequire } from "node:module";
import { normalizeKana, isKanaChar, hiraToKata } from "../normalize.js";
import type { AnalyzedSentence, AnalyzerAdapter, ProvenancedChar, Token } from "../types.js";

/**
 * トークン列から出所付き正規化カナ列を構築する。
 *
 * 重要: 長音化などの正規化は「文全体のカナ列に対して一括で」行う。
 * トークン単位で正規化すると、単語境界をまたぐ母音連続（「外を」ソト+オ、
 * 「見ている」テ+イル 等）の扱いがエンジン側（境界情報なしの一括正規化）と
 * 食い違い、正しい読みが偽陽性になる。エンジン読み・期待読み・解析器読みの
 * 3者を同一の正準空間に置くため、正規化の適用単位を全側で統一する。
 * normalizeKana は1文字→1文字の置換のみ（削除しない）であるため、
 * 一括正規化後も出所配列との index 対応は崩れない。
 */
export function buildAnalyzedSentence(tokens: Token[]): AnalyzedSentence {
  const rawChars: ProvenancedChar[] = [];
  const unknownTokenIndexes: number[] = [];

  tokens.forEach((tok, idx) => {
    let reading = tok.reading;

    // 助詞の発音化（は→ワ、へ→エ）。品詞が助詞のときのみ。
    if (tok.pos.startsWith("助詞")) {
      if (tok.surface === "は") reading = "ワ";
      else if (tok.surface === "へ") reading = "エ";
    }

    if (reading == null) {
      // 読み不明（数字・英字など）。カバレッジ警告対象。
      unknownTokenIndexes.push(idx);
      return;
    }
    for (const ch of hiraToKata(reading)) {
      if (isKanaChar(ch)) rawChars.push({ ch, tokenIndex: idx });
    }
  });

  // 文全体で一括正規化し、出所を index 対応で引き継ぐ
  const normalized = normalizeKana(rawChars.map((c) => c.ch).join(""));
  const chars: ProvenancedChar[] = [...normalized].map((ch, i) => ({
    ch,
    tokenIndex: rawChars[i].tokenIndex,
  }));

  return { tokens, chars, unknownTokenIndexes };
}

/* ------------------------------------------------------------------ */
/* kuromoji.js                                                         */
/* ------------------------------------------------------------------ */

// kuromoji は CommonJS かつ型定義がないため require で読み込む
const require_ = createRequire(import.meta.url);

interface KuromojiToken {
  surface_form: string;
  reading?: string;
  pos: string;
  word_position: number; // 1-origin
}

let kuromojiTokenizer: { tokenize(text: string): KuromojiToken[] } | null = null;

async function getKuromoji(): Promise<{ tokenize(text: string): KuromojiToken[] }> {
  if (kuromojiTokenizer) return kuromojiTokenizer;
  const kuromoji = require_("kuromoji");
  const dicPath = require_.resolve("kuromoji/package.json").replace(/package\.json$/, "dict");
  kuromojiTokenizer = await new Promise((resolve, reject) => {
    kuromoji.builder({ dicPath }).build((err: unknown, tokenizer: never) => {
      if (err) reject(err);
      else resolve(tokenizer);
    });
  });
  return kuromojiTokenizer!;
}

export const kuromojiAdapter: AnalyzerAdapter = {
  name: "kuromoji",
  async analyze(text: string): Promise<Token[]> {
    const tokenizer = await getKuromoji();
    const raw = tokenizer.tokenize(text);
    const tokens: Token[] = [];
    for (const t of raw) {
      const start = t.word_position - 1;
      const end = start + [...t.surface_form].length;
      if (t.pos === "記号") {
        // 句読点・記号は読みを持たないので除外（オフセットは保持しない）
        continue;
      }
      let reading: string | null = t.reading ?? null;
      if (reading == null) {
        // 未知語: 表層がカナならそれを読みとみなす。それ以外は読み不明。
        const kata = hiraToKata(t.surface_form);
        reading = [...kata].every((c) => isKanaChar(c)) ? kata : null;
      }
      tokens.push({ surface: t.surface_form, reading, start, end, pos: t.pos });
    }
    return tokens;
  },
};

/* ------------------------------------------------------------------ */
/* sudachi.rs CLI                                                      */
/* ------------------------------------------------------------------ */

/**
 * `sudachi -m A -a`（sudachi.rs）または `sudachipy -m A -a`（SudachiPy CLI。
 * 同じRustコアのラッパーで出力形式は同一）の出力を解析する。
 * 出力例（タブ区切り）:
 *   外国\t名詞,普通名詞,一般,*,*,*\t外国\t外国\tガイコク\t0\t[]
 *   三\t名詞,数詞,*,*,*,*\t3\t三\tサン\t-1\t[]\t(OOV)
 *   EOS
 * フィールド: 表層 / 品詞 / 正規化形 / 辞書形 / 読み / 辞書ID / 同義語群 / (OOV)
 */
export function createSudachiAdapter(binPath?: string, mode = "A"): AnalyzerAdapter {
  const candidates = binPath ? [binPath] : ["sudachi", "sudachipy"];
  let resolved: string | null = null;
  const isWindows = process.platform === "win32";

  /** Windows版Pythonのstdioがcp932になりカナが化けるのを防ぐ（SudachiPy CLI向け） */
  function sudachiEnv(): NodeJS.ProcessEnv {
    return { ...process.env, PYTHONUTF8: "1", PYTHONIOENCODING: "utf-8" };
  }

  function run(text: string) {
    const bins = resolved ? [resolved] : candidates;
    const failures: string[] = [];
    for (const bin of bins) {
      // Windows: .bat/.cmd はシェルなしで起動できず、PATH解決の挙動もcmdと異なるため
      // shell 経由で起動する。args配列＋shell:true はNodeが非推奨（DEP0190）のため、
      // 引数は固定文字列のみであることを利用して単一コマンド文字列で渡す。
      const res = isWindows
        ? spawnSync(`"${bin}" -m ${mode} -a`, {
            input: text + "\n",
            encoding: "utf-8" as const,
            shell: true,
            env: sudachiEnv(),
          })
        : spawnSync(bin, ["-m", mode, "-a"], {
            input: text + "\n",
            encoding: "utf-8" as const,
            env: sudachiEnv(),
          });
      if (!res.error && res.status === 0) {
        resolved = bin;
        return res;
      }
      failures.push(
        `${bin}: ` +
          (res.error
            ? res.error.message
            : `exit=${res.status}${res.stderr ? ` stderr=${res.stderr.slice(0, 300)}` : ""}`)
      );
    }
    throw new Error(
      `sudachi/sudachipy の実行に失敗しました。\n` +
        failures.map((f) => `  - ${f}`).join("\n") +
        `\npip install sudachipy sudachidict_core または sudachi.rs の導入とPATHを確認してください（README参照）`
    );
  }

  return {
    name: `sudachi(${mode})`,
    async analyze(text: string): Promise<Token[]> {
      const res = run(text);
      const tokens: Token[] = [];
      let cursor = 0;
      for (const line of res.stdout.split("\n")) {
        if (line === "EOS" || line.trim() === "") continue;
        const f = line.split("\t");
        const surface = f[0];
        const pos = (f[1] ?? "").split(",")[0] ?? "";
        const readingRaw = f[4] ?? "";
        // 表層の位置は入力文を先頭から突き合わせて求める（Sudachiは位置を出力しない）
        const start = text.indexOf(surface, cursor);
        if (start < 0) continue; // 正規化で表層が変わった等。検証段階では読み飛ばして記録
        const end = start + [...surface].length;
        cursor = end;
        if (pos === "補助記号" || pos === "空白") continue;
        const reading =
          readingRaw && readingRaw !== "*"
            ? readingRaw
            : [...hiraToKata(surface)].every((c) => isKanaChar(c))
              ? hiraToKata(surface)
              : null;
        tokens.push({ surface, reading, start, end, pos });
      }
      return tokens;
    },
  };
}
