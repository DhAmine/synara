// FILE: AboutSettingsView.tsx
// Purpose: Settings › About: the release channel (Synara Beta) and version.
// Layer: Settings view
// Exports: AboutSettingsView

import { AboutSettingsSection } from "~/components/settings/AdvancedSettingsPanel";
import { BetaChannelSettingsPanel } from "~/components/settings/DesktopSettingsPanels";

export function AboutSettingsView() {
  return (
    <div className="space-y-6">
      <BetaChannelSettingsPanel active={true} />
      <AboutSettingsSection />
    </div>
  );
}
