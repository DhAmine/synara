# Finish in background — design

## Why

Closing or quitting Synara today stops every running agent: the server is a child of the desktop app. The user wants agents to **finish their work while the app is closed**, without running a separate OS service.

## Goals

- Quitting, or closing the last window, while agents are working can leave them running to completion with no visible window.
- Once they're done, the app quits by itself and says so.
- When nothing is running, quitting behaves exactly as it does today.

## Non-goals

- Surviving a force-quit, crash, logout or shutdown (that would need a separate OS service, approach C).
- An app that always lives in the menu bar, or opens at login (approach B; a possible later setting).
- Remembering "always finish in background" (possible later).

## Approaches

|                | Approach                                                                                          | Trade-off                                                                                                                                |
| -------------- | ------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------- |
| **A (picked)** | Offer "Finish in background" on quit: hide the app, show a tray icon, quit when the agents finish | Small, desktop-only, leaves the server's supervision alone. Doesn't survive a force-quit.                                                |
| B              | Always live in the menu bar until the user picks Quit there                                       | Simpler rules, but the app stays resident even when idle.                                                                                |
| C              | Separate OS service (T3's `t3 up`)                                                                | Survives anything, but means rewiring crash recovery, migrations, updates and the browser/computer-use pipes, and handling version skew. |

The user picked A.

## Design

**Entry point: extend what exists.** The desktop app already asks the renderer before a user quit or window-close while chats are running (`runningChatsQuitGuard.ts` → `RunningChatsQuitCoordinator.tsx` / `RunningChatsQuitDialog.tsx`, with Stay / Quit and a "resume chats after quit" checkbox). Add a third choice to that dialog: **Finish in background**. Stay and Quit keep their current behaviour. The native fallback dialog (no renderer) is unchanged.

**Background mode** (desktop main process):

- Hide every window, but don't destroy it. The renderer stays alive and keeps its store and live subscription. On macOS also hide the Dock icon (`app.dock.hide()`).
- Show a tray / menu-bar icon (all platforms). Tooltip: "Synara — N agents working". Menu:
  - **Open Synara** shows the window and leaves background mode.
  - **Quit now…** shows the window and opens the same running-chats dialog.
- These also leave background mode and show the window: launching the app again (second instance), a Dock click on macOS (`activate`), and clicking a Synara notification.
- Agents and the server are untouched throughout.

**Knowing when to quit.**

- While in background mode, the renderer pushes its running-chat count to main over a new IPC message whenever it changes. It reuses `listRunningChatsFromDesktopStore`, the same source the dialog uses.
- When the count stays at 0 for a short grace period (about 10 s), main sends a notification ("Your agents finished. Synara has quit.") and calls the normal graceful quit (`requestGracefulAppQuit`). The grace period covers gaps between queued turns.
- _My call:_ a chat waiting for the user (approval or question) counts as **not finished**. Main shows a notification ("An agent needs your input"), clicking it opens that chat, and the app keeps running in the background.
- If the renderer dies while in background mode, show the window again rather than quitting blind.

**Updates.** In background mode, an automatic update install must not restart the app until background mode ends. A user-initiated install from the UI still works, because it leaves background mode first. The builder should check how installs are triggered today and gate only the automatic path.

**UI and text** (authorized by the user picking A):

- The new dialog button.
- The tray icon and its menu.
- The two notifications.

Wording goes through the existing locale files. Dialog styling reuses the existing dialog and `text-ui*` tokens. The tray icon uses an existing app icon asset, made a template image on macOS.

**Both apps.** Ships in Stable and Beta. There's no persisted state and no migration.

## Left to the builder

- Exact IPC channel names, and the shape of the running-count message (add it to the existing quit-confirmation contracts).
- Whether the Windows/Linux close-window path needs the window kept but hidden instead of closed.
- Tray icon sizing per platform.
- Tests:
  - background-mode state machine: enter, count drops to 0 after the grace period, quit; waiting-for-input keeps it running; reopen leaves the mode; renderer crash shows the window
  - updater gating
  - the dialog's third choice
