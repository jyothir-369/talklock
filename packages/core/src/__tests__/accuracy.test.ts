import { describe, it, expect } from 'vitest';
import { computeWer } from '../accuracy.js';

describe('computeWer (alignment-based S/I/D)', () => {
  it('counts a pure substitution as S=1, I=0, D=0', () => {
    const r = computeWer('the quick brown fox', 'the quick red fox');
    expect(r.substitutions).toBe(1);
    expect(r.insertions).toBe(0);
    expect(r.deletions).toBe(0);
    expect(r.wer).toBeCloseTo(0.25);
  });

  it('counts a pure insertion as I=1 only', () => {
    const r = computeWer('hello world', 'hello brave world');
    expect(r.substitutions).toBe(0);
    expect(r.insertions).toBe(1);
    expect(r.deletions).toBe(0);
  });

  it('counts a pure deletion as D=1 only', () => {
    const r = computeWer('hello brave world', 'hello world');
    expect(r.substitutions).toBe(0);
    expect(r.insertions).toBe(0);
    expect(r.deletions).toBe(1);
  });

  it('identical normalized text has WER 0', () => {
    const r = computeWer('Hello, World!', 'hello world');
    expect(r.wer).toBe(0);
    expect(r.aligned.every((a) => a.type === 'match')).toBe(true);
  });

  it('empty hypothesis counts as all deletions (WER 1), empty reference stays 0', () => {
    const del = computeWer('one two three', '');
    expect(del.deletions).toBe(3);
    expect(del.substitutions).toBe(0);
    expect(del.insertions).toBe(0);
    expect(del.wer).toBe(1);

    const emptyRef = computeWer('', 'hello');
    expect(emptyRef.insertions).toBe(1);
    expect(emptyRef.wer).toBe(0); // no reference words -> WER defined as 0

    const both = computeWer('', '');
    expect(both.wer).toBe(0);
    expect(both.aligned).toHaveLength(0);
  });

  it('tie-break: swapped words prefer insertion+deletion over two substitutions (same min cost)', () => {
    // 'a b' -> 'b a' has minimum cost 2 via EITHER two substitutions
    // (a->b, b->a) OR one deletion + one insertion. The deterministic
    // tie-break must choose ins/del, while the edit distance (WER) is
    // unchanged at 2/2 = 1.
    const r = computeWer('a b', 'b a');
    expect(r.substitutions).toBe(0);
    expect(r.insertions).toBe(1);
    expect(r.deletions).toBe(1);
    expect(r.wer).toBe(1);
    expect(r.substitutions + r.insertions + r.deletions).toBe(2);
    // Alignment must reflect the chosen path: one insertion, one match,
    // one deletion (order per deterministic backtrace), never 'substitution'.
    expect(r.aligned.some((a) => a.type === 'substitution')).toBe(false);
    expect(r.aligned.map((a) => a.type)).toEqual(
      expect.arrayContaining(['insertion', 'match', 'deletion'])
    );
  });

  it('tie-break is symmetric: reverse swap also prefers ins+del over subs', () => {
    const r = computeWer('b a', 'a b');
    expect(r.substitutions).toBe(0);
    expect(r.insertions).toBe(1);
    expect(r.deletions).toBe(1);
    expect(r.wer).toBe(1);
  });

  it('keeps a uniquely-minimal substitution as a substitution (tie-break never raises cost)', () => {
    // 'a' -> 'b': substitution costs 1; ins+del would cost 2. The tie-break
    // only applies among EQUAL-cost candidates, so this stays S=1.
    const r = computeWer('a', 'b');
    expect(r.substitutions).toBe(1);
    expect(r.insertions).toBe(0);
    expect(r.deletions).toBe(0);
    expect(r.wer).toBe(1);
    expect(r.aligned[0].type).toBe('substitution');
  });
});
