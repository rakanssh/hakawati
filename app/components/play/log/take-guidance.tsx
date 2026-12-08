import { MessageSquareQuoteIcon } from "lucide-react";
import { useLingui } from "@lingui/react/macro";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/components/ui/popover";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@/components/ui/tooltip";
import { useIsMobile } from "@/hooks/useIsMobile";

/** The writing guidance behind the shown take; phones have no hover, so it opens on tap. */
export function TakeGuidance({ note }: { note: string }) {
  const { t } = useLingui();
  const { isMobilePlatform } = useIsMobile();
  const trigger = (
    <button
      type="button"
      data-take-guidance=""
      aria-label={t`Writing guidance`}
      className="relative inline-flex h-7 w-6 shrink-0 items-center justify-center text-muted-foreground transition-colors hover:text-foreground phone:after:absolute phone:after:-inset-x-2.5 phone:after:-inset-y-2"
    >
      <MessageSquareQuoteIcon className="h-3.5 w-3.5" />
    </button>
  );

  if (isMobilePlatform) {
    return (
      <Popover>
        <PopoverTrigger asChild>{trigger}</PopoverTrigger>
        <PopoverContent
          side="top"
          sideOffset={6}
          collisionPadding={12}
          className="w-auto max-w-[min(20rem,calc(100vw-1.5rem))] px-3 py-2 text-sm"
        >
          {note}
        </PopoverContent>
      </Popover>
    );
  }
  return (
    <Tooltip>
      <TooltipTrigger asChild>{trigger}</TooltipTrigger>
      <TooltipContent className="max-w-xs">{note}</TooltipContent>
    </Tooltip>
  );
}
