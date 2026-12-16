import { describe, it, expect, vi, beforeAll } from 'vitest';
import { computeWer as coreComputeWer } from '../accuracy.js';

/**
 * Import-safety snapshot: captured BEFORE the harness module is loaded
 * (dynamic import below, inside the test). The harness must not mutate
 * process.env on import — regression guard for the removed top-level
 * `delete process.env.VITEST` statement. Vitest sets VITEST=true in the
 * worker, so a stray delete would be observable here.
 */
const envBeforeImport = { ...process.env };
const vitestBeforeImport = process.env.VITEST;

/**
 * Regression tests for the third WER implementation
 * (tools/accuracy-harness.js). Importing the tool must NOT execute its
 * CLI (guarded by require.main === module) — these tests only call the
 * exported pure functions. Cases mirror the core accuracy.test.ts suite
 * so all three implementations (core, model-shootout, this harness) are
 * pinned to identical S/I/D splits, including the ins > del > sub
 * tie-break on equal-cost alignments.
 */
let harness: any;
let computeWer: any;

let evaluateTermsPerUtterance: any;

beforeAll(async () => {
  // @ts-ignore - CommonJS tool, no type declarations (precedent: worklet import in pipeline-fixes.test.ts)
  harness = (await import('../../../../tools/accuracy-harness.js')).default;
  computeWer = harness.computeWer;
  evaluateTermsPerUtterance = harness.evaluateTermsPerUtterance;
});

describe('tools/accuracy-harness.js import safety', () => {
  it('does not mutate process.env on import (VITEST preserved, no keys added/removed)', async () => {
    // Re-import (cached) and compare against the pre-import snapshot.
    // @ts-ignore - see above
    await import('../../../../tools/accuracy-harness.js');
    expect(process.env.VITEST).toBe(vitestBeforeImport);
    expect(process.env).toEqual(envBeforeImport);
  });

  it('does not execute CLI behavior on import (usage not printed, exit not called)', async () => {
    // If the module ran its CLI on import it would print usage and call
    // process.exit(0). Spy on both around a fresh require via cache-bust.
    const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {});
    const exitSpy = vi.spyOn(process, 'exit').mockImplementation((() => undefined) as any);
    try {
      vi.resetModules();
      // @ts-ignore - CommonJS tool, no type declarations
      await import('../../../../tools/accuracy-harness.js');
      const printedUsage = logSpy.mock.calls.some((c) => String(c[0]).includes('Usage:'));
      expect(printedUsage).toBe(false);
      expect(exitSpy).not.toHaveBeenCalled();
    } finally {
      logSpy.mockRestore();
      exitSpy.mockRestore();
    }
  });
});

describe('tools/accuracy-harness.js computeWer', () => {
  it('counts a pure substitution as S=1, I=0, D=0', () => {
    const r = computeWer('the quick brown fox', 'the quick red fox');
    expect([r.substitutions, r.insertions, r.deletions]).toEqual([1, 0, 0]);
    expect(r.wer).toBeCloseTo(0.25);
    expect(r.totalRefWords).toBe(4);
  });

  it('counts a pure insertion as I=1 only', () => {
    const r = computeWer('hello world', 'hello brave world');
    expect([r.substitutions, r.insertions, r.deletions]).toEqual([0, 1, 0]);
  });

  it('counts a pure deletion as D=1 only', () => {
    const r = computeWer('hello brave world', 'hello world');
    expect([r.substitutions, r.insertions, r.deletions]).toEqual([0, 0, 1]);
  });

  it('identical normalized text has WER 0', () => {
    const r = computeWer('Hello, World!', 'hello world');
    expect(r.wer).toBe(0);
    expect(r.substitutions + r.insertions + r.deletions).toBe(0);
  });

  it('both empty inputs: all counts zero, WER 0', () => {
    const r = computeWer('', '');
    expect([r.substitutions, r.insertions, r.deletions]).toEqual([0, 0, 0]);
    expect(r.totalRefWords).toBe(0);
    expect(r.wer).toBe(0);
    expect(r.refWords).toEqual([]);
    expect(r.hypWords).toEqual([]);
  });

  it('empty hypothesis counts as all deletions (WER 1)', () => {
    const r = computeWer('one two three', '');
    expect([r.substitutions, r.insertions, r.deletions]).toEqual([0, 0, 3]);
    expect(r.wer).toBe(1);
  });

  it('empty reference counts as all insertions, WER defined as 0', () => {
    const r = computeWer('', 'hello world');
    expect([r.substitutions, r.insertions, r.deletions]).toEqual([0, 2, 0]);
    expect(r.totalRefWords).toBe(0);
    expect(r.wer).toBe(0);
  });

  it('tie-break: swapped words prefer insertion+deletion over two substitutions (same min cost)', () => {
    const r = computeWer('a b', 'b a');
    expect([r.substitutions, r.insertions, r.deletions]).toEqual([0, 1, 1]);
    expect(r.substitutions + r.insertions + r.deletions).toBe(2); // min distance preserved
    expect(r.wer).toBe(1);
  });

  it('tie-break reverse swap also prefers ins+del over subs', () => {
    const r = computeWer('b a', 'a b');
    expect([r.substitutions, r.insertions, r.deletions]).toEqual([0, 1, 1]);
    expect(r.wer).toBe(1);
  });

  it('keeps a uniquely-minimal substitution as a substitution (tie-break never raises cost)', () => {
    const r = computeWer('a', 'b');
    expect([r.substitutions, r.insertions, r.deletions]).toEqual([1, 0, 0]);
    expect(r.wer).toBe(1);
  });

  it('DP boundary seeding: leading insertions/deletions priced correctly (regression)', () => {
    // Seeded borders (dp[i][0]=i, dp[0][j]=j) make edge ins/del cost
    // correctly. With an all-zero border these undercount/misalign.
    const leadIns = computeWer('world', 'hello world');
    expect([leadIns.substitutions, leadIns.insertions, leadIns.deletions]).toEqual([0, 1, 0]);
    expect(leadIns.wer).toBe(1); // 1 error / 1 ref word

    const leadDel = computeWer('hello world', 'world');
    expect([leadDel.substitutions, leadDel.insertions, leadDel.deletions]).toEqual([0, 0, 1]);

    const leadIns2 = computeWer('world', 'big hello world');
    expect([leadIns2.substitutions, leadIns2.insertions, leadIns2.deletions]).toEqual([0, 2, 0]);

    const leadDel2 = computeWer('big hello world', 'world');
    expect([leadDel2.substitutions, leadDel2.insertions, leadDel2.deletions]).toEqual([0, 0, 2]);

    const oneIns = computeWer('', 'word');
    expect([oneIns.substitutions, oneIns.insertions, oneIns.deletions]).toEqual([0, 1, 0]);
    const oneDel = computeWer('word', '');
    expect([oneDel.substitutions, oneDel.insertions, oneDel.deletions]).toEqual([0, 0, 1]);
  });

  it('agrees with packages/core/src/accuracy.ts computeWer on every case above', () => {
    const cases: Array<[string, string]> = [
      ['the quick brown fox', 'the quick red fox'],
      ['hello world', 'hello brave world'],
      ['hello brave world', 'hello world'],
      ['Hello, World!', 'hello world'],
      ['', ''],
      ['one two three', ''],
      ['', 'hello world'],
      ['a b', 'b a'],
      ['b a', 'a b'],
      ['a', 'b'],
      ['world', 'hello world'],
      ['hello world', 'world'],
      ['world', 'big hello world'],
      ['big hello world', 'world'],
      ['', 'word'],
      ['word', ''],
    ];
    for (const [ref, hyp] of cases) {
      const a = computeWer(ref, hyp);
      const b = coreComputeWer(ref, hyp);
      expect([a.substitutions, a.insertions, a.deletions, a.totalRefWords], `case "${ref}" -> "${hyp}"`)
        .toEqual([b.substitutions, b.insertions, b.deletions, b.totalRefWords]);
      expect(a.wer).toBeCloseTo(b.wer);
      // Minimum edit distance preserved under the tie-break in both.
      expect(a.substitutions + a.insertions + a.deletions)
        .toBe(b.substitutions + b.insertions + b.deletions);
    }
  });
});

/**
 * Step 1/5 evidence path: per-utterance EXACT term credit.
 * The legacy global evaluateTermAccuracy (fuzzy-crediting, cross-utterance)
 * must never be what run() reports.
 */
describe('tools/accuracy-harness.js evaluateTermsPerUtterance (exact-only, per-utterance)', () => {
  it('counts an exact term correct only in the utterance that expects it', () => {
    const r = evaluateTermsPerUtterance(
      [
        { id: 'u1', reference: 'deploy kubernetes now', hypothesis: 'deploy kubber netties now' },
        { id: 'u2', reference: 'kubernetes runs here', hypothesis: 'kubernetes runs here' },
      ],
      ['Kubernetes']
    );
    expect(r.exactTerms).toBe(1); // u2 only — no cross-utterance credit
    expect(r.missingTerms).toBe(1);
    expect(r.totalTerms).toBe(2);
    expect(r.termAccuracy).toBeCloseTo(0.5);
    expect(r.perUtterance[0]).toMatchObject({ id: 'u1', expectedTerms: 1, exactTerms: 0, missingTerms: 1 });
    expect(r.perUtterance[1]).toMatchObject({ id: 'u2', expectedTerms: 1, exactTerms: 1, missingTerms: 0 });
  });

  it('reports fuzzy matches separately and never counts them correct', () => {
    const r = evaluateTermsPerUtterance(
      [{ id: 'u1', reference: 'kubernetes cluster', hypothesis: 'kubernets cluster' }],
      ['Kubernetes']
    );
    expect(r.exactTerms).toBe(0);
    expect(r.fuzzyTerms).toBe(1);
    expect(r.termAccuracy).toBe(0);
    expect(r.perUtterance[0].details[0]).toEqual({ term: 'Kubernetes', status: 'fuzzy' });
  });

  it('honours an explicit expectedTerms control set (ordinary speech, term not spoken)', () => {
    // Control sentence: term must NOT be credited just because it appears
    // in the hypothesis — it was not expected/spoken in this utterance.
    const r = evaluateTermsPerUtterance(
      [{ id: 'ctrl', reference: 'the weather is nice today', hypothesis: 'the kubernetes weather is nice today', expectedTerms: [] }],
      ['Kubernetes']
    );
    expect(r.totalTerms).toBe(0);
    expect(r.exactTerms).toBe(0);
    expect(r.termAccuracy).toBe(1); // nothing expected
    expect(r.perUtterance[0].expectedTerms).toBe(0);
  });

  it('honours explicit expectedTerms for technical utterances, incl. normalization', () => {
    const r = evaluateTermsPerUtterance(
      [{ id: 'u1', reference: 'please write typescript code', hypothesis: 'Please write TypeScript code!', expectedTerms: ['TypeScript', 'GitHub'] }],
      ['TypeScript', 'GitHub']
    );
    expect(r.exactTerms).toBe(1);
    expect(r.missingTerms).toBe(1);
    expect(r.termAccuracy).toBeCloseTo(0.5);
  });

  it('falls back to reference presence when expectedTerms is absent', () => {
    const r = evaluateTermsPerUtterance(
      [{ id: 'u1', reference: 'open the electron app', hypothesis: 'open the electron app' }],
      ['Electron', 'Kubernetes']
    );
    expect(r.totalTerms).toBe(1); // only Electron is in this reference
    expect(r.exactTerms).toBe(1);
    expect(r.termAccuracy).toBe(1);
  });
});
