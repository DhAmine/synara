// FILE: jiraClient.ts
// Purpose: Jira Cloud REST v3 access for the Jira panel: the JQL the panel's filters build,
//          the issue, comment, assignee and status calls, and a small client over an injected
//          `fetch` that maps failures to typed JiraErrors. Nothing here reads or stores
//          credentials; the service hands them in per call. The token and the Authorization
//          header never appear in an error. Rich text goes through `jiraAdf.ts`.
// Layer: Server integration (pure helpers + HTTP client)
// Exports: JiraError, normalizeJiraSiteUrl, escapeJqlString, buildJiraJql, adfToPlainText,
//          isJiraSprintUnavailableError, jiraIssueUrl, jiraErrorFromResponse, makeJiraClient,
//          JiraClient, JiraCredentials, JiraFetch

import type {
  JiraComment,
  JiraCommentsPage,
  JiraIssueDetail,
  JiraIssueSummary,
  JiraProject,
  JiraIssueType,
  JiraProjectStatus,
  JiraSearchInput,
  JiraSearchResult,
  JiraStatusCategory,
  JiraTestConnectionResult,
  JiraTransition,
  JiraUser,
} from "@synara/contracts";
import { Effect, Schema } from "effect";

import { type AdfDoc, adfFingerprint, adfToMarkdown, adfToPlainText } from "./jiraAdf";

export { adfToPlainText };

export const JiraErrorReason = Schema.Literals([
  "not-configured",
  "auth",
  "network",
  "not-found",
  "request",
]);
export type JiraErrorReason = typeof JiraErrorReason.Type;

/** A Jira call failed. `message` is safe to show: it never carries credentials. */
export class JiraError extends Schema.TaggedErrorClass<JiraError>()("JiraError", {
  reason: JiraErrorReason,
  message: Schema.String,
  status: Schema.optional(Schema.Number),
}) {}

export interface JiraCredentials {
  /** An https origin, as {@link normalizeJiraSiteUrl} returns it. */
  readonly siteUrl: string;
  readonly email: string;
  readonly apiToken: string;
}

export type JiraFetch = (input: string, init: RequestInit) => Promise<Response>;

const DEFAULT_TIMEOUT_MS = 20_000;
const SEARCH_PAGE_SIZE = 50;
const PROJECT_PAGE_SIZE = 100;
const PROJECT_PAGE_LIMIT = 5;
const COMMENT_PAGE_SIZE = 20;
const ASSIGNABLE_USER_LIMIT = 20;
/** Search with no filter at all still needs a bound: Jira rejects unbounded JQL. */
export const JIRA_DEFAULT_JQL_BOUND = "updated >= -30d";
/** Issues in a sprint that has started and not closed. Needs Jira Software. */
export const JIRA_CURRENT_SPRINT_CLAUSE = "sprint in openSprints()";

const SEARCH_FIELDS = [
  "summary",
  "status",
  "priority",
  "issuetype",
  "assignee",
  "project",
  "updated",
] as const;
const DETAIL_FIELDS = [...SEARCH_FIELDS, "reporter", "created", "description"] as const;

/** Jira's fixed status category ids, which JQL accepts on every site whatever its language. */
const STATUS_CATEGORY_IDS: Record<Exclude<JiraStatusCategory, "unknown">, number> = {
  new: 2,
  indeterminate: 4,
  done: 3,
};

// ── Pure helpers ────────────────────────────────────────────────────────────

/**
 * The site's https origin (`acme.atlassian.net` → `https://acme.atlassian.net`), or null for
 * anything that is not a plain https host. Paths, queries and credentials in the URL are
 * dropped so the token is only ever sent to the origin the user named.
 */
export function normalizeJiraSiteUrl(raw: string): string | null {
  const trimmed = raw.trim();
  if (trimmed.length === 0) return null;
  const withScheme = /^[a-z][a-z0-9+.-]*:\/\//iu.test(trimmed) ? trimmed : `https://${trimmed}`;
  let url: URL;
  try {
    url = new URL(withScheme);
  } catch {
    return null;
  }
  if (url.protocol !== "https:" || url.hostname.length === 0) return null;
  return url.origin;
}

/** Quotes a value for a JQL string literal. */
export function escapeJqlString(value: string): string {
  return `"${value.replace(/\\/gu, "\\\\").replace(/"/gu, '\\"')}"`;
}

/** JQL for the panel's filters, newest update first. */
export function buildJiraJql(input: JiraSearchInput): string {
  const clauses: string[] = [];
  if (input.assignedToMe) clauses.push("assignee = currentUser()");
  if (input.projectKey) clauses.push(`project = ${escapeJqlString(input.projectKey)}`);
  if (input.currentSprint) clauses.push(JIRA_CURRENT_SPRINT_CLAUSE);
  if (input.status) {
    if (input.status.kind === "category") {
      if (input.status.value !== "unknown") {
        clauses.push(`statusCategory = ${STATUS_CATEGORY_IDS[input.status.value]}`);
      }
    } else {
      clauses.push(`status = ${escapeJqlString(input.status.value)}`);
    }
  }
  const text = input.text?.trim();
  if (text) clauses.push(`text ~ ${escapeJqlString(text)}`);
  if (clauses.length === 0) clauses.push(JIRA_DEFAULT_JQL_BOUND);
  return `${clauses.join(" AND ")} ORDER BY updated DESC`;
}

/**
 * Jira's 400 for a sprint clause on a site without Jira Software ("Field 'sprint' does not
 * exist…") or where `openSprints()` is unknown. Any other 400 is a real JQL error to show.
 */
export function isJiraSprintUnavailableError(error: JiraError): boolean {
  return (
    error.reason === "request" &&
    error.status === 400 &&
    /\bsprint\b|opensprints/iu.test(error.message)
  );
}

export function jiraIssueUrl(siteUrl: string, issueKey: string): string {
  return `${siteUrl}/browse/${encodeURIComponent(issueKey)}`;
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function asString(value: unknown): string | null {
  return typeof value === "string" ? value : null;
}

function asArray(value: unknown): ReadonlyArray<unknown> {
  return Array.isArray(value) ? value : [];
}

function asCount(value: unknown, fallback: number): number {
  return typeof value === "number" && Number.isInteger(value) && value >= 0 ? value : fallback;
}

function statusCategoryOf(value: unknown): JiraStatusCategory {
  const key = asString(asRecord(value)?.key);
  return key === "new" || key === "indeterminate" || key === "done" ? key : "unknown";
}

function displayName(value: unknown): string | null {
  return asString(asRecord(value)?.displayName);
}

/** A Jira user object (`assignee`, `author`, assignable search entries). */
export function jiraUserFrom(value: unknown): JiraUser | null {
  const user = asRecord(value);
  const accountId = asString(user?.accountId);
  if (!user || !accountId) return null;
  const avatars = asRecord(user.avatarUrls) ?? {};
  return {
    accountId,
    displayName: asString(user.displayName) ?? accountId,
    avatarUrl:
      asString(avatars["48x48"]) ?? asString(avatars["32x32"]) ?? asString(avatars["24x24"]),
  };
}

function issueSummaryFrom(siteUrl: string, raw: unknown): JiraIssueSummary | null {
  const issue = asRecord(raw);
  const key = asString(issue?.key);
  if (!issue || !key) return null;
  const fields = asRecord(issue.fields) ?? {};
  const status = asRecord(fields.status);
  return {
    key,
    summary: asString(fields.summary) ?? "",
    statusName: asString(status?.name) ?? "Unknown",
    statusId: asString(status?.id),
    statusCategory: statusCategoryOf(status?.statusCategory),
    priorityName: asString(asRecord(fields.priority)?.name),
    issueTypeName: asString(asRecord(fields.issuetype)?.name),
    issueTypeIconUrl: asString(asRecord(fields.issuetype)?.iconUrl),
    priorityIconUrl: asString(asRecord(fields.priority)?.iconUrl),
    assigneeName: displayName(fields.assignee),
    assignee: jiraUserFrom(fields.assignee),
    projectKey: asString(asRecord(fields.project)?.key),
    updatedAt: asString(fields.updated),
    url: jiraIssueUrl(siteUrl, key),
  };
}

function issueDetailFrom(siteUrl: string, raw: unknown): JiraIssueDetail | null {
  const summary = issueSummaryFrom(siteUrl, raw);
  if (!summary) return null;
  const fields = asRecord(asRecord(raw)?.fields) ?? {};
  const edit = adfToMarkdown(fields.description);
  return {
    ...summary,
    reporterName: displayName(fields.reporter),
    createdAt: asString(fields.created),
    descriptionText: adfToPlainText(fields.description),
    descriptionMarkdown: edit.markdown,
    descriptionDisplayMarkdown: adfToMarkdown(fields.description, { mode: "display" }).markdown,
    descriptionFingerprint: adfFingerprint(fields.description ?? null),
    descriptionHasRichContent: edit.hasRichContent,
  };
}

function commentFrom(raw: unknown, myAccountId: string | null): JiraComment | null {
  const comment = asRecord(raw);
  const id = asString(comment?.id);
  if (!comment || !id) return null;
  const author = jiraUserFrom(comment.author);
  const edit = adfToMarkdown(comment.body);
  return {
    id,
    author,
    bodyMarkdown: edit.markdown,
    bodyDisplayMarkdown: adfToMarkdown(comment.body, { mode: "display" }).markdown,
    bodyFingerprint: adfFingerprint(comment.body ?? null),
    bodyHasRichContent: edit.hasRichContent,
    createdAt: asString(comment.created),
    updatedAt: asString(comment.updated),
    mine: myAccountId !== null && author?.accountId === myAccountId,
  };
}

/** Jira's own explanation of a failed request, without echoing anything we sent. */
function jiraErrorDetail(body: unknown): string | null {
  const record = asRecord(body);
  if (!record) return null;
  const messages = asArray(record.errorMessages).filter(
    (entry): entry is string => typeof entry === "string",
  );
  const fieldErrors = Object.values(asRecord(record.errors) ?? {}).filter(
    (entry): entry is string => typeof entry === "string",
  );
  const all = [...messages, ...fieldErrors].map((entry) => entry.trim()).filter(Boolean);
  return all.length > 0 ? all.join(" ").slice(0, 500) : null;
}

/** Maps an HTTP failure to the error the panel shows. */
export function jiraErrorFromResponse(status: number, body: unknown): JiraError {
  if (status === 401 || status === 403) {
    return new JiraError({
      reason: "auth",
      status,
      message:
        status === 401
          ? "Jira rejected the saved email and API token. Check them in Settings → Jira."
          : "This Jira account is not allowed to do that. Check the API token's account in Settings → Jira.",
    });
  }
  const detail = jiraErrorDetail(body);
  if (status === 404) {
    return new JiraError({
      reason: "not-found",
      status,
      message: detail ?? "Jira could not find that item.",
    });
  }
  return new JiraError({
    reason: "request",
    status,
    message: detail ? `Jira returned ${status}: ${detail}` : `Jira returned ${status}.`,
  });
}

const unreadable = (what: string) =>
  new JiraError({ reason: "request", message: `Jira sent ${what} Synara could not read.` });

// ── Client ──────────────────────────────────────────────────────────────────

export interface JiraIssueFieldChanges {
  readonly summary?: string;
  /** null clears the description. */
  readonly description?: AdfDoc | null;
}

export interface JiraNewIssueFields {
  readonly projectKey: string;
  readonly issueTypeId: string;
  readonly summary: string;
  readonly description?: AdfDoc;
  readonly assigneeAccountId?: string;
  readonly reporterAccountId?: string;
}

export interface JiraClient {
  readonly myself: () => Effect.Effect<JiraTestConnectionResult, JiraError>;
  readonly listProjects: () => Effect.Effect<ReadonlyArray<JiraProject>, JiraError>;
  readonly listProjectStatuses: (
    projectKey: string,
  ) => Effect.Effect<ReadonlyArray<JiraProjectStatus>, JiraError>;
  readonly search: (input: JiraSearchInput) => Effect.Effect<JiraSearchResult, JiraError>;
  readonly getIssue: (issueKey: string) => Effect.Effect<JiraIssueDetail, JiraError>;
  /** The description exactly as Jira stores it (ADF or null), for a merge before saving. */
  readonly getIssueDescription: (issueKey: string) => Effect.Effect<unknown, JiraError>;
  readonly listTransitions: (
    issueKey: string,
  ) => Effect.Effect<ReadonlyArray<JiraTransition>, JiraError>;
  readonly transition: (issueKey: string, transitionId: string) => Effect.Effect<void, JiraError>;
  readonly searchAssignableUsers: (
    issueKey: string,
    query: string,
  ) => Effect.Effect<ReadonlyArray<JiraUser>, JiraError>;
  readonly assign: (issueKey: string, accountId: string | null) => Effect.Effect<void, JiraError>;
  readonly editIssue: (
    issueKey: string,
    changes: JiraIssueFieldChanges,
  ) => Effect.Effect<void, JiraError>;
  /** The issue types the project can create, sub-tasks left out (they need a parent). */
  readonly listIssueTypes: (
    projectKey: string,
  ) => Effect.Effect<ReadonlyArray<JiraIssueType>, JiraError>;
  /** Who may be assigned the project's issues, or (`any`) every user matching the query. */
  readonly searchProjectUsers: (
    projectKey: string,
    query: string,
    scope: "assignable" | "any",
  ) => Effect.Effect<ReadonlyArray<JiraUser>, JiraError>;
  /** Creates the issue and returns its key. */
  readonly createIssue: (fields: JiraNewIssueFields) => Effect.Effect<string, JiraError>;
  readonly listComments: (
    issueKey: string,
    startAt: number,
    myAccountId: string | null,
  ) => Effect.Effect<JiraCommentsPage, JiraError>;
  /** The comment's body exactly as Jira stores it, for a merge before saving. */
  readonly getCommentBody: (
    issueKey: string,
    commentId: string,
  ) => Effect.Effect<unknown, JiraError>;
  readonly addComment: (
    issueKey: string,
    body: AdfDoc,
    myAccountId: string | null,
  ) => Effect.Effect<JiraComment, JiraError>;
  readonly updateComment: (
    issueKey: string,
    commentId: string,
    body: AdfDoc,
    myAccountId: string | null,
  ) => Effect.Effect<JiraComment, JiraError>;
  readonly deleteComment: (issueKey: string, commentId: string) => Effect.Effect<void, JiraError>;
  /** An icon Jira links to (type, priority) as a `data:` URL; only URLs on the site itself. */
  readonly fetchIcon: (url: string) => Effect.Effect<string, JiraError>;
}

const ICON_MAX_BYTES = 256 * 1024;
const ICON_CONTENT_TYPES = new Set([
  "image/svg+xml",
  "image/png",
  "image/gif",
  "image/jpeg",
  "image/webp",
]);

/**
 * The icon URL when it is on the configured Jira site, so the login is never sent anywhere
 * else; `null` for any other host, scheme or a malformed URL.
 */
export function jiraIconUrlOnSite(siteUrl: string, iconUrl: string): URL | null {
  try {
    const site = new URL(siteUrl);
    const url = new URL(iconUrl, site);
    if (url.protocol !== "https:" && url.protocol !== site.protocol) return null;
    return url.origin === site.origin ? url : null;
  } catch {
    return null;
  }
}

interface JiraResponse {
  readonly status: number;
  readonly body: unknown;
}

type JiraMethod = "GET" | "POST" | "PUT" | "DELETE";

/** Jira's user list, without deactivated accounts (they cannot take or report issues). */
function activeUsersFrom(body: unknown): JiraUser[] {
  return asArray(body).flatMap((entry) => {
    if (asRecord(entry)?.active === false) return [];
    const user = jiraUserFrom(entry);
    return user ? [user] : [];
  });
}

function issuePath(issueKey: string): string {
  return `/rest/api/3/issue/${encodeURIComponent(issueKey)}`;
}

function commentPath(issueKey: string, commentId: string): string {
  return `${issuePath(issueKey)}/comment/${encodeURIComponent(commentId)}`;
}

export function makeJiraClient(
  credentials: JiraCredentials,
  options: { readonly fetch?: JiraFetch; readonly timeoutMs?: number } = {},
): JiraClient {
  const fetchImpl: JiraFetch = options.fetch ?? ((input, init) => globalThis.fetch(input, init));
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const authorization = `Basic ${Buffer.from(
    `${credentials.email}:${credentials.apiToken}`,
    "utf8",
  ).toString("base64")}`;
  const siteHost = new URL(credentials.siteUrl).host;

  /** Any status: callers decide which ones are failures (search falls back on 404/410). */
  const send = (
    path: string,
    init: { readonly method?: JiraMethod; readonly body?: unknown } = {},
  ): Effect.Effect<JiraResponse, JiraError> =>
    Effect.tryPromise({
      try: async () => {
        const response = await fetchImpl(`${credentials.siteUrl}${path}`, {
          method: init.method ?? "GET",
          headers: {
            Accept: "application/json",
            Authorization: authorization,
            ...(init.body === undefined ? {} : { "Content-Type": "application/json" }),
          },
          ...(init.body === undefined ? {} : { body: JSON.stringify(init.body) }),
          redirect: "error",
          signal: AbortSignal.timeout(timeoutMs),
        });
        const text = await response.text();
        let body: unknown = null;
        if (text.length > 0) {
          try {
            body = JSON.parse(text);
          } catch {
            body = null;
          }
        }
        return { status: response.status, body };
      },
      catch: (cause) =>
        new JiraError({
          reason: "network",
          message:
            cause instanceof Error && (cause.name === "TimeoutError" || cause.name === "AbortError")
              ? `Jira at ${siteHost} did not answer in time.`
              : `Could not reach Jira at ${siteHost}. Check the site URL and your connection.`,
        }),
    });

  const request = (
    path: string,
    init: { readonly method?: JiraMethod; readonly body?: unknown } = {},
  ): Effect.Effect<unknown, JiraError> =>
    send(path, init).pipe(
      Effect.flatMap((response) =>
        response.status >= 200 && response.status < 300
          ? Effect.succeed(response.body)
          : Effect.fail(jiraErrorFromResponse(response.status, response.body)),
      ),
    );

  const mapIssues = (raw: unknown): JiraIssueSummary[] =>
    asArray(raw).flatMap((entry) => {
      const issue = issueSummaryFrom(credentials.siteUrl, entry);
      return issue ? [issue] : [];
    });

  const searchOnce = (input: JiraSearchInput) =>
    Effect.gen(function* () {
      const jql = buildJiraJql(input);
      const enhanced = yield* send("/rest/api/3/search/jql", {
        method: "POST",
        body: { jql, maxResults: SEARCH_PAGE_SIZE, fields: SEARCH_FIELDS },
      });
      if (enhanced.status >= 200 && enhanced.status < 300) {
        const body = asRecord(enhanced.body) ?? {};
        const issues = mapIssues(body.issues);
        const truncated =
          body.isLast === false ||
          (body.isLast === undefined && asString(body.nextPageToken) !== null);
        return { issues, truncated };
      }
      // Sites without the enhanced search endpoint: the classic one. A 400 is a JQL problem
      // to show, not a reason to retry elsewhere.
      if (enhanced.status !== 404 && enhanced.status !== 410) {
        return yield* jiraErrorFromResponse(enhanced.status, enhanced.body);
      }
      const params = new URLSearchParams({
        jql,
        maxResults: String(SEARCH_PAGE_SIZE),
        fields: SEARCH_FIELDS.join(","),
      });
      const legacy = asRecord(yield* request(`/rest/api/3/search?${params.toString()}`)) ?? {};
      const issues = mapIssues(legacy.issues);
      const total = typeof legacy.total === "number" ? legacy.total : issues.length;
      return { issues, truncated: total > issues.length };
    });

  const search: JiraClient["search"] = (input) =>
    searchOnce(input).pipe(
      Effect.map((result) => ({ ...result, sprintUnavailable: false })),
      // No sprints on this site or project: not an error state, the list just runs without
      // the clause and the panel greys the toggle out.
      Effect.catch((error) =>
        input.currentSprint && isJiraSprintUnavailableError(error)
          ? searchOnce({ ...input, currentSprint: false }).pipe(
              Effect.map((result) => ({ ...result, sprintUnavailable: true })),
            )
          : Effect.fail(error),
      ),
    );

  const getIssue: JiraClient["getIssue"] = (issueKey) =>
    request(`${issuePath(issueKey)}?fields=${DETAIL_FIELDS.join(",")}`).pipe(
      Effect.flatMap((body) => {
        const detail = issueDetailFrom(credentials.siteUrl, body);
        return detail ? Effect.succeed(detail) : Effect.fail(unreadable("an issue"));
      }),
    );

  const getIssueDescription: JiraClient["getIssueDescription"] = (issueKey) =>
    request(`${issuePath(issueKey)}?fields=description`).pipe(
      Effect.map((body) => asRecord(asRecord(body)?.fields)?.description ?? null),
    );

  const listTransitions: JiraClient["listTransitions"] = (issueKey) =>
    request(`${issuePath(issueKey)}/transitions`).pipe(
      Effect.map((body) =>
        asArray(asRecord(body)?.transitions).flatMap((entry): JiraTransition[] => {
          const transition = asRecord(entry);
          const id = asString(transition?.id);
          const name = asString(transition?.name);
          if (!transition || !id || !name) return [];
          const to = asRecord(transition.to);
          return [
            {
              id,
              name,
              toStatusName: asString(to?.name) ?? name,
              toStatusId: asString(to?.id),
              toStatusCategory: statusCategoryOf(to?.statusCategory),
            },
          ];
        }),
      ),
    );

  // 204 No Content on success, so there is no body to read.
  const transition: JiraClient["transition"] = (issueKey, transitionId) =>
    request(`${issuePath(issueKey)}/transitions`, {
      method: "POST",
      body: { transition: { id: transitionId } },
    }).pipe(Effect.asVoid);

  const listProjects: JiraClient["listProjects"] = () =>
    Effect.gen(function* () {
      const projects: JiraProject[] = [];
      for (let page = 0; page < PROJECT_PAGE_LIMIT; page += 1) {
        const params = new URLSearchParams({
          startAt: String(page * PROJECT_PAGE_SIZE),
          maxResults: String(PROJECT_PAGE_SIZE),
          orderBy: "name",
        });
        const body = asRecord(yield* request(`/rest/api/3/project/search?${params.toString()}`));
        for (const entry of asArray(body?.values)) {
          const project = asRecord(entry);
          const id = asString(project?.id);
          const key = asString(project?.key);
          if (id && key) projects.push({ id, key, name: asString(project?.name) ?? key });
        }
        if (body?.isLast !== false) break;
      }
      return projects;
    });

  /**
   * Every status the project's issue types use, once each, in workflow order per category
   * (to do, in progress, done), which is how Jira lays out a board's default columns.
   */
  const listProjectStatuses: JiraClient["listProjectStatuses"] = (projectKey) =>
    request(`/rest/api/3/project/${encodeURIComponent(projectKey)}/statuses`).pipe(
      Effect.map((body) => {
        const seen = new Map<string, JiraProjectStatus>();
        for (const issueType of asArray(body)) {
          for (const entry of asArray(asRecord(issueType)?.statuses)) {
            const status = asRecord(entry);
            const id = asString(status?.id);
            const name = asString(status?.name);
            if (!status || !id || !name || seen.has(id)) continue;
            seen.set(id, { id, name, category: statusCategoryOf(status.statusCategory) });
          }
        }
        const rank: Record<JiraStatusCategory, number> = {
          new: 0,
          indeterminate: 1,
          done: 2,
          unknown: 3,
        };
        return [...seen.values()].toSorted(
          (left, right) => rank[left.category] - rank[right.category],
        );
      }),
    );

  const searchAssignableUsers: JiraClient["searchAssignableUsers"] = (issueKey, query) => {
    const params = new URLSearchParams({
      issueKey,
      query: query.trim(),
      maxResults: String(ASSIGNABLE_USER_LIMIT),
    });
    return request(`/rest/api/3/user/assignable/search?${params.toString()}`).pipe(
      Effect.map(activeUsersFrom),
    );
  };

  const searchProjectUsers: JiraClient["searchProjectUsers"] = (projectKey, query, scope) => {
    const trimmed = query.trim();
    // Jira's user search needs a query; with none there is nobody to list.
    if (scope === "any" && trimmed.length === 0) return Effect.succeed([]);
    const params = new URLSearchParams(
      scope === "assignable"
        ? { project: projectKey, query: trimmed, maxResults: String(ASSIGNABLE_USER_LIMIT) }
        : { query: trimmed, maxResults: String(ASSIGNABLE_USER_LIMIT) },
    );
    const path =
      scope === "assignable" ? "/rest/api/3/user/assignable/search" : "/rest/api/3/user/search";
    return request(`${path}?${params.toString()}`).pipe(Effect.map(activeUsersFrom));
  };

  const assign: JiraClient["assign"] = (issueKey, accountId) =>
    request(`${issuePath(issueKey)}/assignee`, { method: "PUT", body: { accountId } }).pipe(
      Effect.asVoid,
    );

  const editIssue: JiraClient["editIssue"] = (issueKey, changes) => {
    const fields: Record<string, unknown> = {};
    if (changes.summary !== undefined) fields.summary = changes.summary;
    if (changes.description !== undefined) fields.description = changes.description;
    if (Object.keys(fields).length === 0) return Effect.void;
    return request(issuePath(issueKey), { method: "PUT", body: { fields } }).pipe(Effect.asVoid);
  };

  const listIssueTypes: JiraClient["listIssueTypes"] = (projectKey) =>
    request(`/rest/api/3/issue/createmeta/${encodeURIComponent(projectKey)}/issuetypes`).pipe(
      Effect.map((raw) => {
        const body = asRecord(raw) ?? {};
        // Jira Cloud answers with `issueTypes`; older deployments with `values`.
        const entries = asArray(body.issueTypes ?? body.values);
        return entries.flatMap((entry): JiraIssueType[] => {
          const type = asRecord(entry);
          const id = asString(type?.id);
          const name = asString(type?.name);
          if (!type || !id || !name || type.subtask === true) return [];
          return [{ id, name }];
        });
      }),
    );

  const createIssue: JiraClient["createIssue"] = (input) => {
    const fields: Record<string, unknown> = {
      project: { key: input.projectKey },
      issuetype: { id: input.issueTypeId },
      summary: input.summary,
    };
    if (input.description) fields.description = input.description;
    if (input.assigneeAccountId) fields.assignee = { accountId: input.assigneeAccountId };
    if (input.reporterAccountId) fields.reporter = { accountId: input.reporterAccountId };
    return request("/rest/api/3/issue", { method: "POST", body: { fields } }).pipe(
      Effect.flatMap((raw) => {
        const key = asString(asRecord(raw)?.key);
        return key ? Effect.succeed(key) : Effect.fail(unreadable("the new issue"));
      }),
    );
  };

  const listComments: JiraClient["listComments"] = (issueKey, startAt, myAccountId) => {
    const params = new URLSearchParams({
      orderBy: "-created",
      startAt: String(startAt),
      maxResults: String(COMMENT_PAGE_SIZE),
    });
    return request(`${issuePath(issueKey)}/comment?${params.toString()}`).pipe(
      Effect.map((raw) => {
        const body = asRecord(raw) ?? {};
        const comments = asArray(body.comments).flatMap((entry) => {
          const comment = commentFrom(entry, myAccountId);
          return comment ? [comment] : [];
        });
        const pageStart = asCount(body.startAt, startAt);
        const total = asCount(body.total, pageStart + comments.length);
        const fetched = asArray(body.comments).length;
        return {
          comments,
          startAt: pageStart,
          total,
          hasMore: fetched > 0 && pageStart + fetched < total,
        };
      }),
    );
  };

  const readComment = (raw: unknown, myAccountId: string | null) => {
    const comment = commentFrom(raw, myAccountId);
    return comment ? Effect.succeed(comment) : Effect.fail(unreadable("a comment"));
  };

  const getCommentBody: JiraClient["getCommentBody"] = (issueKey, commentId) =>
    request(commentPath(issueKey, commentId)).pipe(
      Effect.map((body) => asRecord(body)?.body ?? null),
    );

  const addComment: JiraClient["addComment"] = (issueKey, body, myAccountId) =>
    request(`${issuePath(issueKey)}/comment`, { method: "POST", body: { body } }).pipe(
      Effect.flatMap((raw) => readComment(raw, myAccountId)),
    );

  const updateComment: JiraClient["updateComment"] = (issueKey, commentId, body, myAccountId) =>
    request(commentPath(issueKey, commentId), { method: "PUT", body: { body } }).pipe(
      Effect.flatMap((raw) => readComment(raw, myAccountId)),
    );

  const deleteComment: JiraClient["deleteComment"] = (issueKey, commentId) =>
    request(commentPath(issueKey, commentId), { method: "DELETE" }).pipe(Effect.asVoid);

  const myself: JiraClient["myself"] = () =>
    request("/rest/api/3/myself").pipe(
      Effect.map((body) => {
        const record = asRecord(body) ?? {};
        return {
          accountId: asString(record.accountId) ?? "",
          displayName: asString(record.displayName) ?? credentials.email,
        };
      }),
    );

  const fetchIcon: JiraClient["fetchIcon"] = (iconUrl) => {
    const url = jiraIconUrlOnSite(credentials.siteUrl, iconUrl);
    if (!url) {
      return Effect.fail(
        new JiraError({ reason: "request", message: "The icon is not on the Jira site." }),
      );
    }
    return Effect.tryPromise({
      try: async () => {
        const response = await fetchImpl(url.href, {
          method: "GET",
          headers: { Accept: "image/*", Authorization: authorization },
          redirect: "error",
          signal: AbortSignal.timeout(timeoutMs),
        });
        if (!response.ok) return { status: response.status, dataUrl: null };
        const contentType = (response.headers.get("content-type") ?? "")
          .split(";")[0]
          ?.trim()
          .toLowerCase();
        const bytes = new Uint8Array(await response.arrayBuffer());
        if (
          !contentType ||
          !ICON_CONTENT_TYPES.has(contentType) ||
          bytes.byteLength > ICON_MAX_BYTES
        ) {
          return { status: 415, dataUrl: null };
        }
        return {
          status: response.status,
          dataUrl: `data:${contentType};base64,${Buffer.from(bytes).toString("base64")}`,
        };
      },
      catch: () =>
        new JiraError({ reason: "network", message: `Could not load an icon from ${siteHost}.` }),
    }).pipe(
      Effect.flatMap(({ status, dataUrl }) =>
        dataUrl
          ? Effect.succeed(dataUrl)
          : Effect.fail(
              new JiraError({ reason: "request", status, message: "Jira did not return an icon." }),
            ),
      ),
    );
  };

  return {
    myself,
    listProjects,
    listProjectStatuses,
    search,
    getIssue,
    getIssueDescription,
    listTransitions,
    transition,
    searchAssignableUsers,
    assign,
    editIssue,
    listIssueTypes,
    createIssue,
    searchProjectUsers,
    listComments,
    getCommentBody,
    addComment,
    updateComment,
    deleteComment,
    fetchIcon,
  };
}
