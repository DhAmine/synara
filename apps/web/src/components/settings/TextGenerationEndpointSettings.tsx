// FILE: TextGenerationEndpointSettings.tsx
// Purpose: Settings → Models → Local model. Points background text (thread titles,
//          commit messages, pull request text) at an OpenAI-compatible endpoint such
//          as Ollama or LM Studio. The API key goes to the server's secret store and
//          never comes back: the form only learns whether one is saved. The connection
//          test always runs against the saved settings.
// Layer: Settings UI
// Exports: TextGenerationEndpointSettings

import {
  DEFAULT_SERVER_SETTINGS,
  MAX_TEXT_GENERATION_ENDPOINT_TIMEOUT_MS,
  MIN_TEXT_GENERATION_ENDPOINT_TIMEOUT_MS,
  type ServerTestTextGenerationEndpointResult,
  type ServerUpdateSettingsInput,
  type TextGenerationEndpointSettings as EndpointSettings,
} from "@synara/contracts";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";

import { Button } from "~/components/ui/button";
import { Input } from "~/components/ui/input";
import { Switch } from "~/components/ui/switch";
import { toastManager } from "~/components/ui/toast";
import { serverQueryKeys, serverSettingsQueryOptions } from "~/lib/serverReactQuery";
import { ensureNativeApi } from "~/nativeApi";
import { SettingsListRow, SettingsRow, SettingsSection } from "./SettingsPanelPrimitives";

const MODEL_SUGGESTIONS_ID = "text-generation-endpoint-models";

function errorMessage(error: unknown, fallback: string): string {
  return error instanceof Error && error.message.trim().length > 0 ? error.message : fallback;
}

function originOf(value: string): string | null {
  try {
    return new URL(value.trim()).origin;
  } catch {
    return null;
  }
}

/** Mirrors the server's outbound policy: HTTPS, or plain HTTP only on loopback. */
export function endpointBaseUrlError(value: string): string | null {
  const trimmed = value.trim();
  if (trimmed.length === 0) return "Enter the endpoint URL.";
  let url: URL;
  try {
    url = new URL(trimmed);
  } catch {
    return "Enter a full URL, like http://localhost:11434/v1.";
  }
  if (url.username || url.password) return "Remove the credentials from the URL.";
  if (url.search || url.hash) return "Remove the query string from the URL.";
  if (url.protocol === "https:") return null;
  if (
    url.protocol === "http:" &&
    (url.hostname === "localhost" || url.hostname === "127.0.0.1" || url.hostname === "[::1]")
  ) {
    return null;
  }
  return "Use https://, or http:// only for localhost.";
}

function parseTimeoutSeconds(value: string): number | null {
  const seconds = Number(value.trim());
  if (!Number.isFinite(seconds)) return null;
  const ms = Math.round(seconds * 1000);
  return ms >= MIN_TEXT_GENERATION_ENDPOINT_TIMEOUT_MS &&
    ms <= MAX_TEXT_GENERATION_ENDPOINT_TIMEOUT_MS
    ? ms
    : null;
}

export function TextGenerationEndpointSettings() {
  const serverSettingsQuery = useQuery(serverSettingsQueryOptions());
  const saved =
    serverSettingsQuery.data?.textGenerationEndpoint ??
    DEFAULT_SERVER_SETTINGS.textGenerationEndpoint;
  // Remount the form when the saved values change so its drafts start from them.
  return (
    <TextGenerationEndpointForm
      key={[saved.enabled, saved.baseUrl, saved.model, saved.timeoutMs].join("\u0000")}
      saved={saved}
    />
  );
}

function TextGenerationEndpointForm({ saved }: { saved: EndpointSettings }) {
  const queryClient = useQueryClient();
  const [baseUrl, setBaseUrl] = useState(saved.baseUrl);
  const [model, setModel] = useState(saved.model);
  const [timeoutSeconds, setTimeoutSeconds] = useState(String(saved.timeoutMs / 1000));
  // Never prefilled: the saved key stays on the server.
  const [apiKey, setApiKey] = useState("");
  const [testResult, setTestResult] = useState<ServerTestTextGenerationEndpointResult | null>(null);

  const save = useMutation({
    mutationFn: (patch: NonNullable<ServerUpdateSettingsInput["textGenerationEndpoint"]>) =>
      ensureNativeApi().server.updateSettings({ textGenerationEndpoint: patch }),
    onSuccess: (nextSettings) => {
      setApiKey("");
      setTestResult(null);
      queryClient.setQueryData(serverQueryKeys.settings(), nextSettings);
    },
    onError: (error: unknown) => {
      void queryClient.invalidateQueries({ queryKey: serverQueryKeys.settings() });
      toastManager.add({
        type: "error",
        title: "Couldn't save the local model settings",
        description: errorMessage(error, "The server did not answer."),
      });
    },
  });

  const test = useMutation({
    mutationFn: () => ensureNativeApi().server.testTextGenerationEndpoint(),
    onSuccess: setTestResult,
    onError: (error: unknown) =>
      setTestResult({
        ok: false,
        models: [],
        error: errorMessage(error, "The server did not answer."),
      }),
  });

  const urlError = endpointBaseUrlError(baseUrl);
  const timeoutMs = parseTimeoutSeconds(timeoutSeconds);
  const sameOrigin = originOf(baseUrl) === originOf(saved.baseUrl);
  const dirty =
    baseUrl.trim() !== saved.baseUrl ||
    model.trim() !== saved.model ||
    timeoutMs !== saved.timeoutMs ||
    apiKey.trim().length > 0;
  const busy = save.isPending || test.isPending;
  const canSave = !busy && dirty && urlError === null && timeoutMs !== null;

  const testStatus = test.isPending
    ? "Testing…"
    : testResult === null
      ? saved.model.length > 0
        ? `Uses ${saved.model}`
        : "Choose a model to start using it"
      : testResult.ok
        ? `Connected · ${testResult.models.length} ${testResult.models.length === 1 ? "model" : "models"}`
        : "Connection failed";
  const testDescription =
    testResult === null
      ? "Test the saved settings by listing the endpoint's models."
      : testResult.ok
        ? testResult.models.length > 0
          ? testResult.models.includes(saved.model)
            ? `${saved.model} is available.`
            : `${saved.model || "No model"} is not in the list. Pick one in the Model field.`
          : "The endpoint listed no models."
        : (testResult.error ?? "The endpoint did not answer.");

  return (
    <SettingsSection title="Local model" translateTitle={false}>
      <SettingsRow
        id="setting-local-model"
        title="Use a local model for background text"
        description="Write thread titles, commit messages and pull request text with an OpenAI-compatible endpoint, such as Ollama or LM Studio. When it fails, the Git writing model is used instead."
        control={
          <Switch
            aria-label="Use a local model for background text"
            checked={saved.enabled}
            disabled={busy}
            onCheckedChange={(checked) => save.mutate({ enabled: Boolean(checked) })}
          />
        }
      />
      {saved.enabled ? (
        <>
          <SettingsRow
            id="setting-local-model-url"
            title="Endpoint URL"
            description="The base URL, ending before /chat/completions. HTTPS, or HTTP on localhost."
            status={
              urlError !== null && baseUrl.trim().length > 0 ? (
                <span className="text-ui-sm text-destructive">{urlError}</span>
              ) : null
            }
            control={
              <Input
                className="w-full sm:w-72"
                value={baseUrl}
                inputMode="url"
                autoComplete="off"
                spellCheck={false}
                placeholder={DEFAULT_SERVER_SETTINGS.textGenerationEndpoint.baseUrl}
                aria-label="Endpoint URL"
                onChange={(event) => setBaseUrl(event.target.value)}
              />
            }
          />
          <SettingsRow
            id="setting-local-model-name"
            title="Model"
            description="The model name the endpoint expects, like qwen2.5-coder:7b."
            control={
              <>
                <Input
                  className="w-full sm:w-72"
                  value={model}
                  autoComplete="off"
                  spellCheck={false}
                  placeholder="qwen2.5-coder:7b"
                  aria-label="Model"
                  list={MODEL_SUGGESTIONS_ID}
                  onChange={(event) => setModel(event.target.value)}
                />
                <datalist id={MODEL_SUGGESTIONS_ID}>
                  {(testResult?.models ?? []).map((name) => (
                    <option key={name} value={name} />
                  ))}
                </datalist>
              </>
            }
          />
          <SettingsRow
            id="setting-local-model-api-key"
            title="API key"
            description="Optional. Stored in this computer's secret store and sent only to this endpoint's address."
            status={
              saved.apiKeyConfigured
                ? sameOrigin
                  ? "A key is saved. Leave this empty to keep it."
                  : "A key is saved for another address. Saving this URL removes it."
                : null
            }
            control={
              <Input
                className="w-full sm:w-72"
                type="password"
                value={apiKey}
                autoComplete="new-password"
                spellCheck={false}
                placeholder={saved.apiKeyConfigured && sameOrigin ? "Saved key" : "Paste API key"}
                aria-label="API key"
                onChange={(event) => setApiKey(event.target.value)}
              />
            }
          />
          <SettingsRow
            id="setting-local-model-timeout"
            title="Timeout"
            description="Seconds to wait for an answer before using the Git writing model (1–300)."
            control={
              <Input
                className="w-full sm:w-28"
                type="number"
                min={MIN_TEXT_GENERATION_ENDPOINT_TIMEOUT_MS / 1000}
                max={MAX_TEXT_GENERATION_ENDPOINT_TIMEOUT_MS / 1000}
                value={timeoutSeconds}
                aria-label="Timeout in seconds"
                onChange={(event) => setTimeoutSeconds(event.target.value)}
              />
            }
          />
          <SettingsListRow
            title={testStatus}
            description={testDescription}
            actions={
              <>
                {saved.apiKeyConfigured ? (
                  <Button
                    variant="ghost"
                    size="sm"
                    disabled={busy}
                    onClick={() => save.mutate({ apiKey: "" })}
                  >
                    Remove key
                  </Button>
                ) : null}
                <Button
                  variant="outline"
                  size="sm"
                  disabled={busy || dirty || urlError !== null}
                  onClick={() => test.mutate()}
                >
                  {test.isPending ? "Testing…" : "Test connection"}
                </Button>
                <Button
                  size="sm"
                  disabled={!canSave}
                  onClick={() =>
                    save.mutate({
                      baseUrl: baseUrl.trim(),
                      model: model.trim(),
                      ...(timeoutMs !== null ? { timeoutMs } : {}),
                      ...(apiKey.trim().length > 0 ? { apiKey: apiKey.trim() } : {}),
                    })
                  }
                >
                  {save.isPending ? "Saving…" : "Save"}
                </Button>
              </>
            }
          />
        </>
      ) : null}
    </SettingsSection>
  );
}
