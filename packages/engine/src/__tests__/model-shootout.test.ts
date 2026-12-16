// @ts-ignore - CommonJS tool, no type declarations (precedent: worklet import in pipeline-fixes.test.ts)
import shootout from '../../../../tools/model-shootout.js';
import { describe, it, expect } from 'vitest';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

/**
 * Regression tests for the pure scoring core of tools/model-shootout.js.
 * These tests never touch the native binding or model files: they pin the
 * metric math (WER alignment, vocabulary accuracy, RTF summary, promotion
 * rule) and the arm asset-resolution contract. The native decode path is
 * exercised only by running the tool against real WAVs (see
 * docs/model-assets.md) — any measured numbers must come from that run.
 */
const {
  normalizeForWer,
  computeWer,
  evaluateVocabulary,
  summarizeArm,
  compareArms,
  DEFAULT_LIMITS,
  CANDIDATE_ARMS,
  resolveArmAssets,
  writeHotwordsFile,
  HOTWORDS_SUPPORT,
  validateWavHeader,
  validateEvalConfig,
  checkFp32Compatibility,
  parseTokensFile,
  segmentWordToTokens,
  segmentTermToTokens,
  NON_ARMED_CANDIDATES,
} = shootout as any;

describe('model-shootout pure core: WER', () => {
  it('normalizes case and punctuation identically to core accuracy.ts', () => {
    expect(normalizeForWer('Hello,  WORLD!')).toBe('hello world');
    const r = computeWer('Hello, World!', 'hello world');
    expect(r.wer).toBe(0);
    expect(r.errors).toBe(0);
  });

  it('counts substitution vs insertion vs deletion distinctly', () => {
    const sub = computeWer('the quick brown fox', 'the quick red fox');
    expect([sub.substitutions, sub.insertions, sub.deletions]).toEqual([1, 0, 0]);
    expect(sub.wer).toBeCloseTo(0.25);

    const ins = computeWer('hello world', 'hello brave world');
    expect([ins.substitutions, ins.insertions, ins.deletions]).toEqual([0, 1, 0]);

    const del = computeWer('hello brave world', 'hello world');
    expect([del.substitutions, del.insertions, del.deletions]).toEqual([0, 0, 1]);
  });

  it('treats empty hypothesis as all deletions, never negative WER', () => {
    const r = computeWer('one two three', '');
    expect(r.deletions).toBe(3);
    expect(r.wer).toBe(1);
  });

  it('empty reference / both-empty edge cases stay insertions-only / zero', () => {
    const emptyRef = computeWer('', 'hello world');
    expect([emptyRef.substitutions, emptyRef.insertions, emptyRef.deletions]).toEqual([0, 2, 0]);
    expect(emptyRef.wer).toBe(0);

    const both = computeWer('', '');
    expect(both.errors).toBe(0);
    expect(both.wer).toBe(0);
  });

  it('tie-break: swapped words prefer insertion+deletion over two substitutions (same min cost)', () => {
    // Must mirror packages/core/src/accuracy.ts exactly.
    const r = computeWer('a b', 'b a');
    expect([r.substitutions, r.insertions, r.deletions]).toEqual([0, 1, 1]);
    expect(r.errors).toBe(2);
    expect(r.wer).toBe(1);
  });

  it('tie-break reverse and uniquely-minimal substitution cases', () => {
    const rev = computeWer('b a', 'a b');
    expect([rev.substitutions, rev.insertions, rev.deletions]).toEqual([0, 1, 1]);

    // 'a' -> 'b': sub (1) is uniquely cheaper than ins+del (2) — stays sub.
    const one = computeWer('a', 'b');
    expect([one.substitutions, one.insertions, one.deletions]).toEqual([1, 0, 0]);
    expect(one.errors).toBe(1);
  });

  it('DP boundary seeding: leading insertions/deletions priced correctly (regression)', () => {
    // Seeded borders (dp[i][0]=i, dp[0][j]=j) make edge ins/del cost
    // correctly. With an all-zero border these undercount/misalign:
    // leading insertion must be I=1 (not absorbed into a fake match/sub).
    const leadIns = computeWer('world', 'hello world');
    expect([leadIns.substitutions, leadIns.insertions, leadIns.deletions]).toEqual([0, 1, 0]);
    expect(leadIns.errors).toBe(1);

    const leadDel = computeWer('hello world', 'world');
    expect([leadDel.substitutions, leadDel.insertions, leadDel.deletions]).toEqual([0, 0, 1]);
    expect(leadDel.errors).toBe(1);

    // Multi-word leading runs price by count, not by 1.
    const leadIns2 = computeWer('world', 'big hello world');
    expect([leadIns2.substitutions, leadIns2.insertions, leadIns2.deletions]).toEqual([0, 2, 0]);

    const leadDel2 = computeWer('big hello world', 'world');
    expect([leadDel2.substitutions, leadDel2.insertions, leadDel2.deletions]).toEqual([0, 0, 2]);

    // Single-word boundaries.
    const oneIns = computeWer('', 'word');
    expect([oneIns.substitutions, oneIns.insertions, oneIns.deletions]).toEqual([0, 1, 0]);
    const oneDel = computeWer('word', '');
    expect([oneDel.substitutions, oneDel.insertions, oneDel.deletions]).toEqual([0, 0, 1]);
    expect(oneDel.wer).toBe(1);
  });
});

describe('model-shootout pure core: vocabulary accuracy (per-utterance)', () => {
  it('counts only exact normalized matches, only where the reference expects the term', () => {
    const v = evaluateVocabulary(
      [{ id: 'u1', reference: 'the kubernetes cluster runs typescript with claude', hypothesis: 'the kubernetes cluster runs typescript' }],
      ['Kubernetes', 'TypeScript', 'Claude']
    );
    expect(v.exactTerms).toBe(2);
    expect(v.missingTerms).toBe(1);
    expect(v.vocabularyAccuracy).toBeCloseTo(2 / 3);
    expect(v.details.find((d: any) => d.term === 'Claude').status).toBe('missing');
    expect(v.perUtterance[0].expectedTerms).toBe(3);
  });

  it('reports fuzzy matches separately and does not count them correct', () => {
    const v = evaluateVocabulary(
      [{ id: 'u1', reference: 'kubernetes cluster', hypothesis: 'kubernets cluster' }],
      ['Kubernetes']
    );
    expect(v.exactTerms).toBe(0);
    expect(v.fuzzyTerms).toBe(1);
    expect(v.vocabularyAccuracy).toBe(0);
    expect(v.details[0].status).toBe('fuzzy');
  });

  it('empty term list yields accuracy 1.0 with zero terms (not NaN)', () => {
    const v = evaluateVocabulary([{ id: 'u1', reference: 'anything', hypothesis: 'anything' }], []);
    expect(v.totalTerms).toBe(0);
    expect(v.vocabularyAccuracy).toBe(1.0);
  });

  it('PREVENTS cross-utterance credit: a term recognized in u2 never satisfies u1', () => {
    // u1 expects Kubernetes but hears garbage; u2 recognizes Kubernetes
    // perfectly. Global-join scoring (old code) would credit u1's term.
    const v = evaluateVocabulary(
      [
        { id: 'u1', reference: 'deploy kubernetes now', hypothesis: 'deploy kubber netties now' },
        { id: 'u2', reference: 'kubernetes runs here', hypothesis: 'kubernetes runs here' },
      ],
      ['Kubernetes']
    );
    // Exact only in u2 (1 of 2 expected occurrences). 'kubber netties'
    // contains no word within edit distance 1 of 'kubernetes'.
    expect(v.exactTerms).toBe(1);
    expect(v.missingTerms).toBe(1);
    expect(v.vocabularyAccuracy).toBeCloseTo(0.5);
    expect(v.perUtterance[0]).toMatchObject({ id: 'u1', expectedTerms: 1, exactTerms: 0, missingTerms: 1 });
    expect(v.perUtterance[1]).toMatchObject({ id: 'u2', expectedTerms: 1, exactTerms: 1, missingTerms: 0 });
    // Aggregate status is 'missing': exact in u2 but not everywhere expected.
    expect(v.details.find((d: any) => d.term === 'Kubernetes').status).toBe('missing');
  });

  it('does not count a term the reference never expected (no free credit)', () => {
    const v = evaluateVocabulary(
      [{ id: 'u1', reference: 'hello world', hypothesis: 'hello kubernetes world' }],
      ['Kubernetes']
    );
    expect(v.totalTerms).toBe(0);
    expect(v.exactTerms).toBe(0);
    expect(v.vocabularyAccuracy).toBe(1.0); // nothing expected
    expect(v.perUtterance[0].expectedTerms).toBe(0);
  });
});

describe('model-shootout pure core: arm summary + RTF', () => {
  it('aggregates WER from totals and computes RTF = decode/audio', () => {
    const s = summarizeArm([
      { totalRefWords: 10, substitutions: 1, insertions: 0, deletions: 0, audioDurationMs: 10000, decodeMs: 500, firstPartialMs: 120, firstFinalMs: 900 },
      { totalRefWords: 10, substitutions: 0, insertions: 1, deletions: 0, audioDurationMs: 10000, decodeMs: 500, firstPartialMs: 140, firstFinalMs: null },
    ]);
    expect(s.wer).toBeCloseTo(0.1);
    expect(s.rtf).toBeCloseTo(1000 / 20000);
    expect(s.meanFirstPartialMs).toBeCloseTo(130);
    expect(s.meanFirstFinalMs).toBeCloseTo(900);
  });

  // Per-utterance fixtures shared by the promotion tests below.
  const incUtts = [
    { id: 'u1', wer: 0.20 },
    { id: 'u2', wer: 0.10 },
  ];
  const mk = (wer: number, voc: number, rtf: number, utts: any[], meanFirstPartialMs = 100) => ({
    wer, vocabularyAccuracy: voc, rtf, meanFirstPartialMs, perUtterance: utts,
  });
  const incumbent = mk(0.20, 0.80, 0.30, incUtts);

  it('promotes only when WER lower, vocab not regressed, RTF/latency within limits, no utterance regresses', () => {
    const good = mk(0.15, 0.85, 0.35, [{ id: 'u1', wer: 0.18 }, { id: 'u2', wer: 0.09 }]);
    expect(compareArms(incumbent, good).promoted).toBe(true);
    // Same candidate also wins with an explicit latency limit it satisfies.
    expect(compareArms(incumbent, good, { maxFirstPartialMs: 200 }).promoted).toBe(true);
  });

  it('rejects aggregate ties, WER regressions, and vocabulary regressions', () => {
    const utts = [{ id: 'u1', wer: 0.18 }, { id: 'u2', wer: 0.09 }];
    expect(compareArms(incumbent, mk(0.20, 0.90, 0.30, utts)).promoted).toBe(false); // aggregate tie
    expect(compareArms(incumbent, mk(0.25, 0.95, 0.30, utts)).promoted).toBe(false); // WER worse
    expect(compareArms(incumbent, mk(0.15, 0.70, 0.30, utts)).promoted).toBe(false); // vocab regressed
  });

  it('enforces the RTF cap (default 1.0): faster-than-real-time is mandatory', () => {
    const utts = [{ id: 'u1', wer: 0.18 }, { id: 'u2', wer: 0.09 }];
    expect(compareArms(incumbent, mk(0.15, 0.85, 1.2, utts)).promoted).toBe(false); // RTF 1.2 > cap
    expect(compareArms(incumbent, mk(0.15, 0.85, null as any, utts)).promoted).toBe(false); // unknown RTF
    expect(DEFAULT_LIMITS.maxRtf).toBe(1.0);
    // A stricter operator limit tightens further.
    expect(compareArms(incumbent, mk(0.15, 0.85, 0.35, utts), { maxRtf: 0.3 }).promoted).toBe(false);
  });

  it('enforces the latency cap when set, and ignores it when unset', () => {
    const utts = [{ id: 'u1', wer: 0.18 }, { id: 'u2', wer: 0.09 }];
    const slow = mk(0.15, 0.85, 0.30, utts, 500);
    expect(compareArms(incumbent, slow).promoted).toBe(true); // no cap configured
    expect(compareArms(incumbent, slow, { maxFirstPartialMs: 300 }).promoted).toBe(false); // 500 > 300
    expect(compareArms(incumbent, slow, { maxFirstPartialMs: 600 }).promoted).toBe(true);
  });

  it('blocks promotion when any utterance regresses (default tolerance 0)', () => {
    // Aggregate WER improves, but u2 gets worse: must NOT promote.
    const mixed = mk(0.19, 0.85, 0.30, [{ id: 'u1', wer: 0.05 }, { id: 'u2', wer: 0.30 }]);
    const v = compareArms(incumbent, mixed);
    expect(v.promoted).toBe(false);
    expect(v.reason).toContain('u2');
    // Bound explicitly allows it when the operator chooses to.
    expect(compareArms(incumbent, mixed, { maxUtteranceRegressions: 1 }).promoted).toBe(true);
  });

  it('blocks promotion when candidate lacks a per-utterance counterpart', () => {
    const partial = mk(0.15, 0.85, 0.30, [{ id: 'u1', wer: 0.18 }]); // u2 missing
    const v = compareArms(incumbent, partial);
    expect(v.promoted).toBe(false);
    expect(v.reason).toContain('u2');
    expect(v.checks.idSetsEqual).toBe(false);
  });

  it('requires EXACT utterance ID-set equality: extra candidate utterances block promotion', () => {
    // Candidate wins everywhere on shared ids but adds u3 (different
    // audio set) — must not promote even though every score check passes.
    const extra = mk(0.10, 0.90, 0.30, [
      { id: 'u1', wer: 0.05 }, { id: 'u2', wer: 0.05 }, { id: 'u3', wer: 0.0 },
    ]);
    const v = compareArms(incumbent, extra);
    expect(v.promoted).toBe(false);
    expect(v.reason).toContain('u3');
    expect(v.checks.idSetsEqual).toBe(false);
    expect(v.checks.extraInCandidate).toEqual(['u3']);
  });

  it('ID-set gate fires before score checks (worse candidate, wrong set)', () => {
    const wrong = mk(0.99, 0.10, 0.30, [{ id: 'u9', wer: 0.99 }]);
    const v = compareArms(incumbent, wrong);
    expect(v.promoted).toBe(false);
    expect(v.reason).toContain('ID sets differ');
    expect(v.checks.missingInCandidate).toEqual(expect.arrayContaining(['u1', 'u2']));
    expect(v.checks.extraInCandidate).toEqual(['u9']);
  });
});

describe('model-shootout candidate arms contract', () => {
  it('declares the incumbent arm with the exact production model files', () => {
    const incumbent = CANDIDATE_ARMS.find((a: any) => a.id === 'incumbent');
    expect(incumbent).toBeDefined();
    expect(incumbent.dirName).toBe('sherpa-onnx-streaming-zipformer-en-2023-06-26-int8');
    expect(incumbent.files.encoder).toBe('encoder-epoch-99-avg-1-chunk-16-left-128.int8.onnx');
    // Production sets no decodingMethod (binding default, unspecified in
    // types.js) — the incumbent arm must too. Do not assume greedy.
    expect(incumbent.extraConfig).toEqual({});
    expect(incumbent.buildModelConfig({ encoder: 'E', decoder: 'D', joiner: 'J', tokens: 'T' })).toEqual({
      transducer: { encoder: 'E', decoder: 'D', joiner: 'J' },
      tokens: 'T',
    });
  });

  it('declares decoding-only and hotword arms on the same weights', () => {
    const beam = CANDIDATE_ARMS.find((a: any) => a.id === 'incumbent-beam');
    expect(beam.extraConfig.decodingMethod).toBe('modified_beam_search');
    expect(beam.extraConfig.maxActivePaths).toBeGreaterThan(1);
    expect(beam.dirName).toBe('sherpa-onnx-streaming-zipformer-en-2023-06-26-int8');

    const hot = CANDIDATE_ARMS.find((a: any) => a.id === 'incumbent-hotwords');
    expect(hot.needsHotwords).toBe(true);
    expect(hot.dirName).toBe('sherpa-onnx-streaming-zipformer-en-2023-06-26-int8');
    // Binding requires modified_beam_search for hotwords — declared honestly.
    expect(hot.extraConfig.decodingMethod).toBe('modified_beam_search');
    // Until a tokens.txt BPE segmenter exists the arm is UNSUPPORTED:
    // plain words must never be passed to the recognizer as hotwords.
    expect(hot.supported).toBe(false);
    expect(HOTWORDS_SUPPORT.supported).toBe(false);
    expect(HOTWORDS_SUPPORT.reason).toContain('tokens.txt');
    expect(hot.description).toContain('UNSUPPORTED');
  });

  it('declares streaming alternative architectures with their asset files', () => {
    for (const id of ['zipformer2-ctc', 'nemo-ctc']) {
      const arm = CANDIDATE_ARMS.find((a: any) => a.id === id);
      expect(arm, id).toBeDefined();
      expect(arm.files.model).toBe('model.onnx');
      expect(arm.files.tokens).toBe('tokens.txt');
      const cfg = arm.buildModelConfig({ model: 'M', tokens: 'T' });
      expect(Object.values(cfg)).toContainEqual({ model: 'M' });
    }
    const fp32 = CANDIDATE_ARMS.find((a: any) => a.id === 'zipformer-fp32');
    expect(fp32.files.encoder).toBe('encoder-epoch-99-avg-1-chunk-16-left-128.onnx');
    expect(fp32.files.encoder).not.toContain('.int8.');
  });

  it('resolveArmAssets reports every missing file (never silently runnable)', () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'tl-shootout-'));
    try {
      const arm = CANDIDATE_ARMS.find((a: any) => a.id === 'zipformer2-ctc');
      const res = resolveArmAssets(arm, tmp);
      expect(res.missing).toHaveLength(2);
      expect(res.missing[0]).toContain('model.onnx');

      // Create the files -> arm becomes runnable with honest paths.
      fs.mkdirSync(res.dir, { recursive: true });
      for (const p of res.missing) fs.writeFileSync(p, 'x');
      expect(resolveArmAssets(arm, tmp).missing).toHaveLength(0);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it('writeHotwordsFile writes REAL newline bytes (0x0A), byte-verified', () => {
    const tmp = path.join(os.tmpdir(), `tl-hotwords-${Date.now()}.txt`);
    try {
      writeHotwordsFile(['Kubernetes', ' TypeScript ', '', 'Claude'], tmp);
      // Read RAW BYTES — string APIs would mask a literal backslash-n bug.
      const buf: Buffer = fs.readFileSync(tmp);
      // Exact expected byte layout: term + 0x0A, three times.
      const expected = Buffer.concat([
        Buffer.from('Kubernetes', 'utf8'), Buffer.from([0x0a]),
        Buffer.from('TypeScript', 'utf8'), Buffer.from([0x0a]),
        Buffer.from('Claude', 'utf8'), Buffer.from([0x0a]),
      ]);
      expect(buf.equals(expected)).toBe(true);
      // Terminators at exact offsets must be byte 0x0A.
      expect(buf[10]).toBe(0x0a); // after 'Kubernetes' (10 chars)
      expect(buf[21]).toBe(0x0a); // after 'Kubernetes\nTypeScript' (10+1+10)
      expect(buf[buf.length - 1]).toBe(0x0a); // trailing terminator
      // Exactly three LF bytes total — no more, no fewer.
      expect([...buf].filter((b) => b === 0x0a).length).toBe(3);
      // Negative: NO literal escape sequence (0x5C '\' followed by 0x6E 'n').
      let sawEscape = false;
      for (let i = 0; i + 1 < buf.length; i++) {
        if (buf[i] === 0x5c && buf[i + 1] === 0x6e) sawEscape = true;
      }
      expect(sawEscape).toBe(false);
      // Independent line-break split ON THE BYTE VALUE 0x0A.
      const segments: Buffer[] = [];
      let start = 0;
      for (let i = 0; i < buf.length; i++) {
        if (buf[i] === 0x0a) { segments.push(buf.subarray(start, i)); start = i + 1; }
      }
      expect(segments.map((s) => s.toString('utf8'))).toEqual(['Kubernetes', 'TypeScript', 'Claude']);
    } finally {
      try { fs.unlinkSync(tmp); } catch {}
    }
  });

  it('writeHotwordsFile writes an empty file for empty/blank terms (no stray newline bytes)', () => {
    const tmp = path.join(os.tmpdir(), `tl-hotwords-empty-${Date.now()}.txt`);
    try {
      writeHotwordsFile(['', '   '], tmp);
      const buf: Buffer = fs.readFileSync(tmp);
      expect(buf.length).toBe(0);
      expect([...buf].filter((b) => b === 0x0a).length).toBe(0);
    } finally {
      try { fs.unlinkSync(tmp); } catch {}
    }
  });
});

/**
 * Build a minimal RIFF/WAVE buffer with controllable fmt fields AND
 * declared sizes. `declaredDataBytes` / `declaredRiffBytes` let tests lie
 * about sizes (truncated/malformed files) while `dataBytes` controls how
 * many payload bytes are actually allocated.
 */
function makeWav(overrides: {
  audioFormat?: number; channels?: number; sampleRate?: number; bitsPerSample?: number;
  dataBytes?: number; declaredDataBytes?: number; declaredRiffBytes?: number; fmtChunkSize?: number;
} = {}): Buffer {
  const o = { audioFormat: 1, channels: 1, sampleRate: 16000, bitsPerSample: 16, dataBytes: 3200, ...overrides };
  const fmtSize = o.fmtChunkSize ?? 16;
  const blockAlign = o.channels * (o.bitsPerSample / 8);
  const byteRate = o.sampleRate * blockAlign;
  const headerBytes = 12 + 8 + fmtSize + 8;
  const buf = Buffer.alloc(headerBytes + o.dataBytes);
  buf.write('RIFF', 0, 'ascii');
  buf.writeUInt32LE(o.declaredRiffBytes ?? (buf.length - 8), 4);
  buf.write('WAVE', 8, 'ascii');
  buf.write('fmt ', 12, 'ascii');
  buf.writeUInt32LE(fmtSize, 16);
  if (fmtSize >= 16) {
    buf.writeUInt16LE(o.audioFormat, 20);
    buf.writeUInt16LE(o.channels, 22);
    buf.writeUInt32LE(o.sampleRate, 24);
    buf.writeUInt32LE(byteRate, 28);
    buf.writeUInt16LE(blockAlign, 32);
    buf.writeUInt16LE(o.bitsPerSample, 34);
  }
  const dataOff = 12 + 8 + fmtSize;
  buf.write('data', dataOff, 'ascii');
  buf.writeUInt32LE(o.declaredDataBytes ?? o.dataBytes, dataOff + 4);
  return buf;
}

describe('validateWavHeader (strict mono/16kHz/16-bit PCM)', () => {
  it('accepts a canonical 16 kHz mono 16-bit PCM WAV', () => {
    const r = validateWavHeader(makeWav());
    expect(r.ok).toBe(true);
    expect(r.channels).toBe(1);
    expect(r.sampleRate).toBe(16000);
    expect(r.bitsPerSample).toBe(16);
  });

  it('rejects stereo (channel count is enforced, never downmixed)', () => {
    const r = validateWavHeader(makeWav({ channels: 2 }));
    expect(r.ok).toBe(false);
    expect(r.reason).toContain('channel');
  });

  it('rejects non-16 kHz sample rates', () => {
    const r = validateWavHeader(makeWav({ sampleRate: 44100 }));
    expect(r.ok).toBe(false);
    expect(r.reason).toContain('16000');
  });

  it('rejects non-16-bit depth and non-PCM (float) formats', () => {
    expect(validateWavHeader(makeWav({ bitsPerSample: 8 })).ok).toBe(false);
    expect(validateWavHeader(makeWav({ bitsPerSample: 8 })).reason).toContain('bit depth');
    const flt = validateWavHeader(makeWav({ audioFormat: 3, bitsPerSample: 32 }));
    expect(flt.ok).toBe(false);
    expect(flt.reason).toContain('format');
  });

  it('rejects empty data, truncated files, and non-WAV bytes', () => {
    expect(validateWavHeader(makeWav({ dataBytes: 0 })).ok).toBe(false);
    expect(validateWavHeader(Buffer.from('not a wav file at all........')).ok).toBe(false);
    expect(validateWavHeader(Buffer.alloc(10)).ok).toBe(false);
    expect(validateWavHeader(null as any).ok).toBe(false);
  });

  it('rejects a data chunk whose declared size exceeds available bytes (truncated data)', () => {
    // Header claims 6400 data bytes; buffer holds only 3200.
    const r = validateWavHeader(makeWav({ dataBytes: 3200, declaredDataBytes: 6400 }));
    expect(r.ok).toBe(false);
    expect(r.reason).toContain('data');
    expect(r.reason).toContain('truncated');
  });

  it('rejects a RIFF size that exceeds the file length (truncated file)', () => {
    const r = validateWavHeader(makeWav({ declaredRiffBytes: 999999 }));
    expect(r.ok).toBe(false);
    expect(r.reason).toContain('RIFF');
  });

  it('rejects a malformed chunk whose declared size overruns the buffer', () => {
    // Valid file, then lie: fmt chunk declares 500 bytes in a ~3.2 KB file
    // whose data chunk sits right after a real 16-byte fmt body — the
    // declared body overruns the buffer end position for that chunk.
    const buf = makeWav({ dataBytes: 100 });
    buf.writeUInt32LE(500, 16); // fmt chunk size field (offset 12 + 4)
    const r = validateWavHeader(buf);
    expect(r.ok).toBe(false);
    expect(r.reason).toContain('fmt');
    expect(r.reason).toContain('truncated');
  });

  it('rejects an undersized fmt chunk (< 16 bytes)', () => {
    const r = validateWavHeader(makeWav({ fmtChunkSize: 8 }));
    expect(r.ok).toBe(false);
    expect(r.reason).toContain('fmt');
  });

  it('rejects a file physically cut mid-data even with an honest header size', () => {
    const full = makeWav({ dataBytes: 3200 });
    const cut = full.subarray(0, full.length - 1000); // last 1000 bytes gone
    const r = validateWavHeader(Buffer.from(cut));
    expect(r.ok).toBe(false);
  });

  it('confines parsing to the declared RIFF boundary (chunk fitting in file but crossing RIFF end)', () => {
    // File is physically complete, but the declared RIFF size ends
    // mid-data-chunk: the data chunk fits within buffer.length yet
    // crosses the declared RIFF boundary — must be rejected.
    const buf = makeWav({ dataBytes: 3200 });
    const riffEndInsideData = 8 + 100; // RIFF declares only 100 bytes after header
    buf.writeUInt32LE(riffEndInsideData, 4);
    const r = validateWavHeader(buf);
    expect(r.ok).toBe(false);
    expect(r.reason).toContain('RIFF boundary');
  });

  it('accepts trailing bytes beyond the RIFF chunk when chunks fit inside it', () => {
    // RIFF declares exactly the canonical file; extra junk appended after
    // must not break validation of the well-formed RIFF chunk itself.
    const buf = makeWav({ dataBytes: 3200 });
    const padded = Buffer.concat([buf, Buffer.from('TRAILINGJUNK')]);
    const r = validateWavHeader(padded);
    expect(r.ok).toBe(true);
    expect(r.dataBytes).toBe(3200);
  });
});

describe('Step 2: FP32 compatibility gate (quantization must be the only difference)', () => {
  const fp32 = () => CANDIDATE_ARMS.find((a: any) => a.id === 'zipformer-fp32');

  it('accepts the declared FP32 arm as the incumbent release family', () => {
    const c = checkFp32Compatibility(fp32());
    expect(c.compatible).toBe(true);
    expect(c.reason).toContain('chunk-16-left-128');
    // Every FP32 basename equals the INT8 basename minus the precision tag.
    expect(fp32().files.encoder).toBe(
      CANDIDATE_ARMS.find((a: any) => a.id === 'incumbent').files.encoder.replace('.int8.', '.')
    );
    expect(fp32().files.tokens).toBe('tokens.txt');
  });

  it('rejects a mismatched architecture/file (would measure architecture, not quantization)', () => {
    const broken = { ...fp32(), files: { ...fp32().files, encoder: 'encoder-other.onnx' } };
    const c = checkFp32Compatibility(broken);
    expect(c.compatible).toBe(false);
    expect(c.reason).toContain('encoder');
  });

  it('rejects non-FP32 arms and foreign dirs', () => {
    expect(checkFp32Compatibility(CANDIDATE_ARMS.find((a: any) => a.id === 'incumbent')).compatible).toBe(false);
    expect(checkFp32Compatibility({ ...fp32(), dirName: 'some-other-model' }).compatible).toBe(false);
    expect(checkFp32Compatibility(null).compatible).toBe(false);
  });
});

describe('Step 5: tokens.txt BPE segmenter (hotword-format prerequisite, arm still unsupported)', () => {
  // Miniature uppercase BPE vocab mirroring the real incumbent tokens.txt
  // shape ('▁' word-initial marker + continuation pieces). Greedy
  // longest-prefix must pick '▁TYPE' over '▁T' when present.
  const tokensTxt = [
    '<blk> 0', '<sos/eos> 1', '<unk> 2', 'S 3', '▁THE 4', '▁A 5', 'T 6',
    '▁TYPE 100', 'SCRIPT 101', '▁KUBER 104', 'NET 105', 'ES 106', '▁JSON 102', '▁GITHUB 103',
  ].join('\n') + '\n';
  const parsed = parseTokensFile(tokensTxt);

  it('parses token/id lines and tracks the longest token', () => {
    expect(parsed.tokens.get('▁THE')).toBe(4);
    expect(parsed.maxLen).toBeGreaterThanOrEqual('▁GITHUB'.length);
  });

  it('segments a term into space-separable token strings (greedy longest match)', () => {
    const seg = segmentTermToTokens('TypeScript', parsed.tokens, parsed.maxLen);
    expect(seg).toEqual(['▁TYPE', 'SCRIPT']);
    // Round-trip: joining tokens and stripping markers recovers the word.
    expect(seg.join('').replace(/▁/g, '')).toBe('TYPESCRIPT');
    expect(segmentTermToTokens('JSON', parsed.tokens, parsed.maxLen)).toEqual(['▁JSON']);
    expect(segmentTermToTokens('GitHub', parsed.tokens, parsed.maxLen)).toEqual(['▁GITHUB']);
  });

  it('handles multi-word phrases and uppercases like the incumbent vocab', () => {
    expect(segmentTermToTokens('the json', parsed.tokens, parsed.maxLen)).toEqual(['▁THE', '▁JSON']);
  });

  it('returns null (never a guessed partial phrase) for unsegmentable terms', () => {
    // 'Z' has no token covering it in this vocab.
    expect(segmentTermToTokens('Zebra', parsed.tokens, parsed.maxLen)).toBeNull();
    expect(segmentWordToTokens('Zebra', parsed.tokens, parsed.maxLen)).toBeNull();
    expect(segmentTermToTokens('', parsed.tokens, parsed.maxLen)).toBeNull();
  });

  it('does NOT enable the hotwords arm by itself (plan Step 5.3)', () => {
    expect(HOTWORDS_SUPPORT.supported).toBe(false);
    expect(CANDIDATE_ARMS.find((a: any) => a.id === 'incumbent-hotwords').supported).toBe(false);
  });
});

describe('Step 6: unmeasured-resource promotion gate + latency target rule', () => {
  const incUtts = [{ id: 'u1', wer: 0.20 }, { id: 'u2', wer: 0.10 }];
  const mk = (over: any = {}) => ({
    wer: 0.15, vocabularyAccuracy: 0.85, rtf: 0.35, meanFirstPartialMs: 100,
    peakRssBytes: 123456789,
    perUtterance: [{ id: 'u1', wer: 0.18 }, { id: 'u2', wer: 0.09 }],
    ...over,
  });
  const incumbent = {
    wer: 0.20, vocabularyAccuracy: 0.80, rtf: 0.30, meanFirstPartialMs: 120,
    peakRssBytes: 100000000, perUtterance: incUtts,
  };

  it('blocks promotion on unmeasured resources when requireMeasuredResources is set', () => {
    expect(compareArms(incumbent, mk({ peakRssBytes: null }), { requireMeasuredResources: true }).promoted).toBe(false);
    expect(compareArms(incumbent, mk({ peakRssBytes: undefined }), { requireMeasuredResources: true }).promoted).toBe(false);
    expect(compareArms(incumbent, mk({ peakRssBytes: Number.NaN }), { requireMeasuredResources: true }).promoted).toBe(false);
  });

  it('promotes with measured resources, and reports resourcesMeasured honestly otherwise', () => {
    const measured = compareArms(incumbent, mk(), { requireMeasuredResources: true });
    expect(measured.promoted).toBe(true);
    expect(measured.checks.resourcesMeasured).toBe(true);
    // Historical default: gate off — but the unmeasured state is still surfaced.
    const legacy = compareArms(incumbent, mk({ peakRssBytes: null }));
    expect(legacy.promoted).toBe(true);
    expect(legacy.checks.resourcesMeasured).toBe(false);
  });

  it('first-partial latency gate uses the documented target when set (Step 6.3)', () => {
    // Target = incumbent-baseline-derived budget from eval limits.
    expect(compareArms(incumbent, mk({ meanFirstPartialMs: 118 }), { maxFirstPartialMs: 120 }).promoted).toBe(true);
    expect(compareArms(incumbent, mk({ meanFirstPartialMs: 121 }), { maxFirstPartialMs: 120 }).promoted).toBe(false);
  });
});

describe('Step 1/6: manifest expectedTerms + non-armed streaming candidates', () => {
  it('evaluateVocabulary honours per-utterance expectedTerms (control utterances earn no credit)', () => {
    const v = evaluateVocabulary(
      [
        { id: 'ctrl', reference: 'the weather is nice today', hypothesis: 'the kubernetes weather is nice today', expectedTerms: [] },
        { id: 'tech', reference: 'deploy kubernetes now', hypothesis: 'deploy kubernetes now', expectedTerms: ['Kubernetes'] },
      ],
      ['Kubernetes']
    );
    expect(v.exactTerms).toBe(1); // only the technical utterance counts
    expect(v.totalTerms).toBe(1);
    expect(v.vocabularyAccuracy).toBe(1);
  });

  it('validateEvalConfig rejects malformed expectedTerms / requireMeasuredResources', () => {
    const base = { utterances: [{ id: 'u1', reference: 'hello world', audioPath: 'audio/u1.wav' }] };
    expect(validateEvalConfig({ ...base, utterances: [{ ...base.utterances[0], expectedTerms: 'Kubernetes' }] }).join(' ')).toContain('expectedTerms');
    expect(validateEvalConfig({ ...base, utterances: [{ ...base.utterances[0], expectedTerms: [7] }] }).join(' ')).toContain('expectedTerms');
    expect(validateEvalConfig({ ...base, limits: { requireMeasuredResources: 'yes' } }).join(' ')).toContain('requireMeasuredResources');
    expect(validateEvalConfig({ ...base, utterances: [{ ...base.utterances[0], expectedTerms: [] }] })).toEqual([]);
  });

  it('documents binding-exposed streaming candidates that are NOT armed (no invented assets)', () => {
    const ids = NON_ARMED_CANDIDATES.map((c: any) => c.id);
    expect(ids).toContain('paraformer-streaming');
    expect(ids).toContain('tone-ctc');
    for (const c of NON_ARMED_CANDIDATES) {
      expect(c.status).toContain('not-armed');
      expect(c.evidence).toContain('types.js');
    }
    // And they must NOT appear as runnable arms.
    const armIds = CANDIDATE_ARMS.map((a: any) => a.id);
    expect(armIds).not.toContain('paraformer-streaming');
    expect(armIds).not.toContain('tone-ctc');
  });
});

describe('validateEvalConfig (malformed eval data rejected before any decode)', () => {
  const valid = () => ({
    utterances: [{ id: 'u1', reference: 'hello world', audioPath: 'audio/u1.wav' }],
    termList: ['Kubernetes'],
  });

  it('accepts a well-formed config', () => {
    expect(validateEvalConfig(valid())).toEqual([]);
    expect(validateEvalConfig({ ...valid(), limits: { maxRtf: 0.8, maxFirstPartialMs: 250, maxUtteranceRegressions: 1 } })).toEqual([]);
  });

  it('rejects missing/empty utterances and non-object configs', () => {
    expect(validateEvalConfig({}).join(' ')).toContain('utterances');
    expect(validateEvalConfig({ utterances: [] }).join(' ')).toContain('utterances');
    expect(validateEvalConfig(null).length).toBeGreaterThan(0);
    expect(validateEvalConfig('nope').length).toBeGreaterThan(0);
  });

  it('rejects malformed utterance entries (id / reference / audioPath)', () => {
    const noId = valid(); delete (noId.utterances[0] as any).id;
    expect(validateEvalConfig(noId).join(' ')).toContain('.id');
    const noRef = valid(); (noRef.utterances[0] as any).reference = 42;
    expect(validateEvalConfig(noRef).join(' ')).toContain('.reference');
    const blankRef = valid(); blankRef.utterances[0].reference = '   ';
    expect(validateEvalConfig(blankRef).join(' ')).toContain('.reference');
    const noAudio = valid(); delete (noAudio.utterances[0] as any).audioPath;
    expect(validateEvalConfig(noAudio).join(' ')).toContain('.audioPath');
  });

  it('rejects duplicate utterance ids (per-utterance comparison keys on id)', () => {
    const dup = valid();
    dup.utterances.push({ id: 'u1', reference: 'again', audioPath: 'audio/u1b.wav' });
    expect(validateEvalConfig(dup).join(' ')).toContain('duplicated');
  });

  it('rejects non-string termList entries and non-finite hotwordsScore', () => {
    const badTerms = valid(); (badTerms as any).termList = ['ok', 7];
    expect(validateEvalConfig(badTerms).join(' ')).toContain('termList');
    const badScore = { ...valid(), hotwordsScore: 'high' };
    expect(validateEvalConfig(badScore).join(' ')).toContain('hotwordsScore');
  });

  it('rejects invalid promotion limits', () => {
    expect(validateEvalConfig({ ...valid(), limits: { maxRtf: 0 } }).join(' ')).toContain('maxRtf');
    expect(validateEvalConfig({ ...valid(), limits: { maxRtf: -1 } }).join(' ')).toContain('maxRtf');
    expect(validateEvalConfig({ ...valid(), limits: { maxUtteranceRegressions: 1.5 } }).join(' ')).toContain('maxUtteranceRegressions');
    expect(validateEvalConfig({ ...valid(), limits: { maxFirstPartialMs: -5 } }).join(' ')).toContain('maxFirstPartialMs');
  });
});
