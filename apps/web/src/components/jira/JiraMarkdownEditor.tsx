// FILE: JiraMarkdownEditor.tsx
// Purpose: The markdown textarea that edits a Jira description or comment in place: Save and
//          Cancel under it, Esc cancels, ⌘/Ctrl+Enter saves, the failure inline under the field
//          (the draft stays), and a note when the original holds content markdown cannot carry
//          (tables, panels, media). Those blocks show as `<!-- jira:block:N -->` lines and are
//          kept as they are in Jira as long as the line stays.
// Layer: Jira presentation
// Exports: JiraMarkdownEditor

import { useState } from "react";

import { PR_META_TEXT_CLASS_NAME } from "~/components/pullRequest/pullRequestText";
import { PullRequestWarningNote } from "~/components/pullRequest/PullRequestWarningNote";
import { Button } from "~/components/ui/button";
import { Textarea } from "~/components/ui/textarea";
import { LoaderIcon } from "~/lib/icons";
import { jiraErrorDescription } from "~/lib/jiraReactQuery";
import { cn } from "~/lib/utils";

export function JiraMarkdownEditor({
  initialMarkdown,
  hasRichContent,
  label,
  placeholder,
  saveLabel = "Save",
  onSave,
  onCancel,
}: {
  initialMarkdown: string;
  /** The original holds blocks shown as placeholders; explain them above the field. */
  hasRichContent: boolean;
  label: string;
  placeholder?: string;
  saveLabel?: string;
  /** Resolves once Jira saved; a rejection keeps the editor open with the message. */
  onSave: (markdown: string) => Promise<unknown>;
  onCancel: () => void;
}) {
  const [draft, setDraft] = useState(initialMarkdown);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Promise chain instead of try/finally: React Compiler skips components using try/finally.
  const save = () => {
    if (saving) return;
    setSaving(true);
    setError(null);
    void onSave(draft)
      .catch((cause: unknown) => {
        setError(jiraErrorDescription(cause, "Jira did not save the change."));
      })
      .finally(() => setSaving(false));
  };

  return (
    <div className="flex flex-col gap-2">
      {hasRichContent ? (
        <PullRequestWarningNote shape="callout" role="note">
          Parts of this text use Jira formatting markdown cannot show (tables, panels, media). Each
          appears as a {"<!-- jira:block:N -->"} line and stays as it is in Jira; delete the line to
          remove it.
        </PullRequestWarningNote>
      ) : null}
      <Textarea
        aria-label={label}
        placeholder={placeholder}
        value={draft}
        disabled={saving}
        autoFocus
        className="max-h-[60vh] overflow-y-auto"
        onChange={(event) => setDraft(event.target.value)}
        onKeyDown={(event) => {
          if (event.key === "Escape") {
            event.preventDefault();
            event.stopPropagation();
            onCancel();
          } else if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) {
            event.preventDefault();
            save();
          }
        }}
      />
      {error ? (
        <p role="alert" className={cn(PR_META_TEXT_CLASS_NAME, "m-0 text-destructive")}>
          {error}
        </p>
      ) : null}
      <div className="flex items-center justify-end gap-2">
        <Button variant="ghost" size="sm" disabled={saving} onClick={onCancel}>
          Cancel
        </Button>
        <Button size="sm" disabled={saving} onClick={save}>
          {saving ? <LoaderIcon className="animate-spin" /> : null}
          {saveLabel}
        </Button>
      </div>
    </div>
  );
}
