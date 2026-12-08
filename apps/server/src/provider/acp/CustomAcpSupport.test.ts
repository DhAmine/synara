import type * as Acp from "@agentclientprotocol/sdk";
import { Effect } from "effect";
import { describe, expect, it } from "vitest";

import { makeFakeAcpSessionRuntime } from "./testing/fakeAcpSessionRuntime.ts";
import {
  applyCustomAcpModelSelection,
  buildCustomAcpSpawnInput,
  CUSTOM_ACP_DEFAULT_MODEL,
  discoverCustomAcpModels,
} from "./CustomAcpSupport.ts";

const modelConfig: Acp.SessionConfigOption = {
  id: "model",
  category: "model",
  name: "Model",
  type: "select",
  currentValue: "fast",
  options: [
    { value: "fast", name: "Fast" },
    { value: "smart", name: "Smart", description: "Slower, more careful" },
  ],
};

describe("buildCustomAcpSpawnInput", () => {
  it("fails instead of spawning when no command is set", async () => {
    const exit = await Effect.runPromiseExit(buildCustomAcpSpawnInput({ binaryPath: "  " }, "/w"));
    expect(exit._tag).toBe("Failure");
    expect(JSON.stringify(exit)).toContain("No command is set");
  });

  it("passes the command, its arguments, cwd and the agent's environment", async () => {
    const spawn = await Effect.runPromise(
      buildCustomAcpSpawnInput(
        {
          binaryPath: process.execPath,
          args: ["--experimental-acp", "--verbose"],
          environment: { CUSTOM_ACP_TEST_TOKEN: "secret-value" },
        },
        "/work/project",
      ),
    );
    expect(spawn.command).toBe(process.execPath);
    expect(spawn.args).toEqual(["--experimental-acp", "--verbose"]);
    expect(spawn.cwd).toBe("/work/project");
    expect(spawn.env?.CUSTOM_ACP_TEST_TOKEN).toBe("secret-value");
  });

  it("keeps an unresolved command as typed so the spawn reports it missing", async () => {
    const spawn = await Effect.runPromise(
      buildCustomAcpSpawnInput({ binaryPath: "synara-no-such-acp-agent" }, "/w"),
    );
    expect(spawn.command).toBe("synara-no-such-acp-agent");
    expect(spawn.args).toEqual([]);
  });
});

describe("discoverCustomAcpModels", () => {
  it("offers a single default model when the agent advertises none", async () => {
    const result = await Effect.runPromise(discoverCustomAcpModels(makeFakeAcpSessionRuntime()));
    expect(result.models.map((model) => [model.slug, model.name])).toEqual([
      [CUSTOM_ACP_DEFAULT_MODEL, "Agent default"],
    ]);
    expect(result.source).toBe("custom-acp");
  });

  it("lists the models the agent advertises through its config options", async () => {
    const runtime = {
      ...makeFakeAcpSessionRuntime(),
      getConfigOptions: Effect.succeed([modelConfig]),
    };
    const result = await Effect.runPromise(discoverCustomAcpModels(runtime));
    expect(result.models.map((model) => model.slug)).toEqual(["fast", "smart"]);
  });
});

describe("applyCustomAcpModelSelection", () => {
  const run = async (model: string) => {
    const calls: Array<[string, unknown]> = [];
    const runtime = {
      getConfigOptions: Effect.succeed([modelConfig]),
      setConfigOption: (id: string, value: string | boolean) => {
        calls.push([id, value]);
        return Effect.succeed({} as Acp.SetSessionConfigOptionResponse);
      },
    };
    await Effect.runPromise(
      applyCustomAcpModelSelection({ runtime, model, mapError: (context) => context.cause }),
    );
    return calls;
  };

  it("selects an advertised model", async () => {
    expect(await run("smart")).toEqual([["model", "smart"]]);
  });

  it("leaves the agent's choice for the default placeholder and unknown models", async () => {
    expect(await run(CUSTOM_ACP_DEFAULT_MODEL)).toEqual([]);
    expect(await run("not-advertised")).toEqual([]);
  });
});
