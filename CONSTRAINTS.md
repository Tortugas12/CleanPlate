# Mechanical Engineering Constraints

## Tiered Gradle Verification Gates
Wire these three aggregate tasks in your root `build.gradle.kts` so agents verify incrementally without wasting time or tokens:

1. **`./gradlew checkFast` (<15s):**
   - `ktlintCheck` (or `spotlessCheck`) + `detekt` + `:module:compileDebugKotlin`
2. **`./gradlew checkTask` (<90s):**
   - `checkFast` + affected module unit tests (`testDebugUnitTest`)
   - For Compose UI changes, also run `android preview` to inspect rendered previews in the terminal.
3. **`./gradlew checkFull` (pre-ship gate):**
   - `checkTask` + full `lintDebug` (catches Android API-level rules like `NewApi` that ktlint/detekt miss) + full unit test suite + `gitleaks detect --redact --no-banner`.

## Gradle JDK Toolchain Standard
- Keep `gradle/gradle-daemon-jvm.properties` committed with `toolchainVersion=21` and `org.gradle.toolchains.foojay-resolver-convention` in `settings.gradle.kts`.
- Never delete `gradle/gradle-daemon-jvm.properties` to work around IDE defaults; keep Android Studio, Fedora CLI, and GitHub Actions on the same JDK version.

## Zero-Bandaid Floor Rules
- **No silent shortcuts:** Zero unexplained `@SuppressLint`, `@Suppress`, `@Ignore` tests, `TODO()` stubs, or weakened assertions.
- **No legacy bandaid hacks:** Never mask race conditions with `delay()`, `Thread.sleep()`, or duplicated state syncs; rip out legacy workarounds cleanly when touching affected subsystems.
- **Zero-warning policy:** New code enforces `maxIssues: 0` in detekt and `warningsAsErrors = true` where configured; existing repos must never expand `lint-baseline.xml` or drop test coverage.

## Android Compose & Hardware Hygiene
- **High-frequency state isolation:** Never collect high-frequency sensor, telemetry, IMU, or timer flows at a root Composable host; isolate them in leaf Composables or derived state to prevent full-screen recomposition.
- **Hardware / USB / IPC diagnostics:** Every external hardware, USB, XR, or IPC integration must expose explicit diagnostic connection states (Disconnected, PermissionRequired, Connecting, Connected, Error) rather than silent failure.
- **Lifecycle & entity completeness:** Persisted entities must cover Create, Auto-default, View/Filter, Edit/Reassign, and Delete/Cleanup cleanly across cold start and configuration changes.
