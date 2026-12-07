// FILE: JiraPanel.tsx
// Purpose: The Jira page, laid out like Orca's in Synara's chrome: a header with the project
//          picker (persisted; a project the site no longer has falls back to all), New issue
//          (JiraCreateIssueDialog; the new issue opens once created), refresh, Jira settings and
//          the persisted List / Board switch; the toolbar (views, Current sprint, status filter,
//          search); then the full-width issue table or the status board (JiraBoard). The
//          selected issue opens in a sheet sliding in from the right over the list or board, as
//          in Orca, so neither is squeezed; Escape, the backdrop or the detail's back control
//          closes it. On a narrow window it shows the compact rows or the detail full screen,
//          with a back control. Filters and the open issue live in the URL; the list itself is a
//          server-side JQL search, so every filter change asks Jira again (search text after a
//          short pause). Rows and cards share one right-click menu (assignee, copy link, open in
//          Jira).
// Layer: Jira presentation
// Exports: JiraPanel

import type { JiraIssueSummary } from "@synara/contracts";
import { useDebouncedValue } from "@tanstack/react-pacer";
import { useQuery } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { useMemo, useState } from "react";

import { type JiraViewMode, useAppSettings } from "~/appSettings";
import { ChatHeaderButton, ChatHeaderIconButton } from "~/components/chat/chatHeaderControls";
import { CHAT_BACKGROUND_CLASS_NAME } from "~/components/chat/composerPickerStyles";
import { FilterPillGroup } from "~/components/FilterPillGroup";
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
import { RouteSurfaceHeader } from "~/components/RouteSurface";
import { SheetPopup, Sheet } from "~/components/ui/sheet";
import { Skeleton } from "~/components/ui/skeleton";
import { useIsMobile } from "~/hooks/useMediaQuery";
import {
  jiraConfigQueryOptions,
  jiraProjectsQueryOptions,
  jiraSearchQueryOptions,
} from "~/lib/jiraReactQuery";
import { PlusIcon, RefreshCwIcon, SettingsIcon } from "~/lib/icons";
import { cn } from "~/lib/utils";
import { settingsPageSearch } from "~/settingsNavigation";
import { useStore } from "~/store";
import { JiraBoard } from "./JiraBoard";
import { JiraCreateIssueDialog } from "./JiraCreateIssueDialog";
import { JiraErrorState, JiraNotConfiguredState } from "./JiraErrorState";
import { JiraFilterBar } from "./JiraFilterBar";
import { JiraIssueDetailPanel } from "./JiraIssueDetailPanel";
import { JiraIssueRow } from "./JiraIssueRow";
import { JiraIssueTable } from "./JiraIssueTable";
import { JiraProjectPicker } from "./JiraProjectPicker";
import {
  countActiveJiraFilters,
  jiraSearchInputFrom,
  resolveJiraProjectKey,
  type JiraPanelSearch,
  type JiraPanelSearchPatch,
} from "./jira.logic";
import { useJiraIssueContextMenu } from "./useJiraIssueContextMenu";

const SEARCH_DEBOUNCE_MS = 350;
const VIEW_OPTIONS: ReadonlyArray<{ value: JiraViewMode; label: string }> = [
  { value: "list", label: "List" },
  { value: "board", label: "Board" },
];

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
  const projectsQuery = useQuery(jiraProjectsQueryOptions(configured));
  const projectKey = resolveJiraProjectKey(settings.jiraProjectKey, projectsQuery.data);
  const searchInput = jiraSearchInputFrom(
    { ...search, q: debouncedText },
    { currentSprint: settings.jiraCurrentSprint, projectKey },
  );
  const listQuery = useQuery(jiraSearchQueryOptions(searchInput, configured));

  const openSettings = () => void navigate({ to: "/settings", search: settingsPageSearch("jira") });

  const listData = listQuery.data;
  const issues = listData?.issues ?? [];
  const statusNames = useMemo(
    () => [...new Set((listData?.issues ?? []).map((issue) => issue.statusName))].toSorted(),
    [listData],
  );
  const activeFilterCount = countActiveJiraFilters(search);
  const clearFilters = () => onSearchChange({ mine: undefined, status: undefined, q: undefined });
  const selectedKey = search.issue ?? null;
  // The sheet keeps showing the last issue while it slides out after closing.
  const [sheetKey, setSheetKey] = useState(selectedKey);
  if (selectedKey !== null && selectedKey !== sheetKey) setSheetKey(selectedKey);
  const closeIssue = () => onSearchChange({ issue: undefined });
  const [createOpen, setCreateOpen] = useState(false);
  const selectIssue = (issue: JiraIssueSummary) => onSearchChange({ issue: issue.key });
  // "Change assignee…" from a row's menu: open the issue with its assignee picker open.
  const [assigneePickerKey, setAssigneePickerKey] = useState<string | null>(null);
  const openIssueContextMenu = useJiraIssueContextMenu({
    onChangeAssignee: (issue) => {
      selectIssue(issue);
      setAssigneePickerKey(issue.key);
    },
  });
  // A narrow window shows the issues or the open issue, never both.
  const showMain = !isMobile || selectedKey === null;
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
            : projectKey
              ? "Nothing in this project matches. Try All projects."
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
  ) : boardView || !isMobile ? null : (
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

  const refreshing = listQuery.isFetching && !listQuery.isPending;
  const header = (
    <RouteSurfaceHeader
      divider={false}
      className="app-top-bar shrink-0"
      rowClassName="h-[var(--app-top-strip-height)]"
    >
      {configured ? (
        <JiraProjectPicker
          projects={projectsQuery.data ?? []}
          projectKey={projectKey}
          loading={projectsQuery.isPending}
          failed={projectsQuery.isError}
          onChange={(jiraProjectKey) => updateSettings({ jiraProjectKey })}
        />
      ) : null}
      <div className="ml-auto flex items-center gap-1">
        {configured ? (
          <ChatHeaderButton
            tone="outline"
            className="gap-1.5"
            disabled={!projectsQuery.data?.length}
            onClick={() => setCreateOpen(true)}
          >
            <PlusIcon aria-hidden className="size-4" />
            New issue
          </ChatHeaderButton>
        ) : null}
        {configured ? (
          <ChatHeaderIconButton
            label={refreshing ? "Refreshing Jira issues" : "Refresh Jira issues"}
            title="Refresh"
            disabled={refreshing}
            onClick={() => {
              void listQuery.refetch();
              void projectsQuery.refetch();
            }}
          >
            <RefreshCwIcon aria-hidden className={cn(refreshing && "animate-spin")} />
          </ChatHeaderIconButton>
        ) : null}
        <ChatHeaderIconButton label="Jira settings" title="Jira settings" onClick={openSettings}>
          <SettingsIcon aria-hidden />
        </ChatHeaderIconButton>
        <span aria-hidden className="mx-1 h-4 w-px bg-[var(--app-surface-divider)]" />
        <FilterPillGroup
          ariaLabel="Jira view"
          value={settings.jiraViewMode}
          options={VIEW_OPTIONS}
          onChange={(jiraViewMode) => {
            if (jiraViewMode !== settings.jiraViewMode) updateSettings({ jiraViewMode });
          }}
        />
      </div>
    </RouteSurfaceHeader>
  );
  const filterBar = configured ? (
    <JiraFilterBar
      mine={search.mine !== false}
      currentSprint={settings.jiraCurrentSprint}
      sprintUnavailable={listData?.sprintUnavailable === true}
      onCurrentSprintChange={(jiraCurrentSprint) => updateSettings({ jiraCurrentSprint })}
      status={search.status ?? null}
      query={search.q ?? ""}
      statusNames={statusNames}
      issueCount={listQuery.data ? issues.length : null}
      onMineChange={(mine) => onSearchChange({ mine: mine ? undefined : false })}
      onStatusChange={(status) => onSearchChange({ status: status ?? undefined })}
      onQueryChange={(q) => onSearchChange({ q: q || undefined })}
    />
  ) : null;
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
  const detailKey = isMobile ? selectedKey : sheetKey;
  const detail =
    detailKey && configured ? (
      <JiraIssueDetailPanel
        // Remount per issue so menus and scroll reset.
        key={detailKey}
        issueKey={detailKey}
        projectOptions={projectOptions}
        onBack={closeIssue}
        onOpenSettings={openSettings}
        openAssigneePicker={assigneePickerKey === detailKey}
        onAssigneePickerClosed={() => setAssigneePickerKey(null)}
      />
    ) : null;

  // The loaded issues, as the board, the wide table, or (narrow) the compact rows in listBody.
  const main = listBody ? (
    <div className="min-h-0 flex-1 overflow-y-auto px-6 pt-2 pb-8">
      <div className="flex flex-col gap-3">
        {listBody}
        {listNotes}
      </div>
    </div>
  ) : boardView ? (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex flex-col gap-2 px-6 empty:hidden">{listNotes}</div>
      <div className="min-h-0 flex-1">
        <JiraBoard
          issues={issues}
          projectKey={projectKey}
          selectedKey={selectedKey}
          onOpenIssue={selectIssue}
          onIssueContextMenu={openIssueContextMenu}
        />
      </div>
    </div>
  ) : (
    <div className="min-h-0 flex-1 overflow-y-auto pb-8">
      <JiraIssueTable
        issues={issues}
        selectedKey={selectedKey}
        onSelect={selectIssue}
        onContextMenu={openIssueContextMenu}
      />
      <div className="flex flex-col gap-2 px-6 pt-3 empty:hidden">{listNotes}</div>
    </div>
  );

  return (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col">
      {header}
      {showMain ? filterBar : null}
      <div className="flex min-h-0 min-w-0 flex-1 border-t border-[var(--app-surface-divider)]">
        {showMain ? (
          <section
            aria-label={boardView ? "Jira board" : "Jira issue list"}
            className="flex min-h-0 min-w-0 flex-1 flex-col"
          >
            {main}
          </section>
        ) : null}
        {isMobile && detail ? (
          <section aria-label="Issue details" className="flex min-h-0 min-w-0 flex-1 flex-col">
            {detail}
          </section>
        ) : null}
      </div>
      {configured ? (
        <JiraCreateIssueDialog
          open={createOpen}
          onOpenChange={setCreateOpen}
          projects={projectsQuery.data ?? []}
          projectKey={projectKey}
          onCreated={(issue) => onSearchChange({ issue: issue.key })}
        />
      ) : null}
      {isMobile ? null : (
        <Sheet
          open={selectedKey !== null && configured}
          onOpenChange={(open) => {
            if (!open) closeIssue();
          }}
          onOpenChangeComplete={(open) => {
            if (!open) setSheetKey(null);
          }}
        >
          <SheetPopup
            aria-label="Issue details"
            showCloseButton={false}
            className={cn(
              CHAT_BACKGROUND_CLASS_NAME,
              "w-[min(52rem,calc(100%-3rem))] max-w-none pt-2",
            )}
          >
            {detail}
          </SheetPopup>
        </Sheet>
      )}
    </div>
  );
}
