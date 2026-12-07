// FILE: JiraProjectPicker.tsx
// Purpose: The Jira page's project scope in its header, after Orca's: a trigger naming the
//          chosen project ("All projects" when none), opening a searchable menu in the shared
//          picker shell (the assignee and project pickers') with "All projects" first, then
//          every project as "Name" with its key muted. Search matches the name or the key.
// Layer: Jira presentation
// Exports: JiraProjectPicker

import type { JiraProject } from "@synara/contracts";
import { useMemo, useState } from "react";

import { ChatHeaderButton } from "~/components/chat/chatHeaderControls";
import { ComposerPickerMenuPopup } from "~/components/chat/ComposerPickerMenuPopup";
import { PickerPanelShell } from "~/components/chat/PickerPanelShell";
import {
  Menu,
  MenuRadioGroup,
  MenuRadioItem,
  MenuSeparator,
  MenuTrigger,
} from "~/components/ui/menu";
import { ChevronsUpDownIcon } from "~/lib/icons";
import { JiraMark } from "./JiraIssueBits";

const ALL_PROJECTS_VALUE = "";

function JiraProjectPickerList({
  projects,
  projectKey,
  loading,
  failed,
  onChange,
}: {
  projects: ReadonlyArray<JiraProject>;
  projectKey: string | null;
  loading: boolean;
  failed: boolean;
  onChange: (projectKey: string | null) => void;
}) {
  const [query, setQuery] = useState("");
  const matches = useMemo(() => {
    const normalized = query.trim().toLocaleLowerCase();
    if (normalized.length === 0) return projects;
    return projects.filter(
      (project) =>
        project.name.toLocaleLowerCase().includes(normalized) ||
        project.key.toLocaleLowerCase().includes(normalized),
    );
  }, [projects, query]);
  const searching = query.trim().length > 0;

  return (
    <PickerPanelShell
      searchPlaceholder="Search Jira projects"
      query={query}
      onQueryChange={setQuery}
      stopSearchKeyPropagation
      autoFocusSearch
      widthClassName="w-full"
      bleedParentPadding
      listMaxHeightClassName="max-h-72"
    >
      <MenuRadioGroup
        value={projectKey ?? ALL_PROJECTS_VALUE}
        onValueChange={(value) => {
          const next = value === ALL_PROJECTS_VALUE ? null : String(value);
          if (next !== projectKey) onChange(next);
        }}
      >
        {searching ? null : (
          <MenuRadioItem value={ALL_PROJECTS_VALUE} closeOnClick>
            <span className="min-w-0 truncate">All projects</span>
          </MenuRadioItem>
        )}
        {!searching && matches.length > 0 ? <MenuSeparator /> : null}
        {matches.map((project) => (
          <MenuRadioItem key={project.id} value={project.key} closeOnClick>
            <span className="flex min-w-0 flex-1 items-center gap-2">
              <span className="min-w-0 truncate">{project.name}</span>
              <span className="ml-auto shrink-0 tabular-nums text-muted-foreground">
                {project.key}
              </span>
            </span>
          </MenuRadioItem>
        ))}
      </MenuRadioGroup>
      {matches.length === 0 ? (
        <p className="px-3 py-4 text-center text-ui-sm text-[var(--color-text-foreground-tertiary)]">
          {loading
            ? "Loading projects…"
            : failed
              ? "Could not load projects"
              : searching
                ? "No projects match"
                : "No projects"}
        </p>
      ) : null}
    </PickerPanelShell>
  );
}

export function JiraProjectPicker({
  projects,
  projectKey,
  loading,
  failed,
  disabled = false,
  onChange,
}: {
  projects: ReadonlyArray<JiraProject>;
  /** The chosen project's key; null for all projects. */
  projectKey: string | null;
  loading: boolean;
  failed: boolean;
  disabled?: boolean;
  onChange: (projectKey: string | null) => void;
}) {
  const [open, setOpen] = useState(false);
  const project = projectKey ? projects.find((entry) => entry.key === projectKey) : undefined;
  // Before the list loads, a stored pick still shows its key rather than "All projects".
  const label = project ? project.name : (projectKey ?? "All projects");

  return (
    <Menu open={open} onOpenChange={setOpen}>
      <MenuTrigger
        disabled={disabled}
        render={
          <ChatHeaderButton
            aria-label={`Jira project: ${label}`}
            title={project ? `${project.name} (${project.key})` : label}
            className="max-w-64 min-w-0 gap-1.5"
          />
        }
      >
        <JiraMark className="size-4 shrink-0" />
        <span className="min-w-0 truncate">{label}</span>
        {project ? (
          <span className="shrink-0 tabular-nums text-muted-foreground">{project.key}</span>
        ) : null}
        <ChevronsUpDownIcon aria-hidden className="size-3.5 shrink-0 opacity-60" />
      </MenuTrigger>
      <ComposerPickerMenuPopup align="start" className="min-w-64">
        {/* Mounted with the popup only, so closing the menu discards the search. */}
        {open ? (
          <JiraProjectPickerList
            projects={projects}
            projectKey={projectKey}
            loading={loading}
            failed={failed}
            onChange={onChange}
          />
        ) : null}
      </ComposerPickerMenuPopup>
    </Menu>
  );
}
