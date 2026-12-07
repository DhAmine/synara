// FILE: JiraAssigneePicker.tsx
// Purpose: The searchable assignee menu on a Jira issue, in the shared picker shell (the
//          project picker's): "Unassigned", "Assign to me", then the users Jira says may take
//          the issue, searched on the server as the query settles.
// Layer: Jira presentation
// Exports: JiraAssigneePicker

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
import { jiraAssignableUsersQueryOptions, jiraMyselfQueryOptions } from "~/lib/jiraReactQuery";
import { cn } from "~/lib/utils";
import { JiraUserAvatar } from "./JiraIssueBits";
import { useJiraAssignMutation } from "./useJiraMutations";

const USER_SEARCH_DEBOUNCE_MS = 250;
const UNASSIGNED_VALUE = "";
const MYSELF_VALUE = "\u0000me";

function JiraAssigneePickerList({
  issueKey,
  assignee,
  onAssign,
}: {
  issueKey: string;
  assignee: JiraUser | null;
  onAssign: (accountId: string | null) => void;
}) {
  const [query, setQuery] = useState("");
  const [debouncedQuery] = useDebouncedValue(query.trim(), { wait: USER_SEARCH_DEBOUNCE_MS });
  const usersQuery = useQuery(jiraAssignableUsersQueryOptions(issueKey, debouncedQuery, true));
  const myselfQuery = useQuery(jiraMyselfQueryOptions(true));
  const myself = myselfQuery.data ?? null;
  const users = usersQuery.data ?? [];
  const searching = usersQuery.isFetching || query.trim() !== debouncedQuery;
  const showMyself = myself !== null && query.trim().length === 0;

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
        value={assignee?.accountId ?? UNASSIGNED_VALUE}
        onValueChange={(value) => {
          if (value === (assignee?.accountId ?? UNASSIGNED_VALUE)) return;
          if (value === UNASSIGNED_VALUE) onAssign(null);
          else if (value === MYSELF_VALUE) {
            if (myself && myself.accountId !== assignee?.accountId) onAssign(myself.accountId);
          } else onAssign(value);
        }}
      >
        <MenuRadioItem value={UNASSIGNED_VALUE} closeOnClick>
          <JiraUserAvatar user={null} size="md" />
          <span className="min-w-0 truncate">Unassigned</span>
        </MenuRadioItem>
        {showMyself && myself.accountId !== assignee?.accountId ? (
          <MenuRadioItem value={MYSELF_VALUE} closeOnClick>
            <JiraUserAvatar
              user={{
                accountId: myself.accountId,
                displayName: myself.displayName,
                avatarUrl: null,
              }}
              size="md"
            />
            <span className="min-w-0 truncate">Assign to me</span>
          </MenuRadioItem>
        ) : null}
        {users.length > 0 ? <MenuSeparator /> : null}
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
          <JiraAssigneePickerList
            issueKey={issueKey}
            assignee={assignee}
            onAssign={(accountId) => assignMutation.mutate({ issueKey, accountId })}
          />
        ) : null}
      </ComposerPickerMenuPopup>
    </Menu>
  );
}
