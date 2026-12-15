import { TargetWindow, Injector } from './contracts.js';

export interface InsertionRecord {
  id: string;
  text: string;
  targetWindowId: number | string;
  timestamp: number;
}

export class ScratchThatManager {
  private insertions: InsertionRecord[] = [];

  public recordInsertion(text: string, targetWindow: TargetWindow): InsertionRecord {
    const record: InsertionRecord = {
      id: Date.now().toString(),
      text,
      targetWindowId: targetWindow.id,
      timestamp: Date.now(),
    };
    this.insertions.push(record);
    return record;
  }

  public async executeScratchThat(injector: Injector, currentWindow: TargetWindow): Promise<{ success: boolean; removedText?: string; reason?: string }> {
    if (this.insertions.length === 0) {
      return { success: false, reason: 'No recent insertions to scratch.' };
    }

    const lastInsertion = this.insertions[this.insertions.length - 1];

    if (!currentWindow || currentWindow.id !== lastInsertion.targetWindowId) {
      return { success: false, reason: 'Refused scratch that: window focus has changed.' };
    }

    this.insertions.pop();

    return { success: true, removedText: lastInsertion.text };
  }

  public reset(): void {
    this.insertions = [];
  }
}
