# TalkLock First-Run Walkthrough & User Guide

This document outlines the first-run experience, installation, permission granting, dictation, and word correction flow for TalkLock v1.

## 1. Installation & First-Run Setup (`setup.html`)
When launching TalkLock for the first time on a clean machine:
1. **Welcome & Overview**: Explains TalkLock's local-first, offline nature (no cloud, no LLM, 100% private).
2. **Permissions Check**:
   - **Microphone Access**: Requests browser/OS microphone permission via `navigator.mediaDevices.getUserMedia`.
   - **Accessibility / Input Monitoring (macOS/Windows)**: Guides the user to grant global hotkey permission if prompted by the OS.
3. **Model Download**:
   - Downloads the streaming Zipformer ONNX model once, displaying progress and verifying SHA256 checksums locally.
4. **Test Dictation**:
   - Prompts the user to press `Alt+Space` (or their configured shortcut) and speak a test sentence ("Hello talklock") to confirm everything works.

## 2. Floating Pill (`index.html`)
- **Appearance**: A minimalist, frameless, transparent, always-on-top pill window that never steals focus (`setFocusable(false)`).
- **States**:
  - `IDLE`: Gray dot, ready.
  - `ARMED`: Amber dot, shortcut pressed.
  - `LISTENING`: Pulsing red dot, active speech capture.
  - `HANDS-FREE (`[HF]` badge)`: Loggled via double-tap or tray.
  - **Summary**: Shows the last recognized/pasted text snippet right on the pill.

## 3. Tray Menu
Clicking the TalkLock tray icon opens a menu with:
- **Status**: Current session state (Idle / Listening / Hands-Free)
- **Toggle Hands-Free**: Start/stop hands-free dictation
- **Open Settings**: Launch the Settings configuration window
- **Open History**: View recent dictations and doubt resolution
- **Quit**: Exit application safely

## 4. Settings Window (`settings.html`)
- **Shortcut**: Configure global push-to-talk hotkey (with automatic conflict warnings e.g., for `Alt+Space` on Windows).
- **Microphone**: Select input audio device.
- **Model**: Select recognition model path.
- **Long-Pause Length**: Configure hands-free timeout (default 3000ms).
- **Optional Slots**: Toggle Noise Cleaner, Voice Lock, and Punctuation Model (default off).
- **Word List Editor**: Add, edit, remove custom vocabulary words and sound-alikes, with JSON Import/Export.
- **Autostart**: Toggle start-on-login.
- **Delete Local Data**: One-click wipe of history, word list, voiceprint, and settings.

## 5. History & Correction Flow (`history.html`)
- **Recent Dictations**: Chronological list with timestamps and confidence indicators.
- **Doubtful Words**: Low-confidence or fallback words are highlighted.
- **Tap to Fix**: Tapping a doubtful word opens an alternative suggestion popup and automatically adds the correction to the personal word list for future accuracy.
