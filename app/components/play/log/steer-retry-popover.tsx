import { useEffect, useRef, useState, type ReactNode } from "react";
import { SendIcon } from "lucide-react";
import { useLingui } from "@lingui/react/macro";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  Popover,
  PopoverAnchor,
  PopoverContent,
} from "@/components/ui/popover";
import { useIsMobile } from "@/hooks/useIsMobile";

interface SteerRetryPopoverProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onSteer: (note: string) => void;
  disabled?: boolean;
  align?: "start" | "center" | "end";
  children: ReactNode;
}

export function SteerRetryPopover({
  open,
  onOpenChange,
  onSteer,
  disabled = false,
  align = "start",
  children,
}: SteerRetryPopoverProps) {
  const { t } = useLingui();
  const { isMobilePlatform } = useIsMobile();
  const [note, setNote] = useState("");
  const inputRef = useRef<HTMLInputElement>(null);

  const quickChips = [
    {
      label: t`Shorter`,
      instruction: "Keep this passage shorter and tighter.",
    },
    {
      label: t`More vivid`,
      instruction: "Make the imagery and sensory detail more vivid.",
    },
    {
      label: t`Slower pace`,
      instruction: "Slow the pacing down and linger in the moment.",
    },
    {
      label: t`Raise the stakes`,
      instruction: "Raise the tension and stakes in this scene.",
    },
    {
      label: t`Don't act for me`,
      instruction:
        "Do not decide or narrate the player character's actions, speech, or choices.",
    },
  ];

  useEffect(() => {
    if (!open) {
      setNote("");
      return;
    }
    if (disabled) {
      onOpenChange(false);
    }
  }, [disabled, onOpenChange, open]);

  const submit = (instruction: string) => {
    const trimmed = instruction.trim();
    if (!trimmed || disabled) return;
    setNote("");
    onOpenChange(false);
    onSteer(trimmed);
  };

  return (
    <Popover open={open} onOpenChange={onOpenChange}>
      <PopoverAnchor asChild>{children}</PopoverAnchor>
      <PopoverContent
        side="top"
        align={align}
        sideOffset={6}
        data-steer-retry-popover=""
        className="w-72 p-2.5 sm:w-80"
        onOpenAutoFocus={(event) => {
          event.preventDefault();
          if (!isMobilePlatform) {
            inputRef.current?.focus();
          }
        }}
      >
        <div className="flex flex-col gap-2">
          <div className="flex flex-wrap gap-1.5">
            {quickChips.map((chip) => (
              <button
                key={chip.instruction}
                type="button"
                data-steer-chip=""
                onClick={() => submit(chip.instruction)}
                className="rounded-xs border border-border/75 bg-muted/40 px-2 py-1 text-xs font-medium text-foreground/90 transition-colors hover:border-primary/50 hover:bg-primary/10 hover:text-primary"
              >
                {chip.label}
              </button>
            ))}
          </div>
          <form
            className="flex items-center gap-1.5"
            onSubmit={(event) => {
              event.preventDefault();
              submit(note);
            }}
          >
            <Input
              ref={inputRef}
              value={note}
              onChange={(event) => setNote(event.target.value)}
              placeholder={t`What should change?`}
              aria-label={t`What should change?`}
              className="h-8 text-sm"
            />
            <Button
              type="submit"
              size="icon"
              disabled={!note.trim() || disabled}
              aria-label={t`Retry with guidance`}
              className="size-8 shrink-0"
            >
              <SendIcon className="size-3.5" />
            </Button>
          </form>
        </div>
      </PopoverContent>
    </Popover>
  );
}
