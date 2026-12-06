import { LEAN_FEATURES } from "@synara/shared/leanFeatures";
import { createFileRoute, redirect } from "@tanstack/react-router";
import CanvasLibraryView from "~/components/canvas/CanvasLibraryView";
import { CanvasRouteGate } from "~/components/canvas/CanvasProLocked";

export const Route = createFileRoute("/_chat/canvas/")({
  // Lean fork: Synara Design switched off at build time; deep links go home.
  beforeLoad: () => {
    if (!LEAN_FEATURES.design) throw redirect({ to: "/", replace: true });
  },
  component: CanvasLibraryRoute,
});

/** Without Synara Pro the library is not mounted: the host refuses it, so it shows locked. */
function CanvasLibraryRoute() {
  return (
    <CanvasRouteGate>
      <CanvasLibraryView />
    </CanvasRouteGate>
  );
}
