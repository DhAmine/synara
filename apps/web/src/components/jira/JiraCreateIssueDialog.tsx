// FILE: JiraCreateIssueDialog.tsx
// Purpose: The Jira page's New issue dialog: project (the page's project picked by default),
//          issue type (that project's creatable types, Task first when it has one), summary,
//          an optional markdown description, then the assignee (people Jira lets take the
//          project's issues, or Unassigned) and the reporter (anyone), both you by default,
//          picked from the issue page's searchable people list. Create sends it to Jira, then
//          opens the new issue; a refusal shows Jira's own message under the form, which keeps
//          what was typed. ⌘/Ctrl+Enter creates from any field.
// Layer: Jira presentation
// Exports: JiraCreateIssueDialog

import type { JiraIssueDetail, JiraIssueType, JiraProject, JiraUser } from "@synara/contracts";
import { useQuery } from "@tanstack/react-query";
import { useId, useState } from "react";

import {
  ComposerPickerMenuPopup,
  ComposerPickerSelectPopup,
} from "~/components/chat/ComposerPickerMenuPopup";
import { PROJECT_DIALOG_FIELD_CONTROL_CLASS_NAME } from "~/components/CreateGitHubProjectFields";
import { Button } from "~/components/ui/button";
import {
  Dialog,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "~/components/ui/dialog";
import { Input } from "~/components/ui/input";
import { Label } from "~/components/ui/label";
import { Menu, MenuTrigger } from "~/components/ui/menu";
import {
  Select,
  SelectItem,
  SelectTrigger,
  SelectValue,
  selectTriggerVariants,
} from "~/components/ui/select";
import { Spinner } from "~/components/ui/spinner";
import { Textarea } from "~/components/ui/textarea";
import {
  jiraErrorDescription,
  jiraIssueTypesQueryOptions,
  jiraMyselfQueryOptions,
  jiraProjectUsersQueryOptions,
} from "~/lib/jiraReactQuery";
import { ChevronDownIcon } from "~/lib/icons";
import { cn } from "~/lib/utils";
import { JiraUserPickerList, type JiraUserSearchOptions } from "./JiraAssigneePicker";
import { JiraUserAvatar } from "./JiraIssueBits";
import { useJiraCreateIssueMutation } from "./useJiraMutations";

const FIELD_LABEL_CLASS_NAME = "text-ui-sm font-medium text-muted-foreground";

function defaultIssueTypeId(types: ReadonlyArray<JiraIssueType>): string | null {
  return (types.find((type) => type.name.toLowerCase() === "task") ?? types[0])?.id ?? null;
}

/** A person field: a select-styled button opening the shared searchable people list. */
function JiraPersonField({
  label,
  user,
  emptyLabel,
  disabled,
  searchOptions,
  noneLabel,
  myselfLabel,
  idleHint,
  onChange,
}: {
  label: string;
  user: JiraUser | null;
  /** What the button says with nobody picked. */
  emptyLabel: string;
  disabled: boolean;
  searchOptions: JiraUserSearchOptions;
  noneLabel?: string;
  myselfLabel: string;
  idleHint?: string;
  onChange: (user: JiraUser | null) => void;
}) {
  const labelId = useId();
  const [open, setOpen] = useState(false);
  return (
    <div className="flex min-w-0 flex-col gap-1.5">
      <Label id={labelId} className={FIELD_LABEL_CLASS_NAME}>
        {label}
      </Label>
      <Menu open={open} onOpenChange={setOpen}>
        <MenuTrigger
          disabled={disabled}
          render={
            <button
              type="button"
              aria-labelledby={labelId}
              // Styled as the Project and Type selects beside it, chevron included.
              className={cn(
                selectTriggerVariants(),
                PROJECT_DIALOG_FIELD_CONTROL_CLASS_NAME,
                "min-w-0",
              )}
            />
          }
        >
          <span className="flex min-w-0 flex-1 items-center gap-2">
            <JiraUserAvatar user={user} size="sm" />
            <span className={cn("min-w-0 truncate", user ? undefined : "text-muted-foreground")}>
              {user?.displayName ?? emptyLabel}
            </span>
          </span>
          <ChevronDownIcon aria-hidden className="size-3 shrink-0 opacity-50" />
        </MenuTrigger>
        <ComposerPickerMenuPopup align="start" className="min-w-64">
          {/* Mounted with the popup only, so a closed field never searches. */}
          {open ? (
            <JiraUserPickerList
              searchOptions={searchOptions}
              selected={user}
              onSelect={onChange}
              myselfLabel={myselfLabel}
              {...(noneLabel ? { noneLabel } : {})}
              {...(idleHint ? { idleHint } : {})}
            />
          ) : null}
        </ComposerPickerMenuPopup>
      </Menu>
    </div>
  );
}

function JiraCreateIssueForm({
  projects,
  initialProjectKey,
  onCancel,
  onCreated,
}: {
  projects: ReadonlyArray<JiraProject>;
  initialProjectKey: string | null;
  onCancel: () => void;
  onCreated: (issue: JiraIssueDetail) => void;
}) {
  const ids = useId();
  const [projectKey, setProjectKey] = useState<string | null>(
    initialProjectKey ?? projects[0]?.key ?? null,
  );
  // null follows the project's default type until the user picks one.
  const [pickedTypeId, setPickedTypeId] = useState<string | null>(null);
  const [summary, setSummary] = useState("");
  const [description, setDescription] = useState("");
  // undefined follows the default (you) until the user picks; null is Unassigned.
  const [pickedAssignee, setPickedAssignee] = useState<JiraUser | null | undefined>(undefined);
  const [pickedReporter, setPickedReporter] = useState<JiraUser | undefined>(undefined);
  const [formError, setFormError] = useState<string | null>(null);

  const myselfQuery = useQuery(jiraMyselfQueryOptions(true));
  const myself: JiraUser | null = myselfQuery.data?.accountId
    ? {
        accountId: myselfQuery.data.accountId,
        displayName: myselfQuery.data.displayName,
        avatarUrl: null,
      }
    : null;
  const assignee = pickedAssignee === undefined ? myself : pickedAssignee;
  const reporter = pickedReporter ?? myself;
  const typesQuery = useQuery(jiraIssueTypesQueryOptions(projectKey));
  const types = typesQuery.data ?? [];
  const issueTypeId =
    pickedTypeId && types.some((type) => type.id === pickedTypeId)
      ? pickedTypeId
      : defaultIssueTypeId(types);
  const createMutation = useJiraCreateIssueMutation();
  const pending = createMutation.isPending;
  const canCreate =
    projectKey !== null && issueTypeId !== null && summary.trim().length > 0 && !pending;

  const create = () => {
    if (!canCreate || projectKey === null || issueTypeId === null) return;
    setFormError(null);
    createMutation.mutate(
      {
        projectKey,
        issueTypeId,
        summary: summary.trim(),
        ...(description.trim() ? { description } : {}),
        ...(assignee ? { assigneeAccountId: assignee.accountId } : {}),
        // Jira makes the token's account the reporter; send one only when it is someone else.
        ...(reporter && reporter.accountId !== myself?.accountId
          ? { reporterAccountId: reporter.accountId }
          : {}),
      },
      {
        onSuccess: onCreated,
        onError: (error) =>
          setFormError(jiraErrorDescription(error, "Jira did not accept the issue.")),
      },
    );
  };

  const project = projects.find((entry) => entry.key === projectKey);
  const typeName = types.find((type) => type.id === issueTypeId)?.name;
  const typePlaceholder = typesQuery.isPending
    ? "Loading…"
    : typesQuery.isError
      ? "Could not load types"
      : "No issue types";

  return (
    <form
      className="contents"
      onSubmit={(event) => {
        event.preventDefault();
        create();
      }}
      onKeyDown={(event) => {
        if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) {
          event.preventDefault();
          create();
        }
      }}
    >
      <DialogPanel className="flex flex-col gap-4">
        <div className="grid grid-cols-2 gap-3">
          <div className="flex min-w-0 flex-col gap-1.5">
            <Label id={`${ids}-project`} className={FIELD_LABEL_CLASS_NAME}>
              Project
            </Label>
            <Select
              value={projectKey ?? ""}
              disabled={pending}
              onValueChange={(next) => {
                if (typeof next === "string" && next) {
                  setProjectKey(next);
                  setPickedTypeId(null);
                }
              }}
            >
              <SelectTrigger
                aria-labelledby={`${ids}-project`}
                className={cn(PROJECT_DIALOG_FIELD_CONTROL_CLASS_NAME, "min-w-0")}
              >
                <SelectValue>
                  <span className="flex min-w-0 items-center gap-2">
                    <span className="min-w-0 truncate">{project?.name ?? "Choose a project"}</span>
                    {project ? (
                      <span className="shrink-0 tabular-nums text-muted-foreground">
                        {project.key}
                      </span>
                    ) : null}
                  </span>
                </SelectValue>
              </SelectTrigger>
              <ComposerPickerSelectPopup align="start">
                {projects.map((entry) => (
                  <SelectItem key={entry.id} value={entry.key}>
                    <span className="flex min-w-0 flex-1 items-center gap-2">
                      <span className="min-w-0 truncate">{entry.name}</span>
                      <span className="ml-auto shrink-0 tabular-nums text-muted-foreground">
                        {entry.key}
                      </span>
                    </span>
                  </SelectItem>
                ))}
              </ComposerPickerSelectPopup>
            </Select>
          </div>
          <div className="flex min-w-0 flex-col gap-1.5">
            <Label id={`${ids}-type`} className={FIELD_LABEL_CLASS_NAME}>
              Type
            </Label>
            <Select
              value={issueTypeId ?? ""}
              disabled={pending || types.length === 0}
              onValueChange={(next) => {
                if (typeof next === "string" && next) setPickedTypeId(next);
              }}
            >
              <SelectTrigger
                aria-labelledby={`${ids}-type`}
                className={cn(PROJECT_DIALOG_FIELD_CONTROL_CLASS_NAME, "min-w-0")}
              >
                <SelectValue>
                  <span className={cn("truncate", typeName ? undefined : "text-muted-foreground")}>
                    {typeName ?? typePlaceholder}
                  </span>
                </SelectValue>
              </SelectTrigger>
              <ComposerPickerSelectPopup align="start">
                {types.map((type) => (
                  <SelectItem key={type.id} value={type.id}>
                    {type.name}
                  </SelectItem>
                ))}
              </ComposerPickerSelectPopup>
            </Select>
          </div>
        </div>
        <div className="flex flex-col gap-1.5">
          <Label htmlFor={`${ids}-summary`} className={FIELD_LABEL_CLASS_NAME}>
            Summary
          </Label>
          <Input
            id={`${ids}-summary`}
            autoFocus
            value={summary}
            maxLength={255}
            placeholder="What needs to be done?"
            disabled={pending}
            className={PROJECT_DIALOG_FIELD_CONTROL_CLASS_NAME}
            onChange={(event) => setSummary(event.target.value)}
          />
        </div>
        <div className="flex flex-col gap-1.5">
          <Label htmlFor={`${ids}-description`} className={FIELD_LABEL_CLASS_NAME}>
            Description
          </Label>
          <Textarea
            id={`${ids}-description`}
            value={description}
            maxLength={32_768}
            placeholder="Add more detail (markdown)"
            disabled={pending}
            // The summary input's gray border: the shared textarea's `border-input` is white here.
            className="border-border [&_[data-slot=textarea]]:min-h-32 [&_[data-slot=textarea]]:resize-y"
            onChange={(event) => setDescription(event.target.value)}
          />
        </div>
        <div className="grid grid-cols-2 gap-3">
          <JiraPersonField
            label="Assignee"
            user={assignee}
            emptyLabel="Unassigned"
            disabled={pending || projectKey === null}
            searchOptions={(query) =>
              jiraProjectUsersQueryOptions(projectKey ?? "", "assignable", query)
            }
            noneLabel="Unassigned"
            myselfLabel="Assign to me"
            onChange={setPickedAssignee}
          />
          <JiraPersonField
            label="Reporter"
            user={reporter}
            emptyLabel="You"
            disabled={pending || projectKey === null}
            searchOptions={(query) => jiraProjectUsersQueryOptions(projectKey ?? "", "any", query)}
            myselfLabel="Me"
            idleHint="Type a name to search"
            onChange={(user) => setPickedReporter(user ?? undefined)}
          />
        </div>
        {formError ? (
          <p role="alert" className="m-0 text-ui-xs text-destructive">
            {formError}
          </p>
        ) : null}
      </DialogPanel>
      <DialogFooter>
        <Button type="button" variant="outline" size="sm" disabled={pending} onClick={onCancel}>
          Cancel
        </Button>
        <Button type="submit" size="sm" disabled={!canCreate}>
          {pending ? <Spinner /> : null}
          Create issue
        </Button>
      </DialogFooter>
    </form>
  );
}

export function JiraCreateIssueDialog({
  open,
  onOpenChange,
  projects,
  projectKey,
  onCreated,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  projects: ReadonlyArray<JiraProject>;
  /** The page's project, picked by default. */
  projectKey: string | null;
  onCreated: (issue: JiraIssueDetail) => void;
}) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogPopup className="max-w-xl">
        <DialogHeader>
          <DialogTitle>New issue</DialogTitle>
        </DialogHeader>
        {/* The form mounts with the popup, so every open starts blank. */}
        <JiraCreateIssueForm
          projects={projects}
          initialProjectKey={projectKey}
          onCancel={() => onOpenChange(false)}
          onCreated={(issue) => {
            onOpenChange(false);
            onCreated(issue);
          }}
        />
      </DialogPopup>
    </Dialog>
  );
}
