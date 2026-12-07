// FILE: JiraAssigneePicker.tsx
// Purpose: The searchable assignee menu on a Jira issue, in the shared picker shell (the
//          project picker's): "Unassigned", "Assign to me", then the users Jira says may take
//          the issue, searched on the server as the query settles.
// Layer: Jira presentation
//          The list itself (JiraUserPickerList) also serves the New issue dialog's assignee and
//          reporter.
// Exports: JiraAssigneePicker, JiraUserPickerList, JiraUserSearchOptions

import type { JiraUser } from "@synara/contracts";
import { useDebouncedValue } from "@tanstack/react-pacer";
import { useQuery } from "@tanstack/react-query";
import { type ReactElement, type ReactNode, useEffect, useRef, useState } from "react";

import { ComposerPickerMenuPopup } from "~/components/chat/ComposerPickerMenuPopup";
import { MENU_ICON_CLASS_NAME } from "~/components/chat/composerPickerStyles";
import { PickerPanelShell } from "~/components/chat/PickerPanelShell";
import {
  Menu,
  MenuRadioGroup,
  MenuRadioItem,
  MenuSeparator,
  MenuTrigger,
} from "~/components/ui/menu";
import { LoaderIcon } from "~/lib/icons";
import {
  jiraAssignableUsersQueryOptions,
  jiraMyselfQueryOptions,
  type JiraUsersQueryOptions,
} from "~/lib/jiraReactQuery";
import { cn } from "~/lib/utils";
import { JiraUserAvatar } from "./JiraIssueBits";
import { useJiraAssignMutation } from "./useJiraMutations";

const USER_SEARCH_DEBOUNCE_MS = 250;
const NONE_VALUE = "";
const MYSELF_VALUE = "\u0000me";

export type JiraUserSearchOptions = (query: string) => JiraUsersQueryOptions;

/**
 * The searchable people list inside a picker menu: an optional "Unassigned" row, the token's
 * account (`myselfLabel`) while the search is empty, then the people `searchOptions` finds for
 * the settled query. Shared by the issue's assignee menu and the New issue dialog.
 */
export function JiraUserPickerList({
  searchOptions,
  selected,
  onSelect,
  noneLabel,
  myselfLabel,
  idleHint = "No one matches",
}: {
  searchOptions: JiraUserSearchOptions;
  selected: JiraUser | null;
  onSelect: (user: JiraUser | null) => void;
  /** The "nobody" row ("Unassigned"); left out when there is none. */
  noneLabel?: string;
  myselfLabel: string;
  /** Shown when an empty search lists nobody (a search that needs a query). */
  idleHint?: string;
}) {
  const [query, setQuery] = useState("");
  const [debouncedQuery] = useDebouncedValue(query.trim(), { wait: USER_SEARCH_DEBOUNCE_MS });
  const usersQuery = useQuery(searchOptions(debouncedQuery));
  const myselfQuery = useQuery(jiraMyselfQueryOptions(true));
  const myself: JiraUser | null = myselfQuery.data?.accountId
    ? {
        accountId: myselfQuery.data.accountId,
        displayName: myselfQuery.data.displayName,
        avatarUrl: null,
      }
    : null;
  const users = usersQuery.data ?? [];
  const searching = usersQuery.isFetching || query.trim() !== debouncedQuery;
  const showMyself = myself !== null && query.trim().length === 0;
  const selectedValue = selected?.accountId ?? NONE_VALUE;

  return (
    <PickerPanelShell
      searchPlaceholder="Search people"
      query={query}
      onQueryChange={setQuery}
      stopSearchKeyPropagation
      autoFocusSearch
      widthClassName="w-full"
      bleedParentPadding
      listMaxHeightClassName="max-h-72"
    >
      <MenuRadioGroup
        value={selectedValue}
        onValueChange={(value) => {
          if (value === selectedValue) return;
          if (value === NONE_VALUE) onSelect(null);
          else if (value === MYSELF_VALUE) {
            if (myself) onSelect(myself);
          } else {
            const user = users.find((entry) => entry.accountId === value);
            if (user) onSelect(user);
          }
        }}
      >
        {noneLabel ? (
          <MenuRadioItem value={NONE_VALUE} closeOnClick>
            <JiraUserAvatar user={null} size="md" />
            <span className="min-w-0 truncate">{noneLabel}</span>
          </MenuRadioItem>
        ) : null}
        {showMyself && myself.accountId !== selected?.accountId ? (
          <MenuRadioItem value={MYSELF_VALUE} closeOnClick>
            <JiraUserAvatar user={myself} size="md" />
            <span className="min-w-0 truncate">{myselfLabel}</span>
          </MenuRadioItem>
        ) : null}
        {users.length > 0 && (noneLabel || showMyself) ? <MenuSeparator /> : null}
        {users.map((user) => (
          <MenuRadioItem key={user.accountId} value={user.accountId} closeOnClick>
            <JiraUserAvatar user={user} size="md" />
            <span className="min-w-0 truncate">{user.displayName}</span>
          </MenuRadioItem>
        ))}
      </MenuRadioGroup>
      {users.length === 0 ? (
        <p className="flex items-center justify-center gap-1.5 px-3 py-4 text-center text-ui-sm text-[var(--color-text-foreground-tertiary)]">
          {searching ? (
            <>
              <LoaderIcon aria-hidden className={cn(MENU_ICON_CLASS_NAME, "animate-spin")} />
              Searching…
            </>
          ) : usersQuery.isError ? (
            "Could not load people"
          ) : debouncedQuery.length === 0 ? (
            idleHint
          ) : (
            "No one matches"
          )}
        </p>
      ) : null}
    </PickerPanelShell>
  );
}

/**
 * The assignee menu. `trigger` is the surface's own button. `openRequested` opens it from
 * outside (a row's "Change assignee…"); the detail page mounts its info twice (column and
 * rows, one hidden by a container query), so only the instance whose trigger is on screen
 * answers the request. `onClosed` lets the requester clear it.
 */
export function JiraAssigneePicker({
  issueKey,
  assignee,
  trigger,
  children,
  openRequested = false,
  onClosed,
  align = "start",
}: {
  issueKey: string;
  assignee: JiraUser | null;
  trigger: ReactElement;
  children?: ReactNode;
  openRequested?: boolean;
  onClosed?: () => void;
  align?: "start" | "center" | "end";
}) {
  const [open, setOpen] = useState(false);
  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const assignMutation = useJiraAssignMutation();

  useEffect(() => {
    if (!openRequested) return;
    // A hidden (display: none) layout has no boxes; leave the request to the visible one.
    if ((triggerRef.current?.getClientRects().length ?? 0) > 0) setOpen(true);
  }, [openRequested]);

  return (
    <Menu
      open={open}
      onOpenChange={(next) => {
        setOpen(next);
        if (!next) onClosed?.();
      }}
    >
      <MenuTrigger ref={triggerRef} render={trigger} disabled={assignMutation.isPending}>
        {children}
      </MenuTrigger>
      <ComposerPickerMenuPopup align={align} className="min-w-64">
        {/* Mounted with the popup only, so a closed picker never searches. */}
        {open ? (
          <JiraUserPickerList
            searchOptions={(query) => jiraAssignableUsersQueryOptions(issueKey, query, true)}
            selected={assignee}
            noneLabel="Unassigned"
            myselfLabel="Assign to me"
            onSelect={(user) =>
              assignMutation.mutate({ issueKey, accountId: user?.accountId ?? null })
            }
          />
        ) : null}
      </ComposerPickerMenuPopup>
    </Menu>
  );
}
