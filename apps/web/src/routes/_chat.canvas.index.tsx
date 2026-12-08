import { LEAN_FEATURES } from "@synara/shared/leanFeatures";
import { createFileRoute, redirect } from "@tanstack/react-router";
import CanvasLibraryView from "~/components/canvas/CanvasLibraryView";
import { CanvasRouteGate } from "~/components/canvas/CanvasAccessGate";

export const Route = createFileRoute("/_chat/canvas/")({
  // Lean fork: Synara Design switched off at build time; deep links go home.
  beforeLoad: () => {
    if (!LEAN_FEATURES.design) throw redirect({ to: "/", replace: true });
  },
  component: CanvasLibraryRoute,
});

/** The library mounts only while the host serves the canvas. */
function CanvasLibraryRoute() {
  return (
    <CanvasRouteGate>
      <CanvasLibraryView />
    </CanvasRouteGate>
  );
}
