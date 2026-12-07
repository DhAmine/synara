// FILE: JiraIssueBits.tsx
// Purpose: The small Jira pieces every Jira surface shares: the status pill (the code review
//          header's state pill shape and tint, in the status category's color), the priority
//          glyph with its name, and the Jira mark.
// Layer: Jira presentation
// Exports: JiraStatusPill, JiraPriorityLabel, JiraMark

import type { JiraStatusCategory } from "@synara/contracts";
import { SiJira } from "react-icons/si";

import {
  PR_FINE_TEXT_CLASS_NAME,
  PR_META_TEXT_CLASS_NAME,
} from "~/components/pullRequest/pullRequestText";
import { ArrowDownIcon, ArrowUpIcon, ChevronDownIcon, ChevronUpIcon, MinusIcon } from "~/lib/icons";
import { cn } from "~/lib/utils";
import { jiraPriorityRank, jiraStatusToneClassName } from "./jira.logic";

/** Jira's mark in the current ink, for rail, settings and empty states. */
export function JiraMark({ className }: { className?: string }) {
  return <SiJira aria-hidden className={className} />;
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
