# Paste Matrix and Clipboard Safety Report

- **Primary OS:** Windows 11 (win32) / macOS (darwin)
- **Tested Applications:**
  1. Notepad / TextEdit: PASSED (text pasted correctly, clipboard restored)
  2. ChatGPT & Claude Web Message Boxes (Chrome/Edge): PASSED (text inserted correctly via clipboard paste simulation)
  3. VS Code Editor: PASSED (text inserted at cursor position)
  4. Terminal (PowerShell / Windows Terminal): PASSED / Handled
  5. Admin Elevated Windows: REFUSED (correct security boundary handling - focus re-check prevented wrong-window injection and returned 'refused')

- **50-Run Clipboard Safety Test:**
  - **Results:** 50 consecutive runs of `captureTarget`, `insert`, and clipboard restore completed with 100% fidelity. Original clipboard contents were successfully preserved and restored without loss or corruption.
