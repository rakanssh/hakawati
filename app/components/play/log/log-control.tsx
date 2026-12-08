import { Button } from "@/components/ui/button";
import { PopoverAnchor, PopoverTrigger } from "@/components/ui/popover";
import {
  Tooltip,
  TooltipContent,
  TooltipShortcut,
  TooltipTrigger,
} from "@/components/ui/tooltip";
import {
  ChevronDownIcon,
  UndoIcon,
  RedoIcon,
  RefreshCwIcon,
} from "lucide-react";
import { useTaleStore } from "@/store/useTaleStore";
import { useEffect, useRef, useState, type PointerEvent } from "react";
import { Trans, useLingui } from "@lingui/react/macro";
import { isMacPlatform } from "@/lib/platform";
import { cn } from "@/lib/utils";
import { SteerRetryPopover } from "./steer-retry-popover";

const LONG_PRESS_MS = 450;
const LONG_PRESS_MOVE_LIMIT_PX = 10;

const IS_MAC = isMacPlatform();
const RETRY_SHORTCUT = IS_MAC ? "⌘R" : "Ctrl+R";
const STEER_RETRY_SHORTCUT = IS_MAC ? "⇧⌘R" : "Ctrl+Shift+R";
const UNDO_SHORTCUT = IS_MAC ? "⌘Z" : "Ctrl+Z";
const REDO_SHORTCUT = IS_MAC ? "⇧⌘Z" : "Ctrl+Y";

interface LogControlShortcutProps {
  handleUndo?: () => void;
  handleRedo?: () => void;
  handleRetry: (steerNote?: string) => void;
  onOpenSteerRetry?: () => void;
  handleStop?: () => void;
  loading?: boolean;
  saving?: boolean;
  disabled?: boolean;
}

export function useLogControlShortcuts({
  loading = false,
  handleUndo,
  handleRedo,
  handleRetry,
  onOpenSteerRetry,
  handleStop,
  saving = false,
  disabled = false,
}: LogControlShortcutProps) {
  const { undo, redo } = useTaleStore();
  const effectiveUndo = handleUndo ?? undo;
  const effectiveRedo = handleRedo ?? redo;

  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      const hasOpenDialog = document.querySelector(
        '[role="dialog"], [role="alertdialog"], [aria-modal="true"]',
      );
      if (hasOpenDialog) return;

      if (e.key === "Escape" && loading && handleStop) {
        e.preventDefault();
        handleStop();
        return;
      }

      const target = e.target as HTMLElement | null;
      const isRetryKey = e.code === "KeyR" || e.key.toLowerCase() === "r";
      const isSteerRetryShortcut =
        isRetryKey &&
        (e.ctrlKey || e.metaKey) &&
        e.shiftKey &&
        !e.altKey &&
        !e.repeat;

      if (
        isSteerRetryShortcut &&
        onOpenSteerRetry &&
        (!target ||
          target.hasAttribute?.("data-composer-input") ||
          (target.tagName !== "INPUT" &&
            target.tagName !== "TEXTAREA" &&
            !target.isContentEditable))
      ) {
        e.preventDefault();
        if (!loading && !saving && !disabled) {
          onOpenSteerRetry();
        }
        return;
      }

      // Prevent keybinds from firing if user is typing in an input/textarea
      if (
        target &&
        (target.tagName === "INPUT" ||
          target.tagName === "TEXTAREA" ||
          target.isContentEditable)
      ) {
        return;
      }

      if (e.key === "z" && (e.ctrlKey || e.metaKey) && !e.shiftKey) {
        e.preventDefault();
        if (!loading && !saving && !disabled) {
          effectiveUndo();
        }
      }

      if (
        (e.key === "y" && (e.ctrlKey || e.metaKey)) ||
        (e.key === "z" && (e.ctrlKey || e.metaKey) && e.shiftKey)
      ) {
        e.preventDefault();
        if (!loading && !saving && !disabled) {
          effectiveRedo();
        }
      }

      if (isRetryKey && (e.ctrlKey || e.metaKey) && !e.shiftKey && !e.altKey) {
        e.preventDefault();
        if (!loading && !saving && !disabled) {
          handleRetry();
        }
      }
    };

    globalThis.addEventListener("keydown", handleKeyDown, { capture: true });
    return () =>
      globalThis.removeEventListener("keydown", handleKeyDown, {
        capture: true,
      });
  }, [
    effectiveUndo,
    effectiveRedo,
    handleRetry,
    onOpenSteerRetry,
    handleStop,
    loading,
    saving,
    disabled,
  ]);
}

// The composer sizes these, larger on phones than on desktop.
const historyButtonClass =
  "shrink-0 gap-2 border border-transparent bg-transparent text-muted-foreground shadow-none hover:bg-muted/45 hover:text-foreground";

interface RetryControlProps {
  className?: string;
  handleRetry: (steerNote?: string) => void;
  loading?: boolean;
  saving?: boolean;
  disabled?: boolean;
  /** Names the action beside its icon; hidden again in a narrow composer. */
  showLabel?: boolean;
  steerOpen?: boolean;
  onSteerOpenChange?: (open: boolean) => void;
}

export function RetryControl({
  className,
  handleRetry,
  loading = false,
  saving = false,
  disabled = false,
  showLabel = false,
  steerOpen,
  onSteerOpenChange,
}: RetryControlProps) {
  const { t } = useLingui();
  const [internalOpen, setInternalOpen] = useState(false);
  const open = steerOpen ?? internalOpen;
  const setOpen = onSteerOpenChange ?? setInternalOpen;
  const isDisabled = loading || saving || disabled;

  const longPressTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const longPressStartRef = useRef<{ x: number; y: number } | null>(null);
  const longPressedRef = useRef(false);

  const cancelLongPress = () => {
    if (longPressTimerRef.current !== null) {
      clearTimeout(longPressTimerRef.current);
      longPressTimerRef.current = null;
    }
    longPressStartRef.current = null;
  };

  useEffect(() => () => cancelLongPress(), []);

  const handlePointerDown = (event: PointerEvent<HTMLButtonElement>) => {
    if (showLabel || isDisabled || event.button !== 0) return;
    longPressedRef.current = false;
    longPressStartRef.current = { x: event.clientX, y: event.clientY };
    longPressTimerRef.current = setTimeout(() => {
      longPressTimerRef.current = null;
      longPressedRef.current = true;
      setOpen(true);
    }, LONG_PRESS_MS);
  };

  const handlePointerMove = (event: PointerEvent<HTMLButtonElement>) => {
    const start = longPressStartRef.current;
    if (!start) return;
    if (
      Math.hypot(event.clientX - start.x, event.clientY - start.y) >
      LONG_PRESS_MOVE_LIMIT_PX
    ) {
      cancelLongPress();
    }
  };

  const handleRetryClick = () => {
    if (longPressedRef.current) {
      longPressedRef.current = false;
      return;
    }
    handleRetry();
  };

  return (
    <SteerRetryPopover
      open={open}
      onOpenChange={setOpen}
      onSteer={(note) => handleRetry(note)}
      disabled={isDisabled}
      align="start"
    >
      <PopoverAnchor asChild>
        <div className="inline-flex shrink-0 items-center">
          <Tooltip>
            <TooltipTrigger asChild>
              <Button
                type="button"
                variant="ghost"
                size={showLabel ? "default" : "icon"}
                className={cn(
                  historyButtonClass,
                  className,
                  showLabel && "rounded-e-none pe-2",
                )}
                onClick={handleRetryClick}
                onContextMenu={(event) => {
                  if (isDisabled) return;
                  event.preventDefault();
                  setOpen(true);
                }}
                onPointerDown={handlePointerDown}
                onPointerMove={handlePointerMove}
                onPointerUp={cancelLongPress}
                onPointerCancel={cancelLongPress}
                onPointerLeave={cancelLongPress}
                disabled={isDisabled}
                aria-label={t`Retry`}
              >
                <RefreshCwIcon className="size-5" strokeWidth={1.5} />
                {showLabel && (
                  <span className="composer-command-label">{t`Retry`}</span>
                )}
              </Button>
            </TooltipTrigger>
            <TooltipContent side="top">
              <Trans>Retry</Trans>
              <TooltipShortcut>{RETRY_SHORTCUT}</TooltipShortcut>
            </TooltipContent>
          </Tooltip>
          {showLabel && (
            <Tooltip>
              <PopoverTrigger asChild>
                <TooltipTrigger asChild>
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon"
                    data-steer-retry-trigger=""
                    className={cn(
                      historyButtonClass,
                      "h-10 w-7 rounded-s-none px-0",
                      open && "bg-muted/60 text-foreground",
                    )}
                    disabled={isDisabled}
                    aria-label={t`Steer retry`}
                  >
                    <ChevronDownIcon className="size-3.5" strokeWidth={1.75} />
                  </Button>
                </TooltipTrigger>
              </PopoverTrigger>
              <TooltipContent side="top">
                <Trans>Steer retry</Trans>
                <TooltipShortcut>{STEER_RETRY_SHORTCUT}</TooltipShortcut>
              </TooltipContent>
            </Tooltip>
          )}
        </div>
      </PopoverAnchor>
    </SteerRetryPopover>
  );
}

interface HistoryControlButtonProps {
  className?: string;
  handleUndo?: () => void;
  handleRedo?: () => void;
  loading?: boolean;
  saving?: boolean;
  disabled?: boolean;
  showLabel?: boolean;
}

export function UndoControl({
  className,
  handleUndo,
  loading = false,
  saving = false,
  disabled = false,
  showLabel = false,
}: HistoryControlButtonProps) {
  const { t } = useLingui();
  const { undo } = useTaleStore();
  const effectiveUndo = handleUndo ?? undo;

  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <Button
          type="button"
          variant="ghost"
          size={showLabel ? "default" : "icon"}
          className={cn(historyButtonClass, className)}
          onClick={effectiveUndo}
          disabled={loading || saving || disabled}
          aria-label={t`Undo`}
        >
          <UndoIcon className="size-5 rtl:scale-x-[-1]" strokeWidth={1.5} />
          {showLabel && (
            <span className="composer-command-label">{t`Undo`}</span>
          )}
        </Button>
      </TooltipTrigger>
      <TooltipContent side="top">
        <Trans>Undo</Trans>
        <TooltipShortcut>{UNDO_SHORTCUT}</TooltipShortcut>
      </TooltipContent>
    </Tooltip>
  );
}

export function RedoControl({
  className,
  handleRedo,
  loading = false,
  saving = false,
  disabled = false,
  showLabel = false,
}: HistoryControlButtonProps) {
  const { t } = useLingui();
  const { redo } = useTaleStore();
  const effectiveRedo = handleRedo ?? redo;

  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <Button
          type="button"
          variant="ghost"
          size={showLabel ? "default" : "icon"}
          className={cn(historyButtonClass, className)}
          onClick={effectiveRedo}
          disabled={loading || saving || disabled}
          aria-label={t`Redo`}
        >
          <RedoIcon className="size-5 rtl:scale-x-[-1]" strokeWidth={1.5} />
          {showLabel && (
            <span className="composer-command-label">{t`Redo`}</span>
          )}
        </Button>
      </TooltipTrigger>
      <TooltipContent side="top">
        <Trans>Redo</Trans>
        <TooltipShortcut>{REDO_SHORTCUT}</TooltipShortcut>
      </TooltipContent>
    </Tooltip>
  );
}
