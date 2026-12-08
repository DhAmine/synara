// FILE: openAiCompatibleEndpoint.ts
// Purpose: Talks to a user-configured OpenAI-compatible endpoint (Ollama, LM Studio,
// a hosted gateway) for background text generation: one non-streaming
// /chat/completions call per request, and /models for the settings connection test.
// Layer: Server text-generation transport. Requests go only to the configured origin.

import type { TextGenerationEndpointSettings } from "@synara/contracts";
import {
  decodeOutboundJson,
  OutboundHttpError,
  outboundHttp,
  type OutboundHttpPolicy,
} from "@synara/shared/outboundHttp";
import { normalizeOutboundOrigin } from "@synara/shared/outboundHttpPolicy";

/** A usable endpoint: enabled, with a valid base URL and a model name. */
export interface ResolvedTextGenerationEndpoint {
  readonly baseUrl: string;
  readonly origin: string;
  readonly model: string;
  readonly timeoutMs: number;
  readonly apiKey: string | null;
}

export class TextGenerationEndpointError extends Error {
  constructor(message: string, cause?: unknown) {
    super(message, cause === undefined ? undefined : { cause });
    this.name = "TextGenerationEndpointError";
  }
}

const MAX_REQUEST_BYTES = 2 * 1024 * 1024;
const MAX_RESPONSE_BYTES = 2 * 1024 * 1024;
const JSON_LIMITS = { maxDepth: 32, maxNodes: 50_000 } as const;
const MAX_LISTED_MODELS = 500;

/** Trims the base URL and drops trailing slashes, keeping any path such as /v1. */
export function normalizeEndpointBaseUrl(baseUrl: string): string {
  return baseUrl.trim().replace(/\/+$/u, "");
}

/**
 * Validates the base URL against the outbound policy: HTTPS anywhere, or plain HTTP
 * only on localhost / 127.0.0.1 / [::1]. Returns the origin, or an error message.
 */
export function validateEndpointBaseUrl(
  baseUrl: string,
): { readonly origin: string } | { readonly error: string } {
  const normalized = normalizeEndpointBaseUrl(baseUrl);
  if (normalized.length === 0) return { error: "Enter the endpoint's base URL." };
  try {
    const url = new URL(normalized);
    if (url.search || url.hash) {
      return { error: "The base URL cannot have a query string or fragment." };
    }
    return { origin: normalizeOutboundOrigin(url, { allowLoopbackHttp: true }) };
  } catch {
    return {
      error:
        "Use an https:// URL, or http:// only for localhost, 127.0.0.1 or [::1], without credentials in the URL.",
    };
  }
}

/**
 * Turns saved settings into a usable endpoint, or null when it is off, has no model,
 * or its URL is not allowed. Text generation then uses the regular Git writing model.
 */
export function resolveTextGenerationEndpoint(
  settings: TextGenerationEndpointSettings,
  apiKey: string | null,
): ResolvedTextGenerationEndpoint | null {
  if (!settings.enabled) return null;
  const model = settings.model.trim();
  if (model.length === 0) return null;
  const validation = validateEndpointBaseUrl(settings.baseUrl);
  if ("error" in validation) return null;
  return {
    baseUrl: normalizeEndpointBaseUrl(settings.baseUrl),
    origin: validation.origin,
    model,
    timeoutMs: settings.timeoutMs,
    apiKey: apiKey && apiKey.length > 0 ? apiKey : null,
  };
}

function endpointPolicy(endpoint: { readonly origin: string; readonly timeoutMs: number }) {
  return {
    service: "text-generation-endpoint",
    allowedOrigins: [endpoint.origin],
    timeoutMs: endpoint.timeoutMs,
    maxRequestBytes: MAX_REQUEST_BYTES,
    maxResponseBytes: MAX_RESPONSE_BYTES,
    maxRedirects: 0,
    maxConcurrent: 2,
    maxQueued: 8,
    allowLoopbackHttp: true,
  } satisfies OutboundHttpPolicy;
}

function endpointHeaders(apiKey: string | null, hasBody: boolean): Record<string, string> {
  return {
    Accept: "application/json",
    ...(hasBody ? { "Content-Type": "application/json" } : {}),
    ...(apiKey ? { Authorization: `Bearer ${apiKey}` } : {}),
  };
}

export function buildChatCompletionsRequest(input: {
  readonly endpoint: ResolvedTextGenerationEndpoint;
  readonly prompt: string;
}): { readonly url: string; readonly body: string; readonly headers: Record<string, string> } {
  return {
    url: `${input.endpoint.baseUrl}/chat/completions`,
    // No response_format: not every OpenAI-compatible server accepts it. The prompt
    // already asks for JSON and the decoder recovers single-field answers.
    body: JSON.stringify({
      model: input.endpoint.model,
      messages: [{ role: "user", content: input.prompt }],
      stream: false,
      temperature: 0.2,
    }),
    headers: endpointHeaders(input.endpoint.apiKey, true),
  };
}

/** Removes reasoning blocks some local models emit before the answer. */
export function stripReasoningBlocks(text: string): string {
  return text.replace(/<think>[\s\S]*?<\/think>/giu, "").trim();
}

export function parseChatCompletionsResponse(value: unknown): string {
  const choices =
    value !== null && typeof value === "object" && "choices" in value
      ? (value as { readonly choices: unknown }).choices
      : undefined;
  const first = Array.isArray(choices) ? (choices[0] as unknown) : undefined;
  const message =
    first !== null && typeof first === "object" && "message" in first
      ? (first as { readonly message: unknown }).message
      : undefined;
  const content =
    message !== null && typeof message === "object" && "content" in message
      ? (message as { readonly content: unknown }).content
      : undefined;
  if (typeof content !== "string") {
    throw new TextGenerationEndpointError("The endpoint returned no message content.");
  }
  const text = stripReasoningBlocks(content);
  if (text.length === 0) {
    throw new TextGenerationEndpointError("The endpoint returned empty output.");
  }
  return text;
}

export function parseModelsResponse(value: unknown): string[] {
  const data =
    value !== null && typeof value === "object" && "data" in value
      ? (value as { readonly data: unknown }).data
      : undefined;
  if (!Array.isArray(data)) {
    throw new TextGenerationEndpointError("The endpoint's /models response has no model list.");
  }
  const ids = data.flatMap((entry: unknown) =>
    entry !== null &&
    typeof entry === "object" &&
    "id" in entry &&
    typeof (entry as { readonly id: unknown }).id === "string"
      ? [(entry as { readonly id: string }).id]
      : [],
  );
  return [...new Set(ids)].toSorted().slice(0, MAX_LISTED_MODELS);
}

function describeFailure(cause: unknown): string {
  if (cause instanceof TextGenerationEndpointError) return cause.message;
  if (cause instanceof OutboundHttpError) {
    if (cause.code === "timeout") return "The endpoint did not answer in time.";
    if (cause.code === "json") return "The endpoint did not return JSON.";
    return `Could not reach the endpoint (${cause.code}).`;
  }
  return "Could not reach the endpoint.";
}

function statusError(status: number): TextGenerationEndpointError {
  if (status === 401 || status === 403) {
    return new TextGenerationEndpointError(
      `The endpoint refused the request (HTTP ${status}). Check the API key.`,
    );
  }
  if (status === 404) {
    return new TextGenerationEndpointError(
      "The endpoint returned HTTP 404. Check the base URL (for Ollama it ends in /v1) and the model name.",
    );
  }
  return new TextGenerationEndpointError(`The endpoint returned HTTP ${status}.`);
}

export async function requestChatCompletion(input: {
  readonly endpoint: ResolvedTextGenerationEndpoint;
  readonly prompt: string;
  readonly signal?: AbortSignal;
}): Promise<string> {
  const request = buildChatCompletionsRequest(input);
  try {
    const response = await outboundHttp.request({
      policy: endpointPolicy(input.endpoint),
      url: request.url,
      method: "POST",
      headers: request.headers,
      body: request.body,
      ...(input.signal ? { signal: input.signal } : {}),
    });
    if (response.status < 200 || response.status >= 300) throw statusError(response.status);
    return parseChatCompletionsResponse(decodeOutboundJson(response, JSON_LIMITS));
  } catch (cause) {
    throw cause instanceof TextGenerationEndpointError
      ? cause
      : new TextGenerationEndpointError(describeFailure(cause), cause);
  }
}

export type TextGenerationEndpointTestResult =
  | { readonly ok: true; readonly models: string[] }
  | { readonly ok: false; readonly models: string[]; readonly error: string };

/** Lists the endpoint's models; used by Settings to check the saved configuration. */
export async function testTextGenerationEndpoint(input: {
  readonly settings: TextGenerationEndpointSettings;
  readonly apiKey: string | null;
}): Promise<TextGenerationEndpointTestResult> {
  const validation = validateEndpointBaseUrl(input.settings.baseUrl);
  if ("error" in validation) return { ok: false, models: [], error: validation.error };
  const endpoint = {
    origin: validation.origin,
    timeoutMs: Math.min(input.settings.timeoutMs, 15_000),
  };
  try {
    const response = await outboundHttp.request({
      policy: endpointPolicy(endpoint),
      url: `${normalizeEndpointBaseUrl(input.settings.baseUrl)}/models`,
      method: "GET",
      headers: endpointHeaders(input.apiKey, false),
    });
    if (response.status < 200 || response.status >= 300) throw statusError(response.status);
    return {
      ok: true,
      models: parseModelsResponse(decodeOutboundJson(response, JSON_LIMITS)),
    };
  } catch (cause) {
    return { ok: false, models: [], error: describeFailure(cause) };
  }
}
