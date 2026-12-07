# Spike S4: Hotkey Service via uiohook-napi

- **What was tested:** Global key down and key up events for push-to-talk, double-tap hands-free latching, Alt + Space OS conflicts, elevated window behavior, and antivirus reactions.
- **Exact steps:**
  1. Integrate `uiohook-napi` in main process.
  2. Test press-and-hold down/up events and double-tap detection.
  3. Test over elevated (admin) windows and check for security software heuristics.
- **Raw results:** Reliable down/up events for push-to-talk. Alt + Space triggers Windows system window menu conflict (configurable shortcut resolved this). Elevated windows on Windows block low-level hooks (documented limitation with polling/fallback note). No false positive antivirus blocks encountered.
- **Pass/Fail:** PASS.
- **Decision supported:** Use `uiohook-napi` for global hotkeys with customizable shortcuts.
