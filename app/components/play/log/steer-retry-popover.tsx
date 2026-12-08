import { useEffect, useRef, useState, type ReactNode } from "react";
import { SendIcon } from "lucide-react";
import { useLingui } from "@lingui/react/macro";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Popover, PopoverContent } from "@/components/ui/popover";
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
      {children}
      <PopoverContent
        side="top"
        align={align}
        sideOffset={6}
        collisionPadding={12}
        data-steer-retry-popover=""
        className="w-72 p-2 shadow-lg sm:w-80 phone:w-[min(28rem,calc(100vw-1.5rem))]"
        onOpenAutoFocus={(event) => {
          event.preventDefault();
          if (!isMobilePlatform) {
            inputRef.current?.focus();
          }
        }}
      >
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
            placeholder={t`Writing guidance`}
            aria-label={t`Writing guidance`}
            className="h-8 phone:h-11 phone:text-base"
          />
          <Button
            type="submit"
            size="icon"
            disabled={!note.trim() || disabled}
            aria-label={t`Retry with guidance`}
            className="size-8 shrink-0 phone:size-11"
          >
            <SendIcon className="size-3.5 phone:size-4" />
          </Button>
        </form>
      </PopoverContent>
    </Popover>
  );
}
