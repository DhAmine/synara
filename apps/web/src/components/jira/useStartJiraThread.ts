// FILE: useStartJiraThread.ts
// Purpose: "Start thread" from a Jira issue, the way Send to agent works for a GitHub issue:
//          open a fresh draft thread in the chosen project, put the issue (key, summary, link,
//          plain-text description) in its composer for the user to review and send, and record
//          the thread ↔ issue link on the server so the thread header can show the issue.
//          Nothing is sent to a provider here.
// Layer: Jira web hook
// Exports: useStartJiraThread

import type { JiraIssueDetail, ProjectId } from "@synara/contracts";
import { useQueryClient } from "@tanstack/react-query";
import { useRef, useState } from "react";

import { useAppSettings } from "~/appSettings";
import { toastManager } from "~/components/ui/toast";
import { useHandleNewThread } from "~/hooks/useHandleNewThread";
import { appendComposerPromptText } from "~/lib/chatReferences";
import { jiraQueryKeys } from "~/lib/jiraReactQuery";
import { ensureNativeApi } from "~/nativeApi";
import { useProjectEnvironmentStore } from "~/projectEnvironmentStore";
import { buildJiraThreadPrompt } from "./jira.logic";

export function useStartJiraThread() {
  const queryClient = useQueryClient();
  const { settings } = useAppSettings();
  const { handleNewThread } = useHandleNewThread();
  const [pending, setPending] = useState(false);
  const inFlight = useRef(false);

  // Promise chain instead of async/try-finally: React Compiler skips hooks with try/finally.
  const start = (issue: JiraIssueDetail, projectId: ProjectId) => {
    if (inFlight.current) return;
    inFlight.current = true;
    setPending(true);
    const envMode =
      useProjectEnvironmentStore.getState().envModeByProjectId[projectId] ??
      settings.defaultThreadEnvMode;
    const toastId = toastManager.add({ type: "loading", title: "Opening chat…", timeout: 0 });
    void Promise.resolve(handleNewThread(projectId, { envMode, fresh: true }))
      .then((threadId) => {
        if (!threadId) throw new Error("Could not create a draft thread for this issue.");
        appendComposerPromptText(threadId, buildJiraThreadPrompt(issue));
        // The draft is usable even if the link fails; say so instead of undoing it.
        return ensureNativeApi()
          .jira.linkThread({ threadId, issueKey: issue.key, summary: issue.summary })
          .then((link) => {
            queryClient.setQueryData(jiraQueryKeys.threadLink(threadId), link);
          })
          .catch((error: unknown) => {
            toastManager.add({
              type: "warning",
              title: `Could not link ${issue.key} to the thread`,
              description: error instanceof Error ? error.message : undefined,
            });
          });
      })
      .catch((error: unknown) => {
        toastManager.add({
          type: "error",
          title: `Could not start a thread for ${issue.key}`,
          description: error instanceof Error ? error.message : "The thread could not be prepared.",
        });
      })
      .finally(() => {
        toastManager.close(toastId);
        inFlight.current = false;
        setPending(false);
      });
  };

  return { start, pending };
}
