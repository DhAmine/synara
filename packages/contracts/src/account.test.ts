import { describe, expect, it } from "vitest";
import { Schema } from "effect";

import {
  ACCOUNT_ENDPOINT_URL_MAX_LENGTH,
  AccountHostEndpoint,
  AccountHost,
  AccountMe,
  AccountProfile,
} from "./account";

const decodeAccountHost = Schema.decodeUnknownSync(AccountHost);
const decodeAccountMe = Schema.decodeUnknownSync(AccountMe);

function hostPayload(overrides: Record<string, unknown> = {}) {
  return {
    id: "host_1",
    environmentId: "env-1",
    name: "My Laptop",
    platform: "darwin",
    kind: "local",
    endpoints: [],
    ownerUserId: "user_1",
    discoverable: true,
    linked: true,
    keyGeneration: 2,
    createdAt: "2026-08-01T00:00:00.000Z",
    lastSeenAt: "2026-08-01T00:00:00.000Z",
    ...overrides,
  };
}

describe("AccountHostEndpoint", () => {
  it("bounds each endpoint URL", () => {
    const prefix = "https://";
    const atLimit = `${prefix}${"a".repeat(ACCOUNT_ENDPOINT_URL_MAX_LENGTH - prefix.length)}`;
    expect(
      Schema.decodeUnknownSync(AccountHostEndpoint)({ url: atLimit, transport: "lan" }).url,
    ).toHaveLength(ACCOUNT_ENDPOINT_URL_MAX_LENGTH);
    expect(() =>
      Schema.decodeUnknownSync(AccountHostEndpoint)({ url: `${atLimit}a`, transport: "lan" }),
    ).toThrow();
  });
});

describe("AccountHost", () => {
  it("requires ownership and link state after the keypair cutover", () => {
    expect(decodeAccountHost(hostPayload())).toMatchObject({
      ownerUserId: "user_1",
      discoverable: true,
      linked: true,
      keyGeneration: 2,
    });
    const { ownerUserId: _omitted, ...withoutOwner } = hostPayload();
    expect(() => decodeAccountHost(withoutOwner)).toThrow();
  });

  it("rejects the retired public endpoint transport", () => {
    expect(() =>
      decodeAccountHost(
        hostPayload({ endpoints: [{ url: "https://relay.example.com", transport: "public" }] }),
      ),
    ).toThrow();
  });
});

describe("AccountMe", () => {
  // Every authorized caller is inside an organization by construction, so a
  // response without one means the server skipped the org resolution entirely.
  it("rejects a caller with no organization", () => {
    expect(() =>
      decodeAccountMe({ id: "user_1", name: "Ada Lovelace", email: "ada@example.com" }),
    ).toThrow();
  });
});

// Optional/null wire semantics keep older profile payloads decodable.
describe("profile theme accent", () => {
  const base = { handle: "ada", displayName: "Ada", avatarColor: "#22c55e" };
  const decode = Schema.decodeUnknownSync(AccountProfile);
  it.each([undefined, null, { light: "#AABBCC", dark: "#123456" }])(
    "accepts the compatible accent value %j",
    (themeAccent) => {
      expect(
        decode({ ...base, ...(themeAccent !== undefined ? { themeAccent } : {}) }).themeAccent,
      ).toEqual(themeAccent);
    },
  );
  it.each([
    { light: "red", dark: "#123456" },
    { light: "#123", dark: "#123456" },
    { light: "#123456" },
    { light: "#123456", dark: "#12345678" },
  ])("rejects invalid accent pairs %j", (themeAccent) => {
    expect(() => decode({ ...base, themeAccent })).toThrow();
  });
});

// Usernames only on the wire: a URL is normalized by the client or the API before decoding.
describe("profile social links", () => {
  const base = { handle: "ada", displayName: "Ada", avatarColor: "#22c55e" };
  const decode = Schema.decodeUnknownSync(AccountProfile);
  it.each([undefined, null, {}, { x: "ada_l", github: "ada-l", youtube: null }])(
    "accepts the links value %j",
    (socialLinks) => {
      expect(
        decode({ ...base, ...(socialLinks !== undefined ? { socialLinks } : {}) }).socialLinks,
      ).toEqual(socialLinks);
    },
  );
  it.each([
    { x: "https://x.com/ada" },
    { github: "-ada" },
    { linkedin: "ab" },
    { threads: "a/b" },
    { x: 42 },
  ])("rejects invalid links %j", (socialLinks) => {
    expect(() => decode({ ...base, socialLinks })).toThrow();
  });
});
