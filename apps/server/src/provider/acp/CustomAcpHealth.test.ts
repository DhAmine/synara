import * as NodeServices from "@effect/platform-node/NodeServices";
import { Effect } from "effect";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { checkCustomAcpProviderStatus } from "./CustomAcpHealth.ts";
import type { CustomAcpRuntimeSettings } from "./CustomAcpSupport.ts";

// A minimal ACP agent: answers `initialize` and nothing else.
const FAKE_AGENT = `
const readline = require("node:readline");
const rl = readline.createInterface({ input: process.stdin });
rl.on("line", (line) => {
  let message;
  try { message = JSON.parse(line); } catch { return; }
  if (message.method === "initialize") {
    process.stdout.write(JSON.stringify({
      jsonrpc: "2.0",
      id: message.id,
      result: {
        protocolVersion: 1,
        agentCapabilities: {},
        authMethods: [],
        agentInfo: { name: "Fake Agent", version: "9.9.9" },
      },
    }) + "\\n");
  }
});
`;

let workDir: string;
let agentScript: string;

beforeAll(() => {
  workDir = mkdtempSync(join(tmpdir(), "synara-custom-acp-health-"));
  agentScript = join(workDir, "fake-agent.cjs");
  writeFileSync(agentScript, FAKE_AGENT);
});

afterAll(() => {
  rmSync(workDir, { recursive: true, force: true });
});

const check = (settings: CustomAcpRuntimeSettings, timeoutMs = 10_000) =>
  Effect.runPromise(
    checkCustomAcpProviderStatus({ settings, cwd: workDir, timeoutMs }).pipe(
      Effect.provide(NodeServices.layer),
    ),
  );

describe("checkCustomAcpProviderStatus", () => {
  it("reports an unconfigured agent without spawning anything", async () => {
    const status = await check({});
    expect(status).toMatchObject({ status: "error", available: false, installed: false });
    expect(status.message).toContain("No command is set");
  });

  it("names the command when it is not installed", async () => {
    const status = await check({ binaryPath: join(workDir, "synara-no-such-acp-agent") });
    expect(status).toMatchObject({ status: "error", available: false, installed: false });
    expect(status.message).toContain("was not found");
    expect(status.message).toContain("synara-no-such-acp-agent");
    const onPath = await check({ binaryPath: "synara-no-such-acp-agent-on-path" });
    expect(onPath).toMatchObject({ status: "error", installed: false });
  });

  it("is ready once the agent answers the ACP initialize handshake", async () => {
    const status = await check({ binaryPath: process.execPath, args: [agentScript] });
    expect(status).toMatchObject({ status: "ready", available: true, version: "9.9.9" });
    expect(status.message).toBe("Fake Agent answered the ACP handshake.");
  });

  it("reports an agent that never answers the handshake", async () => {
    const status = await check(
      { binaryPath: process.execPath, args: ["-e", "setInterval(() => {}, 1000)"] },
      1_000,
    );
    expect(status).toMatchObject({ status: "error", available: false });
    expect(status.message).toContain("did not answer the ACP handshake");
  });
});
