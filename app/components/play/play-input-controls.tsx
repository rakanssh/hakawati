import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import {
  Tooltip,
  TooltipContent,
  TooltipShortcut,
  TooltipTrigger,
} from "@/components/ui/tooltip";
import {
  DicesIcon,
  HandIcon,
  SendIcon,
  SpeechIcon,
  BookIcon,
  MegaphoneIcon,
  SaveIcon,
  SquareIcon,
  TriangleIcon,
} from "lucide-react";
import { LogEntryMode } from "@/types/log.type";
import {
  RedoControl,
  RetryControl,
  UndoControl,
  useLogControlShortcuts,
} from "@/components/play/log";
import { getPlaceholderMessage, type Action } from "@/lib/play-utils";
import { isMacPlatform } from "@/lib/platform";
import { cn } from "@/lib/utils";
import { useIsMobile } from "@/hooks/useIsMobile";
import { appendTranscriptToInput } from "@/lib/speech-recording";
import {
  SpeechActivity,
  SpeechButton,
  useSpeechInput,
} from "@/components/speech/speech-input";
import { ContextUsageMeter } from "@/components/play/context-usage-meter";
import { SparkButton, SparkIdeaList } from "@/components/play/spark-ideas";
import { useSparkIdeas } from "@/hooks/useSparkIdeas";
import type { SparkIdea } from "@/services/llm/sparkIdeas";
import {
  isModelRoleConfigured,
  useSettingsStore,
} from "@/store/useSettingsStore";
import { beginPlayActivity } from "@/store/usePlayActivityStore";
import { Trans, useLingui } from "@lingui/react/macro";
import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type Dispatch,
  type SetStateAction,
} from "react";

interface PlayInputControlsProps {
  action: Action;
  setAction: (action: Action) => void;
  input: string;
  setInput: Dispatch<SetStateAction<string>>;
  onSubmit: () => void;
  onStop?: () => void;
  loading: boolean;
  saving: boolean;
  locked?: boolean;
  onContinue: () => void;
  onRetry: (steerNote?: string) => void;
  onUndo: () => void;
  onRedo: () => void;
}

const ACTION_MODES = [
  LogEntryMode.DO,
  LogEntryMode.SAY,
  LogEntryMode.STORY,
  LogEntryMode.DIRECT,
] as const;

type InputActionMode = (typeof ACTION_MODES)[number];

/** Switching mode or rolling leaves focus in the input, so a phone's keyboard stays open. */
function keepTypingFocus(event: React.MouseEvent) {
  event.preventDefault();
}

const ACTION_MODE_ICONS = {
  [LogEntryMode.DO]: HandIcon,
  [LogEntryMode.SAY]: SpeechIcon,
  [LogEntryMode.STORY]: BookIcon,
  [LogEntryMode.DIRECT]: MegaphoneIcon,
} satisfies Record<InputActionMode, typeof HandIcon>;

// The open tab wears the colour the log gives that kind of turn.
const ACTION_MODE_TAB_COLORS = {
  [LogEntryMode.DO]: "text-log-do",
  [LogEntryMode.SAY]: "text-log-say",
  [LogEntryMode.STORY]: "text-primary",
  [LogEntryMode.DIRECT]: "text-log-direct",
} satisfies Record<InputActionMode, string>;

const ACTION_MODE_SHORTCUT_KEYS = {
  [LogEntryMode.DO]: "1",
  [LogEntryMode.SAY]: "2",
  [LogEntryMode.STORY]: "3",
  [LogEntryMode.DIRECT]: "4",
} satisfies Record<InputActionMode, string>;

function isInputActionMode(mode: LogEntryMode): mode is InputActionMode {
  return ACTION_MODES.includes(mode as InputActionMode);
}

function getModeForShortcutCode(code: string): InputActionMode | null {
  switch (code) {
    case "Digit1":
      return LogEntryMode.DO;
    case "Digit2":
      return LogEntryMode.SAY;
    case "Digit3":
      return LogEntryMode.STORY;
    case "Digit4":
      return LogEntryMode.DIRECT;
    default:
      return null;
  }
}

function formatAltShortcut(key: string, isMac: boolean): string {
  return isMac ? `⌥${key}` : `Alt+${key}`;
}

function isEditableOutsideComposer(target: EventTarget | null): boolean {
  const element =
    target instanceof HTMLElement
      ? target
      : document.activeElement instanceof HTMLElement
        ? document.activeElement
        : null;
  if (!element) return false;
  if (element.hasAttribute("data-composer-input")) return false;
  return (
    element.tagName === "INPUT" ||
    element.tagName === "TEXTAREA" ||
    element.tagName === "SELECT" ||
    element.isContentEditable ||
    Boolean(
      element.closest(
        '[contenteditable=""], [contenteditable="true"], [contenteditable="plaintext-only"]',
      ),
    )
  );
}

interface ComposerShortcutProps {
  onSelectMode: (mode: InputActionMode) => void;
  onToggleRoll: () => void;
  disabled?: boolean;
}

function useComposerShortcuts({
  onSelectMode,
  onToggleRoll,
  disabled = false,
}: ComposerShortcutProps) {
  useEffect(() => {
    if (disabled) return;

    const handleKeyDown = (event: KeyboardEvent) => {
      if (
        event.defaultPrevented ||
        !event.altKey ||
        event.ctrlKey ||
        event.metaKey ||
        event.shiftKey ||
        event.isComposing
      ) {
        return;
      }

      const hasOpenDialog = document.querySelector(
        '[role="dialog"], [role="alertdialog"], [aria-modal="true"]',
      );
      if (hasOpenDialog) return;

      if (isEditableOutsideComposer(event.target)) return;

      const nextMode = getModeForShortcutCode(event.code);
      if (nextMode) {
        event.preventDefault();
        if (!event.repeat) onSelectMode(nextMode);
        return;
      }

      if (event.code === "KeyD") {
        event.preventDefault();
        if (!event.repeat) onToggleRoll();
      }
    };

    globalThis.addEventListener("keydown", handleKeyDown);
    return () => globalThis.removeEventListener("keydown", handleKeyDown);
  }, [disabled, onSelectMode, onToggleRoll]);
}

export function PlayInputControls({
  action,
  setAction,
  input,
  setInput,
  onSubmit,
  onStop,
  loading,
  saving,
  locked = false,
  onContinue,
  onRetry,
  onUndo,
  onRedo,
}: PlayInputControlsProps) {
  const { t } = useLingui();
  const { isMobilePlatform } = useIsMobile();
  const speechRecorder = useSpeechInput((text) => {
    setInput((current) => appendTranscriptToInput(current, text));
  });

  const currentActionMode = isInputActionMode(action.type)
    ? action.type
    : LogEntryMode.DO;
  const isMac = isMacPlatform();

  const actionModeTabLabels = {
    [LogEntryMode.DO]: t`Act`,
    [LogEntryMode.SAY]: t`Speak`,
    [LogEntryMode.STORY]: t`Story`,
    [LogEntryMode.DIRECT]: t`Direct`,
  } satisfies Record<InputActionMode, string>;

  const composerControlsLocked = speechRecorder.status !== "idle";
  useEffect(() => {
    if (!composerControlsLocked) return;
    return beginPlayActivity("speech");
  }, [composerControlsLocked]);
  const [steerRetryOpen, setSteerRetryOpen] = useState(false);
  const openSteerRetry = useCallback(() => setSteerRetryOpen(true), []);
  const selectMode = useCallback(
    (mode: InputActionMode) => {
      setAction({
        type: mode,
        isRolling: mode !== LogEntryMode.STORY && action.isRolling,
      });
    },
    [action.isRolling, setAction],
  );
  const toggleRoll = useCallback(() => {
    if (loading || currentActionMode === LogEntryMode.STORY) return;
    setAction({
      type: currentActionMode,
      isRolling: !action.isRolling,
    });
  }, [action.isRolling, currentActionMode, loading, setAction]);
  const canStopGeneration = loading && !!onStop;

  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const focusInputEndRef = useRef(false);
  const utilityReady = useSettingsStore((state) =>
    isModelRoleConfigured(state.modelRoles.utility),
  );
  const pickIdea = useCallback(
    (idea: SparkIdea) => {
      setAction({ type: idea.mode, isRolling: action.isRolling });
      setInput(idea.text);
      focusInputEndRef.current = true;
    },
    [action.isRolling, setAction, setInput],
  );
  const spark = useSparkIdeas(pickIdea);
  const closeSpark = spark.close;
  const canSpark =
    utilityReady &&
    !input.trim() &&
    !loading &&
    !saving &&
    !locked &&
    !composerControlsLocked;
  useEffect(() => {
    if (!canSpark) closeSpark();
  }, [canSpark, closeSpark]);
  useEffect(() => {
    const textarea = textareaRef.current;
    if (!focusInputEndRef.current || !textarea) return;
    focusInputEndRef.current = false;
    textarea.focus();
    textarea.setSelectionRange(input.length, input.length);
  }, [input]);
  const toggleSpark = () => {
    spark.toggle();
    if (!isMobilePlatform) textareaRef.current?.focus();
  };
  const composerSurfaceClass = cn(
    "flex min-w-0 overflow-hidden rounded-xs rounded-ss-none border border-border/75 bg-[var(--composer-background)] shadow-lg shadow-background/25 transition-[border-color,box-shadow] focus-within:border-ring/55 focus-within:ring-2 focus-within:ring-ring/18",
    // On phones the box is a single row, so the story keeps the screen.
    isMobilePlatform ? "p-1" : "min-h-[6.25rem] p-1.5 md:min-h-[6rem]",
  );
  useLogControlShortcuts({
    handleUndo: onUndo,
    handleRedo: onRedo,
    handleRetry: onRetry,
    onOpenSteerRetry: openSteerRetry,
    handleStop: onStop,
    loading,
    saving,
    disabled: locked || composerControlsLocked,
  });
  useComposerShortcuts({
    onSelectMode: selectMode,
    onToggleRoll: toggleRoll,
    disabled: composerControlsLocked,
  });

  // The open tab joins the input box; on phones the others shrink to icons.
  const renderModeTabs = () => (
    <div
      role="group"
      aria-label={t`Select action mode`}
      data-composer-mode=""
      className={cn(
        // Themes restyle the tab type here, so the tabs inherit its size.
        "flex min-w-0 items-end gap-1 text-sm",
        composerControlsLocked && "pointer-events-none opacity-60",
      )}
    >
      {ACTION_MODES.map((mode) => {
        const active = currentActionMode === mode;
        const Icon = ACTION_MODE_ICONS[mode];
        const label = actionModeTabLabels[mode];
        const shortcutKey = ACTION_MODE_SHORTCUT_KEYS[mode];
        const shortcutHint = formatAltShortcut(shortcutKey, isMac);
        const iconOnly = isMobilePlatform && !active;

        return (
          <Tooltip key={mode}>
            <TooltipTrigger asChild>
              <button
                type="button"
                data-composer-tab=""
                data-active={active ? "" : undefined}
                aria-pressed={active}
                aria-label={label}
                aria-keyshortcuts={`Alt+${shortcutKey}`}
                onMouseDown={keepTypingFocus}
                onClick={() => selectMode(mode)}
                className={cn(
                  "flex shrink-0 items-center justify-center gap-1.5 rounded-t-xs border border-b-0 font-medium transition-colors",
                  active
                    ? cn(
                        "relative z-10 -mb-px border-border/75 bg-[var(--composer-background)] font-semibold",
                        ACTION_MODE_TAB_COLORS[mode],
                      )
                    : "border-transparent bg-background/60 text-muted-foreground hover:bg-muted/50 hover:text-foreground",
                  isMobilePlatform
                    ? active
                      ? "h-10 px-3 landscape:h-8"
                      : "h-9 w-10 landscape:h-7"
                    : active
                      ? "h-10 px-4"
                      : "h-9 px-3.5",
                )}
              >
                <Icon className="size-[1.125rem]" />
                {!iconOnly && (
                  <span
                    className={
                      active
                        ? "composer-tab-active-label"
                        : "composer-command-label composer-tab-label"
                    }
                  >
                    {label}
                  </span>
                )}
              </button>
            </TooltipTrigger>
            <TooltipContent side="top">
              {label}
              {!isMobilePlatform && (
                <TooltipShortcut>{shortcutHint}</TooltipShortcut>
              )}
            </TooltipContent>
          </Tooltip>
        );
      })}
    </div>
  );

  // Rolling changes the kind of turn, like the mode, so it sits beside the tabs;
  // phones fit it into the input row instead.
  const renderRollToggle = () => {
    const rollShortcutHint = formatAltShortcut("D", isMac);
    return (
      <Tooltip>
        <TooltipTrigger asChild>
          <button
            type="button"
            data-composer-roll=""
            aria-pressed={action.isRolling}
            aria-label={t`Roll a dice`}
            aria-keyshortcuts="Alt+D"
            onMouseDown={keepTypingFocus}
            onClick={toggleRoll}
            disabled={loading || currentActionMode === LogEntryMode.STORY}
            className={cn(
              "flex shrink-0 items-center justify-center gap-1.5 border text-sm font-medium transition-colors disabled:pointer-events-none disabled:opacity-50",
              "rounded-xs",
              isMobilePlatform ? "size-10 landscape:size-9" : "mb-1 h-9 px-3.5",
              action.isRolling
                ? "border-primary/55 bg-primary/15 text-primary"
                : isMobilePlatform
                  ? "border-transparent text-muted-foreground hover:bg-muted/45 hover:text-foreground"
                  : "border-border/75 bg-[var(--composer-background)] text-muted-foreground hover:bg-muted hover:text-foreground",
              composerControlsLocked && "pointer-events-none opacity-60",
            )}
          >
            <DicesIcon className="size-[1.125rem]" strokeWidth={1.5} />
            {!isMobilePlatform && (
              <span className="composer-command-label composer-side-label">
                {t`Roll`}
              </span>
            )}
          </button>
        </TooltipTrigger>
        <TooltipContent side="top">
          <Trans>Roll a dice</Trans>
          {!isMobilePlatform && (
            <TooltipShortcut>{rollShortcutHint}</TooltipShortcut>
          )}
        </TooltipContent>
      </Tooltip>
    );
  };

  const renderSpeechButton = () => (
    <SpeechButton
      recorder={speechRecorder}
      disabled={loading || saving}
      className={cn(isMobilePlatform && "landscape:size-9")}
    />
  );

  const renderTextArea = () => (
    <Textarea
      ref={textareaRef}
      data-composer-input=""
      placeholder={t(getPlaceholderMessage(action.type))}
      value={input}
      onChange={(e) => setInput(e.target.value)}
      onKeyDown={(e) => {
        if (spark.handleKeyDown(e)) {
          e.preventDefault();
          return;
        }
        if (e.key === "Enter" && !e.shiftKey) {
          e.preventDefault();
          if (loading || saving || locked) return;
          onSubmit();
        }
      }}
      rows={1}
      className={cn(
        "max-h-[240px] min-h-10 resize-none border-0 !bg-transparent px-2.5 py-2.5 text-base shadow-none focus-visible:border-transparent focus-visible:ring-0 dark:!bg-transparent",
        // A sideways phone is as wide as a desktop window, but keeps phone-sized text.
        isMobilePlatform
          ? "md:text-base landscape:min-h-9 landscape:py-1.5"
          : "md:py-2 md:text-lg",
      )}
      aria-label={t`Enter your action`}
    />
  );

  const renderSparkButton = () => (
    <SparkButton
      spark={spark}
      onToggle={toggleSpark}
      disabled={!canSpark}
      isMobilePlatform={isMobilePlatform}
    />
  );

  // Phones have no room beside the tabs, so the button sits in the empty field.
  const renderTextField = () =>
    isMobilePlatform ? (
      <div className="flex min-w-0 flex-1 items-end">
        <div className="min-w-0 flex-1">{renderTextArea()}</div>
        {canSpark && renderSparkButton()}
      </div>
    ) : (
      renderTextArea()
    );

  // With nothing typed, the send button continues the story instead.
  const continuesStory = !canStopGeneration && !input.trim();

  const renderSubmitButton = () => (
    <Button
      type={canStopGeneration ? "button" : "submit"}
      onClick={
        canStopGeneration ? onStop : continuesStory ? onContinue : onSubmit
      }
      disabled={saving || locked || (loading && !canStopGeneration)}
      size="icon"
      data-composer-send=""
      className={cn(
        "shrink-0 rounded-xs",
        isMobilePlatform ? "size-11 landscape:size-9" : "size-12",
      )}
      aria-label={
        canStopGeneration
          ? t`Stop generating`
          : continuesStory
            ? t`Continue`
            : t`Submit action`
      }
    >
      {canStopGeneration ? (
        <SquareIcon className="size-4 fill-current" />
      ) : saving ? (
        <SaveIcon className="size-5 animate-spin" />
      ) : continuesStory ? (
        // A visual novel's "advance" marker.
        <TriangleIcon className="size-4 rotate-180 fill-current" />
      ) : (
        <SendIcon className="size-5" />
      )}
    </Button>
  );

  const renderHistoryControls = () => {
    // Desktop has room to name each action; phones show icons beside the tabs.
    const buttonClass = isMobilePlatform
      ? "size-10 landscape:size-8"
      : "h-10 px-3";
    return (
      <div
        className={cn(
          "flex min-w-0 shrink-0 items-center",
          !isMobilePlatform && "gap-0.5",
          composerControlsLocked && "pointer-events-none opacity-60",
        )}
      >
        <UndoControl
          handleUndo={onUndo}
          loading={loading}
          saving={saving}
          disabled={locked}
          showLabel={!isMobilePlatform}
          className={buttonClass}
        />
        <RetryControl
          handleRetry={onRetry}
          loading={loading}
          saving={saving}
          disabled={locked || composerControlsLocked}
          showLabel={!isMobilePlatform}
          className={buttonClass}
          steerOpen={steerRetryOpen}
          onSteerOpenChange={setSteerRetryOpen}
        />
        <RedoControl
          handleRedo={onRedo}
          loading={loading}
          saving={saving}
          disabled={locked}
          showLabel={!isMobilePlatform}
          className={buttonClass}
        />
      </div>
    );
  };

  const renderSubmitControls = () => (
    <div
      className={cn(
        "flex shrink-0 items-center justify-end gap-2",
        composerControlsLocked && "pointer-events-none opacity-60",
      )}
    >
      <ContextUsageMeter side="top" align="end" />
      {renderSpeechButton()}
      {renderSubmitButton()}
    </div>
  );

  const renderInputSurface = () => (
    <div data-composer-surface="" className={composerSurfaceClass}>
      {speechRecorder.status !== "idle" ? (
        <SpeechActivity recorder={speechRecorder} />
      ) : isMobilePlatform ? (
        <div className="flex min-w-0 flex-1 items-end gap-1">
          {renderTextField()}
          <div
            className={cn(
              "flex shrink-0 items-center gap-1",
              composerControlsLocked && "pointer-events-none opacity-60",
            )}
          >
            {renderRollToggle()}
            {renderSpeechButton()}
            {renderSubmitButton()}
          </div>
        </div>
      ) : (
        <div className="flex min-w-0 flex-1 flex-col gap-1">
          {renderTextField()}
          <div className="composer-command-controls flex min-w-0 items-center justify-between gap-2">
            {renderHistoryControls()}
            {renderSubmitControls()}
          </div>
        </div>
      )}
    </div>
  );

  const renderComposer = () => (
    <div
      data-composer-frame=""
      className="composer-command-tier mx-auto w-full max-w-(--play-composer-max)"
    >
      {canSpark && spark.open && (
        <SparkIdeaList spark={spark} isMobilePlatform={isMobilePlatform} />
      )}
      {/* When the tabs and the controls beside them don't fit on one line (large
          UI scale, narrow phone), the controls move to a line above, so the tabs
          stay on the box. */}
      <div
        data-composer-tabs=""
        className="flex min-w-0 flex-wrap-reverse items-start justify-between gap-x-2 gap-y-1"
      >
        {renderModeTabs()}
        <div className="ms-auto flex gap-2">
          {isMobilePlatform ? (
            renderHistoryControls()
          ) : (
            <>
              {utilityReady && renderSparkButton()}
              {renderRollToggle()}
            </>
          )}
        </div>
      </div>
      {renderInputSurface()}
    </div>
  );

  // A phone held sideways has little height to spare, so its controls slim
  // down (the landscape: sizes) to leave the story more room.
  return (
    <div
      data-composer=""
      className={cn(
        "pointer-events-auto z-20 w-full",
        isMobilePlatform ? "px-2 pt-2 landscape:pt-1" : "p-3",
      )}
      style={
        isMobilePlatform
          ? { paddingBottom: "calc(0.5rem + env(safe-area-inset-bottom))" }
          : undefined
      }
    >
      {renderComposer()}
    </div>
  );
}
