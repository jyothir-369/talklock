import { Word } from './contracts.js';

/**
 * Text normalization for WER computation.
 * Matches the normalizeText function in tools/diagnose.js for consistency.
 */
export function normalizeForWer(text: string): string {
  return text
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Word-level Levenshtein distance (edit distance between word sequences).
 */
export function wordEditDistance(refWords: string[], hypWords: string[]): number {
  const m = refWords.length;
  const n = hypWords.length;

  const dp: number[][] = Array.from({ length: m + 1 }, (_, i) =>
    Array.from({ length: n + 1 }, (_, j) => (i === 0 ? j : j === 0 ? i : 0))
  );

  for (let i = 1; i <= m; i++) {
    for (let j = 1; j <= n; j++) {
      if (refWords[i - 1] === hypWords[j - 1]) {
        dp[i][j] = dp[i - 1][j - 1];
      } else {
        dp[i][j] = Math.min(
          dp[i - 1][j - 1] + 1, // substitution
          dp[i][j - 1] + 1,     // insertion
          dp[i - 1][j] + 1      // deletion
        );
      }
    }
  }

  return dp[m][n];
}

/**
 * Result of a WER computation for a single utterance.
 */
export interface WerResult {
  reference: string;
  hypothesis: string;
  refWords: string[];
  hypWords: string[];
  substitutions: number;
  insertions: number;
  deletions: number;
  totalRefWords: number;
  wer: number;
  cer: number;
  aligned: AlignmentEntry[];
}

/**
 * Alignment entry showing how reference and hypothesis words map.
 */
export interface AlignmentEntry {
  ref: string | null;
  hyp: string | null;
  type: 'match' | 'substitution' | 'insertion' | 'deletion';
}

/**
 * Compute WER with alignment details.
 */
export function computeWer(reference: string, hypothesis: string): WerResult {
  const normRef = normalizeForWer(reference);
  const normHyp = normalizeForWer(hypothesis);

  const refWords = normRef.split(/\s+/).filter(w => w.length > 0);
  const hypWords = normHyp.split(/\s+/).filter(w => w.length > 0);

  const m = refWords.length;
  const n = hypWords.length;

  // Build alignment using dynamic programming with backtrace
  const dp: number[][] = Array.from({ length: m + 1 }, (_, i) =>
    Array.from({ length: n + 1 }, (_, j) => (i === 0 ? j : j === 0 ? i : 0))
  );

  // Track operations for backtrace
  const ops: ('match' | 'sub' | 'ins' | 'del')[][] = Array.from(
    { length: m + 1 },
    () => Array(n + 1).fill('match')
  );

  for (let i = 1; i <= m; i++) {
    for (let j = 1; j <= n; j++) {
      if (refWords[i - 1] === hypWords[j - 1]) {
        dp[i][j] = dp[i - 1][j - 1];
        ops[i][j] = 'match';
      } else {
        const sub = dp[i - 1][j - 1] + 1;
        const ins = dp[i][j - 1] + 1;
        const del = dp[i - 1][j] + 1;

        // Tie-break (cost-identical, deterministic): prefer insertion, then
        // deletion, over substitution. dp[i][j] is the minimum either way,
        // so the edit distance never changes — only which minimum-cost
        // alignment is reported. Mirrors tools/model-shootout.js computeWer.
        if (ins <= del && ins <= sub) {
          dp[i][j] = ins;
          ops[i][j] = 'ins';
        } else if (del <= sub) {
          dp[i][j] = del;
          ops[i][j] = 'del';
        } else {
          dp[i][j] = sub;
          ops[i][j] = 'sub';
        }
      }
    }
  }

  // Backtrace to build alignment
  const aligned: AlignmentEntry[] = [];
  let i = m;
  let j = n;
  let substitutions = 0;
  let insertions = 0;
  let deletions = 0;

  while (i > 0 || j > 0) {
    if (i > 0 && j > 0 && ops[i][j] === 'match') {
      aligned.unshift({ ref: refWords[i - 1], hyp: hypWords[j - 1], type: 'match' });
      i--;
      j--;
    } else if (i > 0 && j > 0 && ops[i][j] === 'sub') {
      aligned.unshift({ ref: refWords[i - 1], hyp: hypWords[j - 1], type: 'substitution' });
      substitutions++;
      i--;
      j--;
    } else if (j > 0 && (i === 0 || ops[i][j] === 'ins')) {
      aligned.unshift({ ref: null, hyp: hypWords[j - 1], type: 'insertion' });
      insertions++;
      j--;
    } else if (i > 0 && (j === 0 || ops[i][j] === 'del')) {
      aligned.unshift({ ref: refWords[i - 1], hyp: null, type: 'deletion' });
      deletions++;
      i--;
    }
  }

  const totalRefWords = refWords.length;
  const wer = totalRefWords > 0 ? (substitutions + insertions + deletions) / totalRefWords : 0;

  // Character Error Rate
  const refChars = normRef.replace(/\s+/g, '');
  const hypChars = normHyp.replace(/\s+/g, '');
  const cer = refChars.length > 0 ? wordEditDistance([...refChars], [...hypChars]) / refChars.length : 0;

  return {
    reference,
    hypothesis,
    refWords,
    hypWords,
    substitutions,
    insertions,
    deletions,
    totalRefWords,
    wer,
    cer,
    aligned,
  };
}

/**
 * Evaluate technical term accuracy.
 * Given a list of technical terms (from user's word list), check if they
 * appear correctly in the hypothesis.
 */
export interface TermAccuracyResult {
  totalTerms: number;
  correctTerms: number;
  incorrectTerms: number;
  missingTerms: number;
  termAccuracy: number;
  termDetails: TermDetail[];
}

export interface TermDetail {
  term: string;
  found: boolean;
  matchType: 'exact' | 'case-insensitive' | 'fuzzy' | 'missing';
  matchedText?: string;
}

/**
 * Evaluate technical term accuracy.
 * A term is "correct" if it appears in the hypothesis (after normalization)
 * with exact, case-insensitive, or fuzzy match (edit distance <= 1).
 */
export function evaluateTermAccuracy(
  reference: string,
  hypothesis: string,
  termList: string[]
): TermAccuracyResult {
  const normHyp = normalizeForWer(hypothesis);
  const hypWords = normHyp.split(/\s+/).filter(w => w.length > 0);

  const termDetails: TermDetail[] = [];
  let correctTerms = 0;
  let incorrectTerms = 0;
  let missingTerms = 0;

  for (const term of termList) {
    const normTerm = normalizeForWer(term);
    if (!normTerm) {
      termDetails.push({ term, found: false, matchType: 'missing' });
      missingTerms++;
      continue;
    }

    // Check for exact match
    if (hypWords.includes(normTerm)) {
      termDetails.push({ term, found: true, matchType: 'exact', matchedText: term });
      correctTerms++;
      continue;
    }

    // Check for case-insensitive match (already normalized, so redundant but explicit)
    if (hypWords.some(w => w.toLowerCase() === normTerm.toLowerCase())) {
      termDetails.push({ term, found: true, matchType: 'case-insensitive', matchedText: term });
      correctTerms++;
      continue;
    }

    // Check for fuzzy match (character-level edit distance <= 1; a single
    // typo tolerance, not a whole-word substitution)
    let fuzzyMatch = false;
    let matchedText = '';
    for (const hw of hypWords) {
      const charDist = wordEditDistance(normTerm.split(''), hw.split(''));
      if (charDist <= 1) {
        fuzzyMatch = true;
        matchedText = hw;
        break;
      }
    }

    if (fuzzyMatch) {
      termDetails.push({ term, found: true, matchType: 'fuzzy', matchedText });
      correctTerms++;
    } else {
      termDetails.push({ term, found: false, matchType: 'missing' });
      missingTerms++;
    }
  }

  const totalTerms = termList.length;
  const termAccuracy = totalTerms > 0 ? correctTerms / totalTerms : 1.0;

  return {
    totalTerms,
    correctTerms,
    incorrectTerms: totalTerms - correctTerms - missingTerms,
    missingTerms,
    termAccuracy,
    termDetails,
  };
}

/**
 * Aggregate results across multiple utterances.
 */
export interface AggregateAccuracyResult {
  totalUtterances: number;
  totalRefWords: number;
  totalSubstitutions: number;
  totalInsertions: number;
  totalDeletions: number;
  overallWer: number;
  overallCer: number;
  termAccuracy: TermAccuracyResult;
  utteranceResults: WerResult[];
}

/**
 * Compute aggregate accuracy across multiple utterances.
 */
export function aggregateAccuracy(
  results: WerResult[],
  termList: string[]
): AggregateAccuracyResult {
  const totalRefWords = results.reduce((sum, r) => sum + r.totalRefWords, 0);
  const totalSubstitutions = results.reduce((sum, r) => sum + r.substitutions, 0);
  const totalInsertions = results.reduce((sum, r) => sum + r.insertions, 0);
  const totalDeletions = results.reduce((sum, r) => sum + r.deletions, 0);

  const overallWer = totalRefWords > 0
    ? (totalSubstitutions + totalInsertions + totalDeletions) / totalRefWords
    : 0;

  const overallCer = results.reduce((sum, r) => sum + r.cer * r.reference.length, 0) /
    Math.max(1, results.reduce((sum, r) => sum + r.reference.length, 0));

  // Combine all hypothesis and reference text for term evaluation
  const combinedReference = results.map(r => r.reference).join(' ');
  const combinedHypothesis = results.map(r => r.hypothesis).join(' ');
  const termAccuracy = evaluateTermAccuracy(combinedReference, combinedHypothesis, termList);

  return {
    totalUtterances: results.length,
    totalRefWords,
    totalSubstitutions,
    totalInsertions,
    totalDeletions,
    overallWer,
    overallCer,
    termAccuracy,
    utteranceResults: results,
  };
}

/**
 * Configuration for the accuracy evaluation harness.
 * Harness is opt-in and disabled by default.
 */
export interface AccuracyHarnessConfig {
  enabled: boolean;
  referenceTranscripts: ReferenceTranscript[];
  termList: string[];
  outputPath?: string;
}

export interface ReferenceTranscript {
  id: string;
  prompt: string;           // The prompt shown to the user
  reference: string;        // Ground truth transcript
  audioPath?: string;       // Optional: path to recorded audio (NOT committed)
}

/**
 * Accuracy evaluation harness - opt-in, offline, privacy-preserving.
 * Never fabricates recordings or metrics.
 * User provides reference transcripts; tool computes WER and term accuracy.
 */
export class AccuracyHarness {
  private config: AccuracyHarnessConfig;
  private results: WerResult[] = [];

  constructor(config: Partial<AccuracyHarnessConfig> = {}) {
    this.config = {
      enabled: false,
      referenceTranscripts: [],
      termList: [],
      ...config,
    };
  }

  /**
   * Enable the harness (opt-in).
   */
  enable(): void {
    this.config.enabled = true;
  }

  /**
   * Disable the harness.
   */
  disable(): void {
    this.config.enabled = false;
  }

  /**
   * Check if harness is enabled.
   */
  isEnabled(): boolean {
    return this.config.enabled;
  }

  /**
   * Add a reference transcript (user-provided, not fabricated).
   */
  addReference(transcript: ReferenceTranscript): void {
    this.config.referenceTranscripts.push(transcript);
  }

  /**
   * Set the technical term list (from user's word list).
   */
  setTermList(terms: string[]): void {
    this.config.termList = terms;
  }

  /**
   * Evaluate a single hypothesis against a reference.
   * Returns the WER result; stores internally if harness is enabled.
   */
  evaluate(reference: string, hypothesis: string): WerResult {
    const result = computeWer(reference, hypothesis);
    if (this.config.enabled) {
      this.results.push(result);
    }
    return result;
  }

  /**
   * Evaluate all stored references against provided hypotheses.
   * hypotheses must be in the same order as referenceTranscripts.
   */
  evaluateAll(hypotheses: string[]): WerResult[] {
    if (!this.config.enabled) {
      return [];
    }
    if (hypotheses.length !== this.config.referenceTranscripts.length) {
      throw new Error('Hypotheses count must match reference transcripts count');
    }

    this.results = this.config.referenceTranscripts.map((ref, idx) =>
      computeWer(ref.reference, hypotheses[idx])
    );
    return this.results;
  }

  /**
   * Get aggregate accuracy report.
   */
  getReport(): AggregateAccuracyResult | null {
    if (!this.config.enabled || this.results.length === 0) {
      return null;
    }
    return aggregateAccuracy(this.results, this.config.termList);
  }

  /**
   * Get raw results.
   */
  getResults(): WerResult[] {
    return [...this.results];
  }

  /**
   * Clear stored results.
   */
  clear(): void {
    this.results = [];
  }

  /**
   * Export results as JSON (for evidence files).
   * Never includes audio data.
   */
  exportJson(): string {
    const report = this.getReport();
    return JSON.stringify({
      config: {
        enabled: this.config.enabled,
        referenceCount: this.config.referenceTranscripts.length,
        termCount: this.config.termList.length,
      },
      report,
      timestamp: new Date().toISOString(),
    }, null, 2);
  }
}

/**
 * Factory for creating an accuracy harness from user config.
 * Reads reference transcripts from a JSON file (user-created, not committed).
 */
export function createAccuracyHarnessFromConfig(
  configPath: string,
  termList: string[]
): AccuracyHarness | null {
  const fs = require('fs');
  if (!fs.existsSync(configPath)) {
    return null;
  }

  try {
    const raw = JSON.parse(fs.readFileSync(configPath, 'utf8'));
    const harness = new AccuracyHarness({
      enabled: true,
      referenceTranscripts: raw.referenceTranscripts || [],
      termList,
    });
    return harness;
  } catch {
    return null;
  }
}