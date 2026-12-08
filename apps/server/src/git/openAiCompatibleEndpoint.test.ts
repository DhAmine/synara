import * as Http from "node:http";
import type { AddressInfo } from "node:net";

import { DEFAULT_SERVER_SETTINGS, type TextGenerationEndpointSettings } from "@synara/contracts";
import { afterEach, describe, expect, it } from "vitest";

import {
  buildChatCompletionsRequest,
  parseChatCompletionsResponse,
  parseModelsResponse,
  requestChatCompletion,
  resolveTextGenerationEndpoint,
  stripReasoningBlocks,
  testTextGenerationEndpoint,
  validateEndpointBaseUrl,
} from "./openAiCompatibleEndpoint.ts";

interface RecordedRequest {
  readonly method: string | undefined;
  readonly url: string | undefined;
  readonly authorization: string | undefined;
  readonly body: string;
}

const servers = new Set<Http.Server>();

afterEach(async () => {
  await Promise.all(
    [...servers].map((server) => new Promise<void>((resolve) => server.close(() => resolve()))),
  );
  servers.clear();
});

async function startServer(
  respond: (request: RecordedRequest) => { readonly status: number; readonly body: unknown },
): Promise<{ readonly baseUrl: string; readonly requests: RecordedRequest[] }> {
  const requests: RecordedRequest[] = [];
  const server = Http.createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on("data", (chunk: Buffer) => chunks.push(chunk));
    req.on("end", () => {
      const recorded = {
        method: req.method,
        url: req.url,
        authorization: req.headers.authorization,
        body: Buffer.concat(chunks).toString("utf8"),
      };
      requests.push(recorded);
      const reply = respond(recorded);
      res.writeHead(reply.status, { "content-type": "application/json" });
      res.end(JSON.stringify(reply.body));
    });
  });
  servers.add(server);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
  const { port } = server.address() as AddressInfo;
  return { baseUrl: `http://127.0.0.1:${port}/v1`, requests };
}

function endpointSettings(
  overrides: Partial<TextGenerationEndpointSettings> = {},
): TextGenerationEndpointSettings {
  return { ...DEFAULT_SERVER_SETTINGS.textGenerationEndpoint, ...overrides };
}

describe("openAiCompatibleEndpoint", () => {
  it("defaults to a disabled Ollama endpoint", () => {
    expect(DEFAULT_SERVER_SETTINGS.textGenerationEndpoint).toEqual({
      enabled: false,
      baseUrl: "http://localhost:11434/v1",
      model: "",
      timeoutMs: 60_000,
      apiKeyConfigured: false,
    });
  });

  it("only resolves an enabled endpoint with a model and an allowed URL", () => {
    expect(resolveTextGenerationEndpoint(endpointSettings({ model: "qwen" }), null)).toBeNull();
    expect(resolveTextGenerationEndpoint(endpointSettings({ enabled: true }), null)).toBeNull();
    expect(
      resolveTextGenerationEndpoint(
        endpointSettings({ enabled: true, model: "qwen", baseUrl: "http://192.168.1.5:11434/v1" }),
        null,
      ),
    ).toBeNull();
    expect(
      resolveTextGenerationEndpoint(
        endpointSettings({ enabled: true, model: " qwen ", baseUrl: "http://localhost:11434/v1/" }),
        "",
      ),
    ).toEqual({
      baseUrl: "http://localhost:11434/v1",
      origin: "http://localhost:11434",
      model: "qwen",
      timeoutMs: 60_000,
      apiKey: null,
    });
  });

  it("accepts HTTPS anywhere and plain HTTP only on loopback", () => {
    expect(validateEndpointBaseUrl("https://gateway.example.com/v1")).toEqual({
      origin: "https://gateway.example.com",
    });
    expect(validateEndpointBaseUrl("http://127.0.0.1:1234/v1")).toEqual({
      origin: "http://127.0.0.1:1234",
    });
    expect(validateEndpointBaseUrl("http://192.168.1.5:11434/v1")).toHaveProperty("error");
    expect(validateEndpointBaseUrl("https://user:pass@example.com/v1")).toHaveProperty("error");
    expect(validateEndpointBaseUrl("https://example.com/v1?x=1")).toHaveProperty("error");
    expect(validateEndpointBaseUrl("")).toHaveProperty("error");
  });

  it("builds a non-streaming chat request under the base path without response_format", () => {
    const request = buildChatCompletionsRequest({
      endpoint: {
        baseUrl: "http://localhost:11434/v1",
        origin: "http://localhost:11434",
        model: "qwen",
        timeoutMs: 1000,
        apiKey: "sk-test",
      },
      prompt: "Write a title",
    });
    expect(request.url).toBe("http://localhost:11434/v1/chat/completions");
    expect(request.headers.Authorization).toBe("Bearer sk-test");
    const body = JSON.parse(request.body) as Record<string, unknown>;
    expect(body).toEqual({
      model: "qwen",
      messages: [{ role: "user", content: "Write a title" }],
      stream: false,
      temperature: 0.2,
    });
    expect(body).not.toHaveProperty("response_format");
  });

  it("parses message content and strips reasoning blocks", () => {
    expect(
      parseChatCompletionsResponse({
        choices: [{ message: { content: '<think>hmm</think>\n{"title":"Fix CI"}' } }],
      }),
    ).toBe('{"title":"Fix CI"}');
    expect(stripReasoningBlocks("<THINK>a</THINK>b")).toBe("b");
    expect(() => parseChatCompletionsResponse({ choices: [] })).toThrow("no message content");
    expect(() =>
      parseChatCompletionsResponse({ choices: [{ message: { content: "<think>x</think>" } }] }),
    ).toThrow("empty output");
  });

  it("parses, dedupes and sorts model ids", () => {
    expect(
      parseModelsResponse({ data: [{ id: "b" }, { id: "a" }, { id: "b" }, { name: "x" }] }),
    ).toEqual(["a", "b"]);
    expect(() => parseModelsResponse({ models: [] })).toThrow("no model list");
  });

  it("posts to the configured endpoint with the API key", async () => {
    const server = await startServer(() => ({
      status: 200,
      body: { choices: [{ message: { content: '{"title":"Local title"}' } }] },
    }));
    const endpoint = resolveTextGenerationEndpoint(
      endpointSettings({ enabled: true, model: "qwen", baseUrl: server.baseUrl }),
      "sk-local",
    );
    if (!endpoint) throw new Error("expected an endpoint");
    await expect(requestChatCompletion({ endpoint, prompt: "hi" })).resolves.toBe(
      '{"title":"Local title"}',
    );
    expect(server.requests).toHaveLength(1);
    expect(server.requests[0]).toMatchObject({
      method: "POST",
      url: "/v1/chat/completions",
      authorization: "Bearer sk-local",
    });
    expect(JSON.parse(server.requests[0]!.body)).toMatchObject({ model: "qwen" });
  });

  it("explains HTTP failures", async () => {
    const server = await startServer(() => ({ status: 401, body: { error: "nope" } }));
    const endpoint = resolveTextGenerationEndpoint(
      endpointSettings({ enabled: true, model: "qwen", baseUrl: server.baseUrl }),
      null,
    );
    if (!endpoint) throw new Error("expected an endpoint");
    await expect(requestChatCompletion({ endpoint, prompt: "hi" })).rejects.toThrow(
      "Check the API key",
    );
  });

  it("tests the connection by listing models", async () => {
    const server = await startServer((request) =>
      request.url === "/v1/models"
        ? { status: 200, body: { object: "list", data: [{ id: "qwen" }, { id: "llama" }] } }
        : { status: 404, body: {} },
    );
    await expect(
      testTextGenerationEndpoint({
        settings: endpointSettings({ baseUrl: server.baseUrl }),
        apiKey: "sk-local",
      }),
    ).resolves.toEqual({ ok: true, models: ["llama", "qwen"] });
    expect(server.requests[0]).toMatchObject({
      method: "GET",
      authorization: "Bearer sk-local",
    });
  });

  it("reports a failed connection test without throwing", async () => {
    const server = await startServer(() => ({ status: 404, body: {} }));
    const result = await testTextGenerationEndpoint({
      settings: endpointSettings({ baseUrl: server.baseUrl }),
      apiKey: null,
    });
    expect(result.ok).toBe(false);
    expect(result).toHaveProperty("error", expect.stringContaining("HTTP 404"));
    await expect(
      testTextGenerationEndpoint({
        settings: endpointSettings({ baseUrl: "http://10.0.0.2/v1" }),
        apiKey: null,
      }),
    ).resolves.toMatchObject({ ok: false, models: [] });
  });
});
