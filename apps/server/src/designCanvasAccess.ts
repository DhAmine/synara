/**
 * designCanvasAccess - the one server-side answer to "does this host serve the design canvas?".
 *
 * The canvas follows the lean build switch (`LEAN_FEATURES.design`) and needs no account or
 * entitlement. Every gate reads this module: the `canvas.*` RPCs and their event stream, the
 * canvas library store's writes, the agent canvas tools and the per-turn canvas context.
 *
 * @module designCanvasAccess
 */
import {
  DESIGN_CANVAS_UNAVAILABLE_CODE,
  DESIGN_CANVAS_UNAVAILABLE_MESSAGE,
  type ServerDesignCanvasAccess,
  WsRpcError,
} from "@synara/contracts";
import { LEAN_FEATURES } from "@synara/shared/leanFeatures";

export function isDesignCanvasEnabled(): boolean {
  return LEAN_FEATURES.design;
}

export function designCanvasAccess(): ServerDesignCanvasAccess {
  return { access: isDesignCanvasEnabled() ? "granted" : "locked" };
}

export function designCanvasUnavailableError(): WsRpcError {
  return new WsRpcError({
    message: DESIGN_CANVAS_UNAVAILABLE_MESSAGE,
    code: DESIGN_CANVAS_UNAVAILABLE_CODE,
    retryable: false,
  });
}

/** Throws the stable refusal unless the canvas is enabled in this build. */
export function requireDesignCanvas(): void {
  if (!isDesignCanvasEnabled()) throw designCanvasUnavailableError();
}
