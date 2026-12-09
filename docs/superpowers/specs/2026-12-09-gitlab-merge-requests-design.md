# GitLab merge requests — design

## Why

Synara's pull request features only work with GitHub. The user wants the same everyday loop on GitLab: open a merge request from the commit/push flow, watch its pipeline, merge it, and use the automation Synara already has (Auto-fix CI, Auto-merge). This also closes one of the remaining gaps against T3 Code, which supports several Git hosting services.

## Scope (user-chosen: "Core + automation")

In scope, for GitLab repositories:

1. **Create**: the commit/push/"create PR" action opens a merge request (MR) when the project's remote is on GitLab. It finds an existing open MR for the branch first, as it does for GitHub.
2. **Status**: the Environment panel's pull request section shows the MR: number, title, state, draft, mergeability or conflicts, and its pipeline as checks. Status in the git status `pr` field works too.
3. **Merge**: the panel's Merge action merges the MR, offering only the merge methods the project allows (merge commit, squash, fast-forward/rebase).
4. **Auto-fix CI**: the existing watcher works on failed GitLab pipelines.
5. **Auto-merge**: the existing opt-in Auto-merge works on MRs. It uses GitLab's native "merge when pipeline succeeds" (auto-merge) when the project allows it. Otherwise Synara's own merge runs, pinned to the checked head commit (`sha`).

Hosts: gitlab.com and self-hosted GitLab, through whichever hosts `glab` is signed in to. Detection is the same as the inbox's (`resolveGitLabProject` in `apps/server/src/githubInbox/gitlabInboxIssues.ts`).

## Non-goals

- The Pull Requests pane and route (`components/pullRequest/*`, `/pull-requests`) for MRs: details, diff, review threads, stacks, comments. MRs open in GitLab's own web page from the panel. That is a later project.
- Checking out someone else's MR into a thread (`preparePullRequestThread`).
- Bitbucket or other hosts. The new layer makes them possible later, but none is added now.
- GitLab review approvals as a merge gate beyond what GitLab's own mergeability reports.

## Anti-goals

- **Any change in GitHub behaviour.** GitHub output, errors, timing and persisted data must stay identical. The existing GitHub tests must pass unchanged, apart from mechanical renames of what they inject.
- A GitLab failure that breaks or slows the panel for GitHub repositories, or for repositories with no remote.

## Approaches

|                | Approach                                                                                        | Trade-off                                                                                                                             |
| -------------- | ----------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------- |
| **A (picked)** | One shared merge-request layer with a GitHub and a GitLab implementation, chosen per repository | Most refactoring up front, but GitHub code stays in one place, and the pane or Bitbucket can be added later without duplicating logic |
| B              | An `if GitLab` branch in each of the ~5 features that call `gh`                                 | Faster to start; duplicates logic in each feature and multiplies the cost of later additions                                          |

## Design

### Server: a change-request layer

New service **`ChangeRequestHost`**, an Effect service like `GitHubCli`. It covers only the operations the five in-scope features use:

- `findOpenForBranch`
- `findLatestForBranch`
- `get`
- `create`
- `getDefaultBranch`
- `getWithChecks`
- `getMergeCapabilities`
- `merge` (with method)
- `setAutoMerge` (enable/disable, outcomes `enabled | disabled | merged | unsupported`)
- `getMergeReadiness`
- `mergeAtHead` (pinned to a head sha)

Every operation takes a resolved repository reference.

- **GitHub implementation**: a thin adapter that forwards to the existing `GitHubCli` methods (`listOpenPullRequests`, `listPullRequests`, `getPullRequest`, `createPullRequest`, `getDefaultBranch`, `getPullRequestWithChecks`, `getRepositoryMergeCapabilities`, `runPullRequestAction` merge, `setPullRequestAutoMerge`, `getPullRequestMergeReadiness`, `mergePullRequestAtHead`) and returns their results unchanged.
- **GitLab implementation**: extend `GitLabCli` (`apps/server/src/git/Services/GitLabCli.ts`, `Layers/GitLabCli.ts`) with MR methods. Use `glab mr …` subcommands, and `glab api` with `--hostname` where a subcommand gives no machine-readable output. Errors follow the `gh` mapping style: "glab not installed", "run `glab auth login --hostname <host>`".
- **Resolver**: given a project's cwd/remotes, return `{ host: "github" | "gitlab", ref }`.
  - Detect GitHub first, using today's `parseGitHubRepositoryNameWithOwnerFromRemoteUrl` logic, so GitHub resolution is unchanged.
  - Then try GitLab with `resolveGitLabProject`.
  - Otherwise none, which keeps today's "no repository detected" path.
  - Cache per cwd, the way remote resolution is cached today.

**Mapping GitLab into existing shapes.** Contracts stay GitHub-shaped, and GitLab fills them:

| Field                    | GitLab value                                                                   |
| ------------------------ | ------------------------------------------------------------------------------ |
| number                   | MR `iid`                                                                       |
| url                      | MR `web_url`                                                                   |
| state                    | opened → open; merged; closed                                                  |
| isDraft                  | `draft`                                                                        |
| mergeability / conflicts | from `detailed_merge_status` and `has_conflicts`                               |
| checks                   | the head pipeline's jobs (name, status → pending/success/failure/skipped, url) |
| merge methods            | from the project's `merge_method` and `squash_option`                          |
| native auto-merge        | `merge_when_pipeline_succeeds` / auto-merge                                    |
| merge pinned to head     | `sha`                                                                          |

**Callers moved onto the layer:**

- the PR step, status, `findOpenPr`/`findLatestPr` and `resolveBaseBranch` in `GitManager.ts`
- the merge action and merge capabilities in `pullRequests/pullRequestOperations.ts` (only the merge path; the rest of the pane stays GitHub-only)
- `PullRequestAutoFixService`
- `PullRequestAutoMergeService` and its decision logic, which reads readiness through the layer's neutral readiness type instead of `GitHubPullRequestMergeReadiness`

### Decisions settled after the builder check (designer's calls)

- **Which host, when a repository has both.** The resolver works per branch, like today's GitHub path (`GitManager.ts` reads `remote.<branchRemote>.url`). It looks at the remote the branch pushes to, or the default remote when the branch has none. GitHub is tried first, then GitLab. The cache key is cwd + remote name. Branches that push to GitHub behave exactly as today. A branch that pushes to GitLab now gets an MR instead of the "no repository" path.
- **Forks are out of scope.** Only same-project MRs are supported, where the source and target project are the GitLab project of the push remote. When `glab` reports the push remote's project as a fork, or an existing MR for the branch comes from another project, the create action fails with a clear "fork merge requests aren't supported yet" error, and status shows no MR rather than a wrong one.
- **Downgrade safety.** Follow the rule in `packages/contracts/src/orchestration.ts` (around lines 1050–1052): persisted values that older builds cannot decode need a migration version bump, so older builds refuse the database with "database too new" instead of failing silently. This means:
  - add a marker migration (150) with no schema change, unless the builder finds a real column to add;
  - make `PullRequestAutoMergeRepository` decode rows one at a time, so a single unreadable row can't break the whole list;
  - run `bun run migrations:check` and get an independent migration review (AGENTS.md).

### Contracts (additive only)

- The thread pull request link (`OrchestrationThreadPullRequest`, plus `GitStatusPr` and the resolved PR) gains an optional `host?: "github" | "gitlab"`. Absent means GitHub, so stored data stays valid.
- `PullRequestAutoMergeMode` gains `"gitlab"` for GitLab-native auto-merge. Existing `"github"` and `"synara"` rows keep their meaning. Migration 149's table stores mode as text with no CHECK constraint, so the schema doesn't change. The version bump comes from the downgrade-safety rule above.
- No other shape changes.

### Web (UI change authorized by the user's scope choice)

- The Environment panel's pull request section reads `host`:
  - Wording becomes "merge request" and "Open in GitLab", with a GitLab mark. GitHub wording stays exactly as is.
  - The Auto-merge submenu text names GitLab when native.
  - Agent prompts built in `environmentPullRequest.logic.ts` say "on GitLab".
- The commit dialog / Git actions say "Create merge request" for GitLab projects.
- Use the existing `repositoryHostingServiceName` helper and the locale files, with `text-ui*` tokens.
- The Pull Requests pane stays GitHub-only. For a GitLab MR, links that would open the pane open the MR's web page instead.

## Constraints

- Every `glab` invocation goes through the same process boundary `gh` uses (shared process runtime, Windows argument handling), with no direct `child_process` calls. Run `bun run windows-runtime:check`.
- GitLab reads use the same rate-limited read queue pattern as GitHub reads.
- Repository files, CLI output and remote URLs are untrusted. Parse defensively and never pass them to a shell.
- Ships in Stable and Beta.
- Commits are local on `improvements` via `but` and never pushed. The "Finish in background" session works in the same checkout on desktop/quit files: don't touch them.

## Left to the builder

- Exact `glab` subcommands and flags. `glab` isn't installed on this machine, so check them against current glab docs.
- Whether to call `glab api` directly for MR reads.
- Exact type names inside the layer.
- How to split the GitHub adapter across files.
- Test layout:
  - parsers for every glab JSON shape
  - the resolver: GitHub first, GitLab, none, self-hosted host
  - the GitLab layer against a fake `glab`
  - GitHub adapter parity
  - auto-merge decisions with GitLab readiness
  - web wording by host
- Verification:
  - all checks, plus `windows-runtime:check`
  - an isolated launch showing GitHub unchanged
  - no real GitLab MR exercised unless `glab` and a test project are available; report that gap if not.
