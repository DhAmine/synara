import type { ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

import { PullRequestConfirmActionDialog } from "./PullRequestConfirmActionDialog";

// Render the dialog's text inline: server rendering omits the portal and popup.
const { Plain } = vi.hoisted(() => ({
  Plain: ({ children }: { children?: ReactNode }) => <div>{children}</div>,
}));
vi.mock("~/components/ui/alert-dialog", () => ({
  AlertDialog: Plain,
  AlertDialogClose: Plain,
  AlertDialogDescription: Plain,
  AlertDialogFooter: Plain,
  AlertDialogHeader: Plain,
  AlertDialogPopup: Plain,
  AlertDialogTitle: Plain,
}));

const render = (mergeRequest: boolean, baseBranch: string | null) =>
  renderToStaticMarkup(
    <PullRequestConfirmActionDialog
      action={{ kind: "merge", method: "squash" }}
      number={7}
      baseBranch={baseBranch}
      stack={null}
      stackMergeTargetCount={0}
      pending={false}
      mergeRequest={mergeRequest}
      onConfirm={() => {}}
      onDismiss={() => {}}
    />,
  );

describe("PullRequestConfirmActionDialog merge description", () => {
  it("words a GitLab merge with and without a base branch", () => {
    expect(render(true, "main")).toContain("This will merge !7 into main using squash.");
    expect(render(true, null)).toContain("This will merge !7 using squash.");
  });

  it("keeps the GitHub description unchanged", () => {
    expect(render(false, "main")).toContain("This will merge #7 into main using squash.");
    expect(render(false, null)).toContain("This will merge #7 using squash.");
  });
});
