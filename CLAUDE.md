# CLAUDE.md — VOICEVOX読み訂正ツール

VOICEVOXの漢字読み間違いを検出・訂正し、修正結果を資産として蓄積する独立ツール。
本書は開発の現在地・確定事項・規約をまとめた開発ガイド。確定事項が出たら即時反映して常に最新に保つ。

## 必読ドキュメント

| ファイル | 内容 | 状態 |
|---|---|---|
| `docs/voicevox読み訂正ツール_仕様書.md` | 仕様書 v0.4（要件・アーキテクチャ・データフォーマット・リスク） | **正** — 設計判断はすべてここに集約済み |
| `poc/README.md` | 先行技術検証（アライメントPoC）の結果と知見 | 検証第一段まで完了 |

ドキュメントは上記2点と本書の3点に集約する（設計経緯のログは残さない方針。Chat.mdは削除済み）。
仕様書と本書が食い違う場合は仕様書を正とする。

## 現在地（2026-07-20 時点）

- 仕様書 v0.5 確定。未決事項は仕様書§12の4件のみ
- **検証第一段: 完了** — 最難関だったカナ⇔表層アライメント（仕様書§10-1）は成立を実証済み
  - mock自己検証 15/15 PASS（kuromoji / sudachi 両解析器）
  - 実エンジン15文: 正規化起因の偽陽性 0、逆写像は1文字単位まで正確
  - 解析器は **Sudachi採用で確定**（kuromojiは数詞・英字で解消不能なFPが残ることを実測）
  - 等価判定（促音化・連濁・読み異形）実装により、意地悪セット15文のユーザ確認対象は本命の盲点1件のみ
- **検証第二段: ツール実装済み・レビュー未実施** — `fetch-kana`（エンジン読みの固定）／`review`（候補一覧）の
  2モードを追加済み。実台本（movie-factory用シナリオ等）を流して候補の出方を目視レビューする段階
- **ユーザ環境でのsudachi動作確認: 完了（2026-07-20）** — Windows実機でSudachiPyの動作を確認
  （`.bat` 経由のshell起動＋Python stdioのUTF-8強制をアダプタに実装）。mock×sudachi 15/15 PASS、
  フィクスチャ再生も既知の確定値と一致。導入は `pip install sudachipy sudachidict_core` の一行、
  アダプタが `sudachi`→`sudachipy` を自動探索する
- **野生誤読 第1号を回帰資産化（2026-07-20、フィクスチャ追補は2026-07-22）** — 実動画から「誤検知」→アヤマケンチを採取（wild-01）。
  エンジン読み採取・フィクスチャ追補は完了（engine 0.25.2、ユーザ辞書登録前に採取）。
  フィクスチャ再生でwild-01は sudachi=DETECTED / kuromoji=BLIND（既知の盲点）を確認済み
  - 残作業（ユーザ側）: VOICEVOXユーザ辞書へ 誤検知→ゴケンチ を登録（フィクスチャは確定済みのため今すぐ登録してよい）

## 確定済みの設計判断（再検討しない）

1. **検出は audio_query 直読み**。音声合成→文字起こし（STT）比較は使わない（読みが表層に再変換され検出不能になるため）。STTは最終wavの抜き取り検品のみ（任意機能）
2. **適用は audio_query JSON の直接編集**（アクセント句スプライス）。漢字→カナ置換テキストの再合成は禁止（アクセント退行を起こす）
3. **Node.js + TypeScript**。コアはUI非依存のライブラリ＋CLI、レビューUIはローカルWebサーバ
4. **形態素解析は Sudachi**（sudachi.rs CLI または SudachiPy CLI をサブプロセス実行）。kuromoji.jsは配布用フォールバック
5. **ユーザ辞書の実体はVOICEVOX Engine側**。本ツールは登録管理クライアント（UUID台帳を保持し、台帳外の手動登録エントリには触れない）
6. **正規化（長音化等）は文全体のカナ列へ一括適用**。トークン単位適用は境界跨ぎの母音連続で偽陽性を生む（実測済み）
7. **候補提示は対称**（「エンジン: X / 解析器: Y — 正はどちらか」）。エンジンの方が正確なケースが多いことを実測済み
8. 蓄積資産は三層: **ユーザ辞書**（語彙・全台本に効く）/ **修正データ**（文脈依存・検証済みスキップ・却下履歴）/ **読み異形テーブル**（自由変異の等価ペア）

## PoC資産の扱い

`poc/src/` の以下は本実装へそのまま昇格できる品質を意図して書かれている:

- `normalize.ts` — カナ正規化ルール v0（実エンジン15文で穴ゼロを確認済み）
- `align.ts` — DPアライメント＋表層逆写像＋完全読み算出
- `analyzer/adapters.ts` — Sudachi/kuromojiアダプタ（sudachipyフォールバック込み）
- `equivalence.ts` — 等価判定（促音化・連濁・異形テーブル照合）

`poc/data/` は回帰テスト資産:

- `test-scripts.json` — 注釈付き16文（設計セット15文＋野生採取分。現象カテゴリ別・正解読み・mock誤読つき）
- `engine-fixture-2026-07-19.json` — 実エンジン読みの固定データ。**エンジン読みは決定的**なので、
  VOICEVOX未起動でも `--engine-fixture` で実機比較を正確に再現できる
- `variant-table.json` — 読み異形テーブルの種

## 開発規約

- ドキュメント・コミットメッセージ・コード内コメントは日本語
- 実装に入る前に方針を確認する（ユーザの標準ルール）。設計変更は仕様書の更新とセットで行う
- **回帰の定義**: 以下がすべて成立していること
  - `npm run selftest`（mock×kuromoji）15 PASS / 1 SKIP
    （SKIPはwild-01。kuromojiがエンジンと同一の誤読をするため注入が成立しない＝kuromojiの盲点）
  - `npx tsx src/verify.ts --mode mock --analyzer sudachi` 16/16 PASS
  - フィクスチャ再生×sudachi: 誤読検出 1 / 偽陽性(未分類) 0 / **マスク 0**
  - フィクスチャ再生×kuromoji: 集計が OK 10 / 自動解決 2 / 盲点 2 / FP 3 と一致
    （盲点2件目はwild-01=既知の盲点。フィクスチャ未収載の文があれば SKIP と表示され集計対象外になる）
  - `npm run typecheck`（`tsc --noEmit`）クリーン
- 等価判定ルールを広げるときは必ずマスク検知（MASKED）で実誤読を隠していないことを確認する
- エンジン読みに依存する検証データにはVOICEVOXエンジンの**バージョンとユーザ辞書の状態**を記録する
  （読みは版だけでなく辞書登録でも変わる）。誤読をフィクスチャへ凍結するのは**ユーザ辞書登録の前**。
  登録後はエンジンが正読するようになり、誤読が再現できなくなる

## 次のタスク（優先順）

1. **検証第二段**: 実台本を `fetch-kana`（エンジン読みの固定）→ `review`（候補一覧・needsReviewフラグ）で流し、
   候補の出方を目視レビュー（正解注釈なし）。2工程は別環境に分担可能（poc/README「第二段の作業手順」参照）。
   想定外の現象が出たら `test-scripts.json` へ文を追加して回帰資産化する
2. 本実装の足場づくり: PoC資産のコア昇格 ＋ 持ち越し改善4点（poc/README「本実装へ持ち越す改善事項」参照:
   挿入区間の帰属改善 / 等価判定への品詞条件 / 異形テーブル昇格導線 / 候補提示UIの対称化）
3. 未検証リスクの筆頭 = 適用フェーズ（仕様書§10-2 アクセント崩れ）。
   audio_query JSON編集→/synthesis の技術検証が第一段と同型の次の山

## よく使うコマンド（poc/ 内）

```bash
npm run selftest                                                        # mock自己検証（エンジン不要）
npx tsx src/verify.ts --dump --analyzer sudachi                         # 解析器の素の読み確認
npx tsx src/verify.ts --mode engine --analyzer sudachi --speaker 3      # 実エンジン検証（要VOICEVOX起動）
npx tsx src/verify.ts --mode engine --analyzer sudachi \
  --engine-fixture data/engine-fixture-2026-07-19.json                  # エンジン不要の実機比較再現
npx tsx src/verify.ts --mode fetch-kana --script 台本.txt --out kana.json  # 第二段: エンジン読みの固定（sudachi不要）
npx tsx src/verify.ts --mode review --analyzer sudachi --kana kana.json    # 第二段: 実台本レビュー（VOICEVOX不要）
```
