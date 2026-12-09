import { Effect, Exit, Scope } from "effect";
import { afterEach, describe, expect, it } from "vitest";

import type { ExecuteGitInput, GitCoreShape } from "../git/Services/GitCore.ts";
import {
  changeRequestRepositoryFromUrl,
  makeChangeRequestRepositoryResolver,
} from "./resolveChangeRequestRepository.ts";

interface RepoConfig {
  readonly urls?: Readonly<Record<string, string>>;
  readonly branchRemote?: Readonly<Record<string, string>>;
  readonly branchPushRemote?: Readonly<Record<string, string>>;
  readonly pushDefault?: string;
  readonly fail?: boolean;
}

function makeGit(configs: Readonly<Record<string, RepoConfig>>, calls: string[][] = []) {
  return {
    execute: ({ cwd, args }: ExecuteGitInput) => {
      calls.push([cwd, ...args]);
      const config = configs[cwd] ?? {};
      if (args[0] !== "config") throw new Error(`Unexpected git command: ${args.join(" ")}`);
      if (config.fail) {
        return Effect.succeed({ code: 128, stdout: "", stderr: "fatal: not a git repository" });
      }
      const records = [
        ...Object.entries(config.branchRemote ?? {}).map(
          ([branch, remote]) => `branch.${branch}.remote\n${remote}\0`,
        ),
        ...Object.entries(config.branchPushRemote ?? {}).map(
          ([branch, remote]) => `branch.${branch}.pushremote\n${remote}\0`,
        ),
        ...(config.pushDefault ? [`remote.pushdefault\n${config.pushDefault}\0`] : []),
        ...Object.entries(config.urls ?? {}).map(([name, url]) => `remote.${name}.url\n${url}\0`),
      ];
      return Effect.succeed({
        code: records.length > 0 ? 0 : 1,
        stdout: records.join(""),
        stderr: "",
      });
    },
  } as unknown as GitCoreShape;
}

const scopes: Scope.Closeable[] = [];

afterEach(async () => {
  for (const scope of scopes.splice(0)) {
    await Effect.runPromise(Scope.close(scope, Exit.void));
  }
});

function makeResolver(
  configs: Readonly<Record<string, RepoConfig>>,
  signedInHosts: ReadonlyArray<string> = [],
) {
  const authChecks: string[] = [];
  const gitCalls: string[][] = [];
  const scope = Effect.runSync(Scope.make());
  scopes.push(scope);
  const resolver = Effect.runSync(
    makeChangeRequestRepositoryResolver({
      git: makeGit(configs, gitCalls),
      isAuthenticatedHost: (host) =>
        Effect.sync(() => {
          authChecks.push(host);
          return signedInHosts.includes(host);
        }),
    }).pipe(Effect.provideService(Scope.Scope, scope)),
  );
  return { resolve: resolver, authChecks, gitCalls };
}

describe("resolveChangeRequestRepository", () => {
  it("resolves a GitHub origin to github", async () => {
    const { resolve } = makeResolver({
      "/repo": { urls: { origin: "git@github.com:acme/app.git" } },
    });
    await expect(Effect.runPromise(resolve({ cwd: "/repo", branch: "main" }))).resolves.toEqual({
      host: "github",
      nameWithOwner: "acme/app",
      cwd: "/repo",
      remoteName: "origin",
    });
  });

  it("follows the branch's push remote: GitLab origin over a GitHub upstream", async () => {
    const { resolve } = makeResolver({
      "/repo": {
        urls: {
          origin: "https://gitlab.com/group/sub/app.git",
          upstream: "https://github.com/acme/app.git",
        },
        branchRemote: { feature: "origin" },
      },
    });
    await expect(Effect.runPromise(resolve({ cwd: "/repo", branch: "feature" }))).resolves.toEqual({
      host: "gitlab",
      gitlabHost: "gitlab.com",
      projectPath: "group/sub/app",
      cwd: "/repo",
      remoteName: "origin",
    });
  });

  it("prefers pushRemote and pushDefault over the branch's fetch remote", async () => {
    const { resolve } = makeResolver({
      "/a": {
        urls: { origin: "git@gitlab.com:group/app.git", upstream: "git@github.com:acme/app.git" },
        branchRemote: { feature: "upstream" },
        branchPushRemote: { feature: "origin" },
      },
      "/b": {
        urls: { origin: "git@github.com:acme/app.git", mirror: "git@gitlab.com:group/app.git" },
        pushDefault: "mirror",
      },
    });
    const a = await Effect.runPromise(resolve({ cwd: "/a", branch: "feature" }));
    expect(a).toMatchObject({ host: "gitlab", remoteName: "origin" });
    const b = await Effect.runPromise(resolve({ cwd: "/b", branch: "feature" }));
    expect(b).toMatchObject({ host: "gitlab", remoteName: "mirror" });
  });

  it("treats a self-hosted host glab is signed in to as GitLab", async () => {
    const { resolve, authChecks } = makeResolver(
      { "/repo": { urls: { origin: "git@code.example.com:team/app.git" } } },
      ["code.example.com"],
    );
    await expect(Effect.runPromise(resolve({ cwd: "/repo", branch: "main" }))).resolves.toEqual({
      host: "gitlab",
      gitlabHost: "code.example.com",
      projectPath: "team/app",
      cwd: "/repo",
      remoteName: "origin",
    });
    expect(authChecks).toEqual(["code.example.com"]);
  });

  it("leaves unknown hosts, aliases and GitHub Enterprise on the GitHub path", async () => {
    const { resolve } = makeResolver({
      "/ghe": { urls: { origin: "git@github.corp.example.com:acme/app.git" } },
      "/alias": { urls: { origin: "gh:acme/app" } },
    });
    for (const cwd of ["/ghe", "/alias"]) {
      await expect(Effect.runPromise(resolve({ cwd, branch: "main" }))).resolves.toEqual({
        host: "github",
        nameWithOwner: null,
        cwd,
        remoteName: "origin",
      });
    }
  });

  it("falls back to GitHub with no remote or an unreadable config", async () => {
    const { resolve } = makeResolver({ "/none": {}, "/broken": { fail: true } });
    await expect(Effect.runPromise(resolve({ cwd: "/none", branch: "main" }))).resolves.toEqual({
      host: "github",
      nameWithOwner: null,
      cwd: "/none",
      remoteName: null,
    });
    await expect(Effect.runPromise(resolve({ cwd: "/broken", branch: null }))).resolves.toEqual({
      host: "github",
      nameWithOwner: null,
      cwd: "/broken",
      remoteName: null,
    });
  });

  it("caches the host by cwd + remote name, negative answers included", async () => {
    const { resolve, authChecks } = makeResolver({
      "/a": {
        urls: { origin: "git@code.example.com:team/app.git", other: "git@code.example.com:x/y" },
        branchRemote: { second: "other" },
      },
      "/b": { urls: { origin: "git@code.example.com:team/app.git" } },
    });
    await Effect.runPromise(resolve({ cwd: "/a", branch: "main" }));
    await Effect.runPromise(resolve({ cwd: "/a", branch: "main" }));
    expect(authChecks).toHaveLength(1);
    await Effect.runPromise(resolve({ cwd: "/a", branch: "second" }));
    expect(authChecks).toHaveLength(2);
    await Effect.runPromise(resolve({ cwd: "/b", branch: "main" }));
    expect(authChecks).toHaveLength(3);
  });
});

describe("changeRequestRepositoryFromUrl", () => {
  it("reads a GitLab merge request URL", () => {
    expect(
      changeRequestRepositoryFromUrl(
        "https://gitlab.example.com/group/sub/app/-/merge_requests/42",
        "/repo",
      ),
    ).toEqual({
      repository: {
        host: "gitlab",
        gitlabHost: "gitlab.example.com",
        projectPath: "group/sub/app",
        cwd: "/repo",
        remoteName: null,
      },
      reference: 42,
    });
  });

  it("keeps GitHub and unknown URLs as GitHub references", () => {
    const url = "https://github.com/acme/app/pull/12";
    expect(changeRequestRepositoryFromUrl(url, "/repo")).toEqual({
      repository: { host: "github", nameWithOwner: "acme/app", cwd: "/repo", remoteName: null },
      reference: url,
    });
    // A merge-request-shaped URL on a host not known as GitLab stays on the GitHub path.
    const other = "https://code.example.com/team/app/-/merge_requests/3";
    expect(changeRequestRepositoryFromUrl(other, "/repo")).toEqual({
      repository: { host: "github", nameWithOwner: null, cwd: "/repo", remoteName: null },
      reference: other,
    });
  });
});
