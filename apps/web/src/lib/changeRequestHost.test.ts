import { describe, expect, it } from "vitest";

import { changeRequestHostOf, changeRequestSigil } from "./changeRequestHost";

describe("changeRequestSigil", () => {
  it("uses ! for GitLab merge requests and keeps # for GitHub", () => {
    expect(changeRequestSigil({ host: "gitlab", url: "https://code.example.com/x" })).toBe("!");
    expect(changeRequestSigil({ url: "https://gitlab.com/acme/app/-/merge_requests/7" })).toBe("!");
    expect(changeRequestSigil({ url: "https://github.com/acme/app/pull/7" })).toBe("#");
    expect(changeRequestSigil({ host: "github", url: "https://github.com/acme/app/pull/7" })).toBe(
      "#",
    );
    expect(changeRequestHostOf(null)).toBe("github");
  });
});
