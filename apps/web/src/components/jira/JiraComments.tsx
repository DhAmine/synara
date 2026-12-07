// FILE: JiraComments.tsx
// Purpose: The Jira issue's Comments section: newest first, a page at a time ("Load more"),
//          each comment its own tinted, bordered card (avatar and author, relative time and,
//          on the comments the API token's account wrote, Edit / Delete in the header; then the
//          body through the shared markdown renderer), under the shared comment composer pill.
//          Delete asks first.
// Layer: Jira presentation
// Exports: JiraComments

import type { JiraComment } from "@synara/contracts";
import { useInfiniteQuery } from "@tanstack/react-query";
import { useState } from "react";

import {
  CommentComposerAccountGlyph,
  CommentComposerPill,
} from "~/components/pullRequest/PullRequestCommentComposer";
import { PullRequestMarkdown } from "~/components/pullRequest/PullRequestMarkdown";
import {
  PR_FINE_TEXT_CLASS_NAME,
  PR_META_TEXT_CLASS_NAME,
} from "~/components/pullRequest/pullRequestText";
import {
  AlertDialog,
  AlertDialogClose,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogPopup,
  AlertDialogTitle,
} from "~/components/ui/alert-dialog";
import { Button } from "~/components/ui/button";
import { Skeleton } from "~/components/ui/skeleton";
import { useTranslation } from "~/i18n";
import { LoaderIcon } from "~/lib/icons";
import { jiraCommentsQueryOptions, jiraErrorDescription } from "~/lib/jiraReactQuery";
import { formatRelativeTime } from "~/lib/relativeTime";
import { cn } from "~/lib/utils";
import { JIRA_SURFACE_CLASS_NAME, JiraMark, JiraUserAvatar } from "./JiraIssueBits";
import { JiraMarkdownEditor } from "./JiraMarkdownEditor";
import {
  useJiraAddCommentMutation,
  useJiraDeleteCommentMutation,
  useJiraUpdateCommentMutation,
} from "./useJiraMutations";

const ROW_ACTION_CLASS_NAME = cn(
  PR_FINE_TEXT_CLASS_NAME,
  "rounded-md px-1.5 py-0.5 font-medium text-muted-foreground transition-colors hover:bg-[color-mix(in_srgb,var(--color-text-foreground)_6%,transparent)] hover:text-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring disabled:opacity-50",
);

function JiraCommentRow({
  issueKey,
  comment,
  onDelete,
}: {
  issueKey: string;
  comment: JiraComment;
  onDelete: (comment: JiraComment) => void;
}) {
  const { formatLocale } = useTranslation();
  // The body the edit started from, snapshotted so a refetch while editing (another comment
  // posted, a poll) cannot swap the stale-check fingerprint under the draft.
  const [editing, setEditing] = useState<{
    markdown: string;
    fingerprint: string;
    hasRichContent: boolean;
  } | null>(null);
  const updateMutation = useJiraUpdateCommentMutation();
  const edited =
    comment.createdAt !== null &&
    comment.updatedAt !== null &&
    Date.parse(comment.updatedAt) - Date.parse(comment.createdAt) > 60_000;

  return (
    <li className={cn(JIRA_SURFACE_CLASS_NAME, "px-3.5 pt-2.5 pb-3")}>
      <div className="flex w-full items-center gap-2 pb-2">
        <JiraUserAvatar user={comment.author} size="sm" />
        <span
          className={cn(
            PR_META_TEXT_CLASS_NAME,
            "min-w-0 flex-1 truncate font-medium text-foreground",
          )}
        >
          {comment.author?.displayName ?? "Unknown user"}
        </span>
        {comment.createdAt ? (
          <span
            className={cn(PR_FINE_TEXT_CLASS_NAME, "shrink-0 tabular-nums text-muted-foreground")}
            title={new Date(comment.createdAt).toLocaleString(formatLocale)}
          >
            {formatRelativeTime(comment.createdAt, undefined, formatLocale)}
            {edited ? " · edited" : ""}
          </span>
        ) : null}
        {comment.mine && !editing ? (
          <span className="-mr-1.5 flex shrink-0 items-center">
            <button
              type="button"
              className={ROW_ACTION_CLASS_NAME}
              onClick={() =>
                setEditing({
                  markdown: comment.bodyMarkdown,
                  fingerprint: comment.bodyFingerprint,
                  hasRichContent: comment.bodyHasRichContent,
                })
              }
            >
              Edit
            </button>
            <button
              type="button"
              className={ROW_ACTION_CLASS_NAME}
              onClick={() => onDelete(comment)}
            >
              Delete
            </button>
          </span>
        ) : null}
      </div>
      <div>
        {editing ? (
          <JiraMarkdownEditor
            label="Edit comment"
            initialMarkdown={editing.markdown}
            hasRichContent={editing.hasRichContent}
            onCancel={() => setEditing(null)}
            onSave={(markdown) =>
              updateMutation
                .mutateAsync({
                  issueKey,
                  commentId: comment.id,
                  body: { markdown, baseFingerprint: editing.fingerprint },
                })
                .then(() => setEditing(null))
            }
          />
        ) : (
          <PullRequestMarkdown
            text={comment.bodyDisplayMarkdown}
            fallback="_Empty comment._"
            cwd=""
          />
        )}
      </div>
    </li>
  );
}

function DeleteCommentDialog({
  comment,
  pending,
  onConfirm,
  onDismiss,
}: {
  comment: JiraComment | null;
  pending: boolean;
  onConfirm: (comment: JiraComment) => void;
  onDismiss: () => void;
}) {
  const { t } = useTranslation();
  // Keep the last comment while the dialog animates out.
  const [shown, setShown] = useState(comment);
  if (comment !== null && comment !== shown) setShown(comment);
  const target = comment ?? shown;
  return (
    <AlertDialog
      open={comment !== null}
      onOpenChange={(open) => {
        if (!open) onDismiss();
      }}
    >
      <AlertDialogPopup>
        <AlertDialogHeader>
          <AlertDialogTitle>Delete this comment?</AlertDialogTitle>
          <AlertDialogDescription>
            It is removed from the issue in Jira for everyone. This cannot be undone.
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogClose render={<Button variant="outline" size="sm" />}>
            {t("common:form_cancel")}
          </AlertDialogClose>
          <Button
            size="sm"
            variant="destructive"
            disabled={pending || target === null}
            onClick={() => {
              if (!target) return;
              onDismiss();
              onConfirm(target);
            }}
          >
            Delete
          </Button>
        </AlertDialogFooter>
      </AlertDialogPopup>
    </AlertDialog>
  );
}

export function JiraComments({ issueKey }: { issueKey: string }) {
  const commentsQuery = useInfiniteQuery(jiraCommentsQueryOptions(issueKey));
  const addMutation = useJiraAddCommentMutation();
  const deleteMutation = useJiraDeleteCommentMutation();
  const [pendingDelete, setPendingDelete] = useState<JiraComment | null>(null);

  const pages = commentsQuery.data?.pages ?? [];
  const comments = pages.flatMap((page) => page.comments);
  const total = pages.at(-1)?.total ?? comments.length;

  return (
    <section aria-label="Comments" className="flex flex-col gap-2">
      <h2 className={cn(PR_META_TEXT_CLASS_NAME, "m-0 font-normal text-muted-foreground")}>
        Comments{total > 0 ? ` · ${total}` : ""}
      </h2>
      <CommentComposerPill
        pending={addMutation.isPending}
        onSubmit={(markdown) => addMutation.mutateAsync({ issueKey, markdown })}
        leading={
          <CommentComposerAccountGlyph title="Commenting as your Jira account">
            {/* 12px: the heavier stroke hugeicons.tsx asks for at meta-row sizes. */}
            <JiraMark className="size-3" strokeWidth={2} />
          </CommentComposerAccountGlyph>
        }
        placeholder="Leave a comment"
        submitLabel="Post comment"
        failureTitle="Could not post the comment"
        describeError={(error) => jiraErrorDescription(error, "Jira did not accept the comment.")}
      />
      {commentsQuery.isPending ? (
        <div className="flex flex-col gap-2 pt-2" aria-busy="true" aria-label="Loading comments">
          <Skeleton className="h-12 w-full rounded-lg" />
          <Skeleton className="h-12 w-full rounded-lg" />
        </div>
      ) : commentsQuery.isError && comments.length === 0 ? (
        <p className={cn(PR_META_TEXT_CLASS_NAME, "m-0 text-muted-foreground")}>
          {jiraErrorDescription(commentsQuery.error, "Could not load the comments.")}{" "}
          <button
            type="button"
            className="font-medium text-foreground underline-offset-2 hover:underline"
            onClick={() => void commentsQuery.refetch()}
          >
            Retry
          </button>
        </p>
      ) : comments.length === 0 ? (
        <p className={cn(PR_META_TEXT_CLASS_NAME, "m-0 text-muted-foreground")}>No comments yet.</p>
      ) : (
        <ul className="m-0 flex list-none flex-col gap-2 p-0 pt-1">
          {comments.map((comment) => (
            <JiraCommentRow
              key={comment.id}
              issueKey={issueKey}
              comment={comment}
              onDelete={setPendingDelete}
            />
          ))}
        </ul>
      )}
      {commentsQuery.hasNextPage ? (
        <div className="flex justify-center">
          <Button
            variant="ghost"
            size="sm"
            disabled={commentsQuery.isFetchingNextPage}
            onClick={() => void commentsQuery.fetchNextPage()}
          >
            {commentsQuery.isFetchingNextPage ? <LoaderIcon className="animate-spin" /> : null}
            Load more
          </Button>
        </div>
      ) : null}
      <DeleteCommentDialog
        comment={pendingDelete}
        pending={deleteMutation.isPending}
        onDismiss={() => setPendingDelete(null)}
        onConfirm={(comment) => deleteMutation.mutate({ issueKey, commentId: comment.id })}
      />
    </section>
  );
}
