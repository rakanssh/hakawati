import { Trans, useLingui } from "@lingui/react/macro";
import {
  isModelRoleConfigured,
  useSettingsStore,
} from "@/store/useSettingsStore";
import { useSettingsModalStore } from "@/store/useSettingsModalStore";
import { LinkRow, PlainRow, RowText, ToggleSwitch } from "./settings-rows";

export function StoryMemoryRows() {
  const { t } = useLingui();
  const storyMemory = useSettingsStore((state) => state.storyMemory);
  const setStoryMemory = useSettingsStore((state) => state.setStoryMemory);
  const helperReady = useSettingsStore((state) =>
    isModelRoleConfigured(state.modelRoles.utility),
  );
  const openSettings = useSettingsModalStore((state) => state.openSettings);

  return (
    <>
      <PlainRow>
        <RowText title={<Trans>Story compaction</Trans>} />
        <ToggleSwitch
          checked={storyMemory}
          onCheckedChange={setStoryMemory}
          label={t`Story compaction`}
        />
      </PlainRow>
      {storyMemory && !helperReady ? (
        <LinkRow
          title={<Trans>Set up the Helper for story compaction</Trans>}
          onClick={() => openSettings("ai-setup")}
        />
      ) : null}
    </>
  );
}
