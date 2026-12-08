// FILE: OpenAiCompatibleTextGeneration.ts
// Purpose: TextGenerationShape backed by a user-configured OpenAI-compatible endpoint.
// It reuses the shared prompts, structured-output decoding and sanitizers so its
// results match the provider-backed implementations.
// Layer: Server text generation (used by ProviderTextGeneration before its fallback)

import { Effect, type Schema } from "effect";
import { sanitizeGeneratedThreadTitle } from "@synara/shared/chatThreads";
import { sanitizeBranchFragment, sanitizeFeatureBranchName } from "@synara/shared/git";

import { TextGenerationError } from "../Errors.ts";
import type { TextGenerationOperation, TextGenerationShape } from "../Services/TextGeneration.ts";
import {
  requestChatCompletion,
  type ResolvedTextGenerationEndpoint,
} from "../openAiCompatibleEndpoint.ts";
import {
  buildAutomationCompletionEvaluationPrompt,
  buildAutomationIntentPrompt,
  buildBranchNamePrompt,
  buildCommitMessagePrompt,
  buildComposerPredictionPrompt,
  buildDiffSummaryPrompt,
  buildPrContentPrompt,
  buildProjectDigestPrompt,
  buildThreadRecapPrompt,
  buildThreadTitlePrompt,
  decodeStructuredTextGenerationOutput,
  sanitizeCommitSubject,
  sanitizeComposerPrediction,
  sanitizeDiffSummary,
  sanitizePrTitle,
  sanitizeThreadRecap,
  type RawTextFallback,
} from "../textGenerationShared.ts";

export const OPENAI_COMPATIBLE_TEXT_GENERATION_LABEL = "OpenAI-compatible endpoint";

export type ChatCompletionRequester = (input: {
  readonly endpoint: ResolvedTextGenerationEndpoint;
  readonly prompt: string;
  readonly signal?: AbortSignal;
}) => Promise<string>;

export function makeOpenAiCompatibleTextGeneration(
  endpoint: ResolvedTextGenerationEndpoint,
  requester: ChatCompletionRequester = requestChatCompletion,
): TextGenerationShape {
  const run = <S extends Schema.Top>(input: {
    readonly operation: TextGenerationOperation;
    readonly prompt: string;
    readonly outputSchemaJson: S;
    readonly rawTextFallback?: RawTextFallback;
  }) =>
    Effect.tryPromise({
      try: (signal) => requester({ endpoint, prompt: input.prompt, signal }),
      catch: (cause) =>
        new TextGenerationError({
          operation: input.operation,
          detail:
            cause instanceof Error
              ? cause.message
              : `${OPENAI_COMPATIBLE_TEXT_GENERATION_LABEL} request failed.`,
          cause,
        }),
    }).pipe(
      Effect.flatMap((raw) =>
        decodeStructuredTextGenerationOutput({
          schema: input.outputSchemaJson,
          raw,
          operation: input.operation,
          providerLabel: OPENAI_COMPATIBLE_TEXT_GENERATION_LABEL,
          ...(input.rawTextFallback ? { rawTextFallback: input.rawTextFallback } : {}),
        }),
      ),
    );

  return {
    generateCommitMessage: (input) =>
      run({
        operation: "generateCommitMessage",
        ...buildCommitMessagePrompt({
          writingPreferences: input.writingPreferences,
          branch: input.branch,
          stagedSummary: input.stagedSummary,
          stagedPatch: input.stagedPatch,
          includeBranch: input.includeBranch === true,
        }),
      }).pipe(
        Effect.map((generated) => ({
          subject: sanitizeCommitSubject(generated.subject),
          body: generated.body.trim(),
          ...("branch" in generated && typeof generated.branch === "string"
            ? { branch: sanitizeFeatureBranchName(generated.branch) }
            : {}),
        })),
      ),
    generatePrContent: (input) =>
      run({
        operation: "generatePrContent",
        ...buildPrContentPrompt({
          writingPreferences: input.writingPreferences,
          baseBranch: input.baseBranch,
          headBranch: input.headBranch,
          commitSummary: input.commitSummary,
          diffSummary: input.diffSummary,
          diffPatch: input.diffPatch,
          ...(input.prTemplate !== undefined ? { prTemplate: input.prTemplate } : {}),
        }),
      }).pipe(
        Effect.map((generated) => ({
          title: sanitizePrTitle(generated.title),
          body: generated.body.trim(),
        })),
      ),
    generateDiffSummary: (input) =>
      run({
        operation: "generateDiffSummary",
        ...buildDiffSummaryPrompt({ patch: input.patch }),
      }).pipe(Effect.map((generated) => ({ summary: sanitizeDiffSummary(generated.summary) }))),
    generateBranchName: (input) =>
      run({
        operation: "generateBranchName",
        ...buildBranchNamePrompt({
          message: input.message,
          ...(input.attachments ? { attachments: input.attachments } : {}),
        }),
      }).pipe(Effect.map((generated) => ({ branch: sanitizeBranchFragment(generated.branch) }))),
    generateThreadTitle: (input) =>
      run({
        operation: "generateThreadTitle",
        ...buildThreadTitlePrompt({
          message: input.message,
          ...(input.context ? { context: input.context } : {}),
          ...(input.attachments ? { attachments: input.attachments } : {}),
          ...(input.maxWords !== undefined ? { maxWords: input.maxWords } : {}),
        }),
      }).pipe(
        Effect.map((generated) => ({
          title: sanitizeGeneratedThreadTitle(generated.title, input.maxWords),
        })),
      ),
    generateThreadRecap: (input) =>
      run({
        operation: "generateThreadRecap",
        ...buildThreadRecapPrompt({
          ...(input.previousRecap ? { previousRecap: input.previousRecap } : {}),
          newMaterial: input.newMaterial,
          ...(input.currentState ? { currentState: input.currentState } : {}),
        }),
      }).pipe(
        Effect.map((generated) => ({
          recap: sanitizeThreadRecap(generated.recap, input.previousRecap),
        })),
      ),
    generateComposerPrediction: (input) =>
      run({
        operation: "generateComposerPrediction",
        ...buildComposerPredictionPrompt({ conversation: input.conversation }),
      }).pipe(
        Effect.map((generated) => ({
          suggestion: sanitizeComposerPrediction(generated.suggestion),
        })),
      ),
    generateProjectDigest: (input) =>
      run({
        operation: "generateProjectDigest",
        ...buildProjectDigestPrompt({
          ...(input.previousSummary ? { previousSummary: input.previousSummary } : {}),
          activity: input.activity,
          coverage: input.coverage,
          pinnedFocus: input.pinnedFocus,
        }),
      }),
    generateAutomationIntent: (input) =>
      run({
        operation: "generateAutomationIntent",
        ...buildAutomationIntentPrompt({
          message: input.message,
          ...(input.defaultMode ? { defaultMode: input.defaultMode } : {}),
          nowIso: input.nowIso,
        }),
      }),
    evaluateAutomationCompletion: (input) =>
      run({
        operation: "evaluateAutomationCompletion",
        ...buildAutomationCompletionEvaluationPrompt(input),
      }),
  } satisfies TextGenerationShape;
}
