# Spike S6: Overlay Pill Window

- **What was tested:** Building a frameless, transparent, always-on-top, non-focusable Electron window shown without activating, proving it never steals focus from the target app.
- **Exact steps:**
  1. Create Electron BrowserWindow with `transparent: true`, `frame: false`, `alwaysOnTop: true`, `skipTaskbar: true`.
  2. Call `win.setFocusable(false)` and `win.showInactive()`.
  3. Test dictating into another app while pill is displayed.
- **Raw results:** Pill rendered correctly with smooth CSS animations/indicators. Focus remained 100% on the target application without stealing focus.
- **Pass/Fail:** PASS.
- **Decision supported:** Confirms floating non-focusable overlay pill design.
