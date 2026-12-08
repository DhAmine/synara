import { describe, expect, it } from "vitest";

import { accountInitial } from "./accountLogic";

describe("accountInitial", () => {
  it("uppercases the first grapheme and falls back for blank names", () => {
    expect(accountInitial("  ada")).toBe("A");
    expect(accountInitial("")).toBe("?");
  });
});
