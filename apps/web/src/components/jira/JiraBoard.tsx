// FILE: JiraBoard.tsx
// Purpose: The Jira panel's board view, drawn like Orca's: each status is a bordered, tinted
//          lane with a header bar (status pill and count) over its cards; one lane per status
//          of the filtered project (or per status category across projects). Cards are flat
//          and carry Orca's facts in Synara's type: key and priority, the summary, then the
//          assignee and when it was updated, with "Open in Jira" on hover. Dragging
//          a card onto a column runs the workflow transition into it. Drag mechanics mirror
//          KanbanProjectBoardView (pointer sensor with a 6px threshold, pointer-within then
//          closest-corners collisions, a DragOverlay clone, the trailing click swallowed).
//          While a card is dragged, columns its workflow cannot reach are dimmed and marked
//          "Not allowed" and refuse the drop; the move shows at once and rolls back with a
//          toast when Jira refuses it.
// Layer: Jira presentation
// Exports: JiraBoard

import {
  type CollisionDetection,
  DndContext,
  type DragEndEvent,
  type DragStartEvent,
  DragOverlay,
  PointerSensor,
  closestCorners,
  pointerWithin,
  useDraggable,
  useDroppable,
  useSensor,
  useSensors,
} from "@dnd-kit/core";
import type { JiraIssueSummary, JiraTransition } from "@synara/contracts";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useRef, useState } from "react";

import {
  PR_FINE_TEXT_CLASS_NAME,
  PR_META_TEXT_CLASS_NAME,
  PR_QUIET_INK_CLASS_NAME,
} from "~/components/pullRequest/pullRequestText";
import { Button } from "~/components/ui/button";
import { toastManager } from "~/components/ui/toast";
import { useTranslation } from "~/i18n";
import { ExternalLinkIcon } from "~/lib/icons";
import {
  jiraErrorDescription,
  jiraProjectStatusesQueryOptions,
  jiraTransitionsQueryOptions,
} from "~/lib/jiraReactQuery";
import { openExternalLink } from "~/lib/linkChips";
import { formatRelativeTime } from "~/lib/relativeTime";
import { cn } from "~/lib/utils";
import {
  JIRA_SURFACE_CLASS_NAME,
  JiraIssueTypeIcon,
  JiraPriorityLabel,
  JiraStatusPill,
  JiraUserAvatar,
} from "./JiraIssueBits";
import {
  buildJiraBoardColumns,
  type JiraBoardColumn,
  type JiraDropVerdict,
  jiraBoardColumnDropId,
  jiraColumnDropVerdict,
  parseJiraBoardColumnDropId,
  pickJiraTransitionForColumn,
} from "./jiraBoard.logic";
import { useJiraBoardMoveMutation } from "./useJiraMutations";

const collisionDetection: CollisionDetection = (args) => {
  const pointerCollisions = pointerWithin(args);
  return pointerCollisions.length > 0 ? pointerCollisions : closestCorners(args);
};

type CardHandlers = {
  onOpen: (issue: JiraIssueSummary) => void;
  onContextMenu: (issue: JiraIssueSummary, event: React.MouseEvent) => void;
};

function JiraBoardCardView({
  issue,
  selected = false,
  isOverlay = false,
  isDragSource = false,
  handlers,
}: {
  issue: JiraIssueSummary;
  selected?: boolean;
  /** Rendered inside the DragOverlay: lifted styling, no interactions. */
  isOverlay?: boolean;
  /** The in-column original while its overlay clone is dragged. */
  isDragSource?: boolean;
  handlers?: CardHandlers;
}) {
  const { formatLocale } = useTranslation();
  const assigneeName = issue.assignee?.displayName ?? issue.assigneeName ?? null;
  return (
    <div
      role={isOverlay ? undefined : "button"}
      tabIndex={isOverlay ? -1 : 0}
      aria-current={selected ? "true" : undefined}
      title={`${issue.key} ${issue.summary}`}
      onClick={handlers ? () => handlers.onOpen(issue) : undefined}
      onKeyDown={
        handlers
          ? (event) => {
              if (event.target !== event.currentTarget) return;
              if (event.key === "Enter" || event.key === " ") {
                event.preventDefault();
                handlers.onOpen(issue);
              }
            }
          : undefined
      }
      onContextMenu={handlers ? (event) => handlers.onContextMenu(issue, event) : undefined}
      className={cn(
        "group/card flex w-full cursor-pointer flex-col gap-1.5 rounded-lg border px-3 py-2 text-left transition-colors",
        "border-[var(--app-surface-divider)] bg-background",
        "hover:bg-[color-mix(in_srgb,var(--color-text-foreground)_4%,var(--background))]",
        "focus-visible:ring-1 focus-visible:ring-ring focus-visible:outline-none",
        isOverlay && "shadow-lg",
        selected &&
          !isOverlay &&
          "border-[color-mix(in_srgb,var(--color-text-foreground)_22%,transparent)] bg-[color-mix(in_srgb,var(--color-text-foreground)_6%,var(--background))]",
        isDragSource && "opacity-40",
      )}
    >
      <span
        className={cn(
          PR_FINE_TEXT_CLASS_NAME,
          PR_QUIET_INK_CLASS_NAME,
          "flex min-h-5 min-w-0 items-center gap-2",
        )}
      >
        <JiraIssueTypeIcon name={issue.issueTypeName} iconUrl={issue.issueTypeIconUrl} />
        <span className="-ml-0.5 shrink-0 tabular-nums">{issue.key}</span>
        {issue.priorityName ? (
          <JiraPriorityLabel
            name={issue.priorityName}
            iconUrl={issue.priorityIconUrl}
            className="min-w-0"
          />
        ) : null}
        {handlers ? (
          <Button
            variant="ghost"
            size="icon-xs"
            aria-label={`Open ${issue.key} in Jira`}
            title="Open in Jira"
            className="-my-1 -mr-1.5 ml-auto opacity-0 transition-opacity group-hover/card:opacity-100 group-focus-within/card:opacity-100 focus-visible:opacity-100"
            onPointerDown={(event) => event.stopPropagation()}
            onClick={(event) => {
              event.stopPropagation();
              openExternalLink(issue.url);
            }}
          >
            <ExternalLinkIcon aria-hidden className="size-3.5" />
          </Button>
        ) : null}
      </span>
      <span
        className={cn(
          PR_META_TEXT_CLASS_NAME,
          "line-clamp-2 min-w-0 break-words font-medium leading-snug text-foreground",
        )}
      >
        {issue.summary || issue.key}
      </span>
      <span
        className={cn(
          PR_FINE_TEXT_CLASS_NAME,
          PR_QUIET_INK_CLASS_NAME,
          "flex min-w-0 items-center gap-1.5",
        )}
      >
        <JiraUserAvatar user={issue.assignee} size="sm" />
        <span className={cn("min-w-0 truncate", assigneeName && "text-muted-foreground")}>
          {assigneeName ?? "Unassigned"}
        </span>
        {issue.updatedAt ? (
          <time
            dateTime={issue.updatedAt}
            title="Updated"
            className="ml-auto shrink-0 pl-1 tabular-nums"
          >
            {formatRelativeTime(issue.updatedAt, undefined, formatLocale)}
          </time>
        ) : null}
      </span>
    </div>
  );
}

function DraggableJiraCard({
  issue,
  selected,
  handlers,
}: {
  issue: JiraIssueSummary;
  selected: boolean;
  handlers: CardHandlers;
}) {
  const { attributes, listeners, setNodeRef, isDragging } = useDraggable({ id: issue.key });
  return (
    <li ref={setNodeRef} className="list-none" {...attributes} {...listeners} tabIndex={-1}>
      <JiraBoardCardView
        issue={issue}
        selected={selected}
        isDragSource={isDragging}
        handlers={handlers}
      />
    </li>
  );
}

function JiraBoardColumnView({
  column,
  verdict,
  selectedKey,
  handlers,
}: {
  column: JiraBoardColumn;
  /** How this column treats the card being dragged; null when nothing is dragged. */
  verdict: JiraDropVerdict | null;
  selectedKey: string | null;
  handlers: CardHandlers;
}) {
  const { isOver, setNodeRef } = useDroppable({ id: jiraBoardColumnDropId(column) });
  const target = verdict === "allowed" || verdict === "pending";
  const blocked = verdict === "blocked";
  return (
    <section
      aria-label={`${column.title}, ${column.issues.length} issues`}
      className={cn(
        JIRA_SURFACE_CLASS_NAME,
        "flex min-h-0 w-72 min-w-64 shrink-0 flex-col overflow-hidden transition-[opacity,border-color,box-shadow]",
        target && "border-info/40",
        target && isOver && "border-info/70 ring-1 ring-info/50",
        blocked && "cursor-not-allowed opacity-45",
        blocked && isOver && "border-destructive/40",
      )}
    >
      <header className="flex h-10 shrink-0 items-center gap-2 border-b border-[var(--app-surface-divider)] px-3">
        <JiraStatusPill name={column.title} category={column.category} className="max-w-[11rem]" />
        {blocked ? (
          <span className={cn(PR_FINE_TEXT_CLASS_NAME, "shrink-0 text-muted-foreground")}>
            Not allowed
          </span>
        ) : null}
        <span
          className={cn(
            PR_FINE_TEXT_CLASS_NAME,
            "ml-auto shrink-0 tabular-nums text-muted-foreground",
          )}
        >
          {column.issues.length}
        </span>
      </header>
      <ul
        ref={setNodeRef}
        className={cn(
          "m-0 flex min-h-16 flex-1 flex-col gap-2 overflow-y-auto p-2 transition-colors",
          target && "bg-info/5",
          target && isOver && "bg-info/10",
        )}
      >
        {column.issues.map((issue) => (
          <DraggableJiraCard
            key={issue.key}
            issue={issue}
            selected={issue.key === selectedKey}
            handlers={handlers}
          />
        ))}
        {column.issues.length === 0 ? (
          <li
            className={cn(
              PR_FINE_TEXT_CLASS_NAME,
              "flex h-12 list-none items-center justify-center rounded-lg border border-dashed border-[var(--app-surface-divider)] text-muted-foreground",
            )}
          >
            No issues
          </li>
        ) : null}
      </ul>
    </section>
  );
}

export function JiraBoard({
  issues,
  projectKey,
  selectedKey,
  onOpenIssue,
  onIssueContextMenu,
}: {
  issues: ReadonlyArray<JiraIssueSummary>;
  /** The project filter; its statuses become the columns. */
  projectKey: string | null;
  selectedKey: string | null;
  onOpenIssue: (issue: JiraIssueSummary) => void;
  onIssueContextMenu: (issue: JiraIssueSummary, event: React.MouseEvent) => void;
}) {
  const queryClient = useQueryClient();
  const statusesQuery = useQuery(jiraProjectStatusesQueryOptions(projectKey));
  // Category columns until (or unless) the project's statuses load.
  const columns = buildJiraBoardColumns(issues, statusesQuery.data ?? null);
  const [activeIssue, setActiveIssue] = useState<JiraIssueSummary | null>(null);
  // The dragged card's transitions decide which columns accept it; fetched as the drag starts.
  const transitionsQuery = useQuery(
    jiraTransitionsQueryOptions(activeIssue?.key ?? "", activeIssue !== null),
  );
  const moveMutation = useJiraBoardMoveMutation();
  // A completed drag still emits a click on the source card; swallow exactly that one.
  const suppressClickRef = useRef(false);
  const sensors = useSensors(useSensor(PointerSensor, { activationConstraint: { distance: 6 } }));

  const handlers: CardHandlers = {
    onOpen: (issue) => {
      if (!suppressClickRef.current) onOpenIssue(issue);
    },
    onContextMenu: onIssueContextMenu,
  };

  const releaseClickSuppression = () => {
    window.setTimeout(() => {
      suppressClickRef.current = false;
    }, 0);
  };

  const handleDragStart = (event: DragStartEvent) => {
    setActiveIssue(issues.find((issue) => issue.key === event.active.id) ?? null);
    suppressClickRef.current = true;
  };

  const handleDragCancel = () => {
    setActiveIssue(null);
    releaseClickSuppression();
  };

  const move = (issue: JiraIssueSummary, transition: JiraTransition) =>
    moveMutation.mutate({ issueKey: issue.key, transition });

  const handleDragEnd = (event: DragEndEvent) => {
    const issue = activeIssue;
    const loadedTransitions = transitionsQuery.data;
    setActiveIssue(null);
    releaseClickSuppression();
    if (!issue || !event.over) return;
    const columnId = parseJiraBoardColumnDropId(String(event.over.id));
    const column = columns.find((entry) => entry.id === columnId);
    if (!column) return;
    const verdict = jiraColumnDropVerdict(issue, column, loadedTransitions);
    if (verdict === "same" || verdict === "blocked") return;
    if (verdict === "allowed" && loadedTransitions) {
      const transition = pickJiraTransitionForColumn(loadedTransitions, column);
      if (transition) move(issue, transition);
      return;
    }
    // Dropped before the transitions arrived: wait for them, then move or explain.
    void queryClient
      .fetchQuery(jiraTransitionsQueryOptions(issue.key, true))
      .then((transitions) => {
        const transition = pickJiraTransitionForColumn(transitions, column);
        if (transition) {
          move(issue, transition);
          return;
        }
        toastManager.add({
          type: "info",
          title: `${issue.key} cannot move to ${column.title}`,
          description: "Its workflow has no transition into that status.",
        });
      })
      .catch((error: unknown) =>
        toastManager.add({
          type: "error",
          title: `Could not move ${issue.key}`,
          description: jiraErrorDescription(error, "Could not load the issue's transitions."),
        }),
      );
  };

  return (
    <DndContext
      sensors={sensors}
      collisionDetection={collisionDetection}
      onDragStart={handleDragStart}
      onDragEnd={handleDragEnd}
      onDragCancel={handleDragCancel}
    >
      <div
        className="flex h-full min-h-0 items-start gap-3 overflow-x-auto px-6 pt-3 pb-4"
        role="list"
      >
        {columns.map((column) => (
          <div role="listitem" key={column.id} className="flex max-h-full min-h-0">
            <JiraBoardColumnView
              column={column}
              verdict={
                activeIssue
                  ? jiraColumnDropVerdict(activeIssue, column, transitionsQuery.data)
                  : null
              }
              selectedKey={selectedKey}
              handlers={handlers}
            />
          </div>
        ))}
      </div>
      <DragOverlay dropAnimation={null}>
        {activeIssue ? <JiraBoardCardView issue={activeIssue} isOverlay /> : null}
      </DragOverlay>
    </DndContext>
  );
}
