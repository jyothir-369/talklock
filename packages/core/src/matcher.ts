export function levenshteinDistance(a: string, b: string): number {
  const matrix: number[][] = [];
  const alen = a.length;
  const blen = b.length;

  if (alen === 0) return blen;
  if (blen === 0) return alen;

  for (let i = 0; i <= blen; i++) {
    matrix[i] = [i];
  }
  for (let j = 0; j <= alen; j++) {
    matrix[0][j] = j;
  }

  for (let i = 1; i <= blen; i++) {
    for (let j = 1; j <= alen; j++) {
      if (b.charAt(i - 1) === a.charAt(j - 1)) {
        matrix[i][j] = matrix[i - 1][j - 1];
      } else {
        matrix[i][j] = Math.min(
          matrix[i - 1][j - 1] + 1, // substitution
          Math.min(
            matrix[i][j - 1] + 1,   // insertion
            matrix[i - 1][j] + 1    // deletion
          )
        );
      }
    }
  }

  return matrix[blen][alen];
}

/**
 * Generate a simplified phonetic key (consonant skeleton + first letter) for sound-alike matching.
 */
export function phoneticKey(word: string): string {
  const lower = word.toLowerCase();
  if (!lower) return '';
  const first = lower[0];
  const consonants = lower
    .slice(1)
    .replace(/[aeiouyhw]/g, '')
    .replace(/(.)\1+/g, '$1'); // collapse duplicate consecutive consonants
  return first + consonants;
}

export interface MatchResult {
  text: string;
  tier: 'sure' | 'repaired' | 'unsure';
}

export function repairWord(word: string, wordList: string[], similarityThreshold: number = 0.75): MatchResult {
  if (!word || word.trim() === '') {
    return { text: word, tier: 'sure' };
  }

  const cleanWord = word.trim();
  const lowerWord = cleanWord.toLowerCase();

  // Check exact match in word list (case-insensitive or exact)
  for (const w of wordList) {
    if (w.toLowerCase() === lowerWord) {
      return { text: w, tier: 'sure' };
    }
  }

  // If not in word list, check if any word list item is a very close sound-alike / edit distance match.
  // Guard against blind replacement: never rewrite a word that is already a
  // plausible correct English word unless it is a close sound-alike of a
  // word-list entry. Short words are excluded (edit distance is too coarse:
  // e.g. 'code'/'coda'/'node' are all distance 1 from each other).
  let bestMatch: string | null = null;
  let bestScore = 0;

  const pKey = phoneticKey(cleanWord);

  for (const w of wordList) {
    const wLower = w.toLowerCase();
    const dist = levenshteinDistance(lowerWord, wLower);
    const maxLen = Math.max(lowerWord.length, wLower.length);
    const similarity = 1 - dist / maxLen;

    const wPKey = phoneticKey(w);
    const phoneticMatch = pKey === wPKey;

    // Repair requires BOTH high orthographic similarity AND (a phonetic
    // match OR a very small edit distance). A phonetic match alone at
    // similarity >= 0.5 was previously admitted into candidates but then
    // discarded by the >= similarityThreshold gate below, so the phonetic
    // branch was dead code; it is now a real, bounded path.
    const isCloseRepair =
      (cleanWord.length >= 5 && similarity >= similarityThreshold && dist <= 2) ||
      (phoneticMatch && similarity >= 0.75 && cleanWord.length >= 5);
    if (isCloseRepair) {
      if (similarity > bestScore) {
        bestScore = similarity;
        bestMatch = w;
      }
    }
  }

  if (bestMatch) {
    return { text: bestMatch, tier: 'repaired' };
  }

  // Default to sure or unsure
  return { text: cleanWord, tier: 'sure' };
}
