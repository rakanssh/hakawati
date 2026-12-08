import { useSettingsStore } from "@/store/useSettingsStore";
import { lowerRoleReasoningEffort } from "@/services/llm";
import type { ReasoningEffort } from "@/types";

// Only step down reasoning effort when the user explicitly configured one;
// leaving "Model default" untouched avoids strict-routing errors on OpenRouter.
export function lowestUtilityReasoningEffort(): ReasoningEffort | undefined {
  const configured =
    useSettingsStore.getState().modelRoles.utility.reasoningEffort;
  if (configured === undefined) return undefined;
  let lowest: ReasoningEffort | undefined;
  for (
    let next = lowerRoleReasoningEffort("utility", configured);
    next !== undefined && next !== lowest;
    next = lowerRoleReasoningEffort("utility", next)
  ) {
    lowest = next;
  }
  return lowest ?? configured;
}
