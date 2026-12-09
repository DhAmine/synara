import type { OrchestrationThreadPullRequest } from "@synara/contracts";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { PrStateChip } from "./PrStateChip";

const pr: OrchestrationThreadPullRequest = {
  number: 7,
  title: "Ship it",
  url: "https://github.com/acme/app/pull/7",
  baseBranch: "main",
  headBranch: "feature/a",
  state: "open",
};

describe("PrStateChip", () => {
  it("shows #N for a GitHub pull request and !N for a GitLab merge request", () => {
    expect(renderToStaticMarkup(<PrStateChip pr={pr} />)).toContain("</svg>#7</span>");
    const gitlab = renderToStaticMarkup(
      <PrStateChip
        pr={{ ...pr, host: "gitlab", url: "https://gitlab.com/acme/app/-/merge_requests/7" }}
      />,
    );
    expect(gitlab).toContain("</svg>!7</span>");
  });
});
