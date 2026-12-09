import { EventEmitter } from 'events';

class UiohookStub extends EventEmitter {
  start() {}
  stop() {}
  keyToggle() {}
  keyTap() {}
}

let uIOhook: any;
let UiohookKey: any;

// Always use stub on Linux (including CI) to avoid native X11 crashes
if (process.platform === 'linux') {
  uIOhook = new UiohookStub();
  UiohookKey = {
    Space: 57,
    '1': 2,
    F5: 63,
    Escape: 1,
    Ctrl: 29,
    V: 47,
    Meta: 125,
  };
} else {
  try {
    const mod = require('uiohook-napi');
    uIOhook = mod.uIOhook;
    UiohookKey = mod.UiohookKey;
  } catch (err) {
    uIOhook = new UiohookStub();
    UiohookKey = {
      Space: 57,
      '1': 2,
      F5: 63,
      Escape: 1,
      Ctrl: 29,
      V: 47,
      Meta: 125,
    };
  }
}

export { uIOhook, UiohookKey };
