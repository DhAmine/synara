// FILE: JiraSettingsPanel.tsx
// Purpose: Settings → Jira. Saves the Jira Cloud site, account email and Atlassian API token
//          on the server (the token goes to the server's secret store and never comes back:
//          the form only learns whether one is saved), tests the saved connection, and
//          disconnects. Thread links survive a disconnect.
// Layer: Settings UI
// Exports: JiraSettingsPanel

import type { JiraConfigStatus } from "@synara/contracts";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";

import { Button } from "~/components/ui/button";
import { Input } from "~/components/ui/input";
import { toastManager } from "~/components/ui/toast";
import { jiraConfigQueryOptions, jiraQueryKeys } from "~/lib/jiraReactQuery";
import { openExternalLink } from "~/lib/linkChips";
import { ensureNativeApi } from "~/nativeApi";
import { SettingsListRow, SettingsRow, SettingsSection } from "./SettingsPanelPrimitives";

const API_TOKEN_HELP_URL = "https://id.atlassian.com/manage-profile/security/api-tokens";

function errorMessage(error: unknown, fallback: string): string {
  return error instanceof Error && error.message.trim().length > 0 ? error.message : fallback;
}

export function JiraSettingsPanel(props: { active: boolean }) {
  const configQuery = useQuery({ ...jiraConfigQueryOptions(), enabled: props.active });
  if (!props.active) return null;
  if (configQuery.isPending) {
    return (
      <SettingsSection title="Jira" translateTitle={false}>
        <SettingsListRow title="Loading Jira settings…" />
      </SettingsSection>
    );
  }
  if (configQuery.isError) {
    return (
      <SettingsSection title="Jira" translateTitle={false}>
        <SettingsListRow
          title="Couldn't load Jira settings"
          description={errorMessage(configQuery.error, "The server did not answer.")}
          actions={
            <Button variant="outline" size="sm" onClick={() => void configQuery.refetch()}>
              Retry
            </Button>
          }
        />
      </SettingsSection>
    );
  }
  // Remount the form when the saved site or email changes so its drafts start from them.
  const config = configQuery.data;
  return (
    <JiraSettingsForm key={`${config.siteUrl ?? ""}\u0000${config.email ?? ""}`} config={config} />
  );
}

function JiraSettingsForm({ config }: { config: JiraConfigStatus }) {
  const queryClient = useQueryClient();
  const [siteUrl, setSiteUrl] = useState(config.siteUrl ?? "");
  const [email, setEmail] = useState(config.email ?? "");
  // Never prefilled: the saved token stays on the server.
  const [apiToken, setApiToken] = useState("");

  const refreshJira = () => queryClient.invalidateQueries({ queryKey: jiraQueryKeys.all });

  const saveMutation = useMutation({
    mutationFn: () =>
      ensureNativeApi().jira.saveConfig({
        siteUrl: siteUrl.trim(),
        email: email.trim(),
        ...(apiToken.trim().length > 0 ? { apiToken: apiToken.trim() } : {}),
      }),
    onSuccess: (status) => {
      setApiToken("");
      queryClient.setQueryData(jiraQueryKeys.config, status);
      void refreshJira();
      toastManager.add({ type: "success", title: "Jira settings saved" });
    },
    onError: (error: unknown) =>
      toastManager.add({
        type: "error",
        title: "Couldn't save Jira settings",
        description: errorMessage(error, "Check the site URL, email and token."),
      }),
  });

  const testMutation = useMutation({
    mutationFn: () => ensureNativeApi().jira.testConnection(),
    onSuccess: (result) =>
      toastManager.add({
        type: "success",
        title: "Connected to Jira",
        description: `Signed in as ${result.displayName}.`,
      }),
    onError: (error: unknown) =>
      toastManager.add({
        type: "error",
        title: "Jira connection failed",
        description: errorMessage(error, "Jira did not accept the saved credentials."),
      }),
  });

  const disconnectMutation = useMutation({
    mutationFn: () => ensureNativeApi().jira.disconnect(),
    onSuccess: (status) => {
      setApiToken("");
      queryClient.setQueryData(jiraQueryKeys.config, status);
      void refreshJira();
      toastManager.add({ type: "success", title: "Jira disconnected" });
    },
    onError: (error: unknown) =>
      toastManager.add({
        type: "error",
        title: "Couldn't disconnect Jira",
        description: errorMessage(error, "The server did not answer."),
      }),
  });

  const busy = saveMutation.isPending || testMutation.isPending || disconnectMutation.isPending;
  const sameSite = config.siteUrl !== null && siteUrl.trim() === config.siteUrl;
  // A saved token is kept only for the same site; a new site needs its own token.
  const tokenReady = apiToken.trim().length > 0 || (config.hasToken && sameSite);
  const dirty =
    siteUrl.trim() !== (config.siteUrl ?? "") ||
    email.trim() !== (config.email ?? "") ||
    apiToken.trim().length > 0;
  const canSave =
    !busy && dirty && siteUrl.trim().length > 0 && email.trim().length > 0 && tokenReady;

  return (
    <div className="space-y-6">
      <SettingsSection title="Jira Cloud" translateTitle={false}>
        <SettingsRow
          id="setting-jira-site-url"
          title="Site URL"
          description="Your Jira Cloud address, like https://your-team.atlassian.net."
          control={
            <Input
              className="w-full sm:w-72"
              value={siteUrl}
              inputMode="url"
              autoComplete="off"
              spellCheck={false}
              placeholder="https://your-team.atlassian.net"
              onChange={(event) => setSiteUrl(event.target.value)}
            />
          }
        />
        <SettingsRow
          id="setting-jira-email"
          title="Email"
          description="The email of the Atlassian account the API token belongs to."
          control={
            <Input
              className="w-full sm:w-72"
              type="email"
              value={email}
              autoComplete="off"
              spellCheck={false}
              placeholder="you@example.com"
              onChange={(event) => setEmail(event.target.value)}
            />
          }
        />
        <SettingsRow
          id="setting-jira-api-token"
          title="API token"
          description="Create one in your Atlassian account under Security → API tokens. It is stored on this computer's server and never shown again."
          status={
            config.hasToken
              ? sameSite
                ? "A token is saved. Leave this empty to keep it."
                : "A token is saved for another site. Enter one for this site."
              : null
          }
          control={
            <Input
              className="w-full sm:w-72"
              type="password"
              value={apiToken}
              autoComplete="new-password"
              spellCheck={false}
              placeholder={config.hasToken && sameSite ? "Saved token" : "Paste API token"}
              onChange={(event) => setApiToken(event.target.value)}
            />
          }
        />
        <SettingsListRow
          title={config.configured ? `Connected to ${config.siteUrl ?? "Jira"}` : "Not connected"}
          description={
            <button
              type="button"
              className="cursor-pointer underline underline-offset-2 hover:text-foreground"
              onClick={() => openExternalLink(API_TOKEN_HELP_URL)}
            >
              Manage Atlassian API tokens
            </button>
          }
          actions={
            <>
              {config.configured ? (
                <>
                  <Button
                    variant="ghost"
                    size="sm"
                    disabled={busy}
                    onClick={() => disconnectMutation.mutate()}
                  >
                    Disconnect
                  </Button>
                  <Button
                    variant="outline"
                    size="sm"
                    disabled={busy || dirty}
                    onClick={() => testMutation.mutate()}
                  >
                    {testMutation.isPending ? "Testing…" : "Test connection"}
                  </Button>
                </>
              ) : null}
              <Button size="sm" disabled={!canSave} onClick={() => saveMutation.mutate()}>
                {saveMutation.isPending ? "Saving…" : "Save"}
              </Button>
            </>
          }
        />
      </SettingsSection>
    </div>
  );
}
