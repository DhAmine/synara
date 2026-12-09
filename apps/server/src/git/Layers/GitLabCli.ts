// Runs glab commands for repository issues and merge requests using host-scoped saved authentication.
import { delimiter, dirname } from "node:path";
import type { GitPullRequestCheck, PullRequestActor, PullRequestLabel } from "@synara/contracts";
import { gitlabProjectWebUrl, type GitLabProjectRef } from "@synara/shared/gitlabRepository";
import { Effect, FileSystem, Layer, Semaphore } from "effect";

import { runProcess } from "../../processRunner";
import { GitLabCliError } from "../Errors.ts";
import {
  GitLabCli,
  type GitLabCliShape,
  type GitLabIssueData,
  type GitLabIssueList,
  type GitLabMergeRequest,
  type GitLabProjectMergeSettings,
  type GitLabProjectTarget,
} from "../Services/GitLabCli.ts";

const DEFAULT_TIMEOUT_MS = 30_000;
const AUTH_STATUS_TIMEOUT_MS = 10_000;
/** GitLab's largest page. One page is enough for a read-only browser; the UI says when more exist. */
export const GITLAB_ISSUE_LIST_LIMIT = 100;
const GITLAB_ISSUE_LIST_MAX_BYTES = 16 * 1024 * 1024;
const MAX_ERROR_LINE_LENGTH = 300;
/** Concurrent GitLab reads across the server, like the GitHub read queue. Writes bypass it. */
export const GITLAB_READ_SLOTS = 6;
const GITLAB_RATE_LIMIT_PAUSE_MS = 60_000;
const GITLAB_JOBS_PAGE_SIZE = 100;
/** Pages of pipeline jobs to read (500 jobs). Past it the check list is marked incomplete. */
export const GITLAB_JOBS_MAX_PAGES = 5;
const TRUNCATED_JOBS_CHECK: GitPullRequestCheck = {
  name: `Pipeline has more than ${GITLAB_JOBS_PAGE_SIZE * GITLAB_JOBS_MAX_PAGES} jobs; not all are shown`,
  status: "pending",
  url: null,
};
const GLAB_ENV_OVERRIDES = new Set([
  "API_PROTOCOL",
  "CA_CERT",
  "CI_JOB_TOKEN",
  "CLIENT_CERT",
  "CLIENT_KEY",
  "GIT_CEILING_DIRECTORIES",
  "GIT_COMMON_DIR",
  "GIT_DIR",
  "GIT_DISCOVERY_ACROSS_FILESYSTEM",
  "GIT_WORK_TREE",
  "GITLAB_ACCESS_TOKEN",
  "GITLAB_API_HOST",
  "GITLAB_CI",
  "GITLAB_CLIENT_ID",
  "GITLAB_HOST",
  "GITLAB_REPO",
  "GITLAB_TOKEN",
  "GITLAB_URI",
  "GLAB_API_PROTOCOL",
  "GLAB_CA_CERT",
  "GLAB_CLIENT_CERT",
  "GLAB_CLIENT_CERT_PASSWORD",
  "GLAB_CLIENT_KEY",
  "GLAB_ENABLE_CI_AUTOLOGIN",
  "GLAB_IS_OAUTH2",
  "GLAB_NO_PROMPT",
  "GLAB_PROXY",
  "GLAB_SKIP_TLS_VERIFY",
  "GL_HOST",
  "JOB_TOKEN",
  "NO_COLOR",
  "NO_PROMPT",
  "OAUTH_TOKEN",
  "OAUTH2_EXPIRY_DATE",
  "OAUTH2_REFRESH_TOKEN",
  "REFRESH_TOKEN",
  "SKIP_TLS_VERIFY",
]);

// ── Parsing untrusted `glab` JSON ────────────────────────────────────

function asRecord(value: unknown): Record<string, unknown> | null {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function nonEmptyString(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

function isoDate(value: unknown): string | null {
  const text = nonEmptyString(value);
  if (!text) return null;
  const time = Date.parse(text);
  return Number.isFinite(time) ? new Date(time).toISOString() : null;
}

/** Only absolute http(s) links on the project's own host are kept, so `glab` output cannot point
 * the "Open in GitLab" button anywhere else. */
function sameHostWebUrl(value: unknown, host: string): string | null {
  const text = nonEmptyString(value);
  if (!text) return null;
  try {
    const url = new URL(text);
    if (url.protocol !== "https:" && url.protocol !== "http:") return null;
    if (url.username || url.password) return null;
    return url.host.toLowerCase() === host || url.hostname.toLowerCase() === host
      ? url.toString()
      : null;
  } catch {
    return null;
  }
}

function httpsUrl(value: unknown): string | null {
  const text = nonEmptyString(value);
  if (!text) return null;
  try {
    const url = new URL(text);
    return url.protocol === "https:" || url.protocol === "http:" ? url.toString() : null;
  } catch {
    return null;
  }
}

function parseActor(value: unknown, host: string): PullRequestActor | null {
  const record = asRecord(value);
  const login = nonEmptyString(record?.username);
  if (!record || !login) return null;
  return {
    login,
    name: nonEmptyString(record.name),
    avatarUrl: httpsUrl(record.avatar_url),
    url: sameHostWebUrl(record.web_url, host),
  };
}

function parseLabel(value: unknown): PullRequestLabel | null {
  const name = nonEmptyString(value) ?? nonEmptyString(asRecord(value)?.name);
  if (!name) return null;
  const color = /^#?([0-9a-f]{6})$/i.exec(nonEmptyString(asRecord(value)?.color) ?? "")?.[1];
  return { name, color: color ?? null };
}

function parseList<T>(value: unknown, parse: (item: unknown) => T | null): T[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((item) => {
    const parsed = parse(item);
    return parsed === null ? [] : [parsed];
  });
}

/** Normalize one GitLab API issue object from `glab ... --output json`; null when unusable. */
export function parseGlabIssue(value: unknown, project: GitLabProjectRef): GitLabIssueData | null {
  const record = asRecord(value);
  if (!record) return null;
  const number = record.iid;
  if (typeof number !== "number" || !Number.isSafeInteger(number) || number <= 0) return null;
  const title = nonEmptyString(record.title);
  const createdAt = isoDate(record.created_at);
  if (!title || !createdAt) return null;
  const notes = record.user_notes_count;
  return {
    number,
    title,
    url:
      sameHostWebUrl(record.web_url, project.host) ??
      `${gitlabProjectWebUrl(project)}/-/issues/${number}`,
    author: parseActor(record.author, project.host),
    // GitLab says "opened"; "locked" issues are still open.
    state: record.state === "closed" ? "closed" : "open",
    labels: parseList(record.labels, parseLabel),
    assignees: parseList(record.assignees, (item) => parseActor(item, project.host)),
    commentCount: typeof notes === "number" && Number.isSafeInteger(notes) && notes > 0 ? notes : 0,
    createdAt,
    updatedAt: isoDate(record.updated_at) ?? createdAt,
    closedAt: isoDate(record.closed_at),
    body: typeof record.description === "string" ? record.description : "",
  };
}

function positiveInt(value: unknown): number | null {
  return typeof value === "number" && Number.isSafeInteger(value) && value > 0 ? value : null;
}

const MERGE_REQUEST_STATES = new Set(["opened", "closed", "merged", "locked"]);

/** GitLab job status to a check status. `failed` with `allow_failure` is a warning, not a failure. */
function jobCheckStatus(status: unknown, allowFailure: boolean): GitPullRequestCheck["status"] {
  switch (status) {
    case "success":
      return "success";
    case "failed":
      return allowFailure ? "neutral" : "failure";
    case "skipped":
    case "manual":
      return "skipped";
    case "canceled":
    case "canceling":
      return "cancelled";
    case "created":
    case "waiting_for_resource":
    case "preparing":
    case "pending":
    case "running":
    case "scheduled":
      return "pending";
    default:
      // An unknown status is not proof of success, so keep it from reading as passed.
      return "pending";
  }
}

/** Normalize the jobs of one pipeline into check rows. Anything unreadable is dropped. */
export function parseGlabPipelineJobs(value: unknown, host: string): GitPullRequestCheck[] {
  return parseList(value, (item) => {
    const record = asRecord(item);
    const name = nonEmptyString(record?.name);
    if (!record || !name) return null;
    return {
      name,
      status: jobCheckStatus(record.status, record.allow_failure === true),
      url: sameHostWebUrl(record.web_url, host),
    };
  });
}

/** Normalize one GitLab API merge request object; null when unusable. `jobs` belong to its head
 * pipeline and are fetched separately, so a branch listing passes none. */
export function parseGlabMergeRequest(
  value: unknown,
  project: GitLabProjectRef,
  jobs: ReadonlyArray<GitPullRequestCheck> = [],
): GitLabMergeRequest | null {
  const record = asRecord(value);
  if (!record) return null;
  const iid = positiveInt(record.iid);
  const title = nonEmptyString(record.title);
  const sourceBranch = nonEmptyString(record.source_branch);
  const targetBranch = nonEmptyString(record.target_branch);
  const state = typeof record.state === "string" ? record.state : "";
  if (!iid || !title || !sourceBranch || !targetBranch || !MERGE_REQUEST_STATES.has(state)) {
    return null;
  }
  const pipeline = asRecord(record.head_pipeline);
  const pipelineStatus = nonEmptyString(pipeline?.status);
  const sourceProjectId = positiveInt(record.source_project_id);
  const targetProjectId = positiveInt(record.target_project_id);
  const updatedAt = isoDate(record.updated_at);
  return {
    iid,
    url:
      sameHostWebUrl(record.web_url, project.host) ??
      `${gitlabProjectWebUrl(project)}/-/merge_requests/${iid}`,
    title,
    state: state as GitLabMergeRequest["state"],
    draft: record.draft === true || record.work_in_progress === true,
    sourceBranch,
    targetBranch,
    isCrossProject:
      sourceProjectId !== null && targetProjectId !== null && sourceProjectId !== targetProjectId,
    sha: nonEmptyString(record.sha),
    detailedMergeStatus: nonEmptyString(record.detailed_merge_status),
    hasConflicts: record.has_conflicts === true,
    mergeWhenPipelineSucceeds:
      record.merge_when_pipeline_succeeds === true || record.auto_merge_enabled === true,
    headPipeline: pipelineStatus ? { status: pipelineStatus, jobs } : null,
    ...(updatedAt ? { updatedAt } : {}),
  };
}

function parseJson(stdout: string, operation: string, host: string): unknown {
  try {
    return JSON.parse(stdout);
  } catch (cause) {
    throw new GitLabCliError({
      operation,
      host,
      detail: "GitLab CLI returned output Synara could not read. Update `glab` and retry.",
      reason: "other",
      cause,
    });
  }
}

export function parseGlabIssueList(stdout: string, project: GitLabProjectRef): GitLabIssueList {
  const parsed = stdout.trim().length === 0 ? [] : parseJson(stdout, "listIssues", project.host);
  if (!Array.isArray(parsed)) {
    throw new GitLabCliError({
      operation: "listIssues",
      host: project.host,
      detail: "GitLab CLI returned output Synara could not read. Update `glab` and retry.",
      reason: "other",
    });
  }
  return {
    issues: parseList(parsed, (item) => parseGlabIssue(item, project)),
    truncated: parsed.length >= GITLAB_ISSUE_LIST_LIMIT,
  };
}

// ── Errors ───────────────────────────────────────────────────────────

/** The stderr of a failed `glab` run, without the command line `runProcess` puts first. */
function failureOutput(message: string): { readonly stderr: string; readonly timedOut: boolean } {
  const exit = /(failed \(code=[^)]*\)|timed out)\.\s*([\s\S]*)$/.exec(message);
  if (!exit) return { stderr: message, timedOut: false };
  return { stderr: exit[2] ?? "", timedOut: exit[1] === "timed out" };
}

/** Short reason for the UI: the last stderr line, never the command line. */
function stderrSummary(stderr: string): string {
  const lines = stderr
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0);
  const line = (lines.at(-1) ?? "").replace(/^(?:glab:\s*)?(?:error:\s*)?/i, "");
  return line.length > MAX_ERROR_LINE_LENGTH
    ? `${line.slice(0, MAX_ERROR_LINE_LENGTH - 3)}...`
    : line;
}

/** Operations whose failures should talk about merge requests instead of issues. */
const MERGE_REQUEST_OPERATIONS = new Set([
  "listMergeRequestsForBranch",
  "getMergeRequest",
  "createMergeRequest",
  "getProjectMergeSettings",
  "mergeMergeRequest",
  "cancelAutoMerge",
]);

/** The HTTP status `glab api` printed on stderr, such as `PUT https://host/api/v4/...: 409 {...}`. */
function glabHttpStatus(error: unknown): number | null {
  const message = error instanceof Error ? error.message : "";
  const match = /(?:^|[\s:])([45]\d\d)(?=[\s:{]|$)/.exec(failureOutput(message).stderr);
  return match ? Number(match[1]) : null;
}

export function normalizeGitLabCliError(
  operation: string,
  host: string,
  error: unknown,
): GitLabCliError {
  if (error instanceof GitLabCliError) return error;
  const message = error instanceof Error ? error.message : "";
  if (message.includes("Command not found: glab")) {
    return new GitLabCliError({
      operation,
      host,
      detail: MERGE_REQUEST_OPERATIONS.has(operation)
        ? "GitLab CLI (`glab`) is required to work with GitLab merge requests. Install it, then retry."
        : "GitLab CLI (`glab`) is required to list GitLab issues. Install it, then retry.",
      reason: "not-installed",
      cause: error,
    });
  }
  // Classify on stderr only: the command line holds the project path and issue number.
  const { stderr, timedOut } = failureOutput(message);
  const lower = stderr.toLowerCase();
  if (
    lower.includes("401") ||
    lower.includes("unauthorized") ||
    lower.includes("glab auth login") ||
    lower.includes("not authenticated") ||
    lower.includes("no token") ||
    lower.includes("token is invalid") ||
    lower.includes("invalid_token")
  ) {
    return new GitLabCliError({
      operation,
      host,
      detail: `GitLab CLI is not signed in to ${host}. Run \`glab auth login --hostname ${host}\`, then retry.`,
      reason: "not-authenticated",
      cause: error,
    });
  }
  if (lower.includes("404") || lower.includes("not found")) {
    return new GitLabCliError({
      operation,
      host,
      detail: MERGE_REQUEST_OPERATIONS.has(operation)
        ? `GitLab project or merge request not found on ${host}, or this account cannot see it.`
        : `GitLab project or issue not found on ${host}, or this account cannot see it.`,
      reason: "not-found",
      cause: error,
    });
  }
  const summary = timedOut ? "glab timed out." : stderrSummary(stderr);
  return new GitLabCliError({
    operation,
    host,
    detail: summary.length > 0 ? `GitLab CLI failed: ${summary}` : "GitLab CLI failed.",
    reason: "other",
    cause: error,
  });
}

function projectOf(target: GitLabProjectTarget): GitLabProjectRef {
  return { host: target.host, path: target.projectPath };
}

// ── Layer ────────────────────────────────────────────────────────────

function glabProcessOptions(
  cwd: string,
  ceiling: string,
  host: string,
  signal: AbortSignal,
  timeoutMs: number,
) {
  // Keep the user's global glab configuration and keyring while excluding overrides for any host.
  const env = Object.fromEntries(
    Object.entries(process.env).filter(([key]) => !GLAB_ENV_OVERRIDES.has(key.toUpperCase())),
  );
  return {
    cwd,
    timeoutMs,
    signal,
    env: {
      ...env,
      GIT_CEILING_DIRECTORIES: ceiling,
      GITLAB_HOST: host,
      GLAB_NO_PROMPT: "true",
      NO_PROMPT: "true",
      NO_COLOR: "1",
    },
  };
}

export const makeGitLabCli = Effect.gen(function* () {
  const fileSystem = yield* FileSystem.FileSystem;

  const runGlab = <A>(
    operation: string,
    host: string,
    timeoutMs: number,
    run: (options: ReturnType<typeof glabProcessOptions>) => Promise<A>,
  ) =>
    Effect.scoped(
      Effect.gen(function* () {
        // glab also reads repository-local settings. Keep Git discovery in a fresh directory
        // even when the system's temporary directory is inside a repository.
        const cwd = yield* fileSystem.makeTempDirectoryScoped({ prefix: "synara-glab-" }).pipe(
          Effect.flatMap(fileSystem.realPath),
          Effect.mapError(
            (cause) =>
              new GitLabCliError({
                operation,
                host,
                detail: "GitLab CLI could not start in an isolated directory.",
                reason: "other",
                cause,
              }),
          ),
        );
        const ceiling = dirname(cwd);
        // Git reads a delimited list and cannot represent a ceiling containing that delimiter.
        if (ceiling.includes(delimiter)) {
          return yield* new GitLabCliError({
            operation,
            host,
            detail: "GitLab CLI could not start in an isolated directory.",
            reason: "other",
          });
        }
        return yield* Effect.tryPromise({
          try: (signal) => run(glabProcessOptions(cwd, ceiling, host, signal, timeoutMs)),
          catch: (error) => normalizeGitLabCliError(operation, host, error),
        });
      }),
    );

  // One bounded queue for every background read, and a pause after GitLab says 429 so reads
  // stop prolonging the limit. Writes never go through it.
  const readSlots = Semaphore.makeUnsafe(GITLAB_READ_SLOTS);
  const pausedUntilByHost = new Map<string, number>();
  const withRead = <A>(
    operation: string,
    host: string,
    effect: Effect.Effect<A, GitLabCliError>,
  ): Effect.Effect<A, GitLabCliError> => {
    const failWhilePaused = Effect.suspend(() =>
      (pausedUntilByHost.get(host) ?? 0) > Date.now()
        ? Effect.fail(
            new GitLabCliError({
              operation,
              host,
              detail: `GitLab rate limit reached on ${host}. Synara will retry after the limit resets.`,
              reason: "other",
            }),
          )
        : Effect.void,
    );
    return failWhilePaused.pipe(
      Effect.andThen(
        readSlots.withPermits(1)(
          // Checked again once a slot is free: a read queued before the limit hit must not run.
          failWhilePaused.pipe(
            Effect.andThen(
              effect.pipe(
                Effect.tapError((error) =>
                  Effect.sync(() => {
                    if (glabHttpStatus(error.cause) === 429) {
                      pausedUntilByHost.set(host, Date.now() + GITLAB_RATE_LIMIT_PAUSE_MS);
                    }
                  }),
                ),
              ),
            ),
          ),
        ),
      ),
    );
  };
  const runGlabRead = <A>(
    operation: string,
    host: string,
    timeoutMs: number,
    run: (options: ReturnType<typeof glabProcessOptions>) => Promise<A>,
  ) => withRead(operation, host, runGlab(operation, host, timeoutMs, run));

  const listIssues: GitLabCliShape["listIssues"] = (input) =>
    runGlabRead("listIssues", input.project.host, DEFAULT_TIMEOUT_MS, async (options) => {
      const args = [
        "issue",
        "list",
        "--repo",
        gitlabProjectWebUrl(input.project),
        "--output",
        "json",
        "--per-page",
        String(GITLAB_ISSUE_LIST_LIMIT),
        "--order",
        input.sort === "created" ? "created_at" : "updated_at",
        "--sort",
        "desc",
        ...(input.state === "closed" ? ["--closed"] : []),
      ];
      const result = await runProcess("glab", args, {
        ...options,
        maxBufferBytes: GITLAB_ISSUE_LIST_MAX_BYTES,
      });
      return parseGlabIssueList(result.stdout, input.project);
    });

  const getIssue: GitLabCliShape["getIssue"] = (input) =>
    runGlabRead("getIssue", input.project.host, DEFAULT_TIMEOUT_MS, async (options) => {
      const args = [
        "issue",
        "view",
        String(input.number),
        "--repo",
        gitlabProjectWebUrl(input.project),
        "--output",
        "json",
      ];
      const result = await runProcess("glab", args, options);
      const issue = parseGlabIssue(
        parseJson(result.stdout, "getIssue", input.project.host),
        input.project,
      );
      if (!issue || issue.number !== input.number) {
        throw new GitLabCliError({
          operation: "getIssue",
          host: input.project.host,
          detail: `GitLab issue #${input.number} could not be read.`,
          reason: "not-found",
        });
      }
      return issue;
    });

  const isAuthenticatedHost: GitLabCliShape["isAuthenticatedHost"] = (input) =>
    runGlab("isAuthenticatedHost", input.host, AUTH_STATUS_TIMEOUT_MS, async (options) => {
      const result = await runProcess("glab", ["auth", "status", "--hostname", input.host], {
        ...options,
        allowNonZeroExit: true,
      });
      return result.code === 0 && !result.timedOut;
    }).pipe(Effect.catch(() => Effect.succeed(false)));

  // ── Merge requests ───────────────────────────────────────────────

  /** One `glab api` call. The project path is URL-encoded as a single path segment, the host is
   * named explicitly, and a write body travels on stdin so no value is ever parsed as a `glab`
   * field (`-F` would read a value starting with `@` as a file). */
  const runApi = async (
    options: ReturnType<typeof glabProcessOptions>,
    target: GitLabProjectTarget,
    request: { readonly method?: "POST" | "PUT"; readonly path: string; readonly body?: unknown },
  ) => {
    const args = [
      "api",
      "--hostname",
      target.host,
      ...(request.method ? ["--method", request.method] : []),
      // Sent explicitly so GitLab never sees the stdin body without a JSON content type.
      ...(request.body === undefined ? [] : ["--header", "Content-Type: application/json"]),
      `projects/${encodeURIComponent(target.projectPath)}${request.path}`,
      ...(request.body === undefined ? [] : ["--input", "-"]),
    ];
    return runProcess("glab", args, {
      ...options,
      maxBufferBytes: GITLAB_ISSUE_LIST_MAX_BYTES,
      ...(request.body === undefined ? {} : { stdin: JSON.stringify(request.body) }),
    });
  };

  const readMergeRequest = (
    target: GitLabProjectTarget,
    operation: string,
    stdout: string,
    jobs: ReadonlyArray<GitPullRequestCheck> = [],
  ) => {
    const merge = parseGlabMergeRequest(
      parseJson(stdout, operation, target.host),
      projectOf(target),
      jobs,
    );
    if (!merge) {
      throw new GitLabCliError({
        operation,
        host: target.host,
        detail: "GitLab returned a merge request Synara could not read.",
        reason: "other",
      });
    }
    return merge;
  };

  const readProjectSettings = async (
    options: ReturnType<typeof glabProcessOptions>,
    target: GitLabProjectTarget,
    operation: string,
  ): Promise<GitLabProjectMergeSettings> => {
    const result = await runApi(options, target, { path: "" });
    const record = asRecord(parseJson(result.stdout, operation, target.host));
    const defaultBranch = nonEmptyString(record?.default_branch);
    if (!record || !defaultBranch) {
      throw new GitLabCliError({
        operation,
        host: target.host,
        detail: "GitLab project has no default branch Synara can read.",
        reason: "other",
      });
    }
    const mergeMethod = record.merge_method;
    const squashOption = record.squash_option;
    return {
      defaultBranch,
      mergeMethod: mergeMethod === "rebase_merge" || mergeMethod === "ff" ? mergeMethod : "merge",
      squashOption:
        squashOption === "never" || squashOption === "always" || squashOption === "default_on"
          ? squashOption
          : "default_off",
      isFork: asRecord(record.forked_from_project) !== null,
    };
  };

  const listMergeRequestsForBranch: GitLabCliShape["listMergeRequestsForBranch"] = (input) =>
    runGlabRead("listMergeRequestsForBranch", input.host, DEFAULT_TIMEOUT_MS, async (options) => {
      const query = new URLSearchParams({
        source_branch: input.sourceBranch,
        state: input.state,
        order_by: "updated_at",
        sort: "desc",
        per_page: "20",
      })
        .toString()
        .replaceAll("+", "%20");
      const result = await runApi(options, input, { path: `/merge_requests?${query}` });
      const parsed = parseJson(result.stdout, "listMergeRequestsForBranch", input.host);
      // A fork's merge request into this project can share the branch name; only same-project
      // merge requests are supported.
      return parseList(parsed, (item) => parseGlabMergeRequest(item, projectOf(input))).filter(
        (merge) => !merge.isCrossProject,
      );
    });

  const getMergeRequest: GitLabCliShape["getMergeRequest"] = (input) =>
    runGlabRead("getMergeRequest", input.host, DEFAULT_TIMEOUT_MS, async (options) => {
      const result = await runApi(options, input, { path: `/merge_requests/${input.iid}` });
      const raw = parseJson(result.stdout, "getMergeRequest", input.host);
      const base = readMergeRequest(input, "getMergeRequest", result.stdout);
      if (base.iid !== input.iid) {
        throw new GitLabCliError({
          operation: "getMergeRequest",
          host: input.host,
          detail: `GitLab merge request !${input.iid} could not be read.`,
          reason: "not-found",
        });
      }
      const pipelineId = positiveInt(asRecord(asRecord(raw)?.head_pipeline)?.id);
      if (!base.headPipeline || pipelineId === null) return base;
      const jobs: GitPullRequestCheck[] = [];
      let truncated = false;
      for (let page = 1; page <= GITLAB_JOBS_MAX_PAGES; page += 1) {
        const jobsResult = await runApi(options, input, {
          path: `/pipelines/${pipelineId}/jobs?per_page=${GITLAB_JOBS_PAGE_SIZE}&page=${page}`,
        });
        const rawJobs = parseJson(jobsResult.stdout, "getMergeRequest", input.host);
        const count = Array.isArray(rawJobs) ? rawJobs.length : 0;
        jobs.push(...parseGlabPipelineJobs(rawJobs, input.host));
        if (count < GITLAB_JOBS_PAGE_SIZE) break;
        // A full last allowed page may have a next one we did not read.
        if (page === GITLAB_JOBS_MAX_PAGES) truncated = true;
      }
      // Trigger jobs (child and downstream pipelines) are bridges, which the jobs list leaves out;
      // a failure there would otherwise read as green. Older or restricted GitLab servers can
      // refuse this read; status then goes on without bridges, since the pipeline's own status
      // still surfaces a failed child pipeline. A 429 still fails so the read pause applies.
      let rawBridges: unknown = [];
      try {
        const bridgesResult = await runApi(options, input, {
          path: `/pipelines/${pipelineId}/bridges?per_page=${GITLAB_JOBS_PAGE_SIZE}`,
        });
        rawBridges = parseJson(bridgesResult.stdout, "getMergeRequest", input.host);
      } catch (error) {
        if (glabHttpStatus(error) === 429) throw error;
      }
      jobs.push(...parseGlabPipelineJobs(rawBridges, input.host));
      if (Array.isArray(rawBridges) && rawBridges.length >= GITLAB_JOBS_PAGE_SIZE) truncated = true;
      return {
        ...base,
        headPipeline: {
          status: base.headPipeline.status,
          jobs: truncated ? [...jobs, TRUNCATED_JOBS_CHECK] : jobs,
        },
      };
    });

  const createMergeRequest: GitLabCliShape["createMergeRequest"] = (input) =>
    runGlab("createMergeRequest", input.host, DEFAULT_TIMEOUT_MS, async (options) => {
      // The create endpoint has no draft flag; GitLab treats a "Draft:" title prefix as the draft.
      const title =
        input.draft && !/^\s*(?:draft:|\[draft\]|\(draft\))/i.test(input.title)
          ? `Draft: ${input.title}`
          : input.title;
      const result = await runApi(options, input, {
        method: "POST",
        path: "/merge_requests",
        body: {
          source_branch: input.sourceBranch,
          target_branch: input.targetBranch,
          title,
          description: input.description,
        },
      });
      return readMergeRequest(input, "createMergeRequest", result.stdout);
    });

  const getProjectMergeSettings: GitLabCliShape["getProjectMergeSettings"] = (input) =>
    runGlabRead("getProjectMergeSettings", input.host, DEFAULT_TIMEOUT_MS, (options) =>
      readProjectSettings(options, input, "getProjectMergeSettings"),
    );

  const mergeMergeRequest: GitLabCliShape["mergeMergeRequest"] = (input) =>
    runGlab("mergeMergeRequest", input.host, DEFAULT_TIMEOUT_MS, async (options) => {
      // GitLab merges per the project's merge method and silently ignores a squash or rebase it
      // does not allow, so check the settings first instead of merging the wrong way.
      if (input.method !== "merge") {
        const settings = await readProjectSettings(options, input, "mergeMergeRequest");
        if (input.method === "rebase" && settings.mergeMethod === "merge") {
          return { outcome: "unsupported" as const };
        }
        if (input.method === "squash" && settings.squashOption === "never") {
          return { outcome: "unsupported" as const };
        }
      }
      let stdout: string;
      try {
        const result = await runApi(options, input, {
          method: "PUT",
          path: `/merge_requests/${input.iid}/merge`,
          body: {
            ...(input.sha ? { sha: input.sha } : {}),
            ...(input.method === "squash" ? { squash: true } : {}),
            // `auto_merge` replaces `merge_when_pipeline_succeeds` on newer GitLab; older
            // versions ignore the unknown key, so send both.
            ...(input.whenPipelineSucceeds
              ? { merge_when_pipeline_succeeds: true, auto_merge: true }
              : {}),
          },
        });
        stdout = result.stdout;
      } catch (error) {
        const status = glabHttpStatus(error);
        if (status === 409) return { outcome: "head-changed" as const };
        // GitLab refuses to set auto-merge when it cannot (no pipeline, a blocked merge request,
        // or a version without it); nothing was merged, so the caller can merge it later.
        if (input.whenPipelineSucceeds && (status === 405 || status === 406 || status === 422)) {
          return { outcome: "native-unavailable" as const };
        }
        throw error;
      }
      const merged = readMergeRequest(input, "mergeMergeRequest", stdout);
      if (merged.state === "merged" || merged.state === "locked") {
        return { outcome: "merged" as const };
      }
      if (merged.mergeWhenPipelineSucceeds) return { outcome: "enabled" as const };
      throw new GitLabCliError({
        operation: "mergeMergeRequest",
        host: input.host,
        detail: "GitLab did not report the merge request as merged.",
        reason: "other",
      });
    });

  const cancelAutoMerge: GitLabCliShape["cancelAutoMerge"] = (input) =>
    runGlab("cancelAutoMerge", input.host, DEFAULT_TIMEOUT_MS, async (options) => {
      try {
        await runApi(options, input, {
          method: "POST",
          path: `/merge_requests/${input.iid}/cancel_merge_when_pipeline_succeeds`,
        });
      } catch (error) {
        // 406: auto-merge was not enabled (or already ran), so there is nothing left to cancel.
        if (glabHttpStatus(error) !== 406) throw error;
      }
    });

  return {
    listIssues,
    getIssue,
    isAuthenticatedHost,
    listMergeRequestsForBranch,
    getMergeRequest,
    createMergeRequest,
    getProjectMergeSettings,
    mergeMergeRequest,
    cancelAutoMerge,
  } satisfies GitLabCliShape;
});

export const GitLabCliLive = Layer.effect(GitLabCli, makeGitLabCli);
