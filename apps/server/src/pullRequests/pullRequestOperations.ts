import type { OrchestrationProject, PullRequestDetail, ThreadId } from "@synara/contracts";
import { githubAvatarUrlForLogin } from "@synara/shared/githubAvatar";
import { parseGitLabRepositoryReference } from "@synara/shared/gitlabRepository";
import { Effect } from "effect";

import type {
  ChangeRequestHostShape,
  ChangeRequestRepository,
} from "../changeRequests/Services/ChangeRequestHost";
import type { GitHubCliShape } from "../git/Services/GitHubCli";
import type { ProjectPullRequestPinsShape } from "../persistence/Services/ProjectPullRequestPins";
import { isPullRequestMergeMethodAllowed } from "../pullRequests.logic";
import type { PullRequestServiceShape } from "./Services/PullRequestService";

type PullRequestOperations = Pick<
  PullRequestServiceShape,
  "detail" | "diff" | "action" | "comment" | "setPinned" | "mergeCapabilities"
>;

const githubRepository = (
  project: OrchestrationProject,
  nameWithOwner: string,
): ChangeRequestRepository => ({
  host: "github",
  nameWithOwner,
  cwd: project.workspaceRoot,
  remoteName: null,
});

export function makePullRequestOperations(dependencies: {
  github: GitHubCliShape;
  /** Merge and merge capabilities; the only operations that also serve GitLab projects. */
  changeRequests: ChangeRequestHostShape;
  pins: ProjectPullRequestPinsShape;
  findProject: (
    projectId: Parameters<PullRequestServiceShape["detail"]>[0]["projectId"],
  ) => Effect.Effect<OrchestrationProject, unknown>;
  validateRepository: (repository: string) => Effect.Effect<string, Error>;
  validateProjectRepository: (
    project: OrchestrationProject,
    repository: string,
  ) => Effect.Effect<string, unknown>;
  loadMergeCapabilities: (
    cwd: string,
    repository: string,
  ) => Effect.Effect<PullRequestDetail["mergeCapabilities"], unknown>;
  withGitHubRead: GitHubCliShape["withRead"];
  /** The thread's checkout when the thread belongs to `project`, else null. */
  findThreadCwd?: (
    threadId: ThreadId,
    project: OrchestrationProject,
  ) => Effect.Effect<string | null, unknown>;
  /** Short server cache around a validated detail read; honours `forceRefresh`. */
  cacheDetail: (
    input: { projectId: string; repository: string; number: number; forceRefresh: boolean },
    load: Effect.Effect<PullRequestDetail, unknown>,
  ) => Effect.Effect<PullRequestDetail, unknown>;
  /** `wholeRepository` covers stacked merges, which change every PR below the merged one. */
  finalizeMutationCaches: (
    repository: string,
    number: number,
    options: { readonly wholeRepository: boolean },
  ) => Effect.Effect<void, never>;
}): PullRequestOperations {
  const loadDetail = (project: OrchestrationProject, repositoryInput: string, number: number) =>
    Effect.gen(function* () {
      const repository = yield* dependencies.validateProjectRepository(project, repositoryInput);
      const [owner = "", repo = ""] = repository.split("/");
      const [detail, mergeCapabilities, reviewCommentsResult, stackResult] = yield* Effect.all(
        [
          dependencies.withGitHubRead(
            dependencies.github.getPullRequestDetail({
              cwd: project.workspaceRoot,
              repository,
              number,
            }),
          ),
          dependencies.loadMergeCapabilities(project.workspaceRoot, repository),
          dependencies
            .withGitHubRead(
              dependencies.github.getPullRequestReviewComments({
                cwd: project.workspaceRoot,
                host: "github.com",
                owner,
                repo,
                number,
              }),
            )
            .pipe(
              Effect.map((result) => ({ ...result, incomplete: false })),
              Effect.catch(() =>
                Effect.succeed({ comments: [], truncated: false, incomplete: true }),
              ),
            ),
          dependencies
            .withGitHubRead(
              dependencies.github.getPullRequestStack({
                cwd: project.workspaceRoot,
                repository,
                number,
              }),
            )
            .pipe(
              Effect.map((stack) => ({ stack, incomplete: false as const })),
              Effect.catch(() => Effect.succeed({ stack: null, incomplete: true as const })),
            ),
        ],
        { concurrency: 4 },
      );
      const comments = [
        ...detail.comments,
        ...reviewCommentsResult.comments.map((comment) => ({
          id: comment.id,
          kind: "review-comment" as const,
          author: comment.author
            ? {
                login: comment.author,
                name: null,
                avatarUrl: githubAvatarUrlForLogin(comment.author),
                url: null,
              }
            : null,
          body: comment.body,
          createdAt: comment.createdAt ?? detail.updatedAt,
          updatedAt: null,
          url: comment.url,
          path: comment.path,
          reviewState: null,
        })),
      ].toSorted((left, right) => left.createdAt.localeCompare(right.createdAt));
      return {
        projectId: project.id,
        projectTitle: project.title,
        workspaceRoot: project.workspaceRoot,
        repository,
        ...detail,
        comments,
        commentsTruncated: reviewCommentsResult.truncated,
        commentsIncomplete: reviewCommentsResult.incomplete,
        mergeCapabilities,
        stack: stackResult.stack,
        stackMetadataIncomplete: stackResult.incomplete,
      } satisfies PullRequestDetail;
    });

  const detail: PullRequestServiceShape["detail"] = (input) =>
    Effect.gen(function* () {
      const project = yield* dependencies.findProject(input.projectId);
      // Validate before touching the cache so a crafted repository never reads a cached entry.
      const repository = yield* dependencies.validateProjectRepository(project, input.repository);
      return yield* dependencies.cacheDetail(
        {
          projectId: project.id,
          repository,
          number: input.number,
          forceRefresh: input.forceRefresh === true,
        },
        loadDetail(project, repository, input.number),
      );
    });

  const diff: PullRequestServiceShape["diff"] = (input) =>
    Effect.gen(function* () {
      const project = yield* dependencies.findProject(input.projectId);
      const repository = yield* dependencies.validateProjectRepository(project, input.repository);
      return yield* dependencies.withGitHubRead(
        dependencies.github.getPullRequestDiff({
          cwd: project.workspaceRoot,
          repository,
          number: input.number,
        }),
      );
    });

  /**
   * A GitLab `host/path` reference, accepted only when one of the checkout's remotes points at
   * that GitLab project. The thread's checkout is read when the caller names a thread of this
   * project; otherwise the project's. Null for anything else (GitHub `owner/repo` never parses as
   * GitLab, so GitHub references read no git config).
   */
  const resolveProjectGitLabRepository = (
    project: OrchestrationProject,
    reference: string,
    threadId: ThreadId | undefined,
  ) =>
    Effect.gen(function* () {
      const requested = parseGitLabRepositoryReference(reference);
      if (!requested) return null;
      const threadCwd =
        threadId && dependencies.findThreadCwd
          ? yield* dependencies.findThreadCwd(threadId, project)
          : null;
      const resolved = yield* dependencies.changeRequests.findGitLabRemote({
        cwd: threadCwd ?? project.workspaceRoot,
        gitlabHost: requested.host,
        projectPath: requested.path,
      });
      if (!resolved) {
        return yield* Effect.fail(
          new Error("This GitLab project is not the project's repository."),
        );
      }
      return resolved;
    });

  const mergeGitLab = (
    project: OrchestrationProject,
    repository: ChangeRequestRepository,
    input: Parameters<PullRequestServiceShape["action"]>[0],
  ) =>
    Effect.gen(function* () {
      const mergeMethod = input.mergeMethod ?? "merge";
      const capabilities = yield* dependencies.changeRequests.getMergeCapabilities(repository);
      if (!isPullRequestMergeMethodAllowed(capabilities, mergeMethod)) {
        return yield* Effect.fail(
          new Error(`The repository does not allow the ${mergeMethod} merge method.`),
        );
      }
      const result = yield* dependencies.changeRequests
        .merge(repository, input.number, mergeMethod)
        .pipe(
          Effect.ensuring(
            dependencies.finalizeMutationCaches(input.repository, input.number, {
              wholeRepository: true,
            }),
          ),
        );
      return {
        projectId: project.id,
        repository: input.repository,
        number: input.number,
        workspaceRoot: project.workspaceRoot,
        mergeOutcome: result.mergeOutcome,
      };
    });

  const action: PullRequestServiceShape["action"] = (input) =>
    Effect.gen(function* () {
      const project = yield* dependencies.findProject(input.projectId);
      // GitLab merge requests support only Merge here; every other action stays GitHub-only and
      // is rejected by `validateProjectRepository` below exactly as before.
      if (input.action === "merge") {
        const gitlabRepository = yield* resolveProjectGitLabRepository(
          project,
          input.repository,
          input.threadId,
        );
        if (gitlabRepository) return yield* mergeGitLab(project, gitlabRepository, input);
      }
      const repository = yield* dependencies.validateProjectRepository(project, input.repository);
      if (input.action === "merge") {
        const mergeMethod = input.mergeMethod ?? "merge";
        // These reads authorize a user mutation, so they bypass the background pause.
        const capabilities = yield* dependencies.changeRequests.getMergeCapabilities(
          githubRepository(project, repository),
        );
        if (!isPullRequestMergeMethodAllowed(capabilities, mergeMethod)) {
          return yield* Effect.fail(
            new Error(`The repository does not allow the ${mergeMethod} merge method.`),
          );
        }
        yield* dependencies.github.getPullRequestStack({
          cwd: project.workspaceRoot,
          repository,
          number: input.number,
        });
      }
      const result = yield* (
        input.action === "merge"
          ? dependencies.changeRequests.merge(
              githubRepository(project, repository),
              input.number,
              input.mergeMethod,
            )
          : dependencies.github.runPullRequestAction({
              cwd: project.workspaceRoot,
              repository,
              number: input.number,
              action: input.action,
              ...(input.mergeMethod ? { mergeMethod: input.mergeMethod } : {}),
            })
      ).pipe(
        Effect.ensuring(
          dependencies.finalizeMutationCaches(repository, input.number, {
            wholeRepository: input.action === "merge",
          }),
        ),
      );
      return {
        projectId: project.id,
        repository,
        number: input.number,
        workspaceRoot: project.workspaceRoot,
        mergeOutcome: result.mergeOutcome,
      };
    });

  const comment: PullRequestServiceShape["comment"] = (input) =>
    Effect.gen(function* () {
      const project = yield* dependencies.findProject(input.projectId);
      const repository = yield* dependencies.validateProjectRepository(project, input.repository);
      yield* dependencies.github
        .commentOnPullRequest({
          cwd: project.workspaceRoot,
          repository,
          number: input.number,
          body: input.body,
        })
        .pipe(
          Effect.ensuring(
            dependencies.finalizeMutationCaches(repository, input.number, {
              wholeRepository: false,
            }),
          ),
        );
      return {
        projectId: project.id,
        repository,
        number: input.number,
        workspaceRoot: project.workspaceRoot,
        mergeOutcome: null,
      };
    });

  const setPinned: PullRequestServiceShape["setPinned"] = (input) =>
    Effect.gen(function* () {
      const project = yield* dependencies.findProject(input.projectId);
      // Clearing an orphaned pin intentionally requires only a valid canonical repository key.
      const repository = yield* input.isPinned
        ? dependencies.validateProjectRepository(project, input.repository)
        : dependencies.validateRepository(input.repository);
      yield* dependencies.pins.setPinned({
        projectId: project.id,
        repositoryKey: repository.toLowerCase(),
        number: input.number,
        isPinned: input.isPinned,
      });
      return {
        projectId: project.id,
        repository,
        number: input.number,
        isPinned: input.isPinned,
      };
    });

  /**
   * Merge capabilities on their own, for the GitLab pane's Merge control (GitHub panes get them
   * inside `detail`). GitHub references go through the same validated, cached read as `detail`.
   */
  const mergeCapabilities: PullRequestServiceShape["mergeCapabilities"] = (input) =>
    Effect.gen(function* () {
      const project = yield* dependencies.findProject(input.projectId);
      const gitlabRepository = yield* resolveProjectGitLabRepository(
        project,
        input.repository,
        input.threadId,
      );
      if (gitlabRepository) {
        return yield* dependencies.changeRequests.getMergeCapabilities(gitlabRepository);
      }
      const repository = yield* dependencies.validateProjectRepository(project, input.repository);
      return yield* dependencies.loadMergeCapabilities(project.workspaceRoot, repository);
    });

  return { detail, diff, action, comment, setPinned, mergeCapabilities };
}
