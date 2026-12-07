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
});
