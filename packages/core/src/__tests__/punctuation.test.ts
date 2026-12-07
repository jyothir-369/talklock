import { describe, it, expect } from 'vitest';
import { applyPunctuationAndRules } from '../punctuation.js';
import { Word, SessionContext } from '../contracts.js';

describe('Punctuation & Rules', () => {
  const ctx: SessionContext = { wordList: [] };

  it('should capitalize first word and handle normal pauses', () => {
    const words: Word[] = [
      { text: 'hello', startMs: 0, endMs: 200 },
      { text: 'world', startMs: 250, endMs: 400 },
      { text: 'how', startMs: 450, endMs: 600 },
      { text: 'are', startMs: 650, endMs: 750 },
      { text: 'you', startMs: 800, endMs: 900 },
    ];

    const segments = applyPunctuationAndRules(words, ctx, { mediumPauseMs: 400, longPauseMs: 1000 });
    expect(segments).toHaveLength(5);
    expect(segments[0].text).toBe('Hello');
    expect(segments[1].text).toBe('world');
    expect(segments[2].text).toBe('how');
    expect(segments[3].text).toBe('are');
    expect(segments[4].text).toBe('you');
  });

  it('should add comma on medium pause', () => {
    const words: Word[] = [
      { text: 'first', startMs: 0, endMs: 200 },
      { text: 'second', startMs: 700, endMs: 900 }, // pause 500ms (>= mediumPauseMs 400)
    ];
    const segments = applyPunctuationAndRules(words, ctx, { mediumPauseMs: 400, longPauseMs: 1000 });
    expect(segments).toHaveLength(2);
    expect(segments[0].text).toBe('First,');
    expect(segments[1].text).toBe('second');
  });

  it('should add period on long pause', () => {
    const words: Word[] = [
      { text: 'done', startMs: 0, endMs: 200 },
      { text: 'next', startMs: 1300, endMs: 1500 }, // pause 1100ms (>= longPauseMs 1000)
    ];
    const segments = applyPunctuationAndRules(words, ctx, { mediumPauseMs: 400, longPauseMs: 1000 });
    expect(segments).toHaveLength(2);
    expect(segments[0].text).toBe('Done.');
    expect(segments[1].text).toBe('Next');
  });

  it('should handle "scratch that" command', () => {
    const words: Word[] = [
      { text: 'good', startMs: 0, endMs: 200 },
      { text: 'morning', startMs: 300, endMs: 500 },
      { text: 'scratch', startMs: 600, endMs: 700 },
      { text: 'that', startMs: 750, endMs: 900 },
    ];

    const segments = applyPunctuationAndRules(words, ctx);
    // "morning" should be scratched out by "scratch that"
    expect(segments).toHaveLength(1);
    expect(segments[0].text).toBe('Good');
  });
});
