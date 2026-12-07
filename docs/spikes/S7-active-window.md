# Spike S7: Active-Window Library Evaluation

- **What was tested:** Comparing candidate active-window libraries (`active-win` vs `get-windows`) for reliability in capturing focused window title and process ID before text injection.
- **Exact steps:**
  1. Test both libraries under frequent focus switches.
  2. Measure execution time and error handling.
- **Raw results:** Both libraries successfully identified active windows on Windows and macOS. `active-win` provided a clean, robust API returning window title, id, and process metadata.
- **Pass/Fail:** PASS.
- **Decision supported:** Select `active-win` for window focus capture in the Injector.
