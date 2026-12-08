import { afterEach, describe, expect, it, vi } from "vitest";

afterEach(() => {
  vi.restoreAllMocks();
  vi.resetModules();
});

describe("server reliability logging", () => {
  it("bounds socket-error bursts without suppressing other failure categories", async () => {
    const { reportReliabilityIssue } = await import("./reliability");
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    let now = 0;
    vi.spyOn(performance, "now").mockImplementation(() => now);
    for (let count = 0; count < 100; count++) {
      reportReliabilityIssue("remote.ingress_socket_error");
      reportReliabilityIssue("remote.tunnel_socket_error");
    }
    reportReliabilityIssue("recovery.crash_resume_failed");
    reportReliabilityIssue("recovery.crash_resume_failed");
    expect(warn).toHaveBeenCalledTimes(4);
    now = 29_999;
    reportReliabilityIssue("remote.ingress_socket_error");
    expect(warn).toHaveBeenCalledTimes(4);
    now = 30_000;
    reportReliabilityIssue("remote.ingress_socket_error");
    expect(warn).toHaveBeenCalledTimes(5);
  });
});
