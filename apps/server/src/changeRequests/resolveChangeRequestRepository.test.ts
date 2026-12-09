import { Effect, Exit, Scope } from "effect";
import { afterEach, describe, expect, it } from "vitest";

import type { ExecuteGitInput, GitCoreShape } from "../git/Services/GitCore.ts";
import { makeChangeRequestRepositoryResolver } from "./resolveChangeRequestRepository.ts";

interface RepoConfig {
  readonly urls?: Readonly<Record<string, string>>;
  readonly branchRemote?: Readonly<Record<string, string>>;
  readonly branchPushRemote?: Readonly<Record<string, string>>;
  readonly pushDefault?: string;
  readonly fail?: boolean;
  /** Extra raw `key\nvalue\0` records appended after the others (later config wins). */
  readonly raw?: ReadonlyArray<readonly [string, string]>;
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
        ...(config.raw ?? []).map(([key, value]) => `${key}\n${value}\0`),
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
  return {
    resolve: resolver.resolveRepository,
    findGitLabRemote: resolver.findGitLabRemote,
    authChecks,
    gitCalls,
  };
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

  it("reads repeated config keys last-wins, as git does", async () => {
    const { resolve } = makeResolver({
      // A global `remote.pushDefault=origin` overridden locally to the GitLab mirror.
      "/push-default": {
        urls: { origin: "git@github.com:acme/app.git", mirror: "git@gitlab.com:group/app.git" },
        raw: [
          ["remote.pushdefault", "origin"],
          ["remote.pushdefault", "mirror"],
        ],
      },
      // `remote.origin.url` set twice: the later (GitLab) URL is the one git uses.
      "/url": {
        raw: [
          ["remote.origin.url", "git@github.com:acme/app.git"],
          ["remote.origin.url", "git@gitlab.com:group/app.git"],
        ],
      },
    });
    const pushDefault = await Effect.runPromise(resolve({ cwd: "/push-default", branch: "f" }));
    expect(pushDefault).toMatchObject({ host: "gitlab", remoteName: "mirror" });
    const url = await Effect.runPromise(resolve({ cwd: "/url", branch: "f" }));
    expect(url).toMatchObject({ host: "gitlab", projectPath: "group/app", remoteName: "origin" });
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

describe("findGitLabRemote", () => {
  const find = (
    resolver: ReturnType<typeof makeResolver>,
    gitlabHost: string,
    projectPath: string,
    cwd = "/repo",
  ) => Effect.runPromise(resolver.findGitLabRemote({ cwd, gitlabHost, projectPath }));

  it("matches a GitLab push remote when origin is GitHub", async () => {
    const resolver = makeResolver(
      {
        "/repo": {
          urls: {
            origin: "git@github.com:acme/app.git",
            gitlab: "git@code.example.com:group/app.git",
          },
          branchPushRemote: { main: "gitlab" },
        },
      },
      ["code.example.com"],
    );
    // The default-remote resolution says GitHub, which is what used to reject this project.
    expect((await Effect.runPromise(resolver.resolve({ cwd: "/repo", branch: null }))).host).toBe(
      "github",
    );
    expect(await find(resolver, "code.example.com", "Group/App")).toEqual({
      host: "gitlab",
      gitlabHost: "code.example.com",
      projectPath: "group/app",
      cwd: "/repo",
      remoteName: "gitlab",
    });
    expect(resolver.gitCalls.at(-1)?.at(-1)).toBe("^(remote\\.pushdefault|remote\\..*\\.url)$");
  });

  it("rejects another project and an unauthenticated self-hosted host", async () => {
    const resolver = makeResolver({
      "/repo": { urls: { origin: "git@code.example.com:group/app.git" } },
    });
    expect(await find(resolver, "code.example.com", "group/other")).toBeNull();
    // Only the matching remote is classified, and `glab` is not signed in to it.
    expect(await find(resolver, "code.example.com", "group/app")).toBeNull();
    expect(resolver.authChecks).toEqual(["code.example.com"]);
    expect(await find(resolver, "evil.example.net", "group/app")).toBeNull();
    expect(resolver.authChecks).toEqual(["code.example.com"]);
  });

  it("matches a self-hosted web URL with a port only through an HTTPS remote on that port", async () => {
    const https = makeResolver(
      { "/repo": { urls: { origin: "https://code.example.com:8443/group/app.git" } } },
      ["code.example.com:8443"],
    );
    expect((await find(https, "code.example.com:8443", "group/app"))?.remoteName).toBe("origin");
    // An SSH remote carries no web port, so the ported web URL does not match it (documented).
    const ssh = makeResolver(
      { "/repo": { urls: { origin: "ssh://git@code.example.com:2222/group/app.git" } } },
      ["code.example.com"],
    );
    expect(await find(ssh, "code.example.com:8443", "group/app")).toBeNull();
  });
});
