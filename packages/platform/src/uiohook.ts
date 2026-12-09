import { EventEmitter } from 'events';

class UiohookStub extends EventEmitter {
  start() {}
  stop() {}
}

let uIOhook: any;
let UiohookKey: any;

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
  };
}

export { uIOhook, UiohookKey };
