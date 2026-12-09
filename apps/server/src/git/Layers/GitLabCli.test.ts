import { existsSync, readdirSync } from "node:fs";
import { dirname } from "node:path";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import { Effect, Layer } from "effect";
import { afterEach, beforeEach, describe, expect, vi } from "vitest";

vi.mock("../../processRunner", () => ({
  runProcess: vi.fn(),
}));

import { runProcess } from "../../processRunner";
import { GitLabCliError } from "../Errors.ts";
import { GitLabCli } from "../Services/GitLabCli.ts";
import {
  GITLAB_ISSUE_LIST_LIMIT,
  GITLAB_JOBS_MAX_PAGES,
  GITLAB_READ_SLOTS,
  GitLabCliLive,
  normalizeGitLabCliError,
  parseGlabIssue,
  parseGlabIssueList,
  parseGlabMergeRequest,
  parseGlabPipelineJobs,
} from "./GitLabCli.ts";

const mockedRunProcess = vi.mocked(runProcess);
const project = { host: "gitlab.example.com", path: "group/sub/app" };

const processResult = (stdout: string, code = 0) => ({
  stdout,
  stderr: "",
  code,
  signal: null,
  timedOut: false,
});

/** Trimmed from `glab issue list --output json` (GitLab REST issue objects). */
const glabIssueFixture = {
  id: 9001,
  iid: 12,
  project_id: 77,
  title: "  Crash when saving  ",
  description: "Steps:\n\n1. Save\n\n<script>alert(1)</script>",
  state: "opened",
  created_at: "2026-11-01T09:30:00.000+01:00",
  updated_at: "2026-11-02T10:00:00.000Z",
  closed_at: null,
  labels: ["bug", "priority::high"],
  assignees: [
    {
      id: 3,
      username: "dev",
      name: "Dev One",
      avatar_url: "https://secure.gravatar.com/avatar/abc",
      web_url: "https://gitlab.example.com/dev",
    },
  ],
  author: {
    id: 2,
    username: "reporter",
    name: "Reporter",
    avatar_url: "javascript:alert(1)",
    web_url: "https://evil.example.net/reporter",
  },
  user_notes_count: 4,
  web_url: "https://gitlab.example.com/group/sub/app/-/issues/12",
};

beforeEach(() => {
  mockedRunProcess.mockReset();
});

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("parseGlabIssue", () => {
  it("normalizes a GitLab issue and keeps the description as text", () => {
    expect(parseGlabIssue(glabIssueFixture, project)).toEqual({
      number: 12,
      title: "Crash when saving",
      url: "https://gitlab.example.com/group/sub/app/-/issues/12",
      author: { login: "reporter", name: "Reporter", avatarUrl: null, url: null },
      state: "open",
      labels: [
        { name: "bug", color: null },
        { name: "priority::high", color: null },
      ],
      assignees: [
        {
          login: "dev",
          name: "Dev One",
          avatarUrl: "https://secure.gravatar.com/avatar/abc",
          url: "https://gitlab.example.com/dev",
        },
      ],
      commentCount: 4,
      createdAt: "2026-11-01T08:30:00.000Z",
      updatedAt: "2026-11-02T10:00:00.000Z",
      closedAt: null,
      body: "Steps:\n\n1. Save\n\n<script>alert(1)</script>",
    });
  });

  it("falls back to the project's own issue URL when web_url points elsewhere", () => {
    const issue = parseGlabIssue(
      { ...glabIssueFixture, web_url: "https://evil.example.net/x", state: "closed" },
      project,
    );
    expect(issue?.url).toBe("https://gitlab.example.com/group/sub/app/-/issues/12");
    expect(issue?.state).toBe("closed");
  });

  it("drops issues without an iid, title, or creation time", () => {
    expect(parseGlabIssue({ ...glabIssueFixture, iid: 0 }, project)).toBeNull();
    expect(parseGlabIssue({ ...glabIssueFixture, title: " " }, project)).toBeNull();
    expect(parseGlabIssue({ ...glabIssueFixture, created_at: "nope" }, project)).toBeNull();
    expect(parseGlabIssue("not an object", project)).toBeNull();
  });

  it("reads label objects with colors", () => {
    const issue = parseGlabIssue(
      { ...glabIssueFixture, labels: [{ name: "ux", color: "#AABBCC" }, { name: 3 }] },
      project,
    );
    expect(issue?.labels).toEqual([{ name: "ux", color: "AABBCC" }]);
  });
});

describe("parseGlabIssueList", () => {
  it("parses an empty project and marks a full page as truncated", () => {
    expect(parseGlabIssueList("[]\n", project)).toEqual({ issues: [], truncated: false });
    expect(parseGlabIssueList("", project)).toEqual({ issues: [], truncated: false });
    const full = JSON.stringify(
      Array.from({ length: GITLAB_ISSUE_LIST_LIMIT }, (_, index) => ({
        ...glabIssueFixture,
        iid: index + 1,
      })),
    );
    const parsed = parseGlabIssueList(full, project);
    expect(parsed.issues).toHaveLength(GITLAB_ISSUE_LIST_LIMIT);
    expect(parsed.truncated).toBe(true);
  });

  it("rejects output that is not a JSON array", () => {
    expect(() => parseGlabIssueList("No issues match your search", project)).toThrow(
      GitLabCliError,
    );
    expect(() => parseGlabIssueList('{"message":"x"}', project)).toThrow(GitLabCliError);
  });
});

describe("normalizeGitLabCliError", () => {
  it("classifies a missing glab", () => {
    const error = normalizeGitLabCliError(
      "listIssues",
      "gitlab.com",
      new Error("Command not found: glab"),
    );
    expect(error.reason).toBe("not-installed");
  });

  it("classifies a signed-out host from stderr and names the login command", () => {
    const error = normalizeGitLabCliError(
      "listIssues",
      "gitlab.example.com",
      new Error(
        "glab issue list --repo https://gitlab.example.com/group/app failed (code=1, signal=null). GET https://gitlab.example.com/api/v4/projects/group%2Fapp/issues: 401 {message: 401 Unauthorized}",
      ),
    );
    expect(error.reason).toBe("not-authenticated");
    expect(error.detail).toContain("glab auth login --hostname gitlab.example.com");
  });

  it("ignores digits in the command line and keeps only the last stderr line", () => {
    const error = normalizeGitLabCliError(
      "getIssue",
      "gitlab.com",
      new Error(
        "glab issue view 401 --repo https://gitlab.com/acme/app failed (code=1, signal=null). warning: x\nERROR: connection refused",
      ),
    );
    expect(error.reason).toBe("other");
    expect(error.detail).toBe("GitLab CLI failed: connection refused");
  });
});

it.layer(GitLabCliLive.pipe(Layer.provide(NodeServices.layer)))("GitLabCliLive", (it) => {
  it.effect("lists issues through glab with the remote's host", () =>
    Effect.gen(function* () {
      mockedRunProcess.mockResolvedValueOnce(processResult(JSON.stringify([glabIssueFixture])));
      const gitlab = yield* GitLabCli;
      const result = yield* gitlab.listIssues({
        project,
        state: "open",
        sort: "updated",
      });
      assert.strictEqual(result.issues.length, 1);
      const [command, args, options] = mockedRunProcess.mock.calls[0]!;
      assert.strictEqual(command, "glab");
      assert.deepStrictEqual(args, [
        "issue",
        "list",
        "--repo",
        "https://gitlab.example.com/group/sub/app",
        "--output",
        "json",
        "--per-page",
        String(GITLAB_ISSUE_LIST_LIMIT),
        "--order",
        "updated_at",
        "--sort",
        "desc",
      ]);
      assert.strictEqual(options?.env?.GITLAB_HOST, "gitlab.example.com");
      assert.strictEqual(options?.env?.NO_PROMPT, "true");
    }),
  );

  it.effect("isolates issue and auth commands while keeping saved host configuration", () =>
    Effect.gen(function* () {
      const excluded = [
        "API_PROTOCOL",
        "CI_JOB_TOKEN",
        "CLIENT_CERT",
        "CLIENT_KEY",
        "GIT_COMMON_DIR",
        "GIT_DIR",
        "GIT_WORK_TREE",
        "GITLAB_ACCESS_TOKEN",
        "GITLAB_API_HOST",
        "GITLAB_CI",
        "GITLAB_REPO",
        "GITLAB_TOKEN",
        "GLAB_API_PROTOCOL",
        "GLAB_CLIENT_CERT",
        "GLAB_CLIENT_CERT_PASSWORD",
        "GLAB_CLIENT_KEY",
        "GLAB_ENABLE_CI_AUTOLOGIN",
        "JOB_TOKEN",
        "OAUTH_TOKEN",
        "OAUTH2_REFRESH_TOKEN",
        "REFRESH_TOKEN",
      ];
      for (const key of excluded) vi.stubEnv(key, "fixture-only");
      vi.stubEnv("GIT_CEILING_DIRECTORIES", "/fixture/old-ceiling");
      vi.stubEnv("GITLAB_HOST", "gitlab.example.org");
      vi.stubEnv("GLAB_CONFIG_DIR", "/fixture/glab");

      const workdirs: string[] = [];
      mockedRunProcess.mockImplementation(async (_command, args, options) => {
        const cwd = options?.cwd;
        if (cwd === undefined) throw new Error("Missing GitLab CLI working directory");
        expect(readdirSync(cwd)).toEqual([]);
        expect(options?.env?.GIT_CEILING_DIRECTORIES).toBe(dirname(cwd));
        expect(options?.env?.GITLAB_HOST).toBe(project.host);
        expect(options?.env?.GLAB_CONFIG_DIR).toBe("/fixture/glab");
        for (const key of excluded) expect(options?.env?.[key]).toBeUndefined();
        workdirs.push(cwd);
        return processResult(args[1] === "view" ? JSON.stringify(glabIssueFixture) : "[]");
      });
      const gitlab = yield* GitLabCli;
      yield* gitlab.listIssues({ project, state: "open", sort: "updated" });
      yield* gitlab.getIssue({ project, number: 12 });
      yield* gitlab.isAuthenticatedHost({ host: project.host });

      expect(new Set(workdirs).size).toBe(3);
      expect(workdirs.some((cwd) => existsSync(cwd))).toBe(false);
    }),
  );

  it.effect("passes --closed for the closed list", () =>
    Effect.gen(function* () {
      mockedRunProcess.mockResolvedValueOnce(processResult("[]"));
      const gitlab = yield* GitLabCli;
      yield* gitlab.listIssues({ project, state: "closed", sort: "created" });
      const args = mockedRunProcess.mock.calls[0]![1];
      expect(args).toContain("--closed");
      expect(args).toContain("created_at");
    }),
  );

  it.effect("reads one issue and rejects a mismatched iid", () =>
    Effect.gen(function* () {
      const gitlab = yield* GitLabCli;
      mockedRunProcess.mockResolvedValueOnce(processResult(JSON.stringify(glabIssueFixture)));
      const issue = yield* gitlab.getIssue({ project, number: 12 });
      assert.strictEqual(issue.title, "Crash when saving");
      assert.deepStrictEqual(mockedRunProcess.mock.calls[0]![1].slice(0, 3), [
        "issue",
        "view",
        "12",
      ]);

      mockedRunProcess.mockResolvedValueOnce(processResult(JSON.stringify(glabIssueFixture)));
      const error = yield* gitlab.getIssue({ project, number: 13 }).pipe(Effect.flip);
      assert.strictEqual(error.reason, "not-found");
    }),
  );

  it.effect("maps a missing glab to not-installed", () =>
    Effect.gen(function* () {
      mockedRunProcess.mockRejectedValueOnce(new Error("Command not found: glab"));
      const gitlab = yield* GitLabCli;
      const error = yield* gitlab
        .listIssues({ project, state: "open", sort: "updated" })
        .pipe(Effect.flip);
      assert.strictEqual(error.reason, "not-installed");
    }),
  );

  it.effect("reports host authentication from the exit code and never fails", () =>
    Effect.gen(function* () {
      const gitlab = yield* GitLabCli;
      mockedRunProcess.mockResolvedValueOnce(processResult("", 0));
      assert.isTrue(yield* gitlab.isAuthenticatedHost({ host: "git.example.com" }));
      mockedRunProcess.mockResolvedValueOnce(processResult("", 1));
      assert.isFalse(yield* gitlab.isAuthenticatedHost({ host: "git.example.com" }));
      mockedRunProcess.mockRejectedValueOnce(new Error("Command not found: glab"));
      assert.isFalse(yield* gitlab.isAuthenticatedHost({ host: "git.example.com" }));
    }),
  );
});

// ── Merge requests ───────────────────────────────────────────────────

const mrTarget = { host: "gitlab.example.com", projectPath: "group/sub/app", cwd: "/work/repo" };
const encodedProject = "projects/group%2Fsub%2Fapp";

/** Trimmed from the GitLab REST "Get single MR" response (docs.gitlab.com/api/merge_requests). */
const glabMergeRequestFixture = {
  id: 9100,
  iid: 7,
  project_id: 77,
  title: "Add retry to uploads",
  state: "opened",
  draft: false,
  source_branch: "feature/retry",
  target_branch: "main",
  source_project_id: 77,
  target_project_id: 77,
  sha: "d1a2b3c4d5e6f708192a3b4c5d6e7f8091a2b3c4",
  merge_when_pipeline_succeeds: false,
  detailed_merge_status: "mergeable",
  has_conflicts: false,
  web_url: "https://gitlab.example.com/group/sub/app/-/merge_requests/7",
  head_pipeline: { id: 555, iid: 12, status: "running", web_url: "https://x" },
};

/** Trimmed from `GET /projects/:id/pipelines/:pipeline_id/jobs`. */
const glabJobsFixture = [
  {
    id: 1,
    name: "lint",
    status: "success",
    allow_failure: false,
    web_url: "https://gitlab.example.com/group/sub/app/-/jobs/1",
  },
  {
    id: 2,
    name: "test",
    status: "running",
    allow_failure: false,
    web_url: "https://gitlab.example.com/group/sub/app/-/jobs/2",
  },
  {
    id: 3,
    name: "e2e",
    status: "failed",
    allow_failure: false,
    web_url: "https://evil.example.net/jobs/3",
  },
  { id: 4, name: "deploy", status: "manual", allow_failure: true, web_url: null },
  { id: 5, name: "docs", status: "skipped", allow_failure: false },
  { id: 6, name: "flaky", status: "failed", allow_failure: true },
  { id: 7, name: "old", status: "canceled", allow_failure: false },
  { id: 8, name: "later", status: "created", allow_failure: false },
  { id: 9, name: " ", status: "success" },
  { id: 10, name: "mystery", status: "some_future_status" },
];

describe("parseGlabPipelineJobs", () => {
  it("maps GitLab job statuses to check statuses and keeps only same-host links", () => {
    expect(parseGlabPipelineJobs(glabJobsFixture, "gitlab.example.com")).toEqual([
      {
        name: "lint",
        status: "success",
        url: "https://gitlab.example.com/group/sub/app/-/jobs/1",
      },
      {
        name: "test",
        status: "pending",
        url: "https://gitlab.example.com/group/sub/app/-/jobs/2",
      },
      { name: "e2e", status: "failure", url: null },
      { name: "deploy", status: "skipped", url: null },
      { name: "docs", status: "skipped", url: null },
      { name: "flaky", status: "neutral", url: null },
      { name: "old", status: "cancelled", url: null },
      { name: "later", status: "pending", url: null },
      { name: "mystery", status: "pending", url: null },
    ]);
  });

  it("returns nothing for output that is not an array", () => {
    expect(parseGlabPipelineJobs({ message: "x" }, "gitlab.com")).toEqual([]);
  });
});

describe("parseGlabMergeRequest", () => {
  it("normalizes a merge request with a head pipeline", () => {
    const jobs = parseGlabPipelineJobs(glabJobsFixture.slice(0, 2), "gitlab.example.com");
    expect(parseGlabMergeRequest(glabMergeRequestFixture, project, jobs)).toEqual({
      iid: 7,
      url: "https://gitlab.example.com/group/sub/app/-/merge_requests/7",
      title: "Add retry to uploads",
      state: "opened",
      draft: false,
      sourceBranch: "feature/retry",
      targetBranch: "main",
      isCrossProject: false,
      sha: "d1a2b3c4d5e6f708192a3b4c5d6e7f8091a2b3c4",
      detailedMergeStatus: "mergeable",
      hasConflicts: false,
      mergeWhenPipelineSucceeds: false,
      headPipeline: { status: "running", jobs },
    });
  });

  it("has no head pipeline when GitLab reports none", () => {
    const parsed = parseGlabMergeRequest(
      {
        ...glabMergeRequestFixture,
        head_pipeline: null,
        draft: true,
        has_conflicts: true,
        merge_when_pipeline_succeeds: true,
        source_project_id: 90,
        web_url: "https://evil.example.net/mr/7",
      },
      project,
    );
    expect(parsed).toMatchObject({
      headPipeline: null,
      draft: true,
      hasConflicts: true,
      mergeWhenPipelineSucceeds: true,
      isCrossProject: true,
      url: "https://gitlab.example.com/group/sub/app/-/merge_requests/7",
    });
  });

  it("drops merge requests without an iid, title, or known state", () => {
    expect(parseGlabMergeRequest({ ...glabMergeRequestFixture, iid: 0 }, project)).toBeNull();
    expect(parseGlabMergeRequest({ ...glabMergeRequestFixture, title: " " }, project)).toBeNull();
    expect(
      parseGlabMergeRequest({ ...glabMergeRequestFixture, state: "weird" }, project),
    ).toBeNull();
    expect(parseGlabMergeRequest("nope", project)).toBeNull();
  });
});

it.layer(GitLabCliLive.pipe(Layer.provide(NodeServices.layer)))(
  "GitLabCli merge requests",
  (it) => {
    /** Every call must go through argv (never a shell string) and name its host twice. */
    const expectHostScopedArgv = () => {
      for (const [command, args, options] of mockedRunProcess.mock.calls) {
        expect(command).toBe("glab");
        expect(Array.isArray(args)).toBe(true);
        expect(args[0]).toBe("api");
        expect(args.slice(1, 3)).toEqual(["--hostname", mrTarget.host]);
        expect(options?.env?.GITLAB_HOST).toBe(mrTarget.host);
        expect(options?.cwd).not.toBe(mrTarget.cwd);
      }
    };

    it.effect("lists same-project merge requests for a branch", () =>
      Effect.gen(function* () {
        mockedRunProcess.mockResolvedValueOnce(
          processResult(
            JSON.stringify([
              glabMergeRequestFixture,
              { ...glabMergeRequestFixture, iid: 8, source_project_id: 90 },
            ]),
          ),
        );
        const gitlab = yield* GitLabCli;
        const result = yield* gitlab.listMergeRequestsForBranch({
          ...mrTarget,
          sourceBranch: "feature/retry & more",
          state: "opened",
        });
        assert.deepStrictEqual(
          result.map((mr) => mr.iid),
          [7],
        );
        assert.deepStrictEqual(mockedRunProcess.mock.calls[0]![1], [
          "api",
          "--hostname",
          "gitlab.example.com",
          `${encodedProject}/merge_requests?source_branch=feature%2Fretry%20%26%20more&state=opened&order_by=updated_at&sort=desc&per_page=20`,
        ]);
        expectHostScopedArgv();
      }),
    );

    it.effect("asks for every state with state=all", () =>
      Effect.gen(function* () {
        mockedRunProcess.mockResolvedValueOnce(processResult("[]"));
        const gitlab = yield* GitLabCli;
        yield* gitlab.listMergeRequestsForBranch({ ...mrTarget, sourceBranch: "a", state: "all" });
        expect(mockedRunProcess.mock.calls[0]![1][3]).toContain("state=all");
      }),
    );

    it.effect("reads a merge request and its head pipeline jobs", () =>
      Effect.gen(function* () {
        mockedRunProcess
          .mockResolvedValueOnce(processResult(JSON.stringify(glabMergeRequestFixture)))
          .mockResolvedValueOnce(processResult(JSON.stringify(glabJobsFixture.slice(0, 2))))
          .mockResolvedValueOnce(processResult("[]"));
        const gitlab = yield* GitLabCli;
        const mr = yield* gitlab.getMergeRequest({ ...mrTarget, iid: 7 });
        assert.strictEqual(mr.headPipeline?.status, "running");
        assert.deepStrictEqual(
          mr.headPipeline?.jobs.map((job) => job.status),
          ["success", "pending"],
        );
        assert.deepStrictEqual(mockedRunProcess.mock.calls[0]![1], [
          "api",
          "--hostname",
          "gitlab.example.com",
          `${encodedProject}/merge_requests/7`,
        ]);
        assert.deepStrictEqual(mockedRunProcess.mock.calls[1]![1], [
          "api",
          "--hostname",
          "gitlab.example.com",
          `${encodedProject}/pipelines/555/jobs?per_page=100&page=1`,
        ]);
        assert.deepStrictEqual(mockedRunProcess.mock.calls[2]![1], [
          "api",
          "--hostname",
          "gitlab.example.com",
          `${encodedProject}/pipelines/555/bridges?per_page=100`,
        ]);
        expectHostScopedArgv();
      }),
    );

    it.effect("pages through pipeline jobs and reads every page", () =>
      Effect.gen(function* () {
        const page = (offset: number, count: number) =>
          JSON.stringify(
            Array.from({ length: count }, (_, i) => ({
              id: offset + i,
              name: `job-${offset + i}`,
              status: "success",
            })),
          );
        mockedRunProcess
          .mockResolvedValueOnce(processResult(JSON.stringify(glabMergeRequestFixture)))
          .mockResolvedValueOnce(processResult(page(0, 100)))
          .mockResolvedValueOnce(processResult(page(100, 3)))
          .mockResolvedValueOnce(processResult("[]"));
        const gitlab = yield* GitLabCli;
        const mr = yield* gitlab.getMergeRequest({ ...mrTarget, iid: 7 });
        assert.strictEqual(mr.headPipeline?.jobs.length, 103);
        assert.isTrue(mr.headPipeline?.jobs.every((job) => job.status === "success"));
        expect(mockedRunProcess.mock.calls[2]![1][3]).toContain("page=2");
      }),
    );

    it.effect("adds a pending placeholder check when the job page cap is hit", () =>
      Effect.gen(function* () {
        const fullPage = JSON.stringify(
          Array.from({ length: 100 }, (_, i) => ({ id: i, name: `job-${i}`, status: "success" })),
        );
        mockedRunProcess.mockResolvedValueOnce(
          processResult(JSON.stringify(glabMergeRequestFixture)),
        );
        mockedRunProcess.mockImplementation(async (_command, args) =>
          processResult(String(args[3]).includes("/bridges") ? "[]" : fullPage),
        );
        const gitlab = yield* GitLabCli;
        const mr = yield* gitlab.getMergeRequest({ ...mrTarget, iid: 7 });
        // The merge request, every allowed jobs page, then the bridges.
        expect(mockedRunProcess).toHaveBeenCalledTimes(1 + GITLAB_JOBS_MAX_PAGES + 1);
        const jobs = mr.headPipeline!.jobs;
        assert.strictEqual(jobs.length, GITLAB_JOBS_MAX_PAGES * 100 + 1);
        assert.strictEqual(jobs.at(-1)?.status, "pending");
        mockedRunProcess.mockReset();
      }),
    );

    it.effect("reads the pipeline's bridges, so a failed child pipeline shows as failed", () =>
      Effect.gen(function* () {
        mockedRunProcess
          .mockResolvedValueOnce(processResult(JSON.stringify(glabMergeRequestFixture)))
          .mockResolvedValueOnce(
            processResult(JSON.stringify([{ id: 1, name: "build", status: "success" }])),
          )
          .mockResolvedValueOnce(
            processResult(
              JSON.stringify([
                {
                  id: 2,
                  name: "trigger-child",
                  status: "failed",
                  web_url: "https://gitlab.example.com/group/app/-/jobs/2",
                },
              ]),
            ),
          );
        const gitlab = yield* GitLabCli;
        const mr = yield* gitlab.getMergeRequest({ ...mrTarget, iid: 7 });
        assert.deepStrictEqual(mr.headPipeline?.jobs, [
          { name: "build", status: "success", url: null },
          {
            name: "trigger-child",
            status: "failure",
            url: "https://gitlab.example.com/group/app/-/jobs/2",
          },
        ]);
      }),
    );

    it.effect("keeps the merge request status when the bridges read is refused", () =>
      Effect.gen(function* () {
        mockedRunProcess
          .mockResolvedValueOnce(processResult(JSON.stringify(glabMergeRequestFixture)))
          .mockResolvedValueOnce(
            processResult(JSON.stringify([{ id: 1, name: "build", status: "success" }])),
          )
          .mockRejectedValueOnce(
            new Error(
              "glab api x failed (code=1, signal=null). GET https://gitlab.example.com/api/v4/x: 404 {message: 404 Not Found}",
            ),
          );
        const gitlab = yield* GitLabCli;
        const mr = yield* gitlab.getMergeRequest({ ...mrTarget, iid: 7 });
        assert.deepStrictEqual(mr.headPipeline?.jobs, [
          { name: "build", status: "success", url: null },
        ]);
      }),
    );

    it.effect("bounds concurrent reads and leaves writes off the queue", () =>
      Effect.gen(function* () {
        let active = 0;
        let peak = 0;
        mockedRunProcess.mockImplementation(async () => {
          active += 1;
          peak = Math.max(peak, active);
          await new Promise((resolve) => setTimeout(resolve, 5));
          active -= 1;
          return processResult(JSON.stringify({ ...glabMergeRequestFixture, head_pipeline: null }));
        });
        const gitlab = yield* GitLabCli;
        yield* Effect.all(
          Array.from({ length: GITLAB_READ_SLOTS * 3 }, () =>
            gitlab.getMergeRequest({ ...mrTarget, iid: 7 }),
          ),
          { concurrency: "unbounded" },
        );
        assert.strictEqual(peak, GITLAB_READ_SLOTS);

        peak = 0;
        yield* Effect.all(
          Array.from({ length: GITLAB_READ_SLOTS * 2 }, () =>
            gitlab.createMergeRequest({
              ...mrTarget,
              sourceBranch: "a",
              targetBranch: "main",
              title: "t",
              description: "",
              draft: false,
            }),
          ),
          { concurrency: "unbounded" },
        );
        assert.isAbove(peak, GITLAB_READ_SLOTS);
      }),
    );

    it.effect("skips the jobs request when there is no head pipeline", () =>
      Effect.gen(function* () {
        mockedRunProcess.mockResolvedValueOnce(
          processResult(JSON.stringify({ ...glabMergeRequestFixture, head_pipeline: null })),
        );
        const gitlab = yield* GitLabCli;
        const mr = yield* gitlab.getMergeRequest({ ...mrTarget, iid: 7 });
        assert.isNull(mr.headPipeline);
        expect(mockedRunProcess).toHaveBeenCalledTimes(1);
      }),
    );

    it.effect("rejects a response for a different merge request", () =>
      Effect.gen(function* () {
        mockedRunProcess.mockResolvedValueOnce(
          processResult(JSON.stringify(glabMergeRequestFixture)),
        );
        const gitlab = yield* GitLabCli;
        const error = yield* gitlab.getMergeRequest({ ...mrTarget, iid: 9 }).pipe(Effect.flip);
        assert.strictEqual(error.reason, "not-found");
      }),
    );

    it.effect("creates a merge request with a JSON body on stdin and a draft title", () =>
      Effect.gen(function* () {
        mockedRunProcess.mockResolvedValueOnce(
          processResult(JSON.stringify(glabMergeRequestFixture)),
        );
        const gitlab = yield* GitLabCli;
        const mr = yield* gitlab.createMergeRequest({
          ...mrTarget,
          sourceBranch: "feature/retry",
          targetBranch: "main",
          title: "@secret.txt",
          description: "Body with `code` and @mentions",
          draft: true,
        });
        assert.strictEqual(mr.iid, 7);
        const [, args, options] = mockedRunProcess.mock.calls[0]!;
        assert.deepStrictEqual(args, [
          "api",
          "--hostname",
          "gitlab.example.com",
          "--method",
          "POST",
          "--header",
          "Content-Type: application/json",
          `${encodedProject}/merge_requests`,
          "--input",
          "-",
        ]);
        assert.deepStrictEqual(JSON.parse(options!.stdin!), {
          source_branch: "feature/retry",
          target_branch: "main",
          title: "Draft: @secret.txt",
          description: "Body with `code` and @mentions",
        });
        expectHostScopedArgv();
      }),
    );

    it.effect("does not double the draft prefix and leaves non-drafts alone", () =>
      Effect.gen(function* () {
        mockedRunProcess.mockResolvedValue(processResult(JSON.stringify(glabMergeRequestFixture)));
        const gitlab = yield* GitLabCli;
        const base = { ...mrTarget, sourceBranch: "a", targetBranch: "main", description: "" };
        yield* gitlab.createMergeRequest({ ...base, title: "Draft: x", draft: true });
        yield* gitlab.createMergeRequest({ ...base, title: "y", draft: false });
        const titles = mockedRunProcess.mock.calls.map(([, , o]) => JSON.parse(o!.stdin!).title);
        assert.deepStrictEqual(titles, ["Draft: x", "y"]);
      }),
    );

    it.effect("reads the project's merge settings", () =>
      Effect.gen(function* () {
        mockedRunProcess.mockResolvedValueOnce(
          processResult(
            JSON.stringify({
              default_branch: "main",
              merge_method: "rebase_merge",
              squash_option: "default_on",
              forked_from_project: { id: 1 },
            }),
          ),
        );
        const gitlab = yield* GitLabCli;
        const settings = yield* gitlab.getProjectMergeSettings(mrTarget);
        assert.deepStrictEqual(settings, {
          defaultBranch: "main",
          mergeMethod: "rebase_merge",
          squashOption: "default_on",
          isFork: true,
        });
        assert.deepStrictEqual(mockedRunProcess.mock.calls[0]![1], [
          "api",
          "--hostname",
          "gitlab.example.com",
          encodedProject,
        ]);
      }),
    );

    it.effect("merges with the expected sha and reports merged", () =>
      Effect.gen(function* () {
        mockedRunProcess.mockResolvedValueOnce(
          processResult(JSON.stringify({ ...glabMergeRequestFixture, state: "merged" })),
        );
        const gitlab = yield* GitLabCli;
        const result = yield* gitlab.mergeMergeRequest({
          ...mrTarget,
          iid: 7,
          method: "merge",
          sha: glabMergeRequestFixture.sha,
        });
        assert.deepStrictEqual(result, { outcome: "merged" });
        const [, args, options] = mockedRunProcess.mock.calls[0]!;
        assert.deepStrictEqual(args, [
          "api",
          "--hostname",
          "gitlab.example.com",
          "--method",
          "PUT",
          "--header",
          "Content-Type: application/json",
          `${encodedProject}/merge_requests/7/merge`,
          "--input",
          "-",
        ]);
        assert.deepStrictEqual(JSON.parse(options!.stdin!), { sha: glabMergeRequestFixture.sha });
        expectHostScopedArgv();
      }),
    );

    it.effect("maps an HTTP 409 on merge to head-changed", () =>
      Effect.gen(function* () {
        mockedRunProcess.mockRejectedValueOnce(
          new Error(
            "glab api --hostname gitlab.example.com --method PUT projects/group%2Fapp/merge_requests/7/merge --input - failed (code=1, signal=null). PUT https://gitlab.example.com/api/v4/projects/group%2Fapp/merge_requests/7/merge: 409 {message: SHA does not match HEAD of source branch: d1a2b3}",
          ),
        );
        const gitlab = yield* GitLabCli;
        const result = yield* gitlab.mergeMergeRequest({
          ...mrTarget,
          iid: 7,
          method: "merge",
          sha: "d1a2b3",
        });
        assert.deepStrictEqual(result, { outcome: "head-changed" });
      }),
    );

    it.effect("maps a refused auto-merge (405, 406, 422) to native-unavailable", () =>
      Effect.gen(function* () {
        const gitlab = yield* GitLabCli;
        for (const status of [405, 406, 422]) {
          mockedRunProcess.mockRejectedValueOnce(
            new Error(
              `glab api x failed (code=1, signal=null). PUT https://gitlab.example.com/api/v4/x: ${status} {message: Method Not Allowed}`,
            ),
          );
          const result = yield* gitlab.mergeMergeRequest({
            ...mrTarget,
            iid: 7,
            method: "merge",
            whenPipelineSucceeds: true,
          });
          assert.deepStrictEqual(result, { outcome: "native-unavailable" });
        }
      }),
    );

    it.effect("keeps a 405 on a direct merge as an error", () =>
      Effect.gen(function* () {
        mockedRunProcess.mockRejectedValueOnce(
          new Error(
            "glab api x failed (code=1, signal=null). PUT https://gitlab.example.com/api/v4/x: 405 {message: Method Not Allowed}",
          ),
        );
        const gitlab = yield* GitLabCli;
        const error = yield* gitlab
          .mergeMergeRequest({ ...mrTarget, iid: 7, method: "merge" })
          .pipe(Effect.flip);
        assert.strictEqual(error.operation, "mergeMergeRequest");
      }),
    );

    it.effect("squashes and enables auto-merge when the project allows it", () =>
      Effect.gen(function* () {
        mockedRunProcess
          .mockResolvedValueOnce(
            processResult(
              JSON.stringify({
                default_branch: "main",
                merge_method: "merge",
                squash_option: "default_off",
              }),
            ),
          )
          .mockResolvedValueOnce(
            processResult(
              JSON.stringify({ ...glabMergeRequestFixture, merge_when_pipeline_succeeds: true }),
            ),
          );
        const gitlab = yield* GitLabCli;
        const result = yield* gitlab.mergeMergeRequest({
          ...mrTarget,
          iid: 7,
          method: "squash",
          whenPipelineSucceeds: true,
        });
        assert.deepStrictEqual(result, { outcome: "enabled" });
        assert.deepStrictEqual(JSON.parse(mockedRunProcess.mock.calls[1]![2]!.stdin!), {
          squash: true,
          merge_when_pipeline_succeeds: true,
          auto_merge: true,
        });
      }),
    );

    it.effect("returns unsupported for rebase on a merge-commit project without merging", () =>
      Effect.gen(function* () {
        mockedRunProcess.mockResolvedValueOnce(
          processResult(
            JSON.stringify({
              default_branch: "main",
              merge_method: "merge",
              squash_option: "never",
            }),
          ),
        );
        const gitlab = yield* GitLabCli;
        const result = yield* gitlab.mergeMergeRequest({ ...mrTarget, iid: 7, method: "rebase" });
        assert.deepStrictEqual(result, { outcome: "unsupported" });
        expect(mockedRunProcess).toHaveBeenCalledTimes(1);
      }),
    );

    it.effect("returns unsupported for squash when the project never squashes", () =>
      Effect.gen(function* () {
        mockedRunProcess.mockResolvedValueOnce(
          processResult(
            JSON.stringify({ default_branch: "main", merge_method: "ff", squash_option: "never" }),
          ),
        );
        const gitlab = yield* GitLabCli;
        const result = yield* gitlab.mergeMergeRequest({ ...mrTarget, iid: 7, method: "squash" });
        assert.deepStrictEqual(result, { outcome: "unsupported" });
      }),
    );

    it.effect("fails when a successful merge response shows neither a merge nor auto-merge", () =>
      Effect.gen(function* () {
        mockedRunProcess.mockResolvedValueOnce(
          processResult(JSON.stringify(glabMergeRequestFixture)),
        );
        const gitlab = yield* GitLabCli;
        const error = yield* gitlab
          .mergeMergeRequest({ ...mrTarget, iid: 7, method: "merge" })
          .pipe(Effect.flip);
        assert.strictEqual(error.reason, "other");
      }),
    );

    it.effect("cancels auto-merge and treats a nothing-to-cancel 406 as done", () =>
      Effect.gen(function* () {
        mockedRunProcess.mockResolvedValueOnce(
          processResult(JSON.stringify(glabMergeRequestFixture)),
        );
        const gitlab = yield* GitLabCli;
        yield* gitlab.cancelAutoMerge({ ...mrTarget, iid: 7 });
        assert.deepStrictEqual(mockedRunProcess.mock.calls[0]![1], [
          "api",
          "--hostname",
          "gitlab.example.com",
          "--method",
          "POST",
          `${encodedProject}/merge_requests/7/cancel_merge_when_pipeline_succeeds`,
        ]);
        mockedRunProcess.mockRejectedValueOnce(
          new Error(
            "glab api x failed (code=1, signal=null). POST https://gitlab.example.com/api/v4/x: 406 {message: 406 Not Acceptable}",
          ),
        );
        yield* gitlab.cancelAutoMerge({ ...mrTarget, iid: 7 });
      }),
    );

    it.effect("maps a missing glab and a signed-out host on merge request reads", () =>
      Effect.gen(function* () {
        const gitlab = yield* GitLabCli;
        mockedRunProcess.mockRejectedValueOnce(new Error("Command not found: glab"));
        const missing = yield* gitlab.getMergeRequest({ ...mrTarget, iid: 7 }).pipe(Effect.flip);
        assert.strictEqual(missing.reason, "not-installed");
        assert.include(missing.detail, "merge requests");

        mockedRunProcess.mockRejectedValueOnce(
          new Error(
            "glab api x failed (code=1, signal=null). GET https://gitlab.example.com/api/v4/x: 401 {message: 401 Unauthorized}",
          ),
        );
        const signedOut = yield* gitlab.getMergeRequest({ ...mrTarget, iid: 7 }).pipe(Effect.flip);
        assert.strictEqual(signedOut.reason, "not-authenticated");
        assert.include(signedOut.detail, "glab auth login --hostname gitlab.example.com");
      }),
    );
  },
);

// Own layer: the pause is wall-clock state that would leak into the shared layer's later tests.
it.effect("pauses merge request reads after a 429 while writes keep running", () =>
  Effect.gen(function* () {
    mockedRunProcess.mockReset();
    const gitlab = yield* GitLabCli;
    mockedRunProcess.mockRejectedValueOnce(
      new Error(
        "glab api x failed (code=1, signal=null). GET https://gitlab.example.com/api/v4/x: 429 {message: Retry later}",
      ),
    );
    yield* gitlab.getMergeRequest({ ...mrTarget, iid: 7 }).pipe(Effect.flip);
    const paused = yield* gitlab.getProjectMergeSettings(mrTarget).pipe(Effect.flip);
    assert.include(paused.detail, "rate limit");
    expect(mockedRunProcess).toHaveBeenCalledTimes(1);

    mockedRunProcess.mockResolvedValueOnce(processResult(JSON.stringify(glabMergeRequestFixture)));
    yield* gitlab.createMergeRequest({
      ...mrTarget,
      sourceBranch: "a",
      targetBranch: "main",
      title: "t",
      description: "",
      draft: false,
    });
    expect(mockedRunProcess).toHaveBeenCalledTimes(2);
  }).pipe(Effect.provide(GitLabCliLive.pipe(Layer.provide(NodeServices.layer)))),
);

// Own layer, like the 429 test above: the read pause would leak into the shared layer.
it.effect("still fails the read when the bridges read is rate limited", () =>
  Effect.gen(function* () {
    mockedRunProcess.mockReset();
    mockedRunProcess
      .mockResolvedValueOnce(processResult(JSON.stringify(glabMergeRequestFixture)))
      .mockResolvedValueOnce(processResult("[]"))
      .mockRejectedValueOnce(
        new Error(
          "glab api x failed (code=1, signal=null). GET https://gitlab.example.com/api/v4/x: 429 {message: Retry later}",
        ),
      );
    const gitlab = yield* GitLabCli;
    const exit = yield* Effect.exit(gitlab.getMergeRequest({ ...mrTarget, iid: 7 }));
    assert.strictEqual(exit._tag, "Failure");
    const paused = yield* gitlab.getProjectMergeSettings(mrTarget).pipe(Effect.flip);
    assert.include(paused.detail, "rate limit");
  }).pipe(Effect.provide(GitLabCliLive.pipe(Layer.provide(NodeServices.layer)))),
);
