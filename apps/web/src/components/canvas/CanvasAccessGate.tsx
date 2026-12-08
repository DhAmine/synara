// FILE: CanvasAccessGate.tsx
// Purpose: Keeps every canvas entry point unmounted until the host serves the canvas. While the
//          host refuses it (the build turns it off) or its config is still loading, the route and
//          the chat pane show only the loading state; no canvas data is read.
// Layer: Canvas UI
// Exports: CanvasRouteGate, CanvasDockPaneGate

import type { ThreadId } from "@synara/contracts";
import type { ReactNode } from "react";
import { useTranslation } from "~/i18n";
import { CanvasIcon } from "~/lib/icons";
import { useRightDockStore } from "~/rightDockStore";
import { DockPaneHeader } from "../chat/DockPaneHeader";
import { PanelStateMessage } from "../chat/PanelStateMessage";
import { WorkspaceSurfaceComputerPicker } from "../hosts/ComputerPicker";
import { RouteInsetSurface } from "../RouteInsetSurface";
import { RouteSurface, RouteSurfaceHeader } from "../RouteSurface";
import { useDesignCanvasAccess } from "./designCanvasAccess";

/**
 * The `/canvas` routes: the library or a work only while the host serves the canvas. Nothing
 * canvas-related mounts, and no canvas RPC runs, until access is granted.
 */
export function CanvasRouteGate({ children }: { children: ReactNode }) {
  const { t } = useTranslation();
  const access = useDesignCanvasAccess();
  if (access === "granted") return children;
  return (
    <RouteInsetSurface>
      <RouteSurface>
        <RouteSurfaceHeader>
          <div className="no-drag flex min-w-0 flex-1 items-center gap-2">
            <CanvasIcon className="size-5 shrink-0" />
            <h1 className="text-ui-lg font-medium">{t("workspace:canvasTitle")}</h1>
            <WorkspaceSurfaceComputerPicker path="/canvas" />
          </div>
        </RouteSurfaceHeader>
        <p className="m-auto p-6 text-center text-ui text-muted-foreground" role="status">
          {t("workspace:designLoading")}
        </p>
      </RouteSurface>
    </RouteInsetSurface>
  );
}

/** A chat's canvas pane while the host does not serve the canvas: closable, nothing mounted. */
export function CanvasDockPaneGate({
  hostThreadId,
  paneId,
}: {
  hostThreadId: ThreadId;
  paneId: string;
}) {
  const { t } = useTranslation();
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <DockPaneHeader
        title={t("workspace:canvasTitle")}
        onClose={() => useRightDockStore.getState().closePane(hostThreadId, paneId)}
      />
      <PanelStateMessage>{t("workspace:designLoading")}</PanelStateMessage>
    </div>
  );
}
