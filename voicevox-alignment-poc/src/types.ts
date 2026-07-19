/** 形態素解析トークン（表層・読み・文内オフセット・品詞） */
export interface Token {
  surface: string;
  /** カタカナ読み。解析器が読みを付与できない場合は null（数字・英字等） */
  reading: string | null;
  /** 文内の文字オフセット [start, end) */
  start: number;
  end: number;
  /** 品詞（大分類のみで可。助詞判定に使用） */
  pos: string;
}

/** 出所（トークン番号）付きのカナ1文字 */
export interface ProvenancedChar {
  ch: string;
  tokenIndex: number;
}

/** 解析器の出力: 正規化済みカナ列（出所付き）とトークン列 */
export interface AnalyzedSentence {
  tokens: Token[];
  /** 正規化済み・出所付きカナ列（記号などの読み無しトークンは含まない） */
  chars: ProvenancedChar[];
  /** 読みを付与できなかったトークンの index 一覧（カバレッジ警告用） */
  unknownTokenIndexes: number[];
}

/** アライメントで検出された不一致区間を表層に逆写像した修正候補 */
export interface Candidate {
  /** 文内の文字オフセット [start, end) */
  start: number;
  end: number;
  surface: string;
  /** エンジン側読み（不一致区間のカナ断片。デバッグ用） */
  engineKana: string;
  /** 解析器側読み（不一致区間のカナ断片。デバッグ用） */
  analyzerKana: string;
  /** 候補トークン範囲の完全なエンジン側読み（一致部分含む。表示・等価判定用） */
  engineReading: string;
  /** 候補トークン範囲の完全な解析器側読み（一致部分含む。表示・等価判定用） */
  analyzerReading: string;
  /** 関与トークンの index（内部用） */
  tokenIdxs: number[];
}

/** 検証用台本の1文 */
export interface TestSentence {
  id: string;
  category: string;
  text: string;
  /** 正規化済みカナでの正解読み（人手アノテーション） */
  expectedKana: string;
  /** 誤読リスクのある箇所（表層部分文字列で指定） */
  riskSpans: RiskSpan[];
  note?: string;
}

export interface RiskSpan {
  /** 台本内の表層部分文字列（最初の出現位置を対象とする） */
  surface: string;
  /** この箇所の正解読み（正規化済みカナ） */
  expectedKana: string;
  /** 想定される誤読（mockモードでエンジン誤読として注入する読み）。省略時は注入しない */
  mockMisread?: string;
  note?: string;
}

export interface AnalyzerAdapter {
  name: string;
  analyze(text: string): Promise<Token[]>;
}
