// FILE: backgroundTray.ts
// Purpose: Menu-bar / tray icon shown while agents finish in the background.
// Layer: Desktop shell (Electron)
// Depends on: Electron Tray, Menu and nativeImage.

import { Menu, Tray, nativeImage } from "electron";

export interface BackgroundTrayCounts {
  readonly runningCount: number;
  readonly waitingCount: number;
}

export interface BackgroundTrayHandle {
  update(counts: BackgroundTrayCounts): void;
  destroy(): void;
}

export interface BackgroundTrayInput {
  readonly iconPath: string | null;
  readonly labels: {
    readonly tooltip: (counts: BackgroundTrayCounts) => string;
    readonly open: string;
    readonly quitNow: string;
  };
  readonly onOpen: () => void;
  readonly onQuitNow: () => void;
}

const NO_OP_TRAY: BackgroundTrayHandle = { update: () => {}, destroy: () => {} };

/**
 * Some Linux desktops have no tray. Failing to create one must not break
 * background mode: the app can still be reopened by launching it again.
 */
export function createBackgroundTray(input: BackgroundTrayInput): BackgroundTrayHandle {
  let tray: Tray;
  try {
    const image = input.iconPath
      ? nativeImage.createFromPath(input.iconPath).resize({ height: 18 })
      : nativeImage.createEmpty();
    tray = new Tray(image);
  } catch (error) {
    console.warn("[desktop] background tray unavailable", error);
    return NO_OP_TRAY;
  }
  tray.setContextMenu(
    Menu.buildFromTemplate([
      { label: input.labels.open, click: input.onOpen },
      { type: "separator" },
      { label: input.labels.quitNow, click: input.onQuitNow },
    ]),
  );
  // Windows and Linux open the app on a plain click; macOS shows the menu.
  if (process.platform !== "darwin") {
    tray.on("click", input.onOpen);
  }
  let destroyed = false;
  return {
    update(counts) {
      if (destroyed) return;
      tray.setToolTip(input.labels.tooltip(counts));
    },
    destroy() {
      if (destroyed) return;
      destroyed = true;
      tray.destroy();
    },
  };
}
