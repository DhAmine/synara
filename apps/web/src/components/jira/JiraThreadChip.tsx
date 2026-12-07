// FILE: JiraThreadChip.tsx
// Purpose: The thread header's Jira chip for a thread started from (and linked to) a Jira
//          issue: the issue key and its live status. Its menu changes the status, opens the
//          issue in the browser, or unlinks it. Renders nothing for a thread without a link.
// Layer: Jira presentation (thread header)
// Exports: JiraThreadChip

import type { ThreadId } from "@synara/contracts";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";

import { CHAT_SURFACE_CHIP_CLASS_NAME } from "~/components/chat/chatHeaderControls";
import { ComposerPickerMenuPopup } from "~/components/chat/ComposerPickerMenuPopup";
import { MENU_ICON_CLASS_NAME } from "~/components/chat/composerPickerStyles";
import {
  Menu,
  MenuGroup,
  MenuGroupLabel,
  MenuItem,
  MenuSeparator,
  MenuTrigger,
} from "~/components/ui/menu";
import { toastManager } from "~/components/ui/toast";
import { ExternalLinkIcon, LoaderIcon, XIcon } from "~/lib/icons";
import {
  jiraConfigQueryOptions,
  jiraIssueQueryOptions,
  jiraQueryKeys,
  jiraThreadLinkQueryOptions,
} from "~/lib/jiraReactQuery";
import { openExternalLink } from "~/lib/linkChips";
import { cn } from "~/lib/utils";
import { ensureNativeApi } from "~/nativeApi";
import { JiraMark, JiraStatusPill } from "./JiraIssueBits";
import { useJiraTransitionMutation, JiraStatusMenuItems } from "./JiraIssueDetailPanel";

export function JiraThreadChip({ threadId }: { threadId: ThreadId }) {
  const queryClient = useQueryClient();
  const [menuOpen, setMenuOpen] = useState(false);
  const linkQuery = useQuery(jiraThreadLinkQueryOptions(threadId, true));
  const link = linkQuery.data ?? null;
  const configQuery = useQuery({ ...jiraConfigQueryOptions(), enabled: link !== null });
  // Live status only while the link points at the connected site; otherwise the saved summary.
  const liveSite =
    link !== null &&
    configQuery.data?.configured === true &&
    configQuery.data.siteUrl === link.siteUrl;
  const issueQuery = useQuery({
    ...jiraIssueQueryOptions(link?.issueKey ?? null),
    enabled: liveSite,
  });
  const transitionMutation = useJiraTransitionMutation();
  const unlinkMutation = useMutation({
    mutationFn: () => ensureNativeApi().jira.unlinkThread({ threadId }),
    onSuccess: () => queryClient.setQueryData(jiraQueryKeys.threadLink(threadId), null),
    onError: (error: unknown) =>
      toastManager.add({
        type: "error",
        title: "Could not unlink the Jira issue",
        description: error instanceof Error ? error.message : "The server did not answer.",
      }),
  });

  if (!link) return null;
  const issue = liveSite ? (issueQuery.data ?? null) : null;
  const issueUrl = issue?.url ?? `${link.siteUrl}/browse/${encodeURIComponent(link.issueKey)}`;
  const title = issue?.summary || link.summary || link.issueKey;

  return (
    <Menu modal={false} open={menuOpen} onOpenChange={setMenuOpen}>
      <MenuTrigger
        aria-label={`Jira issue ${link.issueKey}${issue ? `, ${issue.statusName}` : ""}`}
        title={`${link.issueKey}: ${title}`}
        className={cn(CHAT_SURFACE_CHIP_CLASS_NAME, "inline-flex max-w-64 items-center")}
      >
        <JiraMark className="size-3.5 shrink-0" strokeWidth={2} />
        <span className="shrink-0 font-medium text-[var(--color-text-foreground)]">
          {link.issueKey}
        </span>
        {transitionMutation.isPending ? (
          <LoaderIcon aria-hidden className="size-3 shrink-0 animate-spin" />
        ) : issue ? (
          <JiraStatusPill name={issue.statusName} category={issue.statusCategory} />
        ) : null}
      </MenuTrigger>
      <ComposerPickerMenuPopup align="end" side="bottom" className="w-60 min-w-60">
        {liveSite ? (
          <>
            <MenuGroup>
              <MenuGroupLabel>Change status</MenuGroupLabel>
              <JiraStatusMenuItems
                issueKey={link.issueKey}
                open={menuOpen}
                onTransition={(transition) =>
                  transitionMutation.mutate({
                    issueKey: link.issueKey,
                    transitionId: transition.id,
                  })
                }
              />
            </MenuGroup>
            <MenuSeparator />
          </>
        ) : null}
        <MenuItem onClick={() => openExternalLink(issueUrl)}>
          <ExternalLinkIcon className={MENU_ICON_CLASS_NAME} />
          Open in Jira
        </MenuItem>
        <MenuItem disabled={unlinkMutation.isPending} onClick={() => unlinkMutation.mutate()}>
          <XIcon className={MENU_ICON_CLASS_NAME} />
          Unlink issue
        </MenuItem>
      </ComposerPickerMenuPopup>
    </Menu>
  );
}
