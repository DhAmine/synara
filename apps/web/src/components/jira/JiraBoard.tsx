// FILE: JiraBoard.tsx
// Purpose: The Jira panel's board view: one column per status of the filtered project (or per
//          status category across projects), cards built like the Kanban board's, and dragging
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

import { RAISED_SURFACE_CHROME_CLASS_NAME } from "~/components/chat/composerPickerStyles";
import { toastManager } from "~/components/ui/toast";
import {
  jiraErrorDescription,
  jiraProjectStatusesQueryOptions,
  jiraTransitionsQueryOptions,
} from "~/lib/jiraReactQuery";
import { cn } from "~/lib/utils";
import { GLASS_RAISED_SURFACE_CLASS_NAME } from "~/surfaceStyles";
import { JiraPriorityLabel, JiraUserAvatar } from "./JiraIssueBits";
import {
  buildJiraBoardColumns,
  type JiraBoardColumn,
  type JiraDropVerdict,
  jiraBoardColumnDropId,
  jiraColumnDropVerdict,
  parseJiraBoardColumnDropId,
  pickJiraTransitionForColumn,
} from "./jiraBoard.logic";
import { jiraStatusToneClassName } from "./jira.logic";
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
              if (event.key === "Enter" || event.key === " ") {
                event.preventDefault();
                handlers.onOpen(issue);
              }
            }
          : undefined
      }
      onContextMenu={handlers ? (event) => handlers.onContextMenu(issue, event) : undefined}
      className={cn(
        "flex w-full cursor-pointer flex-col gap-1.5 rounded-lg bg-card/70 px-3 py-2.5 text-left transition-colors",
        RAISED_SURFACE_CHROME_CLASS_NAME,
        // As on the Kanban cards: the raised chrome drops its border in dark mode.
        "dark:border dark:border-white/[0.05]",
        "hover:bg-card focus-visible:ring-1 focus-visible:ring-ring focus-visible:outline-none",
        isOverlay ? "bg-card shadow-lg dark:shadow-lg" : GLASS_RAISED_SURFACE_CLASS_NAME,
        selected && !isOverlay && "ring-1 ring-ring",
        isDragSource && "opacity-40",
      )}
    >
      <span className="line-clamp-3 min-w-0 break-words text-ui leading-snug text-foreground">
        {issue.summary || issue.key}
      </span>
      <span className="flex min-w-0 items-center gap-1.5 text-ui-xs text-muted-foreground">
        <span className="shrink-0 tabular-nums">{issue.key}</span>
        <JiraPriorityLabel name={issue.priorityName} showName={false} className="shrink-0" />
        <span
          className="ml-auto flex min-w-0 items-center"
          title={issue.assignee?.displayName ?? issue.assigneeName ?? "Unassigned"}
        >
          <JiraUserAvatar user={issue.assignee} size="md" />
        </span>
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
        "flex min-h-0 w-72 min-w-64 shrink-0 flex-col transition-opacity",
        blocked && "cursor-not-allowed opacity-45",
      )}
    >
      <header className="flex shrink-0 items-center gap-2 px-1.5 pb-2">
        <span
          aria-hidden
          className={cn(
            "size-2 shrink-0 rounded-full bg-current",
            jiraStatusToneClassName(column.category),
          )}
        />
        <h3 className="min-w-0 truncate text-ui-lg font-medium text-foreground">{column.title}</h3>
        <span className="text-ui leading-snug text-muted-foreground">{column.issues.length}</span>
        {blocked ? (
          <span className="ml-auto shrink-0 text-ui-sm leading-snug text-muted-foreground">
            Not allowed
          </span>
        ) : null}
      </header>
      <ul
        ref={setNodeRef}
        className={cn(
          "m-0 flex min-h-24 flex-1 flex-col gap-2 overflow-y-auto rounded-xl p-1 transition-colors",
          target && "bg-info/5 ring-1 ring-info/30",
          target && isOver && "bg-info/10 ring-info/60",
          blocked && isOver && "ring-1 ring-destructive/40",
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
          <li className="list-none rounded-lg border border-dashed border-[color:var(--color-border)] px-3 py-4 text-center text-ui leading-snug text-muted-foreground">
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
      <div className="flex h-full min-h-0 gap-3 overflow-x-auto px-4 pt-2 pb-4" role="list">
        {columns.map((column) => (
          <div role="listitem" key={column.id} className="flex min-h-0">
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
