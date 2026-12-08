import type { ReliabilityCode } from "@synara/contracts";

/** Logs a fixed reliability code to the local server log. Nothing leaves the machine. */
export function reportReliabilityIssue(code: ReliabilityCode): void {
  try {
    console.warn(`[synara] Reliability issue: ${code}`);
  } catch {
    // Logging must never fail the caller.
  }
}
