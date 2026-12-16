import { TargetWindow, Injector } from './contracts.js';

export interface InsertionRecord {
  id: string;
  text: string;
  targetWindowId: number | string;
  timestamp: number;
}

/**
 * Focus-safe "scratch that" (Phase 3).
 *
 * Safety contract:
 * - Only text inserted by THIS session (recorded via recordInsertion after a
 *   successful insert) can be removed.
 * - Removal happens only when the currently focused window is exactly the
 *   window that received the last insertion. Any focus change refuses and
 *   deletes nothing.
 * - Physical deletion is delegated to Injector.removeText(), which itself
 *   re-checks focus and fails closed. If the injector cannot delete (or has
 *   no removeText), the operation refuses and keeps the record so the user
 *   can retry or ignore — it never claims success for text still present.
 * - Only the LAST inserted batch is scratched per command.
 */
export class ScratchThatManager {
  private insertions: InsertionRecord[] = [];

  public recordInsertion(text: string, targetWindow: TargetWindow): InsertionRecord {
    const record: InsertionRecord = {
      id: `${Date.now()}-${this.insertions.length}`,
      text,
      targetWindowId: targetWindow.id,
      timestamp: Date.now(),
    };
    this.insertions.push(record);
    return record;
  }

  public async executeScratchThat(
    injector: Injector,
    currentWindow: TargetWindow
  ): Promise<{ success: boolean; removedText?: string; reason?: string }> {
    if (this.insertions.length === 0) {
      return { success: false, reason: 'No recent insertions to scratch.' };
    }

    const lastInsertion = this.insertions[this.insertions.length - 1];

    if (!currentWindow || currentWindow.id !== lastInsertion.targetWindowId) {
      return { success: false, reason: 'Refused scratch that: window focus has changed.' };
    }

    const target: TargetWindow = { title: currentWindow.title, id: lastInsertion.targetWindowId };
    if (typeof injector.removeText !== 'function') {
      return {
        success: false,
        reason: 'Refused scratch that: this injector cannot delete inserted text. Delete it manually.',
      };
    }

    let removed = false;
    try {
      removed = await injector.removeText(lastInsertion.text, target);
    } catch (err) {
      return {
        success: false,
        reason: `Refused scratch that: deletion failed (${err instanceof Error ? err.message : String(err)}). The text was not removed.`,
      };
    }
    if (!removed) {
      return {
        success: false,
        reason: 'Refused scratch that: text could not be deleted in the current window. It was not removed.',
      };
    }

    this.insertions.pop();
    return { success: true, removedText: lastInsertion.text };
  }

  public reset(): void {
    this.insertions = [];
  }

  /** Number of recorded (still-removable) insertions. */
  public getInsertionCount(): number {
    return this.insertions.length;
  }
}
