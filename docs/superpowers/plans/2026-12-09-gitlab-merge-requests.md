# GitLab Merge Requests Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Bring the commit/push/create, status, merge, Auto-fix CI and Auto-merge loop to GitLab merge requests (MRs) through one shared change-request layer, with GitHub behaviour unchanged.

**Architecture:**

- A new Effect service, `ChangeRequestHost`, picks a GitHub or GitLab implementation per branch push remote.
- The GitHub implementation forwards to the existing `GitHubCli`.
- The GitLab implementation extends `GitLabCli` with MR methods over `glab`.
- The five in-scope features call the layer instead of `GitHubCli`.
- Contracts change only additively: a `host` marker and a `"gitlab"` auto-merge mode.
- A marker migration makes older builds refuse the database.

**Tech Stack:** Effect services/layers, `glab` CLI through the shared process runtime, Vitest (`bun run test`), React web.

**Spec:** `docs/superpowers/specs/2026-12-09-gitlab-merge-requests-design.md`

## Global Constraints

- **GitHub behaviour must not change.** Output, errors, timing and persisted data stay identical. The existing GitHub tests pass with only mechanical changes to what they inject.
- The host is resolved per branch push remote (default remote when the branch has none). GitHub is tried first, then GitLab (`resolveGitLabProject` logic), otherwise none. The cache key is cwd + remote name.
- Only same-project MRs. Fork setups give the create error "Fork merge requests aren't supported yet." and status shows no MR.
- Every `glab` call goes through the shared process runtime that `gh` uses, never `child_process` directly. Host is passed explicitly (`--hostname` / `GITLAB_HOST`). CLI output and remote URLs are untrusted.
- GitLab reads use the same rate-limited read queue pattern as GitHub reads.
- Contracts change only additively. `host?: "github" | "gitlab"` is absent for GitHub. `PullRequestAutoMergeMode` gains `"gitlab"`.
- Marker migration **150** has no schema change. Run `bun run migrations:check` and get an independent migration review.
- Web copy uses the locale files and `text-ui*` tokens. The Pull Requests pane stays GitHub-only.
- Don't touch desktop/quit files: the "Finish in background" session owns them.
- VCS writes go only through `but`, on branch `improvements`, committed locally and never pushed. Messages end with `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`.
- Finish with `fmt:check`, `lint`, `typecheck`, `windows-runtime:check`, `migrations:check`, and tests for server, web, contracts and shared.

## Review Focus

1. **A repo with a GitHub `upstream` and a GitLab `origin`, branch pushing to `origin`.** It must get an MR on GitLab and never a GitHub PR. Test: Task 3, resolver.
2. **`glab` missing or signed out for a GitLab repo.** The panel shows the clear `glab` error. GitHub repos and repos with no remote are unaffected and not slowed down. Test: Task 2 error mapping, Task 4 status test.
3. **A pipeline still being created** (MR has no head pipeline yet). Checks come back empty and `pending`, not "all passed". Auto-merge must not merge. Test: Task 2 parser, Task 4 auto-merge decision.
4. **A push lands between the readiness check and the merge.** `mergeAtHead` uses GitLab's `sha` guard, and a mismatch keeps waiting, as with GitHub. Test: Task 2 / Task 4.
5. **One unreadable auto-merge row** (for example `mode: "gitlab"` read by a build without it, or any bad row). The other rows still load. Test: Task 1, repository decoding.

---

### Task 1: Contracts, marker migration, tolerant auto-merge repository

**Files:**

- Modify: `packages/contracts/src/orchestration.ts` (`OrchestrationThreadPullRequest`, ~1027), `packages/contracts/src/git.ts` (`GitStatusPr` ~407, `GitResolvedPullRequest` ~88), `packages/contracts/src/pullRequestAutoMerge.ts:18`
- Create: `apps/server/src/persistence/Migrations/150_ChangeRequestHosts.ts` (+ `.test.ts`). Register it in `apps/server/src/persistence/Migrations.ts`, next to 149 (~174, ~339).
- Modify: `apps/server/src/persistence/Layers/PullRequestAutoMergeRepository.ts`

**Interfaces:**

- Produces:
  - `export const ChangeRequestHostKind = Literals(["github", "gitlab"])`
  - an optional `host` field on the three PR shapes above
  - `PullRequestAutoMergeMode = Literals(["github", "synara", "gitlab"])`
- Repository `listActive` / `listByThread` decode row by row, skipping and logging rows that fail.

- [ ] **Step 1: Failing tests.**
  - The contracts decode a thread PR link with and without `host`, and decode `mode: "gitlab"`.
  - Migration 150: applies on top of 149, replays cleanly, and leaves the schema unchanged.
  - Repository: with one row whose mode is `"bogus"` plus one valid row, `listActive` returns the valid row.
  - The `Migrations.test.ts` lineage expectation includes 150.
- [ ] **Step 2:** Run them and expect FAIL.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** Run them, plus `bun run migrations:check`, and expect PASS.
- [ ] **Step 5:** `but commit -b improvements -m "Add change-request host markers and migration 150" <ids>`

### Task 2: GitLab MR commands in GitLabCli

**Files:**

- Modify: `apps/server/src/git/Services/GitLabCli.ts` (shape at :40–53), `apps/server/src/git/Layers/GitLabCli.ts`
- Test: `apps/server/src/git/Layers/GitLabCli.test.ts` (create or extend), with a fake `glab` like the GitHub layer's test fake

**Interfaces:**

- Produces new `GitLabCliShape` methods. Each takes `{ host: string; projectPath: string; cwd: string }` plus its own arguments:
  - `listMergeRequestsForBranch({ ..., sourceBranch, state: "opened" | "all" }) → ReadonlyArray<GitLabMergeRequest>`
  - `getMergeRequest({ ..., iid }) → GitLabMergeRequest`, including `headPipeline: { status, jobs: GitPullRequestCheck[] } | null`, `detailedMergeStatus`, `hasConflicts`, `draft`, `sha`, `mergeWhenPipelineSucceeds`
  - `createMergeRequest({ ..., sourceBranch, targetBranch, title, description, draft }) → GitLabMergeRequest`
  - `getProjectMergeSettings({ ... }) → { defaultBranch, mergeMethod: "merge" | "rebase_merge" | "ff", squashOption: "never" | "always" | "default_on" | "default_off", isFork: boolean }`
  - `mergeMergeRequest({ ..., iid, method: PullRequestMergeMethod, sha?: string, whenPipelineSucceeds?: boolean }) → { outcome: "merged" | "enabled" | "unsupported" | "head-changed" }`
  - `cancelAutoMerge({ ..., iid }) → void`
  - Parsers `parseGlabMergeRequest` and `parseGlabPipelineJobs`, exported for tests.
- Uses `glab api` with `--hostname` for MR, pipeline-job and project reads, and `glab mr create` / `glab api` PUT for writes. Check the exact flags against current glab docs, because `glab` isn't installed here.
- Error mapping mirrors `gh`'s: "glab not installed" and "run `glab auth login --hostname <host>`".

- [ ] **Step 1: Failing tests.**
  - Parse a captured MR JSON fixture, with and without `head_pipeline`.
  - Job status mapping: running → pending, success → success, failed → failure, skipped/manual → skipped.
  - A merge with `sha` sends the sha; an HTTP 409 maps to `head-changed`.
  - Missing binary and signed out map to the two errors.
  - The argv never runs through a shell, and the host is always passed.
- [ ] **Step 2:** Run them and expect FAIL.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** Run them and expect PASS. Run `bun run windows-runtime:check` and expect PASS.
- [ ] **Step 5:** `but commit -b improvements -m "Add GitLab merge request commands to the glab wrapper" <ids>`

### Task 3: ChangeRequestHost layer and resolver

**Files:**

- Create: `apps/server/src/changeRequests/Services/ChangeRequestHost.ts`, `apps/server/src/changeRequests/Layers/ChangeRequestHost.ts`, `apps/server/src/changeRequests/resolveChangeRequestRepository.ts`, `apps/server/src/changeRequests/gitlabMapping.ts` (+ tests next to each)
- Modify: `apps/server/src/git/runtimeLayer.ts` / `serverLayers.ts`, to provide the layer

**Interfaces:**

- Consumes: Task 2 methods and the existing `GitHubCli` methods.
- Produces:
  ```ts
  type ChangeRequestRepository =
    | { host: "github"; nameWithOwner: string; cwd: string; remoteName: string }
    | { host: "gitlab"; gitlabHost: string; projectPath: string; cwd: string; remoteName: string };
  resolveChangeRequestRepository(input: { cwd: string; branch: string | null }): Effect<ChangeRequestRepository | null, ...>
  interface ChangeRequestHostShape {
    findOpenForBranch(repo, branch): Effect<GitHubPullRequestSummary | null>
    findLatestForBranch(repo, branch): Effect<GitHubPullRequestSummary | null>
    get(repo, number): Effect<GitHubPullRequestSummary>
    create(repo, input: { head; base; title; body; draft }): Effect<GitHubPullRequestSummary>
    getDefaultBranch(repo): Effect<string>
    getWithChecks(repo, number): /* same type GitHubCli.getPullRequestWithChecks returns */
    getMergeCapabilities(repo): Effect<PullRequestMergeCapabilities>
    merge(repo, number, method): Effect<{ mergeOutcome: "merged" | "enqueued" | null }>
    setAutoMerge(repo, number, input: { enabled: boolean; method }): Effect<{ outcome: "enabled" | "disabled" | "merged" | "unsupported" }>
    getMergeReadiness(repo, number): Effect<ChangeRequestMergeReadiness>
    mergeAtHead(repo, number, input: { method; headSha }): /* same outcome type as GitHubCli.mergePullRequestAtHead */
  }
  ```
- `ChangeRequestMergeReadiness` is today's `GitHubPullRequestMergeReadiness` under a neutral name (keep a type alias with the old name). The GitLab mapping fills in:
  - `mergeStateStatus` from `detailed_merge_status`: `mergeable` → `"CLEAN"`, `ci_still_running`/`ci_must_pass` → `"BLOCKED"`, `need_rebase` → `"BEHIND"`, `conflict` → `"DIRTY"`, `draft_status` → `"DRAFT"`, otherwise `"UNKNOWN"`
  - `reviewDecision`: approvals missing → `"REVIEW_REQUIRED"`, otherwise `null`
  - `autoMergeEnabled` from `merge_when_pipeline_succeeds`
- When `isFork` is true, the GitLab implementation fails `create` with "Fork merge requests aren't supported yet." and returns `null` from the find methods.
- Summaries carry `host` through to the contracts from Task 1.

- [ ] **Step 1: Failing tests.**
  - Resolver:
    - a GitHub `origin` → github;
    - a GitLab `origin` with a GitHub `upstream`, branch pushing to `origin` → gitlab (Review Focus 1);
    - a self-hosted host `glab` is signed in to → gitlab;
    - no remote → null;
    - the cache is keyed by cwd + remote.
  - GitHub parity: each method forwards to the matching fake `GitHubCli` call with identical arguments and returns the result unchanged.
  - GitLab mapping:
    - the `mergeStateStatus` table above;
    - no head pipeline → checks `[]`, not ready (Review Focus 3);
    - fork → error and null.
- [ ] **Step 2:** Run them and expect FAIL.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** Run them and expect PASS.
- [ ] **Step 5:** `but commit -b improvements -m "Add the change-request layer for GitHub and GitLab" <ids>`

### Task 4: Move the five features onto the layer

**Files:**

- Modify: `apps/server/src/git/Layers/GitManager.ts`:
  - `findOpenPr` :928
  - `findLatestPr` :968
  - `resolveAlreadyExistingPullRequest` :1009
  - `resolveBaseBranch` :1033
  - `runPrStep` :1237
  - `pullRequestForBranch` :1383
  - `status` :1393
  - `pullRequestSnapshot` :1533 (checks only)
- Modify: `apps/server/src/pullRequests/pullRequestOperations.ts` (merge capabilities :160, merge action :176 only), `apps/server/src/pullRequests/Layers/PullRequestService.ts:77`
- Modify: `apps/server/src/pullRequestAutoFix/Layers/PullRequestAutoFixService.ts` (:155, :321)
- Modify: `apps/server/src/pullRequestAutoMerge/Layers/PullRequestAutoMergeService.ts` (:154, :180, :204, :272, :319), `pullRequestAutoMergeDecision.ts`

**Interfaces:**

- Consumes Task 3.
- Native auto-merge mode is `"github"` or `"gitlab"`, depending on `repo.host`.
- Thread PR links store `host` (and leave it absent for GitHub).

- [ ] **Step 1: Failing tests.**
  - GitManager, against a fake layer:
    - the create flow on a GitLab repo creates an MR and stores `host: "gitlab"`;
    - a GitHub repo's calls and stored link match today's;
    - a GitLab repo whose layer reports "glab not installed" shows status `pr: null` while GitHub repos are unaffected (Review Focus 2).
  - Auto-merge decision:
    - GitLab readiness with a pending pipeline → wait;
    - `head-changed` → keep waiting (Review Focus 4);
    - native GitLab enable → mode `"gitlab"`.
  - Auto-fix: a failed GitLab pipeline triggers the same flow.
- [ ] **Step 2:** Run them and expect FAIL.
- [ ] **Step 3:** Rewire. Keep the remaining `GitHubCli` uses (pane, inbox, checkout, provisioning) untouched.
- [ ] **Step 4:** Run the full `apps/server` suite and expect PASS. Rerun the known flaky ones alone: GitManager worktree, GitCore pull, AcpJsonRpcConnection.
- [ ] **Step 5:** `but commit -b improvements -m "Run PR create, status, merge, Auto-fix and Auto-merge through the change-request layer" <ids>`

### Task 5: Web wording by host

**Files:**

- Modify: `apps/web/src/components/chat/environment/EnvironmentPullRequestSection.tsx`, `environmentPullRequest.logic.ts` (prompts :289, :424; auto-merge copy :835), `apps/web/src/components/GitActionsControl.tsx`, `GitCommitDialog.tsx`, the locale JSON under `packages/shared/src/locales/en/`
- Test: `environmentPullRequest.logic.test.ts` (extend)

**Interfaces:**

- Consumes `host` on thread PR links and git status.
- GitLab gets:
  - "merge request" wording
  - "Open in GitLab" with a GitLab mark (reuse any existing icon, or add one to `lib/icons.tsx`)
  - GitLab-native auto-merge copy
  - agent prompts that say "on GitLab"
- Links that would open the Pull Requests pane open the MR's `url` for GitLab instead.

- [ ] **Step 1: Failing tests.**
  - Prompts and auto-merge copy say GitLab and "merge request" when `host` is `"gitlab"`.
  - The GitHub strings are byte-identical to today's when `host` is absent.
  - The pane-link helper returns the MR url for GitLab.
- [ ] **Step 2:** Run them and expect FAIL.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** Run the `apps/web` suite and expect PASS (the ChatMarkdown timeout is known to flake under load).
- [ ] **Step 5:** `but commit -b improvements -m "Show GitLab merge request wording in the PR panel" <ids>`

### Task 6: Final verification

- [ ] Run `bun run fmt:check`, `lint`, `typecheck`, `windows-runtime:check` and `migrations:check`, then `bun run test` at the root. Expect PASS, apart from known flakes that pass when rerun alone.
- [ ] Get an independent migration review of 150 (data preservation, replay, downgrade refusal) from a fresh subagent given only the code.
- [ ] Do an isolated launch (ports 3899/5899, scratch `SYNARA_HOME`, `SYNARA_AUTH_TOKEN` unset). On a GitHub-remote project, check the PR panel is unchanged. If `glab` and a GitLab test project are available, exercise create → status → merge. Otherwise report it as unverified.
- [ ] Commit the spec and plan: `but commit -b improvements -m "Add the GitLab merge request design and plan" docs/superpowers/specs/2026-12-09-gitlab-merge-requests-design.md docs/superpowers/plans/2026-12-09-gitlab-merge-requests.md`.
