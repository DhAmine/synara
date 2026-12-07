// FILE: PullRequestCommentComposer.tsx
// Purpose: Inline "Leave a comment" pill at the bottom of a GitHub item's Comments section. Posts
//          through the comment mutation its host passes in (pull request or issue), as the
//          authenticated GitHub user (hence the GitHub glyph in the leading slot); the mutation
//          owns revalidating the detail and the lists. Enter submits; Shift+Enter breaks a line
//          (comments accept markdown). The pill itself (`CommentComposerPill`) is shared with
//          the Jira issue's comments, which post as the Jira account instead.
// Layer: Pull request presentation
// Exports: PullRequestCommentComposer, CommentComposerPill, GitHubCommentTarget,
//          GitHubCommentMutation

import { GLASS_RAISED_SURFACE_CLASS_NAME } from "~/surfaceStyles";
import type { PullRequestDetailInput } from "@synara/contracts";
import { type ReactNode, useRef, useState } from "react";

import { toastManager } from "~/components/ui/toast";
import { ArrowUpIcon, GitHubIcon } from "~/lib/icons";
import { PR_BODY_TEXT_CLASS_NAME } from "./pullRequestText";
import { cn } from "~/lib/utils";
import { useTranslation } from "~/i18n";

/** The item a comment goes to. Pull requests and issues share one number space per repository. */
export type GitHubCommentTarget = Pick<
  PullRequestDetailInput,
  "projectId" | "repository" | "number"
>;

/** The slice of a React Query comment mutation the composer drives. */
export interface GitHubCommentMutation {
  mutateAsync: (input: GitHubCommentTarget & { body: string }) => Promise<unknown>;
  isPending: boolean;
}

/**
 * The composer pill: the leading account glyph, an auto-growing textarea and the send button.
 * `onSubmit` posts the trimmed body; the field clears on success and keeps the draft on
 * failure, with a toast built from `failureTitle` and `describeError`.
 */
export function CommentComposerPill({
  onSubmit,
  pending,
  leading,
  placeholder,
  submitLabel,
  failureTitle,
  describeError,
}: {
  onSubmit: (body: string) => Promise<unknown>;
  pending: boolean;
  /** The 20px circle naming the account the comment posts as. */
  leading: ReactNode;
  placeholder: string;
  submitLabel: string;
  failureTitle: string;
  describeError: (error: unknown) => string;
}) {
  const [body, setBody] = useState("");
  // Synchronous re-entrancy lock: mutation.isPending updates on React's schedule, which is
  // too late to stop a rapid double Enter from posting the comment twice.
  const submittingRef = useRef(false);
  const trimmed = body.trim();
  const canSubmit = trimmed.length > 0 && !pending;

  // Promise chain instead of async/try-catch-finally: React Compiler does not
  // yet support try/finally, and it would skip optimizing this whole component.
  const submit = () => {
    if (!canSubmit || submittingRef.current) return;
    submittingRef.current = true;
    void onSubmit(trimmed)
      .then(() => {
        setBody("");
      })
      .catch((error: unknown) => {
        // The draft stays in the field on failure — nothing to re-type.
        toastManager.add({
          type: "error",
          title: failureTitle,
          description: describeError(error),
        });
      })
      .finally(() => {
        submittingRef.current = false;
      });
  };

  return (
    <div
      className={`${GLASS_RAISED_SURFACE_CLASS_NAME} flex items-center gap-2 rounded-3xl border border-border bg-background py-1 pl-3 pr-1.5 shadow-sm`}
    >
      {leading}
      <textarea
        rows={Math.min(6, body.split("\n").length)}
        value={body}
        disabled={pending}
        placeholder={placeholder}
        aria-label={placeholder}
        onChange={(event) => setBody(event.target.value)}
        onKeyDown={(event) => {
          // Enter during IME composition confirms the composition, not the comment.
          if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing) {
            event.preventDefault();
            void submit();
          }
        }}
        // font-system-ui overrides the global `textarea { font-family: mono }` reset — this is
        // UI chrome, not code, exactly like the chat composer's editor.
        className={cn(
          PR_BODY_TEXT_CLASS_NAME,
          "font-system-ui min-w-0 flex-1 resize-none bg-transparent py-1.5 outline-none placeholder:text-muted-foreground disabled:opacity-60",
        )}
      />
      <button
        type="button"
        disabled={!canSubmit}
        aria-label={submitLabel}
        title={submitLabel}
        onClick={() => void submit()}
        // Bottom-aligned so it stays by the last line as the field grows, then lifted so its
        // center meets that line's: the textarea's 6px bottom padding plus half a line (the
        // button takes the textarea's type size so `lh` matches), less half the button.
        className={cn(
          PR_BODY_TEXT_CLASS_NAME,
          "mb-[max(0px,calc(0.375rem+0.5lh-0.875rem))] flex size-7 shrink-0 items-center justify-center self-end rounded-full bg-primary text-primary-foreground transition-opacity disabled:opacity-35",
        )}
      >
        <ArrowUpIcon className="size-4" />
      </button>
    </div>
  );
}

/** The leading circle of the composer pill, holding the glyph of the account posting. */
export function CommentComposerAccountGlyph({
  title,
  children,
}: {
  title: string;
  children: ReactNode;
}) {
  return (
    <span
      className="flex size-5 shrink-0 items-center justify-center rounded-full bg-[var(--color-background-elevated-secondary)] text-muted-foreground"
      title={title}
    >
      {children}
    </span>
  );
}

export function PullRequestCommentComposer({
  target,
  mutation,
}: {
  target: GitHubCommentTarget;
  mutation: GitHubCommentMutation;
}) {
  const { t } = useTranslation();

  return (
    <CommentComposerPill
      pending={mutation.isPending}
      onSubmit={(body) =>
        mutation.mutateAsync({
          projectId: target.projectId,
          repository: target.repository,
          number: target.number,
          body,
        })
      }
      leading={
        <CommentComposerAccountGlyph title={t("git:commentingAsYourGitHubAccount")}>
          <GitHubIcon className="size-3" />
        </CommentComposerAccountGlyph>
      }
      placeholder={t("git:leaveAComment")}
      submitLabel={t("git:postComment")}
      failureTitle={t("git:couldNotPostComment")}
      describeError={(error) =>
        error instanceof Error ? error.message : t("git:gitHubCLICommentFailed")
      }
    />
  );
}
