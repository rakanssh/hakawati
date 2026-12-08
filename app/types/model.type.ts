export type ReasoningEffort =
  | "none"
  | "minimal"
  | "low"
  | "medium"
  | "high"
  | "xhigh"
  | "max";

export interface ReasoningCapabilities {
  supportedEfforts: ReasoningEffort[];
  defaultEffort?: ReasoningEffort;
  mandatory?: boolean;
}

/** USD per input (prompt) and output (completion) token. */
export interface ModelPricing {
  prompt?: number;
  completion?: number;
}

export interface LLMModel {
  id: string;
  name: string;
  contextLength?: number;
  pricing?: ModelPricing;
  supportsResponseFormat?: boolean;
  supportsToolCalls?: boolean;
  supportsImages?: boolean;
  supportedParameters?: string[];
  supportedVoices?: string[];
  /** Missing metadata means unknown; an empty list explicitly has no selector. */
  reasoning?: ReasoningCapabilities;
  maxOutputTokens?: number;
  /** Typed in by the player rather than picked from the provider's list. */
  manual?: boolean;
}
