import { describe, it, expect, beforeEach } from 'vitest';
import { SessionStateMachine } from '../statemachine.js';

describe('SessionStateMachine', () => {
  let fsm: SessionStateMachine;

  beforeEach(() => {
    fsm = new SessionStateMachine();
  });

  it('starts in IDLE', () => {
    expect(fsm.getState()).toBe('IDLE');
    expect(fsm.isHandsFree()).toBe(false);
  });

  it('transitions IDLE -> ARMED -> LISTENING -> FLUSH -> IDLE on push-to-talk', () => {
    expect(fsm.transition({ type: 'KEY_DOWN' })).toBe('ARMED');
    expect(fsm.transition({ type: 'KEY_UP', heldMs: 500 })).toBe('LISTENING');
    expect(fsm.transition({ type: 'SPEECH_END' })).toBe('FLUSH');
    // FLUSH transitions to IDLE on next event or check state
    expect(fsm.transition({ type: 'KEY_DOWN' })).toBe('ARMED');
  });

  it('transitions IDLE -> LISTENING (hands-free via double tap)', () => {
    expect(fsm.transition({ type: 'DOUBLE_TAP' })).toBe('LISTENING');
    expect(fsm.isHandsFree()).toBe(true);
    expect(fsm.transition({ type: 'ESCAPE' })).toBe('FLUSH');
    expect(fsm.isHandsFree()).toBe(false);
  });

  it('throws on illegal transitions', () => {
    expect(() => fsm.transition({ type: 'KEY_UP', heldMs: 100 })).toThrow();
  });
});
