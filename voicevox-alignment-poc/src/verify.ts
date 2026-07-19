/**
 * アライメント技術検証スクリプト
 *
 * mockモード（エンジン不要・自己検証）:
 *   解析器読みに合成誤読を注入した「mockエンジン読み」でパイプラインを回し、
 *   検出候補が注入箇所と正確に一致するか（＝アライメント＋逆写像の正しさ）を自動判定する。
 *
 * engineモード（要VOICEVOX Engine起動）:
 *   実エンジンの読みと正解アノテーションを突き合わせ、
 *   (1) 正規化ルールの偽陽性、(2) 実誤読の検出可否、(3) 盲点（両者一致の誤読）を分類する。
 *
 * 使い方:
 *   npx tsx src/verify.ts --mode mock   --analyzer kuromoji
 *   npx tsx src/verify.ts --mode engine --analyzer sudachi --engine-url http://127.0.0.1:50021 --speaker 3
 *   npx tsx src/verify.ts --dump --analyzer kuromoji   # 解析器の素の読みを確認する
 */

import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { alignKana, extractCandidates } from "./align.js";
import { buildAnalyzedSentence, createSudachiAdapter, kuromojiAdapter } from "./analyzer/adapters.js";
import { buildMockEngineKana, fetchEngineKana } from "./engine.js";
import { classifyCandidate, type CandidateClass, type VariantEntry } from "./equivalence.js";
import { normalizeKana } from "./normalize.js";
import type { AnalyzerAdapter, Candidate, TestSentence } from "./types.js";

/* ---------------------------- 引数処理 ---------------------------- */

function arg(name: string, fallback?: string): string | undefined {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 ? process.argv[i + 1] : fallback;
}
const hasFlag = (name: string) => process.argv.includes(`--${name}`);

const mode = arg("mode", hasFlag("dump") ? "dump" : "mock")!;
const analyzerName = arg("analyzer", "kuromoji")!;
const engineUrl = arg("engine-url", "http://127.0.0.1:50021")!;
const speaker = Number(arg("speaker", "3"));
const dataPath =
  arg("data") ?? join(dirname(fileURLToPath(import.meta.url)), "..", "data", "test-scripts.json");

const analyzer: AnalyzerAdapter =
  analyzerName === "kuromoji" ? kuromojiAdapter : createSudachiAdapter(arg("sudachi-bin"));

const data = JSON.parse(readFileSync(dataPath, "utf-8")) as { sentences: TestSentence[] };

/* ---------------------------- 共通処理 ---------------------------- */

interface SentenceReport {
  id: string;
  verdict: string;
  detail: string[];
}

function overlaps(c: Candidate, start: number, end: number): boolean {
  return c.start < end && c.end > start;
}

function fmtCand(c: Candidate, cls?: CandidateClass): string {
  const label =
    cls === "phonological_sokuon" ? " ⇒ 自動解決(促音化)"
    : cls === "phonological_rendaku" ? " ⇒ 自動解決(連濁)"
    : cls === "variant" ? " ⇒ 自動解決(異形)"
    : "";
  return `[${c.start},${c.end}) 「${c.surface}」 engine=${c.engineReading || c.engineKana || "∅"} / analyzer=${c.analyzerReading || c.analyzerKana || "∅"}${label}`;
}

const variantTable: VariantEntry[] = JSON.parse(
  readFileSync(join(dirname(fileURLToPath(import.meta.url)), "..", "data", "variant-table.json"), "utf-8")
) as VariantEntry[];

/* ---------------------------- dump ---------------------------- */

async function runDump() {
  for (const s of data.sentences) {
    const tokens = await analyzer.analyze(s.text);
    const a = buildAnalyzedSentence(tokens);
    const kana = a.chars.map((c) => c.ch).join("");
    console.log(`\n${s.id}: ${s.text}`);
    console.log(
      "  tokens: " +
        tokens.map((t) => `${t.surface}(${t.reading ?? "?"})`).join(" ")
    );
    console.log(`  analyzerKana : ${kana}`);
    console.log(`  expectedKana : ${normalizeKana(s.expectedKana)}`);
    if (a.unknownTokenIndexes.length > 0) {
      console.log(
        "  ⚠ 読み不明トークン: " + a.unknownTokenIndexes.map((i) => tokens[i].surface).join(", ")
      );
    }
  }
}

/* ---------------------------- mockモード ---------------------------- */

async function runMock() {
  const reports: SentenceReport[] = [];
  let pass = 0;
  let fail = 0;
  let skip = 0;

  for (const s of data.sentences) {
    const tokens = await analyzer.analyze(s.text);
    const analyzed = buildAnalyzedSentence(tokens);
    const { kana: engineKana, injected } = buildMockEngineKana(s, analyzed);
    const analyzerKana = analyzed.chars.map((c) => c.ch).join("");

    const detail: string[] = [];
    if (analyzed.unknownTokenIndexes.length > 0) {
      detail.push(
        "⚠ 読み不明トークン（判定対象外）: " +
          analyzed.unknownTokenIndexes.map((i) => tokens[i].surface).join(", ")
      );
    }

    // 注入が解析器読みと同一になってしまった場合は自己検証にならないためSKIP
    if (injected.length > 0 && engineKana === analyzerKana) {
      reports.push({ id: s.id, verdict: "SKIP", detail: ["mock誤読が解析器読みと同一のため検証不能"] });
      skip++;
      continue;
    }

    const alignment = alignKana(engineKana, analyzed.chars);
    const candidates = extractCandidates(alignment, analyzed, s.text);
    for (const c of candidates) detail.push("候補: " + fmtCand(c));

    let ok = true;
    // 再現率: 注入区間はすべて候補で覆われるべき
    for (const inj of injected) {
      const hit = candidates.find((c) => overlaps(c, inj.start, inj.end));
      if (hit) {
        detail.push(`✓ 注入「${inj.surface}」を検出（候補「${hit.surface}」）`);
      } else {
        detail.push(`✗ 注入「${inj.surface}」が未検出`);
        ok = false;
      }
    }
    // 適合率: 注入区間に重ならない候補は逆写像の誤り
    for (const c of candidates) {
      if (!injected.some((inj) => overlaps(c, inj.start, inj.end))) {
        detail.push(`✗ 注入外の候補（偽検出）: ${fmtCand(c)}`);
        ok = false;
      }
    }
    // 注入なし文: 構成上 engine==analyzer なので候補ゼロのはず
    if (injected.length === 0 && candidates.length > 0) {
      detail.push("✗ 注入なし文で候補が発生");
      ok = false;
    }

    reports.push({ id: s.id, verdict: ok ? "PASS" : "FAIL", detail });
    ok ? pass++ : fail++;
  }

  printReports("mockモード（アライメント＋逆写像の自己検証）", reports);
  console.log(`\n合計: PASS ${pass} / FAIL ${fail} / SKIP ${skip}`);
  if (fail > 0) process.exitCode = 1;
}

/* ---------------------------- engineモード ---------------------------- */

async function runEngine() {
  const reports: SentenceReport[] = [];
  const counts = { ok: 0, resolved: 0, detected: 0, blind: 0, masked: 0, fp: 0, auto: { sokuon: 0, rendaku: 0, variant: 0 } };

  // --engine-fixture <json>: 過去のengineモード実行で得たエンジン読み {id: kana} を再生する。
  // エンジン読みは同一テキスト・同一エンジン版に対して決定的なので、
  // エンジン未起動の環境でも解析器比較を正確に行える。
  const fixturePath = arg("engine-fixture");
  const fixture: Record<string, string> | null = fixturePath
    ? (JSON.parse(readFileSync(fixturePath, "utf-8")) as Record<string, string>)
    : null;

  for (const s of data.sentences) {
    const tokens = await analyzer.analyze(s.text);
    const analyzed = buildAnalyzedSentence(tokens);
    const analyzerKana = analyzed.chars.map((c) => c.ch).join("");
    const expected = normalizeKana(s.expectedKana);
    const engineKana = fixture
      ? normalizeKana(fixture[s.id] ?? "")
      : await fetchEngineKana(engineUrl, speaker, s.text);
    if (fixture && !fixture[s.id]) {
      reports.push({ id: s.id, verdict: "SKIP", detail: ["フィクスチャにエンジン読みがありません"] });
      continue;
    }

    const detail: string[] = [
      `expected : ${expected}`,
      `engine   : ${engineKana}`,
      `analyzer : ${analyzerKana}`,
    ];
    if (analyzed.unknownTokenIndexes.length > 0) {
      detail.push(
        "⚠ 読み不明トークン: " + analyzed.unknownTokenIndexes.map((i) => tokens[i].surface).join(", ")
      );
    }

    const engineCorrect = engineKana === expected;
    const analyzerCorrect = analyzerKana === expected;

    const alignment = alignKana(engineKana, analyzed.chars);
    const candidates = extractCandidates(alignment, analyzed, s.text);
    const classes = candidates.map((c) => classifyCandidate(c, variantTable));
    candidates.forEach((c, i) => detail.push("候補: " + fmtCand(c, classes[i])));
    classes.forEach((cl) => {
      if (cl === "phonological_sokuon") counts.auto.sokuon++;
      else if (cl === "phonological_rendaku") counts.auto.rendaku++;
      else if (cl === "variant") counts.auto.variant++;
    });
    const unresolved = candidates.filter((_, i) => classes[i] === "unclassified");

    let verdict: string;
    if (engineCorrect && analyzerCorrect) {
      // 全一致 → 候補ゼロが理想。出た候補は正規化ルールの穴
      verdict = candidates.length === 0 ? "OK(全一致)" : "FP(正規化の穴)";
      if (candidates.length === 0) counts.ok++;
      else counts.fp += unresolved.length;
    } else if (!engineCorrect) {
      // エンジン誤読あり → 未解決候補で拾えたか。
      // 候補が全て自動解決されてしまった場合は等価ルールによるマスク（要注意）
      if (unresolved.length > 0) {
        verdict = "DETECTED(誤読検出)";
        counts.detected++;
      } else if (candidates.length > 0) {
        verdict = "MASKED(等価ルールが誤読を隠蔽=要ルール見直し)";
        counts.masked++;
      } else {
        verdict = "BLIND(両者一致の誤読=既知の盲点)";
        counts.blind++;
      }
    } else if (unresolved.length === 0) {
      // エンジンは正しく、解析器差分は全て自動解決 → ユーザ確認ゼロで完結
      verdict = "RESOLVED(自動解決)";
      counts.resolved++;
    } else {
      // エンジンは正しいが解析器が誤読 → 未解決候補は解析器起因の偽陽性
      verdict = "FP(解析器誤読)";
      counts.fp += unresolved.length;
    }

    // リスク区間の照合（参考情報）
    for (const span of s.riskSpans) {
      const st = s.text.indexOf(span.surface);
      if (st < 0) continue;
      const en = st + [...span.surface].length;
      const hit = candidates.some((c) => overlaps(c, st, en));
      detail.push(`risk「${span.surface}」(正=${normalizeKana(span.expectedKana)}): ${hit ? "候補あり" : "候補なし"}`);
    }

    reports.push({ id: s.id, verdict, detail });
  }

  printReports(`engineモード（${fixture ? "フィクスチャ再生: " + fixturePath : engineUrl + " speaker=" + speaker} analyzer=${analyzer.name}）`, reports);
  console.log(
    `\n集計: 全一致OK ${counts.ok} / 自動解決 ${counts.resolved} / 誤読検出 ${counts.detected} / 盲点 ${counts.blind} / マスク ${counts.masked} / 偽陽性(未分類) ${counts.fp}`
  );
  console.log(
    `自動解決の内訳: 促音化 ${counts.auto.sokuon} / 連濁 ${counts.auto.rendaku} / 異形 ${counts.auto.variant}`
  );
  console.log("※ 偽陽性(未分類)が残ればルール改善の材料。盲点はLLM/試聴で補う領域（仕様書§9.1）。");
}

/* ---------------------------- 出力 ---------------------------- */

function printReports(title: string, reports: SentenceReport[]) {
  console.log(`\n===== ${title} =====`);
  for (const r of reports) {
    console.log(`\n[${r.verdict}] ${r.id}`);
    for (const d of r.detail) console.log("  " + d);
  }
}

/* ---------------------------- entry ---------------------------- */

if (mode === "dump") await runDump();
else if (mode === "mock") await runMock();
else if (mode === "engine") await runEngine();
else {
  console.error(`不明なモード: ${mode}`);
  process.exitCode = 2;
}
