// FILE: OnboardingDialog.tsx
// Purpose: First-run onboarding as a full-window experience: welcome → agents → import →
//          tasks → ready, over the character-built landscape. Owns step navigation and the per-run results the final receipt reads.
// Layer: Web UI overlay (mounted once from the root route)

import type { ProjectImportProvider, ProviderKind } from "@synara/contracts";
import { useEffect, useMemo, useRef, useState, type RefObject } from "react";

import { APP_BASE_NAME } from "~/branding";
import { useAnnouncementSheetSlot } from "~/components/announcementSheetSlot";
import { CHAT_SURFACE_HEADER_HEIGHT_CLASS } from "~/components/chat/chatHeaderControls";

import { Dialog, DialogPopup } from "~/components/ui/dialog";
import { isElectron } from "~/env";
import { useTranslation } from "~/i18n";
import {
  DESKTOP_TOP_BAR_TRAFFIC_LIGHT_GUTTER_CLASS,
  useDesktopTopBarWindowControlsGutterClassName,
  useHasDesktopLeadingWindowControls,
} from "~/hooks/useDesktopTopBarGutter";

import { cn, isMacNavigatorPlatform } from "~/lib/utils";
import { useProjectImportDialogStore } from "~/projectImport/projectImportDialogStore";
import { VISIBLE_PROVIDER_DESCRIPTORS } from "../betaFeatures";
import {
  isOnboardingSetupStep,
  nextOnboardingStep,
  previousOnboardingStep,
  resolveOnboardingImportOffer,
  resolveOnboardingSteps,
  type OnboardingStep,
} from "./logic";
import { OnboardingAsciiBackdrop } from "./OnboardingAsciiBackdrop";
import { useOnboardingDialogStore } from "./onboardingDialogStore";
import { OnboardingScreen } from "./OnboardingScreen";
import { FitStage } from "./stage/FitStage";
import { PROVIDER_RING_SIZE, ProviderRing } from "./stage/ProviderRing";
import { TASKS_STAGE_SIZE, TasksIllustration } from "./stage/StageIllustrations";

import { ImportStep } from "./steps/ImportStep";
import { ProvidersStep } from "./steps/ProvidersStep";
import { type OnboardingReceiptRow, ReadyStep } from "./steps/ReadyStep";
import { useOnboardingImportScan } from "./useOnboardingImportScan";
import { useProviderDetection } from "./useProviderDetection";
import { useProviderSetup } from "./useProviderSetup";

/**
 * Product illustrations sit on a calm ground: the landscape stays in the margins, where
 * it cannot fight the faux UI's own text.
 */
const ILLUSTRATION_STAGE_CLASS_NAME = "overflow-hidden bg-background/85";

type Translate = ReturnType<typeof useTranslation>["t"];

/** Counts up to ten read as words ("seven more"); larger ones stay digits. */
function numberWord(t: Translate, count: number, locale: string): string {
  return count >= 1 && count <= 10
    ? t(`onboarding:numberWord${count}`)
    : new Intl.NumberFormat(locale).format(count);
}

function capitalize(text: string, locale: string): string {
  return text.charAt(0).toLocaleUpperCase(locale) + text.slice(1);
}

function OnboardingFlow(props: {
  surfaceRef: RefObject<HTMLDivElement | null>;
  onComplete: () => void;
  projectBusy: boolean;
  onProjectBusyChange: (busy: boolean) => void;
}) {
  const providerDetection = useProviderDetection();
  const providerSetup = useProviderSetup(providerDetection);
  const openProjectImport = useProjectImportDialogStore((store) => store.openDialog);
  const markEngaged = useOnboardingDialogStore((store) => store.markEngaged);
  const { t, formatLocale } = useTranslation();
  const onMac = isMacNavigatorPlatform();

  const [step, setStep] = useState<OnboardingStep>("welcome");

  const providerSummary = providerSetup.summary;
  const connectedProviders = providerSetup.rows
    .filter((row) => row.state === "connected")
    .map((row) => row.descriptor.kind);
  const liveProviderKey = connectedProviders.join(",");
  const liveProviders = useMemo<ReadonlySet<ProviderKind>>(
    () => new Set(connectedProviders),
    // Keyed by the connected set, not the rows array rebuilt every render.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [liveProviderKey],
  );
  // Projects from Codex and Claude Code are looked up in the background as soon as one
  // of them is connected, so the import step opens with its results.
  const importProviders = useMemo<readonly ProjectImportProvider[]>(
    () => (["codex", "claudeAgent"] as const).filter((provider) => liveProviders.has(provider)),
    [liveProviders],
  );
  const importScan = useOnboardingImportScan(importProviders);
  // Latched once shown with results: importing everything must not pull the step away.
  const [importLatched, setImportLatched] = useState(false);
  useEffect(() => {
    if (step === "import" && importScan.scan === "found") setImportLatched(true);
  }, [importScan.scan, step]);

  const steps = resolveOnboardingSteps({
    offerImport:
      importLatched ||
      resolveOnboardingImportOffer({
        importProviderConnected: importProviders.length > 0,
        scan: importScan.scan,
      }),
  });
  const goBack = () => setStep(previousOnboardingStep(steps, step));
  const goNext = () => setStep(nextOnboardingStep(steps, step));
  const stepIndex = Math.max(0, steps.indexOf(step));
  const stepNumber = String(stepIndex + 1).padStart(2, "0");
  // A scan that ends with nothing to import skips the step silently, even mid-visit.
  const importStepGone = step === "import" && !steps.includes("import");
  const stepAfterImport = nextOnboardingStep(steps, "import");
  useEffect(() => {
    if (importStepGone) setStep(stepAfterImport);
  }, [importStepGone, stepAfterImport]);

  // Once the user reaches a setup step the first-run gate must not auto-close the dialog.
  useEffect(() => {
    if (isOnboardingSetupStep(step)) markEngaged();
  }, [markEngaged, step]);

  // A new project finishes the tour, once its creation has fully settled.
  const [finishAfterProject, setFinishAfterProject] = useState(false);
  const { onComplete, projectBusy } = props;
  useEffect(() => {
    if (finishAfterProject && !projectBusy) onComplete();
  }, [finishAfterProject, projectBusy, onComplete]);

  const windowControlsGutterClassName = useDesktopTopBarWindowControlsGutterClassName();
  const hasLeadingWindowControls = useHasDesktopLeadingWindowControls();

  const header = (
    <header
      className={cn(
        "drag-region relative z-20 flex shrink-0 items-center gap-2.5 border-b border-border bg-background ps-5 pe-6",
        CHAT_SURFACE_HEADER_HEIGHT_CLASS,
        isElectron && hasLeadingWindowControls && DESKTOP_TOP_BAR_TRAFFIC_LIGHT_GUTTER_CLASS,
        windowControlsGutterClassName,
      )}
    >
      <img src="/app-icons/dark.png" alt="" className="size-[26px] shrink-0" draggable={false} />
      <span className="text-ui-lg font-medium tracking-[-0.01em] text-foreground">
        {APP_BASE_NAME}
      </span>
      <span className="flex-1" />
      <span className="pe-4 text-ui-sm text-muted-foreground tabular-nums">
        {stepNumber} / {String(steps.length).padStart(2, "0")}
      </span>
      <button
        type="button"
        disabled={props.projectBusy}
        className="cursor-pointer text-ui text-foreground transition-opacity hover:opacity-70 disabled:opacity-50 motion-reduce:transition-none"
        onClick={props.onComplete}
      >
        {t("onboarding:skipIntro")}
      </button>
    </header>
  );

  const providerNames = VISIBLE_PROVIDER_DESCRIPTORS.slice(0, 3).map((d) => d.displayName);
  const moreProviders = VISIBLE_PROVIDER_DESCRIPTORS.length - providerNames.length;
  const agentList =
    moreProviders > 0
      ? `${providerNames.join(", ")} and ${t("onboarding:welcomeMoreAgents", {
          count: moreProviders,
          amount: numberWord(t, moreProviders, formatLocale),
        })}`
      : providerNames.join(", ");
  const readyAgents = providerSummary.connected;

  const screen = (() => {
    switch (step) {
      case "welcome":
        return (
          <OnboardingScreen
            lead={t("onboarding:welcomeLead", { app: APP_BASE_NAME })}
            statement={t("onboarding:welcomeStatement")}
            description={t(
              onMac ? "onboarding:welcomeDescriptionMac" : "onboarding:welcomeDescriptionComputer",
              { agents: agentList },
            )}
            actionsPlacement="inline"
            primary={{ label: t("common:getStarted"), onClick: goNext }}
            stageClassName="overflow-hidden"
          >
            <FitStage width={PROVIDER_RING_SIZE + 80} height={PROVIDER_RING_SIZE + 40}>
              <div className="flex size-full items-center justify-center">
                <ProviderRing live={liveProviders} />
              </div>
            </FitStage>
          </OnboardingScreen>
        );
      case "agents":
        return (
          <OnboardingScreen
            number={stepNumber}
            lead={t("onboarding:agentsLead")}
            statement={
              providerSummary.detecting > 0
                ? t(onMac ? "onboarding:agentsCheckingMac" : "onboarding:agentsCheckingComputer")
                : readyAgents > 0
                  ? t(onMac ? "onboarding:agentsReadyMac" : "onboarding:agentsReadyComputer", {
                      count: readyAgents,
                      amount: capitalize(numberWord(t, readyAgents, formatLocale), formatLocale),
                    })
                  : t("onboarding:agentsSetUp")
            }
            description={t("onboarding:agentsDescription")}
            secondary={{ label: t("common:app_back"), onClick: goBack }}
            primary={{ label: t("git:continue"), onClick: goNext }}
          >
            <ProvidersStep detection={providerDetection} setup={providerSetup} />
          </OnboardingScreen>
        );
      case "import":
        return (
          <ImportStep
            number={stepNumber}
            onMac={onMac}
            amount={(count) => capitalize(numberWord(t, count, formatLocale), formatLocale)}
            scan={importScan}
            onBack={goBack}
            onNext={goNext}
            onChooseWhich={() => openProjectImport()}
            onBusyChange={props.onProjectBusyChange}
          />
        );
      case "tasks":
        return (
          <OnboardingScreen
            number={stepNumber}
            lead={t("onboarding:tasksLead")}
            statement={t("onboarding:tasksStatement")}
            description={t("onboarding:tasksDescription", { app: APP_BASE_NAME })}
            secondary={{ label: t("common:app_back"), onClick: goBack }}
            primary={{ label: t("git:continue"), onClick: goNext }}
            stageClassName={ILLUSTRATION_STAGE_CLASS_NAME}
          >
            <div className="size-full px-8 py-10">
              <FitStage {...TASKS_STAGE_SIZE}>
                <TasksIllustration />
              </FitStage>
            </div>
          </OnboardingScreen>
        );
      case "ready": {
        const receipt: readonly OnboardingReceiptRow[] = [
          {
            label: t("onboarding:receiptAgents"),
            value:
              providerSummary.detecting > 0
                ? t("settings:checking")
                : [
                    readyAgents > 0
                      ? t("onboarding:receiptAgentsReady", { count: readyAgents })
                      : t("onboarding:receiptNoneYet"),
                    // A signed-out agent is the one thing still owed after the tour.
                    ...(providerSummary.needsSignIn > 0
                      ? [
                          t("onboarding:receiptAgentsNeedSignIn", {
                            count: providerSummary.needsSignIn,
                          }),
                        ]
                      : []),
                  ].join(" · "),
            done: readyAgents > 0,
          },
        ];
        return (
          <ReadyStep
            receipt={receipt}
            live={liveProviders}
            onProjectAdded={() => setFinishAfterProject(true)}
            onExplore={props.onComplete}
            onBack={goBack}
            onBusyChange={props.onProjectBusyChange}
          />
        );
      }
    }
  })();

  return (
    <div
      ref={props.surfaceRef}
      className="relative flex min-h-0 flex-1 flex-col outline-none"
      tabIndex={-1}
    >
      <OnboardingAsciiBackdrop />
      {/* Keeps the hero copy legible over the landscape. */}
      <div
        aria-hidden
        className="pointer-events-none absolute inset-x-0 top-0 h-[400px] bg-linear-to-b from-background/90 via-background/80 via-65% to-transparent"
      />
      {header}
      <div className="relative z-10 flex min-h-0 flex-1 flex-col">{screen}</div>
    </div>
  );
}

export function OnboardingDialog(props: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onComplete: () => void;
}) {
  // The first-run gate already decides eligibility. Replays remain available after
  // a startup handoff, but still share the slot with any surface currently showing.
  const { open } = useAnnouncementSheetSlot(props.open, true, false);
  // Project creation cannot be aborted: closing the tour mid-create would report a skip
  // while a project still appears afterwards, so dismissal waits for it to settle.
  const [projectBusy, setProjectBusy] = useState(false);
  // Focus the surface, not the first control ("Skip intro"), so Enter means "continue".
  const surfaceRef = useRef<HTMLDivElement>(null);
  const handleOpenChange = (open: boolean) => {
    if (!open && projectBusy) return;
    props.onOpenChange(open);
  };
  const complete = () => {
    if (projectBusy) return;
    props.onComplete();
  };
  return (
    <Dialog open={open} onOpenChange={handleOpenChange}>
      <DialogPopup
        fullScreen
        showCloseButton={false}
        initialFocus={surfaceRef}
        className="overflow-hidden bg-background"
      >
        {/* Remount per open so a replay from Settings starts at the first step. */}
        {open ? (
          <OnboardingFlow
            surfaceRef={surfaceRef}
            onComplete={complete}
            projectBusy={projectBusy}
            onProjectBusyChange={setProjectBusy}
          />
        ) : null}
      </DialogPopup>
    </Dialog>
  );
}
