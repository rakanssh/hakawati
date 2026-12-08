import type { ComponentProps } from "react";
import { SearchIcon } from "lucide-react";
import { Trans, useLingui } from "@lingui/react/macro";
import { Button } from "@/components/ui/button";
import {
  Tooltip,
  TooltipContent,
  TooltipShortcut,
  TooltipTrigger,
} from "@/components/ui/tooltip";
import { useIsMobile } from "@/hooks/useIsMobile";
import { isMacPlatform } from "@/lib/platform";
import { cn } from "@/lib/utils";
import { useTaleSearchStore } from "@/store/useTaleSearchStore";

const TALE_SEARCH_SHORTCUT = isMacPlatform() ? "⌘F" : "Ctrl+F";

export function TaleSearchButton({
  className,
  ...props
}: ComponentProps<typeof Button>) {
  const { t } = useLingui();
  const { isMobilePlatform } = useIsMobile();
  const open = useTaleSearchStore((state) => state.open);

  const toggle = () => {
    const search = useTaleSearchStore.getState();
    if (open) search.close();
    else search.openSearch();
  };

  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <Button
          variant="ghost"
          size="icon"
          onClick={toggle}
          aria-label={t`Search the story`}
          aria-pressed={open}
          aria-keyshortcuts={isMacPlatform() ? "Meta+F" : "Control+F"}
          className={cn(open && "bg-accent text-accent-foreground", className)}
          {...props}
        >
          <SearchIcon className="size-4" />
        </Button>
      </TooltipTrigger>
      <TooltipContent side="bottom">
        <Trans>Search the story</Trans>
        {!isMobilePlatform && (
          <TooltipShortcut>{TALE_SEARCH_SHORTCUT}</TooltipShortcut>
        )}
      </TooltipContent>
    </Tooltip>
  );
}
