// FILE: JiraFilterBar.tsx
// Purpose: The head of the Jira list, built like the code review list's: the panel title with
//          one Filter menu (status category or name, project) and a "…" menu (refresh, Jira
//          settings), the search field, the Assigned to me / Everyone tabs with the Current
//          sprint toggle, and, only while
//          something is filtered, removable chips naming each filter. Controlled.
// Layer: Jira presentation
// Exports: JiraFilterBar

import type { JiraProject } from "@synara/contracts";

import {
  CHAT_SURFACE_CONTROL_ACTIVE_CLASS_NAME,
  CHAT_SURFACE_CONTROL_HOVER_CLASS_NAME,
  CHAT_SURFACE_CONTROL_IDLE_TEXT_CLASS_NAME,
} from "~/components/chat/chatHeaderControls";
import {
  ComposerPickerMenuPopup,
  ComposerPickerMenuSubPopup,
} from "~/components/chat/ComposerPickerMenuPopup";
import { MENU_ICON_CLASS_NAME } from "~/components/chat/composerPickerStyles";
import { ActiveFilterChip } from "~/components/githubInbox/GitHubInboxFilterBar";
import { SidebarPanelTitle } from "~/components/SidebarPanelTitle";
import { Button } from "~/components/ui/button";
import {
  Menu,
  MenuGroup,
  MenuGroupLabel,
  MenuItem,
  MenuRadioGroup,
  MenuRadioItem,
  MenuSeparator,
  MenuSub,
  MenuSubTrigger,
  MenuTrigger,
} from "~/components/ui/menu";
import { SearchInput } from "~/components/ui/search-input";
import { useRadioGroupKeyboardNav } from "~/hooks/useRadioGroupKeyboardNav";
import { EllipsisIcon, FilterIcon, FoldersIcon, RefreshCwIcon, SettingsIcon } from "~/lib/icons";
import { cn } from "~/lib/utils";
import { COARSE_HIT_AREA_TALL_CLASS_NAME, FOCUS_RING_CLASS_NAME } from "~/touchTargetStyles";
import { JIRA_STATUS_CATEGORY_OPTIONS } from "./jira.logic";

const ANY = "any";
const SCOPE_VALUES = ["mine", "everyone"] as const;
type Scope = (typeof SCOPE_VALUES)[number];
const SCOPE_TABS: ReadonlyArray<{ value: Scope; label: string }> = [
  { value: "mine", label: "Assigned to me" },
  { value: "everyone", label: "Everyone" },
];

/** Assigned to me / Everyone as the code review list's quiet text tabs. */
function ScopeTabs({ mine, onChange }: { mine: boolean; onChange: (mine: boolean) => void }) {
  const value: Scope = mine ? "mine" : "everyone";
  const radioItemProps = useRadioGroupKeyboardNav({
    values: SCOPE_VALUES,
    value,
    onValueChange: (next) => onChange(next === "mine"),
  });
  return (
    <div role="radiogroup" aria-label="Assignee" className="flex items-center gap-0.5">
      {SCOPE_TABS.map((tab) => {
        const active = tab.value === value;
        return (
          <button
            key={tab.value}
            type="button"
            role="radio"
            aria-checked={active}
            className={cn(
              "flex h-5 items-center gap-1 rounded-md px-1.5 text-ui-xs transition-colors",
              FOCUS_RING_CLASS_NAME,
              COARSE_HIT_AREA_TALL_CLASS_NAME,
              active
                ? CHAT_SURFACE_CONTROL_ACTIVE_CLASS_NAME
                : cn(
                    CHAT_SURFACE_CONTROL_IDLE_TEXT_CLASS_NAME,
                    CHAT_SURFACE_CONTROL_HOVER_CLASS_NAME,
                  ),
            )}
            onClick={() => onChange(tab.value === "mine")}
            {...radioItemProps(tab.value)}
          >
            {tab.label}
          </button>
        );
      })}
    </div>
  );
}

/**
 * "Current sprint", a toggle in the tabs' style beside them (it narrows either scope). Jira
 * sites or projects without sprints answer the clause with an error; the server then drops
 * it, and the toggle shows as unavailable with the reason instead of an error state.
 */
function CurrentSprintToggle({
  on,
  unavailable,
  onChange,
}: {
  on: boolean;
  unavailable: boolean;
  onChange: (on: boolean) => void;
}) {
  const active = on && !unavailable;
  return (
    <button
      type="button"
      aria-pressed={active}
      disabled={unavailable}
      title={unavailable ? "No sprints in this project/site" : "Only issues in an open sprint"}
      className={cn(
        "flex h-5 items-center gap-1 rounded-md px-1.5 text-ui-xs transition-colors disabled:cursor-not-allowed disabled:opacity-50",
        FOCUS_RING_CLASS_NAME,
        COARSE_HIT_AREA_TALL_CLASS_NAME,
        active
          ? CHAT_SURFACE_CONTROL_ACTIVE_CLASS_NAME
          : cn(CHAT_SURFACE_CONTROL_IDLE_TEXT_CLASS_NAME, CHAT_SURFACE_CONTROL_HOVER_CLASS_NAME),
      )}
      onClick={() => onChange(!on)}
    >
      Current sprint
    </button>
  );
}

export function JiraFilterBar({
  mine,
  currentSprint,
  sprintUnavailable,
  onCurrentSprintChange,
  projectKey,
  status,
  query,
  projects,
  statusNames,
  refreshing,
  issueCount,
  onMineChange,
  onProjectChange,
  onStatusChange,
  onQueryChange,
  onClearFilters,
  onRefresh,
  onOpenSettings,
}: {
  mine: boolean;
  /** The persisted "Current sprint" toggle. */
  currentSprint: boolean;
  /** Jira refused the sprint clause for this search (no sprints on the site or project). */
  sprintUnavailable: boolean;
  onCurrentSprintChange: (on: boolean) => void;
  projectKey: string | null;
  /** `category:<…>` or `name:<…>`, or null for any status. */
  status: string | null;
  query: string;
  projects: ReadonlyArray<JiraProject>;
  /** Status names seen in the loaded issues, offered as exact-status filters. */
  statusNames: ReadonlyArray<string>;
  refreshing: boolean;
  /** Issues in view; null while the list loads. */
  issueCount: number | null;
  onMineChange: (mine: boolean) => void;
  onProjectChange: (projectKey: string | null) => void;
  onStatusChange: (status: string | null) => void;
  onQueryChange: (query: string) => void;
  onClearFilters: () => void;
  onRefresh: () => void;
  onOpenSettings: () => void;
}) {
  const menuFilterCount = (projectKey ? 1 : 0) + (status ? 1 : 0);
  const statusLabel = (value: string) =>
    value.startsWith("category:")
      ? (JIRA_STATUS_CATEGORY_OPTIONS.find((option) => `category:${option.value}` === value)
          ?.label ?? value)
      : value.slice("name:".length);
  const projectLabel = (key: string) => {
    const project = projects.find((entry) => entry.key === key);
    return project ? `${project.name} (${project.key})` : key;
  };

  return (
    <div className="flex flex-col px-2 pt-2">
      <SidebarPanelTitle title="Jira" as="h1">
        <Menu>
          <MenuTrigger
            render={
              <Button
                variant="ghost"
                size="icon-xs"
                aria-label={menuFilterCount > 0 ? `Filter (${menuFilterCount} active)` : "Filter"}
                title="Filter"
                className={cn("relative", menuFilterCount > 0 && "text-[var(--color-text-accent)]")}
              />
            }
          >
            <FilterIcon className="size-3.5" />
            {menuFilterCount > 0 ? (
              <span
                aria-hidden
                className="absolute top-0.5 right-0.5 size-1.5 rounded-full bg-[var(--color-text-accent)]"
              />
            ) : null}
          </MenuTrigger>
          <ComposerPickerMenuPopup align="end" className="min-w-48">
            <MenuGroup>
              <MenuGroupLabel>Status</MenuGroupLabel>
              <MenuRadioGroup
                value={status ?? ANY}
                onValueChange={(value) => onStatusChange(value === ANY ? null : String(value))}
              >
                <MenuRadioItem value={ANY}>Any status</MenuRadioItem>
                {JIRA_STATUS_CATEGORY_OPTIONS.map((option) => (
                  <MenuRadioItem key={option.value} value={`category:${option.value}`}>
                    {option.label}
                  </MenuRadioItem>
                ))}
              </MenuRadioGroup>
            </MenuGroup>
            {statusNames.length > 0 ? (
              <MenuSub>
                <MenuSubTrigger>
                  Exact status
                  {status?.startsWith("name:") ? (
                    <span className="ml-auto truncate text-muted-foreground">
                      {statusLabel(status)}
                    </span>
                  ) : null}
                </MenuSubTrigger>
                <ComposerPickerMenuSubPopup className="max-h-80 min-w-44 overflow-y-auto">
                  <MenuRadioGroup
                    value={status ?? ANY}
                    onValueChange={(value) => onStatusChange(String(value))}
                  >
                    {statusNames.map((name) => (
                      <MenuRadioItem key={name} value={`name:${name}`}>
                        <span className="min-w-0 truncate">{name}</span>
                      </MenuRadioItem>
                    ))}
                  </MenuRadioGroup>
                </ComposerPickerMenuSubPopup>
              </MenuSub>
            ) : null}
            <MenuSeparator />
            <MenuSub>
              <MenuSubTrigger>
                <FoldersIcon aria-hidden className={MENU_ICON_CLASS_NAME} />
                Project
                {projectKey ? (
                  <span className="ml-auto truncate text-muted-foreground">{projectKey}</span>
                ) : null}
              </MenuSubTrigger>
              <ComposerPickerMenuSubPopup className="max-h-80 min-w-52 overflow-y-auto">
                <MenuRadioGroup
                  value={projectKey ?? ANY}
                  onValueChange={(value) => onProjectChange(value === ANY ? null : String(value))}
                >
                  <MenuRadioItem value={ANY}>All projects</MenuRadioItem>
                  {projects.map((project) => (
                    <MenuRadioItem key={project.id} value={project.key}>
                      <span className="flex min-w-0 items-center gap-2">
                        <span className="min-w-0 truncate">{project.name}</span>
                        <span className="ml-auto shrink-0 text-muted-foreground">
                          {project.key}
                        </span>
                      </span>
                    </MenuRadioItem>
                  ))}
                </MenuRadioGroup>
              </ComposerPickerMenuSubPopup>
            </MenuSub>
            {menuFilterCount > 0 ? (
              <>
                <MenuSeparator />
                <MenuItem onClick={onClearFilters}>Clear filters</MenuItem>
              </>
            ) : null}
          </ComposerPickerMenuPopup>
        </Menu>
        <Menu>
          <MenuTrigger
            render={
              <Button variant="ghost" size="icon-xs" aria-label="More Jira actions" title="More" />
            }
          >
            <EllipsisIcon className="size-3.5" />
          </MenuTrigger>
          <ComposerPickerMenuPopup align="end" className="min-w-44">
            <MenuItem disabled={refreshing} onClick={onRefresh}>
              <RefreshCwIcon
                aria-hidden
                className={cn(MENU_ICON_CLASS_NAME, refreshing && "animate-spin")}
              />
              {refreshing ? "Refreshing…" : "Refresh"}
            </MenuItem>
            <MenuItem onClick={onOpenSettings}>
              <SettingsIcon aria-hidden className={MENU_ICON_CLASS_NAME} />
              Jira settings
            </MenuItem>
          </ComposerPickerMenuPopup>
        </Menu>
      </SidebarPanelTitle>
      <div className="flex flex-col gap-2.5 px-4 pt-1 pb-2">
        <SearchInput
          placeholder="Search issues"
          aria-label="Search Jira issues"
          value={query}
          onChange={(event) => onQueryChange(event.target.value)}
        />
        <div className="flex items-center justify-between gap-2">
          <div className="flex min-w-0 flex-wrap items-center gap-0.5">
            <ScopeTabs mine={mine} onChange={onMineChange} />
            <span aria-hidden className="mx-0.5 h-3 w-px bg-[var(--app-surface-divider)]" />
            <CurrentSprintToggle
              on={currentSprint}
              unavailable={sprintUnavailable}
              onChange={onCurrentSprintChange}
            />
          </div>
          {issueCount !== null ? (
            <span className="shrink-0 text-ui-xs tabular-nums text-muted-foreground">
              {issueCount === 1 ? "1 issue" : `${issueCount} issues`}
            </span>
          ) : null}
        </div>
        {menuFilterCount > 0 ? (
          <div className="flex flex-wrap items-center gap-1" aria-label="Active filters">
            {status ? (
              <ActiveFilterChip label={statusLabel(status)} onRemove={() => onStatusChange(null)} />
            ) : null}
            {projectKey ? (
              <ActiveFilterChip
                label={projectLabel(projectKey)}
                onRemove={() => onProjectChange(null)}
              />
            ) : null}
            <button
              type="button"
              className="h-5 rounded-full px-1.5 text-ui-xs text-muted-foreground hover:text-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
              onClick={onClearFilters}
            >
              Clear
            </button>
          </div>
        ) : null}
      </div>
    </div>
  );
}
