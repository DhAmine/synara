import { describe, expect, it } from "vitest";

import { classifyNativeAutoMergeOutput } from "./GitHubCli.ts";

describe("classifyNativeAutoMergeOutput", () => {
  it("reads gh's answer when turning native auto-merge on", () => {
    expect(
      classifyNativeAutoMergeOutput({
        enabled: true,
        code: 0,
        output:
          "✓ Pull request o/r#3 will be automatically merged via squash when all requirements are met",
      }),
    ).toBe("enabled");
    expect(
      classifyNativeAutoMergeOutput({
        enabled: true,
        code: 0,
        output: "✓ Squashed and merged pull request o/r#3 (Fix)",
      }),
    ).toBe("merged");
    expect(
      classifyNativeAutoMergeOutput({
        enabled: true,
        code: 1,
        output:
          "GraphQL: Auto merge is not allowed for this repository (enablePullRequestAutoMerge)",
      }),
    ).toBe("unsupported");
    expect(
      classifyNativeAutoMergeOutput({
        enabled: true,
        code: 1,
        output:
          "GraphQL: Pull request Pull request is in clean status (enablePullRequestAutoMerge)",
      }),
    ).toBe("unsupported");
    expect(
      classifyNativeAutoMergeOutput({
        enabled: true,
        code: 1,
        output: "HTTP 401: Bad credentials",
      }),
    ).toBe("failed");
  });

  it("treats an already-off request as disabled", () => {
    expect(classifyNativeAutoMergeOutput({ enabled: false, code: 0, output: "" })).toBe("disabled");
    expect(
      classifyNativeAutoMergeOutput({
        enabled: false,
        code: 1,
        output: "GraphQL: Auto merge is not enabled for this pull request",
      }),
    ).toBe("disabled");
    expect(
      classifyNativeAutoMergeOutput({ enabled: false, code: 1, output: "HTTP 502: Bad gateway" }),
    ).toBe("failed");
  });
});
