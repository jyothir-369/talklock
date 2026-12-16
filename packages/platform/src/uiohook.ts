import { EventEmitter } from 'events';

class UiohookStub extends EventEmitter {
  start() {}
  stop() {}
  keyToggle() {}
  keyTap() {}
}

function stubKeys() {
  return {
    Space: 57,
    '1': 2,
    F5: 63,
    Escape: 1,
    Ctrl: 29,
    V: 47,
    Meta: 125,
    Backspace: 14,
  };
}

/**
 * The in-process stub may only be substituted in an explicit test or CI
 * environment. Production runtime (no such marker) must load the real
 * native module and fail clearly if it cannot.
 */
export function isExplicitTestOrCIEnvironment(env: NodeJS.ProcessEnv = process.env): boolean {
  return env.VITEST === 'true' || env.NODE_ENV === 'test' || env.CI === 'true' || env.CI === '1';
}

export function loadUiohook(
  env: NodeJS.ProcessEnv = process.env,
  loader: () => any = () => require('uiohook-napi'),
): { uIOhook: any; UiohookKey: any } {
  if (isExplicitTestOrCIEnvironment(env)) {
    return { uIOhook: new UiohookStub(), UiohookKey: stubKeys() };
  }

  let mod: any;
  try {
    mod = loader();
  } catch (err) {
    throw new Error(
      `Fatal: Failed to load native module 'uiohook-napi'. Stub substitution is forbidden in production runtime. ` +
      `Fix the native module installation/platform support instead of running without global hotkeys. Cause: ${err}`,
    );
  }

  if (!mod || !mod.uIOhook || !mod.UiohookKey) {
    throw new Error(
      `Fatal: Native module 'uiohook-napi' loaded but does not expose uIOhook/UiohookKey. ` +
      `Stub substitution is forbidden in production runtime.`,
    );
  }

  return { uIOhook: mod.uIOhook, UiohookKey: mod.UiohookKey };
}

const loaded = loadUiohook();
const uIOhook: any = loaded.uIOhook;
const UiohookKey: any = loaded.UiohookKey;

export { uIOhook, UiohookKey };
