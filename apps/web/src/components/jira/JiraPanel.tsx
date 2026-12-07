// FILE: JiraPanel.tsx
// Purpose: The Jira page body under the route header, laid out like the code review page: a
//          list column (filter bar, issue rows, notes) beside the selected issue's detail. On a
//          narrow window it shows the list or the detail, with a back control. Filters and the
//          open issue live in the URL; the list itself is a server-side JQL search, so every
//          filter change asks Jira again (search text after a short pause). The persisted
//          List / Board setting swaps the list column for the status board (JiraBoard), with
//          the selected issue beside it; the persisted Current sprint toggle joins the search.
//          Rows and cards share one right-click menu (assignee, copy link, open in Jira).
// Layer: Jira presentation
// Exports: JiraPanel

import type { JiraIssueSummary } from "@synara/contracts";
import { useDebouncedValue } from "@tanstack/react-pacer";
import { useQuery } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { useMemo, useState } from "react";

import { useAppSettings } from "~/appSettings";
import type { ProjectMenuPickerOption } from "~/components/ProjectMenuPicker";
import { PR_FINE_TEXT_CLASS_NAME } from "~/components/pullRequest/pullRequestText";
import { PullRequestWarningNote } from "~/components/pullRequest/PullRequestWarningNote";
import { Button } from "~/components/ui/button";
import {
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyTitle,
} from "~/components/ui/empty";
import { Skeleton } from "~/components/ui/skeleton";
import { useIsMobile } from "~/hooks/useMediaQuery";
import {
  jiraConfigQueryOptions,
  jiraProjectsQueryOptions,
  jiraSearchQueryOptions,
} from "~/lib/jiraReactQuery";
import { cn } from "~/lib/utils";
import { settingsPageSearch } from "~/settingsNavigation";
import { useStore } from "~/store";
import { JiraBoard } from "./JiraBoard";
import { JiraErrorState, JiraNotConfiguredState } from "./JiraErrorState";
import { JiraFilterBar } from "./JiraFilterBar";
import { JiraIssueDetailPanel } from "./JiraIssueDetailPanel";
import { JiraMark } from "./JiraIssueBits";
import { JiraIssueRow } from "./JiraIssueRow";
import {
  countActiveJiraFilters,
  jiraSearchInputFrom,
  type JiraPanelSearch,
  type JiraPanelSearchPatch,
} from "./jira.logic";
import { useJiraIssueContextMenu } from "./useJiraIssueContextMenu";

const LIST_WIDTH = "clamp(16rem, 32%, 26rem)";
/** The board's filter bar keeps the list column's widest size instead of spanning the page. */
const LIST_WIDTH_MAX = "26rem";
const BOARD_DETAIL_WIDTH = "clamp(22rem, 40%, 44rem)";
const SEARCH_DEBOUNCE_MS = 350;

function ListSkeleton() {
  // Mirrors the loaded rows' height so the switch doesn't jump.
  return (
    <div className="space-y-0.5" aria-busy="true" aria-label="Loading Jira issues">
      {Array.from({ length: 7 }, (_, index) => (
        <Skeleton key={index} className="h-[4.25rem] w-full rounded-lg" />
      ))}
    </div>
  );
}

function DetailEmptyState() {
  // Quiet and centered; not a card.
  return (
    <div className="flex h-full flex-col items-center justify-center gap-1.5 px-6 text-center">
      <JiraMark className="mb-2 size-6 text-[var(--color-text-foreground-tertiary)]" />
      <p className="m-0 text-ui-lg text-foreground">Select an issue</p>
      <p className="m-0 text-ui-sm text-muted-foreground">
        Choose one from the list to read it, change its status or start a thread.
      </p>
    </div>
  );
}

export function JiraPanel({
  search,
  onSearchChange,
}: {
  search: JiraPanelSearch;
  onSearchChange: (patch: JiraPanelSearchPatch) => void;
}) {
  const navigate = useNavigate();
  const isMobile = useIsMobile();
  const projects = useStore((store) => store.projects);
  const projectOptions = useMemo<ProjectMenuPickerOption[]>(
    () =>
      projects
        .filter((project) => project.kind === "project")
        .toSorted((left, right) => left.name.localeCompare(right.name))
        .map((project) => ({ id: project.id, name: project.name })),
    [projects],
  );

  const { settings, updateSettings } = useAppSettings();
  const boardView = settings.jiraViewMode === "board";
  const configQuery = useQuery(jiraConfigQueryOptions());
  const configured = configQuery.data?.configured === true;
  const [debouncedText] = useDebouncedValue(search.q ?? "", { wait: SEARCH_DEBOUNCE_MS });
  const searchInput = jiraSearchInputFrom(
    { ...search, q: debouncedText },
    { currentSprint: settings.jiraCurrentSprint },
  );
  const listQuery = useQuery(jiraSearchQueryOptions(searchInput, configured));
  const projectsQuery = useQuery(jiraProjectsQueryOptions(configured));

  const openSettings = () => void navigate({ to: "/settings", search: settingsPageSearch("jira") });

  const listData = listQuery.data;
  const issues = listData?.issues ?? [];
  const statusNames = useMemo(
    () => [...new Set((listData?.issues ?? []).map((issue) => issue.statusName))].toSorted(),
    [listData],
  );
  const activeFilterCount = countActiveJiraFilters(search);
  const clearFilters = () =>
    onSearchChange({ mine: undefined, project: undefined, status: undefined, q: undefined });
  const selectedKey = search.issue ?? null;
  const selectIssue = (issue: JiraIssueSummary) => onSearchChange({ issue: issue.key });
  // "Change assignee…" from a row's menu: open the issue with its assignee picker open.
  const [assigneePickerKey, setAssigneePickerKey] = useState<string | null>(null);
  const openIssueContextMenu = useJiraIssueContextMenu({
    onChangeAssignee: (issue) => {
      selectIssue(issue);
      setAssigneePickerKey(issue.key);
    },
  });
  const showList = !isMobile || selectedKey === null;
  const showDetail = !isMobile || selectedKey !== null;
  // The list's first load failed; a later background failure keeps the rows with a note.
  const initialError = listQuery.data === undefined ? listQuery.error : null;
  const backgroundError = listQuery.data !== undefined && listQuery.isError;

  const listBody = configQuery.isPending ? (
    <ListSkeleton />
  ) : configQuery.isError ? (
    <JiraErrorState
      error={configQuery.error}
      onRetry={() => void configQuery.refetch()}
      onOpenSettings={openSettings}
    />
  ) : !configured ? (
    <JiraNotConfiguredState onOpenSettings={openSettings} />
  ) : listQuery.isPending ? (
    <ListSkeleton />
  ) : initialError ? (
    <JiraErrorState
      error={initialError}
      onRetry={() => void listQuery.refetch()}
      onOpenSettings={openSettings}
    />
  ) : issues.length === 0 ? (
    <Empty className="py-12">
      <EmptyHeader>
        <EmptyTitle>No issues found</EmptyTitle>
        <EmptyDescription>
          {activeFilterCount > 0 || debouncedText.trim().length > 0
            ? "Try another filter or clear them."
            : search.mine === false
              ? "Nothing in Jira was updated in the last 30 days."
              : "Nothing in Jira is assigned to you."}
        </EmptyDescription>
      </EmptyHeader>
      {activeFilterCount > 0 ? (
        <EmptyContent>
          <Button variant="outline" size="sm" onClick={clearFilters}>
            Clear filters
          </Button>
        </EmptyContent>
      ) : null}
    </Empty>
  ) : boardView ? null : (
    <div className="flex flex-col gap-0.5" role="list" aria-label="Jira issues">
      {issues.map((issue) => (
        <div role="listitem" key={issue.key}>
          <JiraIssueRow
            issue={issue}
            selected={issue.key === selectedKey}
            showAssignee={search.mine === false}
            onSelect={selectIssue}
            onContextMenu={openIssueContextMenu}
          />
        </div>
      ))}
    </div>
  );

  const filterBar = (
    <JiraFilterBar
      mine={search.mine !== false}
      currentSprint={settings.jiraCurrentSprint}
      sprintUnavailable={listData?.sprintUnavailable === true}
      onCurrentSprintChange={(jiraCurrentSprint) => updateSettings({ jiraCurrentSprint })}
      projectKey={search.project ?? null}
      status={search.status ?? null}
      query={search.q ?? ""}
      projects={projectsQuery.data ?? []}
      statusNames={statusNames}
      refreshing={listQuery.isFetching && !listQuery.isPending}
      issueCount={configured && listQuery.data ? issues.length : null}
      onMineChange={(mine) => onSearchChange({ mine: mine ? undefined : false })}
      onProjectChange={(project) => onSearchChange({ project: project ?? undefined })}
      onStatusChange={(status) => onSearchChange({ status: status ?? undefined })}
      onQueryChange={(q) => onSearchChange({ q: q || undefined })}
      onClearFilters={clearFilters}
      onRefresh={() => {
        void listQuery.refetch();
        void projectsQuery.refetch();
      }}
      onOpenSettings={openSettings}
    />
  );
  const listNotes = (
    <>
      {configured && listQuery.data?.truncated ? (
        <p className={cn(PR_FINE_TEXT_CLASS_NAME, "m-0 text-muted-foreground")}>
          Showing the 50 most recently updated issues. Narrow the filters to see others.
        </p>
      ) : null}
      {backgroundError ? (
        <PullRequestWarningNote shape="callout" role="status">
          The latest refresh failed. Showing the last loaded issues.
        </PullRequestWarningNote>
      ) : null}
    </>
  );
  const detail =
    selectedKey && configured ? (
      <JiraIssueDetailPanel
        // Remount per issue so menus and scroll reset.
        key={selectedKey}
        issueKey={selectedKey}
        projectOptions={projectOptions}
        onBack={isMobile || boardView ? () => onSearchChange({ issue: undefined }) : undefined}
        onOpenSettings={openSettings}
        openAssigneePicker={assigneePickerKey === selectedKey}
        onAssigneePickerClosed={() => setAssigneePickerKey(null)}
      />
    ) : null;

  if (boardView) {
    // Board: the filter bar over the columns; the selected issue opens beside them (in their
    // place on a narrow window), and its back control closes it.
    const showBoard = !isMobile || selectedKey === null;
    return (
      <div className="flex min-h-0 min-w-0 flex-1">
        {showBoard ? (
          <section aria-label="Jira board" className="flex min-h-0 min-w-0 flex-1 flex-col">
            <div className="shrink-0" style={isMobile ? undefined : { maxWidth: LIST_WIDTH_MAX }}>
              {filterBar}
            </div>
            {listBody ? (
              <div className="min-h-0 flex-1 overflow-y-auto px-6 pt-2 pb-8">
                <div className="flex flex-col gap-3">{listBody}</div>
              </div>
            ) : (
              <div className="flex min-h-0 flex-1 flex-col">
                <div className="flex flex-col gap-2 px-6 empty:hidden">{listNotes}</div>
                <div className="min-h-0 flex-1">
                  <JiraBoard
                    issues={issues}
                    projectKey={search.project ?? null}
                    selectedKey={selectedKey}
                    onOpenIssue={selectIssue}
                    onIssueContextMenu={openIssueContextMenu}
                  />
                </div>
              </div>
            )}
          </section>
        ) : null}
        {detail ? (
          <section
            aria-label="Issue details"
            className={cn(
              "flex min-h-0 min-w-0 flex-col",
              isMobile
                ? "flex-1"
                : "shrink-0 border-l border-[var(--app-surface-divider)] px-3 pt-2",
            )}
            style={isMobile ? undefined : { width: BOARD_DETAIL_WIDTH }}
          >
            {detail}
          </section>
        ) : null}
      </div>
    );
  }

  return (
    <div className="flex min-h-0 min-w-0 flex-1">
      {showList ? (
        <section
          aria-label="Jira issue list"
          className={cn(
            "relative flex min-h-0 flex-col",
            isMobile
              ? "min-w-0 flex-1"
              : "min-w-[16rem] shrink-0 border-r border-[var(--app-surface-divider)]",
          )}
          style={isMobile ? undefined : { width: LIST_WIDTH }}
        >
          <div className="shrink-0">{filterBar}</div>
          <div className="min-h-0 flex-1 overflow-y-auto px-6 pt-2 pb-8">
            <div className="flex flex-col gap-3">
              {listBody}
              {listNotes}
            </div>
          </div>
        </section>
      ) : null}
      {showDetail ? (
        <section
          aria-label="Issue details"
          className={cn("flex min-h-0 min-w-0 flex-1 flex-col", !isMobile && "px-3 pt-2")}
        >
          {detail ?? <DetailEmptyState />}
        </section>
      ) : null}
    </div>
  );
}
