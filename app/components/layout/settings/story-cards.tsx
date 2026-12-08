import { useMemo } from "react";
import { useTaleStore } from "@/store/useTaleStore";
import { StorybookEditor } from "@/components/storybook";
import { useContextUsageStore } from "@/services/llm/contextUsage";

export default function SettingsStoryCards() {
  const { id, storyCards, addStoryCard, updateStoryCard, removeStoryCard } =
    useTaleStore();
  const includedCards = useContextUsageStore((state) =>
    state.snapshot?.taleId === id ? state.snapshot.includedCards : undefined,
  );
  const activeCardIds = useMemo(
    () =>
      new Set(
        includedCards?.filter((card) => !card.isPinned).map((card) => card.id),
      ),
    [includedCards],
  );

  return (
    <div className="flex flex-col max-w-full h-full gap-4">
      <StorybookEditor
        entries={storyCards}
        onAdd={addStoryCard}
        onUpdate={updateStoryCard}
        onRemove={removeStoryCard}
        activeCardIds={activeCardIds}
      />
    </div>
  );
}
