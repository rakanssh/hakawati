import { useNavigate } from "@tanstack/react-router";
import { NEW_SCENARIO_PATH } from "@/lib/routes";
import {
  startNewAssistantChat,
  syncAssistantScope,
} from "@/services/assistant/session";
import { useAssistantStore } from "@/store/useAssistantStore";
import { useStoryPanelStore } from "@/store/useStoryPanelStore";

export function useGenerateScenario() {
  const navigate = useNavigate();
  return async () => {
    await navigate({ to: NEW_SCENARIO_PATH });
    // Settle the chat scope first so the panel's own sync doesn't bring back the last chat.
    await syncAssistantScope(null);
    startNewAssistantChat(NEW_SCENARIO_PATH);
    useStoryPanelStore.getState().setOpen(true);
    useAssistantStore.getState().requestComposerFocus();
  };
}
