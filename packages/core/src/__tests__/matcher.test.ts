import { describe, it, expect } from 'vitest';
import { levenshteinDistance, phoneticKey, repairWord } from '../matcher.js';

describe('Sound-Alike Matcher & WordList', () => {
  const wordList = ['Kubernetes', 'TypeScript', 'Claude', 'AudioWorklet', 'uiohook'];

  it('should calculate Levenshtein distance correctly', () => {
    expect(levenshteinDistance('kitten', 'sitting')).toBe(3);
    expect(levenshteinDistance('claude', 'claude')).toBe(0);
    expect(levenshteinDistance('', 'abc')).toBe(3);
  });

  it('should generate phonetic keys correctly', () => {
    expect(phoneticKey('Kubernetes')).toBe('kbrnts');
    expect(phoneticKey('TypeScript')).toBe('tpscrpt');
  });

  it('should recognize exact matches and mark as sure', () => {
    const res = repairWord('typescript', wordList);
    expect(res.text).toBe('TypeScript');
    expect(res.tier).toBe('sure');
  });

  it('should repair close sound-alike words and mark as repaired', () => {
    const res = repairWord('Kubernets', wordList); // close spelling of Kubernetes
    expect(res.text).toBe('Kubernetes');
    expect(res.tier).toBe('repaired');
  });

  it('should not rewrite correct words that are not in wordList', () => {
    const res = repairWord('apple', wordList);
    expect(res.text).toBe('apple');
    expect(res.tier).toBe('sure');
  });

  it('should not rewrite arbitrary dissimilar words', () => {
    const res = repairWord('banana', wordList);
    expect(res.text).toBe('banana');
    expect(res.tier).toBe('sure');
  });

  it('should not blindly replace a correct word with a word-list neighbour', () => {
    // 'code' is a correct English word at edit distance 1 from nothing in the
    // list, but the old similarity-only gate (>= 0.75) plus a loose phonetic
    // branch could rewrite ordinary words; short words must never be touched.
    const res = repairWord('code', ['node']);
    expect(res.text).toBe('code');
    // 'coda' vs 'node': similarity 0.75, dist 2, but length 4 < 5 — the
    // short-word guard blocks the rewrite regardless of similarity.
    const res2 = repairWord('coda', ['node']);
    expect(res2.text).toBe('coda');
  });

  it('should repair a close sound-alike via the phonetic path', () => {
    // 'kubernetes' lower-case vs 'Kubernetes': exact after case-fold is
    // handled by the exact branch; use a 1-edit vowel variant with the same
    // consonant skeleton (kbrnts) to exercise the phonetic path.
    const res = repairWord('kubernetus', wordList);
    expect(res.text).toBe('Kubernetes');
    expect(res.tier).toBe('repaired');
  });
});
