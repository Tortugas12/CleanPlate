---
name: debug-triage
description: Enforces the 2-retry circuit breaker using exact Gradle, Logcat, or LeakCanary output with written root-cause analysis before editing. Don't use for greenfield feature implementation or routine formatting.
---
# Debug Triage

1. Capture exact failure evidence before editing: full Gradle stack trace, `adb logcat`, or `android profiler leakcanary` output.
2. Write a 3-to-5-line root-cause diagnosis identifying the architectural defect and any legacy bandaid to remove cleanly.
3. Apply one targeted fix and re-run the failing check.
4. **Hard 2-Retry Cap:** If the same build, lint, or runtime failure persists after 2 distinct attempts, stop immediately. Under Orchestrator (Neon), hand control back to Neon; on standalone Hydrogen, run `/rewind` and escalate to `android-debugger` (Neon) with the exact trace.
