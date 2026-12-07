// FILE: JiraIssueDetailPanel.tsx
// Purpose: The Jira panel's detail pane, in the code review detail's page shell: a top bar
//          (copy link, open in Jira, Start thread with a project picker), a header whose
//          status pill opens the issue's transitions and whose title edits in place, the
//          description (rendered markdown, edited as markdown), the comments, and an info
//          column (assignee picker, reporter, priority, type, project, dates). Description
//          and info sit on the Jira page's tinted surface, like the comments and board lanes.
// Layer: Jira presentation
// Exports: JiraIssueDetailPanel, JiraStatusMenuItems

import type { JiraIssueDetail, JiraTransition, ProjectId } from "@synara/contracts";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";

import { ComposerPickerMenuPopup } from "~/components/chat/ComposerPickerMenuPopup";
import { MENU_ICON_CLASS_NAME } from "~/components/chat/composerPickerStyles";
import { TOP_BAR_NARROW_LABEL_CLASS_NAME } from "~/components/pullRequest/GitHubItemAgentActions";
import { InfoSection } from "~/components/pullRequest/GitHubItemInfo";
import {
  GitHubItemDetailPage,
  GitHubItemPageBody,
} from "~/components/pullRequest/GitHubItemPageLayout";
import { copyPullRequestLink } from "~/components/pullRequest/PullRequestConfirmActionDialog";
import { PullRequestMarkdown } from "~/components/pullRequest/PullRequestMarkdown";
import { PullRequestMetaLine } from "~/components/pullRequest/PullRequestMetaLine";
import { PR_META_TEXT_CLASS_NAME } from "~/components/pullRequest/pullRequestText";
import { PullRequestWarningNote } from "~/components/pullRequest/PullRequestWarningNote";
import { ProjectMenuPicker, type ProjectMenuPickerOption } from "~/components/ProjectMenuPicker";
import { Button } from "~/components/ui/button";
import { IconButton } from "~/components/ui/icon-button";
import { Menu, MenuItem, MenuTrigger } from "~/components/ui/menu";
import { toastManager } from "~/components/ui/toast";
import { useTranslation } from "~/i18n";
import {
  BotIcon,
  CalendarIcon,
  ChevronDownIcon,
  ClockIcon,
  ExternalLinkIcon,
  FlagIcon,
  FoldersIcon,
  LayersIcon,
  LinkIcon,
  LoaderIcon,
  PencilIcon,
  UserIcon,
  UsersIcon,
} from "~/lib/icons";
import {
  jiraErrorDescription,
  jiraIssueQueryOptions,
  jiraQueryKeys,
  jiraTransitionsQueryOptions,
} from "~/lib/jiraReactQuery";
import { openExternalLink } from "~/lib/linkChips";
import { formatRelativeTimeAgo } from "~/lib/relativeTime";
import { cn } from "~/lib/utils";
import { ensureNativeApi } from "~/nativeApi";
import { JiraAssigneePicker } from "./JiraAssigneePicker";
import { JiraComments } from "./JiraComments";
import {
  JIRA_SURFACE_CLASS_NAME,
  JiraPriorityLabel,
  JiraUserAvatar,
  jiraStatusPillClassName,
} from "./JiraIssueBits";
import { JiraErrorState } from "./JiraErrorState";
import { JiraMarkdownEditor } from "./JiraMarkdownEditor";
import { jiraStatusToneClassName } from "./jira.logic";
import { useJiraEditIssueMutation } from "./useJiraMutations";
import { useStartJiraThread } from "./useStartJiraThread";

/**
 * The transitions Jira offers for an issue, as menu rows; loaded when the menu opens. Shared by
 * the detail header's status pill and the thread header chip.
 */
export function JiraStatusMenuItems({
  issueKey,
  open,
  onTransition,
}: {
  issueKey: string;
  open: boolean;
  onTransition: (transition: JiraTransition) => void;
}) {
  const transitionsQuery = useQuery(jiraTransitionsQueryOptions(issueKey, open));
  if (transitionsQuery.isPending) {
    return (
      <MenuItem disabled>
        <LoaderIcon className={cn(MENU_ICON_CLASS_NAME, "animate-spin")} />
        Loading transitions…
      </MenuItem>
    );
  }
  if (transitionsQuery.isError) {
    return <MenuItem disabled>Could not load transitions</MenuItem>;
  }
  const transitions = transitionsQuery.data ?? [];
  if (transitions.length === 0) return <MenuItem disabled>No transitions available</MenuItem>;
  return transitions.map((transition) => (
    <MenuItem key={transition.id} onClick={() => onTransition(transition)}>
      <span
        aria-hidden
        className={cn(
          "size-2 shrink-0 rounded-full bg-current",
          jiraStatusToneClassName(transition.toStatusCategory),
        )}
      />
      <span className="min-w-0 truncate">{transition.name}</span>
      {transition.name !== transition.toStatusName ? (
        <span className="ml-auto shrink-0 pl-2 text-muted-foreground">
          {transition.toStatusName}
        </span>
      ) : null}
    </MenuItem>
  ));
}

/** Applies a transition and refreshes everything that shows the issue's status. */
export function useJiraTransitionMutation() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (input: { issueKey: string; transitionId: string }) =>
      ensureNativeApi().jira.transitionIssue(input),
    onSuccess: (issue) => {
      queryClient.setQueryData(jiraQueryKeys.issue(issue.key), issue);
      void queryClient.invalidateQueries({ queryKey: jiraQueryKeys.transitions(issue.key) });
      void queryClient.invalidateQueries({ queryKey: jiraQueryKeys.searches });
    },
    onError: (error) =>
      toastManager.add({
        type: "error",
        title: "Could not change the status",
        description: jiraErrorDescription(error, "Jira refused the transition."),
      }),
  });
}

// Large heading: one of the two places a fixed size is allowed; the editor keeps its metrics.
const TITLE_CLASS_NAME = "text-[1.75rem] leading-tight font-semibold tracking-tight";

/** The summary as the page title; click (or the pencil) to edit, Enter saves, Esc cancels. */
function JiraIssueTitle({ issue }: { issue: JiraIssueDetail }) {
  const [draft, setDraft] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const editMutation = useJiraEditIssueMutation();
  const cancel = () => {
    setDraft(null);
    setError(null);
  };
  const save = () => {
    if (draft === null || editMutation.isPending) return;
    const summary = draft.trim();
    if (summary.length === 0) {
      setError("The title cannot be empty.");
      return;
    }
    if (summary === issue.summary) {
      cancel();
      return;
    }
    setError(null);
    editMutation.mutate(
      { issueKey: issue.key, summary },
      {
        onSuccess: cancel,
        onError: (cause) => setError(jiraErrorDescription(cause, "Jira did not save the title.")),
      },
    );
  };

  if (draft === null) {
    return (
      <div className="group/title mt-3 flex min-w-0 items-start gap-1">
        <h1
          className={cn(TITLE_CLASS_NAME, "m-0 min-w-0 cursor-text break-words")}
          onClick={() => setDraft(issue.summary)}
        >
          {issue.summary || issue.key}
        </h1>
        <IconButton
          variant="ghost"
          size="icon-sm"
          label="Edit title"
          tooltip="Edit title"
          className="mt-1 shrink-0 opacity-0 group-hover/title:opacity-100 focus-visible:opacity-100"
          onClick={() => setDraft(issue.summary)}
        >
          <PencilIcon className="size-4" />
        </IconButton>
      </div>
    );
  }
  return (
    <div className="mt-3 flex flex-col gap-1.5">
      <input
        aria-label="Issue title"
        value={draft}
        disabled={editMutation.isPending}
        autoFocus
        maxLength={255}
        onChange={(event) => setDraft(event.target.value)}
        onBlur={() => {
          // Leaving an untouched field closes it; a changed one waits for Enter or Esc.
          if (draft.trim() === issue.summary) cancel();
        }}
        onKeyDown={(event) => {
          if (event.key === "Enter" && !event.nativeEvent.isComposing) {
            event.preventDefault();
            save();
          } else if (event.key === "Escape") {
            event.preventDefault();
            event.stopPropagation();
            cancel();
          }
        }}
        className={cn(
          TITLE_CLASS_NAME,
          "font-system-ui w-full rounded-md bg-transparent px-1 -mx-1 outline-none ring-1 ring-ring disabled:opacity-60",
        )}
      />
      <p
        className={cn(
          PR_META_TEXT_CLASS_NAME,
          "m-0",
          error ? "text-destructive" : "text-muted-foreground",
        )}
      >
        {error ?? (editMutation.isPending ? "Saving…" : "Enter to save · Esc to cancel")}
      </p>
    </div>
  );
}

/** The text an edit started from: saved with it so the server can spot a newer Jira version. */
interface JiraEditBase {
  readonly markdown: string;
  readonly fingerprint: string;
  readonly hasRichContent: boolean;
}

function JiraIssueDescription({ issue }: { issue: JiraIssueDetail }) {
  // Snapshot at open: a refetch while editing must not swap the base under the draft, or a
  // newer Jira description would pass the stale check and be overwritten.
  const [editBase, setEditBase] = useState<JiraEditBase | null>(null);
  const editing = editBase !== null;
  const startEditing = () =>
    setEditBase({
      markdown: issue.descriptionMarkdown,
      fingerprint: issue.descriptionFingerprint,
      hasRichContent: issue.descriptionHasRichContent,
    });
  const editMutation = useJiraEditIssueMutation();
  return (
    <section
      aria-label="Description"
      className={cn(JIRA_SURFACE_CLASS_NAME, "flex flex-col gap-2 px-4 pt-2.5 pb-4")}
    >
      <div className="flex h-6 items-center justify-between gap-2">
        <h2 className={cn(PR_META_TEXT_CLASS_NAME, "m-0 font-normal text-muted-foreground")}>
          Description
        </h2>
        {editing ? null : (
          <IconButton
            variant="ghost"
            size="icon-sm"
            label="Edit description"
            tooltip="Edit description"
            onClick={startEditing}
          >
            <PencilIcon className="size-4" />
          </IconButton>
        )}
      </div>
      {editBase ? (
        <JiraMarkdownEditor
          label="Description"
          placeholder="Describe the issue (markdown)"
          initialMarkdown={editBase.markdown}
          hasRichContent={editBase.hasRichContent}
          onCancel={() => setEditBase(null)}
          onSave={(markdown) =>
            editMutation
              .mutateAsync({
                issueKey: issue.key,
                description: { markdown, baseFingerprint: editBase.fingerprint },
              })
              .then(() => setEditBase(null))
          }
        />
      ) : issue.descriptionDisplayMarkdown.trim() ? (
        <PullRequestMarkdown
          text={issue.descriptionDisplayMarkdown}
          fallback="_No description._"
          cwd=""
        />
      ) : (
        <button
          type="button"
          className={cn(
            PR_META_TEXT_CLASS_NAME,
            "m-0 cursor-text p-0 text-left text-muted-foreground",
          )}
          onClick={startEditing}
        >
          No description. Add one…
        </button>
      )}
    </section>
  );
}

function JiraIssueHeader({ issue }: { issue: JiraIssueDetail }) {
  const { t, formatLocale } = useTranslation();
  const [menuOpen, setMenuOpen] = useState(false);
  const transitionMutation = useJiraTransitionMutation();
  return (
    <header className="shrink-0 pb-4">
      <div className="flex min-w-0 items-center gap-2">
        <Menu open={menuOpen} onOpenChange={setMenuOpen}>
          <MenuTrigger
            aria-label={`Status ${issue.statusName}. Change status`}
            disabled={transitionMutation.isPending}
            className={cn(
              jiraStatusPillClassName(issue.statusCategory, "md"),
              "cursor-pointer gap-1.5 pr-1.5 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring",
            )}
          >
            <span className="truncate">{issue.statusName}</span>
            {transitionMutation.isPending ? (
              <LoaderIcon aria-hidden className="size-3 animate-spin" />
            ) : (
              <ChevronDownIcon aria-hidden className="size-3" />
            )}
          </MenuTrigger>
          <ComposerPickerMenuPopup align="start" side="bottom" className="w-56 min-w-56">
            <JiraStatusMenuItems
              issueKey={issue.key}
              open={menuOpen}
              onTransition={(transition) =>
                transitionMutation.mutate({ issueKey: issue.key, transitionId: transition.id })
              }
            />
          </ComposerPickerMenuPopup>
        </Menu>
        <span
          className={cn(PR_META_TEXT_CLASS_NAME, "min-w-0 truncate text-muted-foreground")}
          title={issue.key}
        >
          {issue.key}
        </span>
      </div>
      <JiraIssueTitle issue={issue} />
      <PullRequestMetaLine
        className={cn(PR_META_TEXT_CLASS_NAME, "mt-3 flex-wrap text-muted-foreground")}
      >
        {issue.reporterName ? (
          <span className="font-medium text-foreground">{issue.reporterName}</span>
        ) : null}
        {issue.createdAt ? (
          <span title={new Date(issue.createdAt).toLocaleString(formatLocale)}>
            {formatRelativeTimeAgo(issue.createdAt, undefined, formatLocale, t)}
          </span>
        ) : null}
        {issue.issueTypeName ? <span>{issue.issueTypeName}</span> : null}
      </PullRequestMetaLine>
    </header>
  );
}

function JiraIssueInfo({
  issue,
  variant,
  assigneePicker,
}: {
  issue: JiraIssueDetail;
  variant: "column" | "rows";
  assigneePicker: { openRequested: boolean; onClosed: () => void };
}) {
  const { formatLocale } = useTranslation();
  const dateLabel = (iso: string | null) =>
    iso
      ? new Date(iso).toLocaleString(formatLocale, { dateStyle: "medium", timeStyle: "short" })
      : "—";
  return (
    <div
      className={cn(
        JIRA_SURFACE_CLASS_NAME,
        variant === "column" ? "flex flex-col gap-5 px-4 py-4" : "flex flex-col px-4 py-2",
      )}
      data-info-variant={variant}
    >
      <InfoSection variant={variant} label="Assignee" icon={<UsersIcon className="size-4" />}>
        <JiraAssigneePicker
          issueKey={issue.key}
          assignee={issue.assignee}
          openRequested={assigneePicker.openRequested}
          onClosed={assigneePicker.onClosed}
          trigger={
            <button
              type="button"
              aria-label={`Assignee: ${issue.assignee?.displayName ?? "Unassigned"}. Change assignee`}
              className="-mx-1 flex min-w-0 cursor-pointer items-center gap-1.5 rounded-md px-1 py-0.5 text-left transition-colors hover:bg-muted/60 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
            />
          }
        >
          <JiraUserAvatar user={issue.assignee} size="sm" />
          <span
            className={cn("min-w-0 truncate", issue.assignee ? undefined : "text-muted-foreground")}
          >
            {issue.assignee?.displayName ?? issue.assigneeName ?? "Unassigned"}
          </span>
          <ChevronDownIcon aria-hidden className="size-3 shrink-0 text-muted-foreground" />
        </JiraAssigneePicker>
      </InfoSection>
      <InfoSection variant={variant} label="Reporter" icon={<UserIcon className="size-4" />}>
        <span className={issue.reporterName ? undefined : "text-muted-foreground"}>
          {issue.reporterName ?? "None"}
        </span>
      </InfoSection>
      <InfoSection variant={variant} label="Priority" icon={<FlagIcon className="size-4" />}>
        {issue.priorityName ? (
          <JiraPriorityLabel name={issue.priorityName} />
        ) : (
          <span className="text-muted-foreground">None</span>
        )}
      </InfoSection>
      <InfoSection variant={variant} label="Type" icon={<LayersIcon className="size-4" />}>
        <span>{issue.issueTypeName ?? "—"}</span>
      </InfoSection>
      <InfoSection variant={variant} label="Project" icon={<FoldersIcon className="size-4" />}>
        <span>{issue.projectKey ?? "—"}</span>
      </InfoSection>
      <InfoSection variant={variant} label="Created" icon={<CalendarIcon className="size-4" />}>
        <span>{dateLabel(issue.createdAt)}</span>
      </InfoSection>
      <InfoSection variant={variant} label="Updated" icon={<ClockIcon className="size-4" />}>
        <span>{dateLabel(issue.updatedAt)}</span>
      </InfoSection>
    </div>
  );
}

/** Start thread: one project goes straight there; several open the shared project picker. */
function StartThreadControl({
  issue,
  projectOptions,
}: {
  issue: JiraIssueDetail;
  projectOptions: ReadonlyArray<ProjectMenuPickerOption>;
}) {
  const { start, pending } = useStartJiraThread();
  const icon = pending ? <LoaderIcon className="animate-spin" /> : <BotIcon />;
  const label = (
    <span className={TOP_BAR_NARROW_LABEL_CLASS_NAME}>{pending ? "Opening…" : "Start thread"}</span>
  );
  const [onlyProject] = projectOptions;
  if (projectOptions.length === 0) {
    return (
      <Button variant="outline" size="sm" disabled title="Add a project to start a thread">
        {icon}
        {label}
      </Button>
    );
  }
  if (projectOptions.length === 1 && onlyProject) {
    return (
      <Button
        variant="outline"
        size="sm"
        disabled={pending}
        title={`Start a thread in ${onlyProject.name}`}
        onClick={() => start(issue, onlyProject.id)}
      >
        {icon}
        {label}
      </Button>
    );
  }
  return (
    <ProjectMenuPicker
      projectOptions={projectOptions}
      selectedProjectId={null}
      onProjectIdChange={(projectId: ProjectId) => start(issue, projectId)}
      closeOnSelect
      align="end"
      trigger={
        <Button
          variant="outline"
          size="sm"
          disabled={pending}
          aria-label="Start thread: choose a project"
        />
      }
    >
      {icon}
      {label}
      <ChevronDownIcon />
    </ProjectMenuPicker>
  );
}

export function JiraIssueDetailPanel({
  issueKey,
  projectOptions,
  onBack,
  onOpenSettings,
  openAssigneePicker = false,
  onAssigneePickerClosed,
}: {
  issueKey: string;
  projectOptions: ReadonlyArray<ProjectMenuPickerOption>;
  /** Narrow windows show the detail in place of the list; this returns to it. */
  onBack?: (() => void) | undefined;
  onOpenSettings: () => void;
  /** A row's "Change assignee…" opens the picker once the issue has loaded. */
  openAssigneePicker?: boolean;
  onAssigneePickerClosed?: () => void;
}) {
  const detailQuery = useQuery(jiraIssueQueryOptions(issueKey));
  const issue = detailQuery.data;
  const initialError = issue === undefined ? detailQuery.error : null;

  return (
    <GitHubItemDetailPage
      onBack={onBack}
      tabs={
        <span className={cn(PR_META_TEXT_CLASS_NAME, "px-2 text-muted-foreground")}>
          {issueKey}
        </span>
      }
      actions={
        issue ? (
          <>
            <IconButton
              variant="ghost"
              size="icon-sm"
              label="Copy link"
              tooltip="Copy link"
              tooltipSide="bottom"
              onClick={() => copyPullRequestLink(issue.url)}
            >
              <LinkIcon className="size-4" />
            </IconButton>
            <IconButton
              variant="ghost"
              size="icon-sm"
              label="Open in Jira"
              tooltip="Open in Jira"
              tooltipSide="bottom"
              onClick={() => openExternalLink(issue.url)}
            >
              <ExternalLinkIcon className="size-4" />
            </IconButton>
            <StartThreadControl issue={issue} projectOptions={projectOptions} />
          </>
        ) : null
      }
      // Jira failures get the Jira error state below, not the GitHub one.
      query={{
        isPending: detailQuery.isPending,
        initialError: null,
        onRetry: () => void detailQuery.refetch(),
        loaded: true,
      }}
      notFound={{
        title: "Issue not found",
        description: "The selected issue could not be loaded.",
      }}
      banners={
        issue && detailQuery.isError ? (
          <PullRequestWarningNote shape="banner" role="status">
            Could not refresh the issue. Showing saved data.
          </PullRequestWarningNote>
        ) : null
      }
    >
      {initialError ? (
        <JiraErrorState
          error={initialError}
          onRetry={() => void detailQuery.refetch()}
          onOpenSettings={onOpenSettings}
        />
      ) : issue ? (
        <GitHubItemPageBody
          header={<JiraIssueHeader issue={issue} />}
          info={(variant) => (
            <JiraIssueInfo
              issue={issue}
              variant={variant}
              assigneePicker={{
                openRequested: openAssigneePicker,
                onClosed: () => onAssigneePickerClosed?.(),
              }}
            />
          )}
        >
          <div className="flex flex-col gap-8">
            <JiraIssueDescription issue={issue} />
            <JiraComments issueKey={issue.key} />
          </div>
        </GitHubItemPageBody>
      ) : null}
    </GitHubItemDetailPage>
  );
}
