// FILE: JiraErrorState.tsx
// Purpose: The Jira panel's blocked states, shaped like the code review list's unavailable
//          state: not connected (with a way to Settings → Jira), a token Jira rejected (re-check
//          it there), Jira unreachable, or any other failure, each with Retry where it helps.
// Layer: Jira presentation
// Exports: JiraErrorState

import { Button } from "~/components/ui/button";
import {
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "~/components/ui/empty";
import {
  JIRA_AUTH_ERROR_CODE,
  JIRA_NETWORK_ERROR_CODE,
  JIRA_NOT_CONFIGURED_ERROR_CODE,
  jiraErrorCode,
} from "~/lib/jiraReactQuery";
import { JiraMark } from "./JiraIssueBits";

/** Shown when the server reports no saved site, email or token (also before any query ran). */
export function JiraNotConfiguredState({ onOpenSettings }: { onOpenSettings: () => void }) {
  return (
    <Empty className="py-16">
      <EmptyHeader>
        <EmptyMedia variant="icon">
          <JiraMark />
        </EmptyMedia>
        <EmptyTitle>Connect Jira</EmptyTitle>
        <EmptyDescription>
          Add your Jira Cloud site, email and an Atlassian API token in Settings to see your issues
          here.
        </EmptyDescription>
      </EmptyHeader>
      <EmptyContent>
        <Button variant="outline" size="sm" onClick={onOpenSettings}>
          Open Jira settings
        </Button>
      </EmptyContent>
    </Empty>
  );
}

export function JiraErrorState({
  error,
  onRetry,
  onOpenSettings,
}: {
  error: unknown;
  onRetry: () => void;
  onOpenSettings: () => void;
}) {
  const code = jiraErrorCode(error);
  if (code === JIRA_NOT_CONFIGURED_ERROR_CODE) {
    return <JiraNotConfiguredState onOpenSettings={onOpenSettings} />;
  }
  const auth = code === JIRA_AUTH_ERROR_CODE;
  const network = code === JIRA_NETWORK_ERROR_CODE;
  return (
    <Empty className="py-16">
      <EmptyHeader>
        <EmptyMedia variant="icon">
          <JiraMark />
        </EmptyMedia>
        <EmptyTitle>
          {auth
            ? "Jira rejected the API token"
            : network
              ? "Jira is unreachable"
              : "Jira issues are unavailable"}
        </EmptyTitle>
        <EmptyDescription>
          {auth
            ? "Re-check the email and API token in Settings → Jira. Tokens expire or get revoked in your Atlassian account."
            : error instanceof Error
              ? error.message
              : "The request to Jira failed."}
        </EmptyDescription>
      </EmptyHeader>
      <EmptyContent>
        <div className="flex w-full items-center gap-2">
          {auth ? (
            <Button variant="outline" size="sm" className="flex-1" onClick={onOpenSettings}>
              Open Jira settings
            </Button>
          ) : null}
          <Button
            variant={auth ? "ghost" : "outline"}
            size="sm"
            className="flex-1"
            onClick={onRetry}
          >
            Retry
          </Button>
        </div>
      </EmptyContent>
    </Empty>
  );
}
