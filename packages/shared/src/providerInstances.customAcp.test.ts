// FILE: providerInstances.customAcp.test.ts
// Purpose: Custom ACP agent settings decode, routing, and launch options.
// Layer: Shared runtime utility tests

import { describe, expect, it } from "vitest";
import { DEFAULT_SERVER_SETTINGS, ProviderInstanceId, ServerSettings } from "@synara/contracts";
import { Schema } from "effect";

import {
  inferLegacyProviderKindFromInstanceId,
  providerStartOptionsFromInstance,
  resolveProviderInstance,
} from "./providerInstances";

const decodeServerSettings = Schema.decodeUnknownSync(ServerSettings);

describe("custom ACP agent settings", () => {
  it("decodes persisted settings that predate the custom agent as disabled and unconfigured", () => {
    const decoded = decodeServerSettings({ providers: { codex: { binaryPath: "codex" } } });
    expect(decoded.providers.customAcp).toMatchObject({
      enabled: false,
      binaryPath: "",
      args: [],
    });
    expect(DEFAULT_SERVER_SETTINGS.providers.customAcp.enabled).toBe(false);
  });

  it("launches the default agent with its command and arguments", () => {
    const resolved = resolveProviderInstance(
      {
        ...DEFAULT_SERVER_SETTINGS,
        providers: {
          ...DEFAULT_SERVER_SETTINGS.providers,
          customAcp: {
            ...DEFAULT_SERVER_SETTINGS.providers.customAcp,
            enabled: true,
            binaryPath: " gemini ",
            args: ["--experimental-acp"],
          },
        },
      },
      { provider: "customAcp" },
    );
    expect(resolved?.enabled).toBe(true);
    expect(providerStartOptionsFromInstance(resolved!)?.customAcp).toMatchObject({
      binaryPath: "gemini",
      args: ["--experimental-acp"],
    });
  });

  it("keeps each extra agent's own command, arguments and environment", () => {
    const resolved = resolveProviderInstance(
      {
        ...DEFAULT_SERVER_SETTINGS,
        providerInstances: {
          customAcp_goose: {
            driver: "customAcp",
            displayName: "Goose",
            enabled: true,
            environment: [{ name: "GOOSE_PROVIDER", value: "anthropic", sensitive: false }],
            config: { binaryPath: "goose", args: ["acp", 7] },
          },
        },
      },
      { provider: "customAcp", instanceId: ProviderInstanceId.makeUnsafe("customAcp_goose") },
    );
    expect(resolved).not.toBeNull();
    const options = providerStartOptionsFromInstance(resolved!)?.customAcp;
    expect(options?.binaryPath).toBe("goose");
    expect(options?.args).toEqual(["acp"]);
    expect(options?.environment).toMatchObject({ GOOSE_PROVIDER: "anthropic" });
  });

  it("routes custom agent ids to the custom driver even when named after a built-in", () => {
    expect(inferLegacyProviderKindFromInstanceId("customAcp_gemini")).toBe("customAcp");
    expect(inferLegacyProviderKindFromInstanceId("customacp_codex")).toBe("customAcp");
    expect(inferLegacyProviderKindFromInstanceId("codex_work")).toBe("codex");
  });
});
