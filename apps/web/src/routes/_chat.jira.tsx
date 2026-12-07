// FILE: _chat.jira.tsx
// Purpose: The Jira route (`/jira`): validates the URL (filters and the open issue), owns the
//          route shell and header (with the persisted List / Board switch), and hands the page
//          body to JiraPanel. Gone when the lean
//          `jira` flag is off.
// Layer: Route

import { LEAN_FEATURES } from "@synara/shared/leanFeatures";
import { createFileRoute, redirect, useNavigate } from "@tanstack/react-router";

import { type JiraViewMode, useAppSettings } from "~/appSettings";
import { FilterPillGroup } from "~/components/FilterPillGroup";
import {
  CHAT_BACKGROUND_CLASS_NAME,
  CHAT_MAIN_CONTENT_SURFACE_CLASS_NAME,
  CHAT_MAIN_VIEWPORT_SHELL_CLASS_NAME,
} from "~/components/chat/composerPickerStyles";
import { JiraPanel } from "~/components/jira/JiraPanel";
import {
  mergeJiraPanelSearch,
  parseJiraPanelSearch,
  type JiraPanelSearch,
  type JiraPanelSearchPatch,
} from "~/components/jira/jira.logic";
import { RouteInsetSurface } from "~/components/RouteInsetSurface";
import { RouteSurfaceHeader } from "~/components/RouteSurface";
import { cn } from "~/lib/utils";

export const Route = createFileRoute("/_chat/jira")({
  beforeLoad: () => {
    if (!LEAN_FEATURES.jira) throw redirect({ to: "/", replace: true });
  },
  validateSearch: (raw: Record<string, unknown>): JiraPanelSearch => parseJiraPanelSearch(raw),
  component: JiraRouteView,
});

const VIEW_OPTIONS: ReadonlyArray<{ value: JiraViewMode; label: string }> = [
  { value: "list", label: "List" },
  { value: "board", label: "Board" },
];

function JiraRouteView() {
  const { settings, updateSettings } = useAppSettings();
  const search = Route.useSearch();
  const navigate = useNavigate({ from: Route.fullPath });
  const updateSearch = (patch: JiraPanelSearchPatch) =>
    void navigate({
      search: (previous) => mergeJiraPanelSearch(previous, patch),
      replace: true,
    });

  return (
    <div className={cn(CHAT_MAIN_VIEWPORT_SHELL_CLASS_NAME, CHAT_MAIN_CONTENT_SURFACE_CLASS_NAME)}>
      <RouteInsetSurface surfaceClassName="bg-transparent">
        <div
          className={cn(
            "relative flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden",
            CHAT_BACKGROUND_CLASS_NAME,
          )}
        >
          <RouteSurfaceHeader
            divider={false}
            className="app-top-bar shrink-0"
            rowClassName="h-[var(--app-top-strip-height)]"
          >
            <div className="ml-auto">
              <FilterPillGroup
                ariaLabel="Jira view"
                value={settings.jiraViewMode}
                options={VIEW_OPTIONS}
                onChange={(jiraViewMode) => {
                  if (jiraViewMode !== settings.jiraViewMode) updateSettings({ jiraViewMode });
                }}
              />
            </div>
          </RouteSurfaceHeader>
          <JiraPanel search={search} onSearchChange={updateSearch} />
        </div>
      </RouteInsetSurface>
    </div>
  );
}
