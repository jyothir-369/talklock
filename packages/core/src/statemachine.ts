export type SessionState = 'IDLE' | 'ARMED' | 'LISTENING' | 'VERIFYING' | 'LOCKED' | 'FLUSH';

export type SessionEvent =
  | { type: 'KEY_DOWN' }
  | { type: 'KEY_UP'; heldMs: number }
  | { type: 'DOUBLE_TAP' }
  | { type: 'ESCAPE' }
  | { type: 'LONG_PAUSE' }
  | { type: 'SPEECH_END' };

export class SessionStateMachine {
  private state: SessionState = 'IDLE';
  private handsFree: boolean = false;

  getState(): SessionState {
    return this.state;
  }

  isHandsFree(): boolean {
    return this.handsFree;
  }

  transition(event: SessionEvent): SessionState {
    switch (this.state) {
      case 'IDLE':
        if (event.type === 'KEY_DOWN') {
          this.state = 'LISTENING';
        } else if (event.type === 'DOUBLE_TAP') {
          this.handsFree = true;
          this.state = 'LISTENING';
        } else {
          throw new Error(`Illegal transition from IDLE with event ${event.type}`);
        }
        break;

      case 'ARMED':
        if (event.type === 'KEY_UP') {
          this.state = 'LISTENING';
        } else if (event.type === 'ESCAPE') {
          this.state = 'IDLE';
        } else {
          throw new Error(`Illegal transition from ARMED with event ${event.type}`);
        }
        break;

      case 'LISTENING':
        if (event.type === 'KEY_UP') {
          if (!this.handsFree) {
            this.state = 'FLUSH';
          }
        } else if (event.type === 'SPEECH_END') {
          this.state = 'FLUSH';
        } else if (event.type === 'LONG_PAUSE') {
          this.state = 'FLUSH';
        } else if (event.type === 'ESCAPE' || event.type === 'KEY_DOWN') {
          if (this.handsFree) {
            this.handsFree = false;
            this.state = 'FLUSH';
          } else {
            this.state = 'FLUSH';
          }
        } else {
          throw new Error(`Illegal transition from LISTENING with event ${event.type}`);
        }
        break;

      case 'VERIFYING':
        if (event.type === 'SPEECH_END' || event.type === 'KEY_UP') {
          this.state = 'FLUSH';
        } else if (event.type === 'ESCAPE') {
          this.handsFree = false;
          this.state = 'FLUSH';
        } else {
          throw new Error(`Illegal transition from VERIFYING with event ${event.type}`);
        }
        break;

      case 'LOCKED':
        if (event.type === 'SPEECH_END' || event.type === 'LONG_PAUSE' || event.type === 'ESCAPE' || event.type === 'KEY_UP') {
          this.handsFree = false;
          this.state = 'FLUSH';
        } else {
          throw new Error(`Illegal transition from LOCKED with event ${event.type}`);
        }
        break;

      case 'FLUSH':
        // Transition back to IDLE automatically after flush
        if (event.type === 'KEY_DOWN') {
          this.state = 'LISTENING';
        } else {
          this.state = 'IDLE';
        }
        break;
    }
    return this.state;
  }
}
