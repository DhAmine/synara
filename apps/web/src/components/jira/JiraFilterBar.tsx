// FILE: JiraFilterBar.tsx
// Purpose: The Jira page's toolbar under its header, laid out like Orca's: the Assigned to me /
//          Everyone views with the Current sprint toggle on the left; the issue count, one
//          Status filter menu (category or exact name) and the search field on the right; and,
//          only while a status is filtered, a removable chip naming it. The project is the
//          header's picker (JiraProjectPicker), not a filter here. Controlled.
// Layer: Jira presentation
// Exports: JiraFilterBar

import {
  CHAT_SURFACE_CONTROL_ACTIVE_CLASS_NAME,
  CHAT_SURFACE_CONTROL_HOVER_CLASS_NAME,
  CHAT_SURFACE_CONTROL_IDLE_TEXT_CLASS_NAME,
} from "~/components/chat/chatHeaderControls";
import {
  ComposerPickerMenuPopup,
  ComposerPickerMenuSubPopup,
} from "~/components/chat/ComposerPickerMenuPopup";
import { ActiveFilterChip } from "~/components/githubInbox/GitHubInboxFilterBar";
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
import { Switch } from "~/components/ui/switch";
import { useRadioGroupKeyboardNav } from "~/hooks/useRadioGroupKeyboardNav";
import { FilterIcon } from "~/lib/icons";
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
 * "Current sprint", an on/off switch with its label beside the tabs, like Orca's (it narrows
 * either scope). Jira sites or projects without sprints answer the clause with an error; the
 * server then drops it, and the switch shows as unavailable with the reason instead.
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
    <label
      title={unavailable ? "No sprints in this project/site" : "Only issues in an open sprint"}
      className={cn(
        "flex h-5 cursor-pointer items-center gap-1.5 px-1.5 text-ui-xs select-none",
        active ? "text-foreground" : CHAT_SURFACE_CONTROL_IDLE_TEXT_CLASS_NAME,
        unavailable && "cursor-not-allowed opacity-50",
      )}
    >
      <Switch
        checked={active}
        disabled={unavailable}
        onCheckedChange={(checked) => onChange(checked)}
        // Sized to the tabs' row: a 14px thumb at every width.
        className="[--thumb-size:--spacing(3.5)] sm:[--thumb-size:--spacing(3.5)]"
      />
      Current sprint
    </label>
  );
}

export function JiraFilterBar({
  mine,
  currentSprint,
  sprintUnavailable,
  onCurrentSprintChange,
  status,
  query,
  statusNames,
  issueCount,
  onMineChange,
  onStatusChange,
  onQueryChange,
}: {
  mine: boolean;
  /** The persisted "Current sprint" toggle. */
  currentSprint: boolean;
  /** Jira refused the sprint clause for this search (no sprints on the site or project). */
  sprintUnavailable: boolean;
  onCurrentSprintChange: (on: boolean) => void;
  /** `category:<…>` or `name:<…>`, or null for any status. */
  status: string | null;
  query: string;
  /** Status names seen in the loaded issues, offered as exact-status filters. */
  statusNames: ReadonlyArray<string>;
  /** Issues in view; null while the list loads. */
  issueCount: number | null;
  onMineChange: (mine: boolean) => void;
  onStatusChange: (status: string | null) => void;
  onQueryChange: (query: string) => void;
}) {
  const statusLabel = (value: string) =>
    value.startsWith("category:")
      ? (JIRA_STATUS_CATEGORY_OPTIONS.find((option) => `category:${option.value}` === value)
          ?.label ?? value)
      : value.slice("name:".length);

  return (
    <div className="flex shrink-0 flex-col gap-2 px-6 pt-1 pb-2">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
        <div className="flex min-w-0 flex-wrap items-center gap-0.5">
          <ScopeTabs mine={mine} onChange={onMineChange} />
          <span aria-hidden className="mx-0.5 h-3 w-px bg-[var(--app-surface-divider)]" />
          <CurrentSprintToggle
            on={currentSprint}
            unavailable={sprintUnavailable}
            onChange={onCurrentSprintChange}
          />
        </div>
        <div className="ml-auto flex min-w-0 items-center gap-2">
          {issueCount !== null ? (
            <span className="shrink-0 text-ui-xs tabular-nums text-muted-foreground">
              {issueCount === 1 ? "1 issue" : `${issueCount} issues`}
            </span>
          ) : null}
          <Menu>
            <MenuTrigger
              render={
                <Button
                  variant="ghost"
                  size="icon-xs"
                  aria-label={status ? "Status filter (1 active)" : "Status filter"}
                  title="Filter by status"
                  className={cn("relative", status && "text-[var(--color-text-accent)]")}
                />
              }
            >
              <FilterIcon className="size-3.5" />
              {status ? (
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
              {status ? (
                <>
                  <MenuSeparator />
                  <MenuItem onClick={() => onStatusChange(null)}>Clear status filter</MenuItem>
                </>
              ) : null}
            </ComposerPickerMenuPopup>
          </Menu>
          <div className="w-56 min-w-0 max-sm:w-40">
            <SearchInput
              placeholder="Search issues"
              aria-label="Search Jira issues"
              value={query}
              onChange={(event) => onQueryChange(event.target.value)}
            />
          </div>
        </div>
      </div>
      {status ? (
        <div className="flex flex-wrap items-center gap-1" aria-label="Active filters">
          <ActiveFilterChip label={statusLabel(status)} onRemove={() => onStatusChange(null)} />
        </div>
      ) : null}
    </div>
  );
}
