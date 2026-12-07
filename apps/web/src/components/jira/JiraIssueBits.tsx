// FILE: JiraIssueBits.tsx
// Purpose: The small Jira pieces every Jira surface shares: the status pill (the code review
//          header's state pill shape and tint, in the status category's color), the priority
//          glyph with its name, the user avatar, and the Jira mark.
// Layer: Jira presentation
// Exports: JiraStatusPill, JiraPriorityLabel, JiraMark, JiraUserAvatar

import type { JiraStatusCategory, JiraUser, PullRequestActor } from "@synara/contracts";

import { PullRequestAvatar } from "~/components/pullRequest/PullRequestAvatar";
import {
  PR_FINE_TEXT_CLASS_NAME,
  PR_META_TEXT_CLASS_NAME,
} from "~/components/pullRequest/pullRequestText";
import {
  ArrowDownIcon,
  ArrowUpIcon,
  ChevronDownIcon,
  ChevronUpIcon,
  MinusIcon,
  UserIcon,
} from "~/lib/icons";
import { cn } from "~/lib/utils";
import { jiraPriorityRank, jiraStatusToneClassName } from "./jira.logic";

/**
 * The Jira page's raised surface: a faint ink tint and a divider border that set the board
 * lanes, the issue's description and info, and each comment apart from the page.
 */
export const JIRA_SURFACE_CLASS_NAME =
  "rounded-xl border border-[var(--app-surface-divider)] bg-[color-mix(in_srgb,var(--color-text-foreground)_2.5%,transparent)]";

/** Simple Icons' Jira mark (CC0), the glyph react-icons ships as `SiJira`. */
const JIRA_MARK_PATH =
  "M11.571 11.513H0a5.218 5.218 0 0 0 5.232 5.215h2.13v2.057A5.215 5.215 0 0 0 12.575 24V12.518a1.005 1.005 0 0 0-1.005-1.005zm5.723-5.756H5.736a5.215 5.215 0 0 0 5.215 5.214h2.129v2.058a5.218 5.218 0 0 0 5.215 5.214V6.758a1.001 1.001 0 0 0-1.001-1.001zM23.013 0H11.455a5.215 5.215 0 0 0 5.215 5.215h2.129v2.057A5.215 5.215 0 0 0 24 12.483V1.005A1.001 1.001 0 0 0 23.013 0Z";

/**
 * Jira's mark in the current ink, for rail, sidebar, settings and empty states. The filled
 * glyph fills its whole 24 box, so the padded viewBox draws it at 80%: about the ink box of
 * the stroke icons beside it in the rail and sidebar, which stop 2px short of each edge.
 * `strokeWidth` is accepted so callers can pass it as to a stroke icon; a fill ignores it.
 */
export function JiraMark({ className }: { className?: string; strokeWidth?: number }) {
  return (
    <svg
      xmlns="http://www.w3.org/2000/svg"
      viewBox="-3 -3 30 30"
      width={24}
      height={24}
      fill="currentColor"
      aria-hidden
      data-slot="jira-mark"
      className={className}
    >
      <path d={JIRA_MARK_PATH} />
    </svg>
  );
}

/** A Jira user as the shared avatar's actor; no profile link, so the tooltip shows the name. */
function jiraAvatarActor(user: JiraUser): PullRequestActor {
  return {
    login: user.displayName || user.accountId,
    name: user.displayName,
    avatarUrl: user.avatarUrl,
    url: null,
  };
}

/** The user's Jira avatar, or their initial when Jira has none; `null` reads as unassigned. */
export function JiraUserAvatar({
  user,
  size = "md",
  className,
}: {
  user: JiraUser | null;
  size?: "sm" | "md" | "lg";
  className?: string;
}) {
  if (!user) {
    return (
      <span
        aria-hidden
        className={cn(
          size === "lg" ? "size-7" : size === "md" ? "size-5" : "size-4",
          "flex shrink-0 items-center justify-center rounded-full border border-dashed border-border text-muted-foreground",
          className,
        )}
      >
        <UserIcon className={size === "lg" ? "size-3.5" : "size-3"} />
      </span>
    );
  }
  return (
    <PullRequestAvatar
      actor={jiraAvatarActor(user)}
      size={size}
      {...(className ? { className } : {})}
    />
  );
}

/** The pill's chrome, for a pill that is itself a menu trigger (the detail header's). */
export function jiraStatusPillClassName(category: JiraStatusCategory, size: "sm" | "md"): string {
  return cn(
    "inline-flex min-w-0 shrink items-center gap-1 rounded-full font-medium",
    "bg-[color-mix(in_srgb,currentColor_12%,transparent)]",
    size === "md"
      ? cn(PR_META_TEXT_CLASS_NAME, "h-6 px-2.5")
      : cn(PR_FINE_TEXT_CLASS_NAME, "h-5 px-2"),
    jiraStatusToneClassName(category),
  );
}

export function JiraStatusPill({
  name,
  category,
  size = "sm",
  className,
}: {
  name: string;
  category: JiraStatusCategory;
  /** `sm` in list rows and the header chip; `md` in the detail header, like the GitHub pill. */
  size?: "sm" | "md";
  className?: string;
}) {
  return (
    <span title={name} className={cn(jiraStatusPillClassName(category, size), className)}>
      <span className="truncate">{name}</span>
    </span>
  );
}

const PRIORITY_GLYPHS = {
  5: { Icon: ChevronUpIcon, className: "text-status-failure" },
  4: { Icon: ArrowUpIcon, className: "text-status-failure" },
  3: { Icon: MinusIcon, className: "text-[var(--color-text-accent)]" },
  2: { Icon: ArrowDownIcon, className: "text-status-neutral" },
  1: { Icon: ChevronDownIcon, className: "text-status-neutral" },
} as const;

/** The priority's glyph (Jira's default scale) and its name; custom priorities show the name. */
export function JiraPriorityLabel({
  name,
  showName = true,
  className,
}: {
  name: string | null;
  showName?: boolean;
  className?: string;
}) {
  if (!name) return null;
  const rank = jiraPriorityRank(name);
  const glyph = rank ? PRIORITY_GLYPHS[rank as keyof typeof PRIORITY_GLYPHS] : null;
  return (
    <span className={cn("flex min-w-0 items-center gap-1", className)} title={`Priority: ${name}`}>
      {glyph ? (
        <glyph.Icon aria-hidden className={cn("size-3.5 shrink-0", glyph.className)} />
      ) : null}
      {showName || !glyph ? (
        <span className="truncate">{name}</span>
      ) : (
        <span className="sr-only">{name}</span>
      )}
    </span>
  );
}
