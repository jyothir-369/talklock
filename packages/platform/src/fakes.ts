import { HotkeySource, Injector, TargetWindow } from '@talklock/core';

export class FakeHotkeySource implements HotkeySource {
  private downCb?: () => void;
  private upCb?: (heldMs: number) => void;

  onDown(cb: () => void): void {
    this.downCb = cb;
  }

  onUp(cb: (heldMs: number) => void): void {
    this.upCb = cb;
  }

  // Helper for tests/simulations
  simulatePress(heldMs: number): void {
    if (this.downCb) this.downCb();
    if (this.upCb) this.upCb(heldMs);
  }
}

export class FakeInjector implements Injector {
  public insertedHistory: { text: string; target: TargetWindow }[] = [];

  captureTarget(): TargetWindow {
    return { title: 'Test Application', id: 1234 };
  }

  async insert(text: string, target: TargetWindow): Promise<'pasted' | 'typed' | 'clipboard-only' | 'refused'> {
    this.insertedHistory.push({ text, target });
    return 'pasted';
  }
}
