import { describe, it, expect, beforeEach } from 'vitest';
import { ScratchThatManager } from '../scratch.js';
import { Injector, TargetWindow } from '../contracts.js';

class MockInjector implements Injector {
  removed: Array<{ text: string; target: TargetWindow }> = [];
  removeResult: boolean | Error = true;

  captureTarget(): TargetWindow {
    return { title: 'Notepad', id: 100 };
  }
  async insert(): Promise<'pasted'> {
    return 'pasted';
  }
  async removeText(text: string, target: TargetWindow): Promise<boolean> {
    if (this.removeResult instanceof Error) throw this.removeResult;
    if (this.removeResult) this.removed.push({ text, target });
    return this.removeResult;
  }
}

describe('ScratchThatManager', () => {
  let scratchManager: ScratchThatManager;
  let injector: MockInjector;
  const target: TargetWindow = { title: 'Notepad', id: 100 };

  beforeEach(() => {
    scratchManager = new ScratchThatManager();
    injector = new MockInjector();
  });

  it('physically removes the last insertion (via injector.removeText) when focus is unchanged', async () => {
    scratchManager.recordInsertion('Hello world', target);
    const result = await scratchManager.executeScratchThat(injector, { title: 'Notepad', id: 100 });
    expect(result.success).toBe(true);
    expect(result.removedText).toBe('Hello world');
    expect(injector.removed).toEqual([{ text: 'Hello world', target }]);
    expect(scratchManager.getInsertionCount()).toBe(0);
  });

  it('refuses and deletes NOTHING when focus has changed', async () => {
    scratchManager.recordInsertion('Hello world', target);
    const result = await scratchManager.executeScratchThat(injector, { title: 'VS Code', id: 200 });
    expect(result.success).toBe(false);
    expect(result.reason).toContain('window focus has changed');
    expect(injector.removed).toHaveLength(0);
    expect(scratchManager.getInsertionCount()).toBe(1); // record retained
  });

  it('refuses when the injector has no removeText (older injector)', async () => {
    const bare: Injector = {
      captureTarget: () => target,
      insert: async () => 'pasted' as const,
    };
    scratchManager.recordInsertion('Hello world', target);
    const result = await scratchManager.executeScratchThat(bare, target);
    expect(result.success).toBe(false);
    expect(result.reason).toContain('cannot delete inserted text');
    expect(scratchManager.getInsertionCount()).toBe(1);
  });

  it('refuses and keeps the record when deletion fails (text still present)', async () => {
    injector.removeResult = false;
    scratchManager.recordInsertion('Hello world', target);
    const result = await scratchManager.executeScratchThat(injector, target);
    expect(result.success).toBe(false);
    expect(scratchManager.getInsertionCount()).toBe(1);
    injector.removeResult = new Error('focus lost mid-delete');
    const errResult = await scratchManager.executeScratchThat(injector, target);
    expect(errResult.success).toBe(false);
    expect(errResult.reason).toContain('deletion failed');
    expect(scratchManager.getInsertionCount()).toBe(1);
  });

  it('only ever scratches the LAST inserted batch', async () => {
    scratchManager.recordInsertion('first batch', target);
    scratchManager.recordInsertion('second batch', target);
    const result = await scratchManager.executeScratchThat(injector, target);
    expect(result.success).toBe(true);
    expect(result.removedText).toBe('second batch');
    expect(injector.removed).toEqual([{ text: 'second batch', target }]);
    expect(scratchManager.getInsertionCount()).toBe(1);
  });
});
