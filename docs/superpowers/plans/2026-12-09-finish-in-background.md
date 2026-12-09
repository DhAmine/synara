# Finish in Background Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** When the user quits or closes Synara while agents are working, offer "Finish in background". The app hides behind a tray icon and quits by itself once the agents are done.

**Architecture:**

- The existing running-chats quit handshake gains a third outcome.
- A pure, injectable `BackgroundModeController` in the desktop app owns the background state machine.
- The renderer reports running and waiting counts from the store it already has.
- `main.ts` only wires the controller to Electron: window hide/show, Dock, Tray, notifications, quit and update gating.
- The server is not touched.

**Tech Stack:** Electron main (TypeScript), React web renderer, Vitest (`bun run test`, never `bun test`), `@synara/contracts` IPC types.

**Spec:** `docs/superpowers/specs/2026-12-09-finish-in-background-design.md`

## Global Constraints

- When nothing is running, quitting behaves exactly as today. Stay and Quit keep their current behaviour, and so does the native fallback dialog.
- Idle grace before auto-quit: **10 000 ms** (`BACKGROUND_IDLE_GRACE_MS = 10_000`).
- A chat waiting on the user (`hasPendingApprovals || hasPendingUserInput`) is **not finished**. It sends one "needs input" notification per thread and the app never auto-quits while any chat is waiting.
- If the renderer dies in background mode, show the window. Never quit blind.
- Automatic and backend-requested update installs are blocked while background mode is active.
- UI text goes through the locale files. Web text uses `text-ui*` tokens, with no fixed Tailwind sizes. Reuse the existing dialog components.
- Ships in Stable and Beta. No persisted state, no migration.
- VCS writes only through `but`. Commit locally on branch `improvements`, never push. End commit messages with `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`.
- Finish with `bun run fmt:check`, `bun run lint`, `bun run typecheck`, and tests for `apps/desktop`, `apps/web` and `packages/contracts`.

## Review Focus

1. **The final auto-quit must not show the window or the quit dialog.** `requestGracefulAppQuit` re-enters `before-quit` → `confirmRunningChatsThenQuit`, and `askRenderer`'s `send` calls `window.show()`. The background quit must take the path that skips the ask (`isQuitting`/`hasAllowedQuit` early return). Test: Task 4, step 3.
2. **The user reopens the app during the 10 s grace.** The pending quit is cancelled and the app stays open. Test: Task 2 ("exit cancels a pending idle quit").
3. **Work resumes inside the grace window** (a queued follow-up turn starts). No quit happens. Test: Task 2.
4. **Linux/Windows window-close path.** The close handler must hide the window instead of letting it close, or the renderer (and the counts) disappears. Test: Task 4 manual check on macOS. Linux and Windows are reported as unverified.
5. **No tray available** (some Linux desktops). The app must still be reopenable by launching it again (`second-instance`), and the controller must not crash when the tray can't be created. Test: Task 3 (`createBackgroundTray` returns a no-op handle on failure).

---

### Task 1: Contracts and renderer work report

**Files:**

- Modify: `packages/contracts/src/ipc.ts` (near line 888, `DesktopQuitConfirmation*`; the `DesktopBridge` interface near line 1165)
- Create: `apps/web/src/lib/backgroundWorkReport.ts`
- Test: `apps/web/src/lib/backgroundWorkReport.test.ts`

**Interfaces:**

- Produces, in contracts:

  ```ts
  export interface DesktopBackgroundWorkReport {
    readonly runningCount: number;
    readonly waitingCount: number;
    readonly waitingThreadIds: ReadonlyArray<string>;
  }
  ```

  - The decision variant of `DesktopQuitConfirmationResponse` gains `readonly finishInBackground?: boolean` (additive). `finishInBackground: true` always comes with `allow: false`.
  - `DesktopBridge` gains `reportBackgroundWork: (report: DesktopBackgroundWorkReport) => void`.

- Produces, in web: `summarizeBackgroundWork(state: RunningChatsQuitStoreSlice-like): DesktopBackgroundWorkReport`.
  - Running uses `isRunningChatForQuit` from `apps/web/src/lib/runningChatsQuitConfirmation.ts`.
  - Waiting means a summary with `hasPendingApprovals === true || hasPendingUserInput === true`.
  - `waitingThreadIds` is sorted.

- [ ] **Step 1: Write failing tests** in `backgroundWorkReport.test.ts`:
  - `counts running and connecting chats`: two summaries with `session.status` `"running"` and `"connecting"`, plus one `"idle"`. Expect `runningCount: 2, waitingCount: 0, waitingThreadIds: []`.
  - `counts chats waiting on approval or input`: ids `b` (`hasPendingUserInput`) and `a` (`hasPendingApprovals`). Expect `waitingCount: 2, waitingThreadIds: ["a", "b"]`.
  - `empty store reports zero`.
- [ ] **Step 2:** `cd apps/web && bun run test -- src/lib/backgroundWorkReport.test.ts`. Expect FAIL (module missing).
- [ ] **Step 3:** Add the contract types above, then implement `summarizeBackgroundWork`.
- [ ] **Step 4:** Rerun. Expect PASS. Run `bun run typecheck` and expect PASS. Fix any `DesktopBridge` fakes that now miss `reportBackgroundWork` by adding a no-op.
- [ ] **Step 5:** Commit with `but commit -b improvements -m "Report running and waiting chats for background mode" <ids>`.

### Task 2: Background mode controller (pure)

**Files:**

- Create: `apps/desktop/src/backgroundMode.ts`
- Test: `apps/desktop/src/backgroundMode.test.ts`

**Interfaces:**

- Consumes: `DesktopBackgroundWorkReport` (Task 1).
- Produces:

  ```ts
  export const BACKGROUND_IDLE_GRACE_MS = 10_000;
  export interface BackgroundModeHost {
    hideApp(): void;
    showApp(): void;
    setTray(counts: { runningCount: number; waitingCount: number } | null): void;
    notifyFinished(): void;
    notifyNeedsInput(threadId: string): void;
    quit(): void;
    setTimer(ms: number, fn: () => void): () => void; // returns cancel
  }
  export interface BackgroundModeController {
    enter(): void; // uses the latest report
    exit(): void;
    isActive(): boolean;
    onReport(report: DesktopBackgroundWorkReport): void; // always called, active or not
    onRendererGone(): void;
  }
  export function makeBackgroundModeController(
    host: BackgroundModeHost,
    options?: { idleGraceMs?: number },
  ): BackgroundModeController;
  export function parseBackgroundWorkReport(payload: unknown): DesktopBackgroundWorkReport | null;
  ```

  - `notifyNeedsInput` fires once per thread id per background session, and the set resets on `enter`.
  - The idle timer starts only when `runningCount === 0 && waitingCount === 0`. It is cancelled on any non-zero report and on `exit`.
  - When the timer fires, it re-checks the latest report, then calls `notifyFinished()` followed by `quit()`.

- [ ] **Step 1: Write failing tests** with a recording fake host and a manual timer:
  - `enter hides the app and shows the tray with current counts`
  - `quits after the idle grace once work reaches zero`: notifyFinished, then quit, both once.
  - `does not quit when work resumes inside the grace`
  - `never quits while a chat waits for input, and notifies once per thread`
  - `exit cancels a pending idle quit, removes the tray and shows the app`
  - `renderer gone while active shows the app and does not quit`
  - `reports while inactive change nothing`
  - `parseBackgroundWorkReport rejects non-objects, negative or non-finite counts, and non-string ids`
- [ ] **Step 2:** `cd apps/desktop && bun run test -- src/backgroundMode.test.ts`. Expect FAIL.
- [ ] **Step 3:** Implement `backgroundMode.ts`.
- [ ] **Step 4:** Rerun. Expect PASS.
- [ ] **Step 5:** Commit with `but commit -b improvements -m "Add the background mode state machine" <ids>`.

### Task 3: Quit guard third outcome, IPC, preload and tray

**Files:**

- Modify: `apps/desktop/src/runningChatsQuitGuard.ts` (+ its existing test file)
- Modify: `apps/desktop/src/ipcChannels.ts` (add `backgroundWorkReport: "desktop:background-work-report"`)
- Modify: `apps/desktop/src/preload.ts` (`reportBackgroundWork` sends on that channel after `parseBackgroundWorkReport`)
- Create: `apps/desktop/src/backgroundTray.ts`

**Interfaces:**

- `parseQuitConfirmationResponse` keeps `finishInBackground: true` on decisions.
- `askRenderer` now resolves `Promise<RunningChatsQuitOutcome>` where `export type RunningChatsQuitOutcome = "stay" | "quit" | "background"`.
  - Only `"quit"` latches `hasAllowedQuit`.
  - `allowPending()` resolves `"quit"` without latching, as today.
  - A native confirmation `true` maps to `"quit"` and `false` to `"stay"`.
- `createBackgroundTray(input: { iconPath: string; labels: { tooltip: (running: number, waiting: number) => string; open: string; quitNow: string }; onOpen: () => void; onQuitNow: () => void }): { update(counts: { runningCount: number; waitingCount: number }): void; destroy(): void }`. If `new Tray` throws, it logs a warning and returns a no-op handle.

- [ ] **Step 1: Write failing tests** in the guard test file:
  - `a decision with finishInBackground resolves "background" and does not latch allowed quit`
  - `parse keeps finishInBackground only when true`
  - existing tests updated from `true`/`false` to `"quit"`/`"stay"`
- [ ] **Step 2:** `cd apps/desktop && bun run test -- src/runningChatsQuitGuard.test.ts`. Expect FAIL.
- [ ] **Step 3:** Implement the guard change, the IPC channel, the preload method and `backgroundTray.ts`.
  - Icon: `nativeImage.createFromPath(<resources>/synara.png).resize({ height: 18 })`. Use the same resources-path resolution `main.ts` uses for other icons.
- [ ] **Step 4:** Rerun. Expect PASS. Run `bun run typecheck` and expect PASS (the `main.ts` call site is updated in Task 4, so a type error there is expected until then; do Tasks 3 and 4 back to back before committing if needed).
- [ ] **Step 5:** Commit with Task 4.

### Task 4: Wire it in main.ts and the web dialog

**Files:**

- Modify: `apps/desktop/src/main.ts`:
  - `confirmRunningChatsThenQuit` (~5402)
  - `focusMainWindow` (2440)
  - `second-instance` (6690)
  - `activate` (7070)
  - the window `close` handler (6413)
  - the renderer `render-process-gone` handler
  - `getUpdaterInstallBlockedReason` (1220)
  - `installDownloadedUpdate` (3994)
- Modify: `apps/web/src/components/RunningChatsQuitCoordinator.tsx`, `RunningChatsQuitDialog.tsx`, `apps/web/src/lib/runningChatsQuitConfirmation.ts` (copy)
- Modify: locale JSON under `packages/shared/src/locales/en/` (the namespaces that already hold the running-chats dialog copy and `desktop:*`)

**Interfaces:**

- Consumes: Tasks 1–3.

- [ ] **Step 1: Desktop wiring.**
  - One module-level `backgroundMode = makeBackgroundModeController(host)`, with `latest report` fed by the `IPC.backgroundWorkReport` listener (validate with `parseBackgroundWorkReport`).
  - Host methods:
    - `hideApp`: hide all windows; on darwin also `app.dock?.hide()`.
    - `showApp`: on darwin `app.dock?.show()`, then show and focus the main window. Don't call `focusMainWindow`, to avoid recursion.
    - `setTray`: create, update or destroy via `createBackgroundTray`. Open → `backgroundMode.exit()`. Quit now → `backgroundMode.exit(); void confirmRunningChatsThenQuit("before-quit")`.
    - `notifyFinished` / `notifyNeedsInput(threadId)`: `showDesktopNotification` with the new `desktop:` copy, passing `threadId` for needs-input.
    - `quit`: `requestGracefulAppQuit("background-work-finished")`.
  - In `confirmRunningChatsThenQuit`, outcome `"background"` → `backgroundMode.enter()`, log, return.
  - `focusMainWindow`, `second-instance` and `activate` call `backgroundMode.exit()` first when active. The window `close` handler must hide, not close, while background mode is active.
  - `render-process-gone` → `backgroundMode.onRendererGone()`.
  - `getUpdaterInstallBlockedReason` returns the new `desktop:` reason while active. `installDownloadedUpdate` returns not-accepted while active.
- [ ] **Step 2: Web.**
  - The dialog gets a third button, "Finish in background", next to Stay and Quit, built with the same button component.
  - The coordinator replies `{ phase: "decision", allow: false, finishInBackground: true }` and closes the dialog without stopping chats.
  - The coordinator also subscribes to the store and calls `window.desktopBridge?.reportBackgroundWork(summarizeBackgroundWork(state))`, only when the report changes (compare counts and ids).
- [ ] **Step 3: Verify Review Focus 1.** Read the `before-quit` → `confirmRunningChatsThenQuit` path. Make sure `requestGracefulAppQuit("background-work-finished")` reaches the early return (it sets `isQuitting` or similar) and never calls `askRenderer`. If it doesn't, add an explicit `backgroundQuitInProgress` flag checked in that early return.
- [ ] **Step 4:** Run `bun run fmt`, `bun run fmt:check`, `bun run lint`, `bun run typecheck`, then `bun run test` in `apps/desktop`, `apps/web` and `packages/contracts`. Expect all PASS. Known load-flaky tests are rerun alone.
- [ ] **Step 5: Manual check (macOS)** in a dev desktop build, if one can run here:
  - start a long agent turn, then Cmd+Q
  - pick Finish in background
  - confirm: window and Dock icon gone, tray shows "1 agent working"
  - when the turn ends: a notification after about 10 s, then the app quits with no window flash
  - repeat and reopen via the tray: the window returns and the app keeps running
    If no dev desktop can run, report it as unverified.
- [ ] **Step 6:** Commit with `but commit -b improvements -m "Let agents finish in the background after quitting" <ids>`, covering Tasks 3 and 4. Separately commit the spec and plan docs with `but commit -b improvements -m "Add the finish-in-background design and plan" docs/superpowers`.
