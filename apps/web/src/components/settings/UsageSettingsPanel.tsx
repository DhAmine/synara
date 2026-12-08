// FILE: UsageSettingsPanel.tsx
// Purpose: The Usage pane — Overview (provider limits and display options) and Analytics
//          (cost and tokens over time).
// Layer: Settings UI components
// Exports: UsageSettingsPanel

import { type ReactNode, useState } from "react";

import { SegmentedPicker } from "../SegmentedPicker";
import { ProviderUsageSettingsPanel } from "./ProviderUsageSettingsPanel";
import { UsageAnalyticsPanel } from "./UsageAnalyticsPanel";

type UsageTab = "overview" | "analytics";

export function UsageSettingsPanel({
  overviewExtra,
}: {
  /** Settings that react to limits (warnings, auto-resume), shown under Overview. */
  overviewExtra?: ReactNode;
}) {
  const [tab, setTab] = useState<UsageTab>("overview");
  return (
    <div className="space-y-6">
      <SegmentedPicker<UsageTab>
        ariaLabel="Usage"
        variant="buttons"
        value={tab}
        onValueChange={setTab}
        options={[
          { value: "overview", label: "Overview" },
          { value: "analytics", label: "Analytics" },
        ]}
      />
      <div>
        {tab === "analytics" ? (
          <UsageAnalyticsPanel />
        ) : (
          <div className="space-y-6">
            <ProviderUsageSettingsPanel />
            {overviewExtra}
          </div>
        )}
      </div>
    </div>
  );
}
