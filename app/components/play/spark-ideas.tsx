import {
  HandIcon,
  RefreshCwIcon,
  SparklesIcon,
  SpeechIcon,
  XIcon,
} from "lucide-react";
import { useLingui } from "@lingui/react/macro";
import { Skeleton } from "@/components/ui/skeleton";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@/components/ui/tooltip";
import type { SparkIdeas } from "@/hooks/useSparkIdeas";
import { cn } from "@/lib/utils";
import { LogEntryMode } from "@/types/log.type";

const IDEA_ICONS = {
  [LogEntryMode.DO]: { Icon: HandIcon, color: "text-log-do" },
  [LogEntryMode.SAY]: { Icon: SpeechIcon, color: "text-log-say" },
};

const SKELETON_WIDTHS = ["w-3/5", "w-4/5", "w-1/2"];

function keepTypingFocus(event: React.MouseEvent) {
  event.preventDefault();
}

interface SparkButtonProps {
  spark: SparkIdeas;
  onToggle: () => void;
  disabled?: boolean;
  isMobilePlatform: boolean;
}

export function SparkButton({
  spark,
  onToggle,
  disabled = false,
  isMobilePlatform,
}: SparkButtonProps) {
  const { t } = useLingui();
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <button
          type="button"
          data-composer-spark=""
          aria-label={t`Ideas`}
          aria-expanded={spark.open}
          disabled={disabled}
          onMouseDown={keepTypingFocus}
          onClick={onToggle}
          className={cn(
            "flex shrink-0 items-center justify-center gap-1.5 rounded-xs text-sm font-medium transition-colors disabled:pointer-events-none disabled:opacity-50",
            isMobilePlatform
              ? cn(
                  "size-10 landscape:size-9",
                  spark.open
                    ? "text-primary"
                    : "text-muted-foreground hover:bg-muted/45 hover:text-foreground",
                )
              : cn(
                  "mb-1 h-9 border px-3.5",
                  spark.open
                    ? "border-primary/55 bg-primary/15 text-primary"
                    : "border-border/75 bg-[var(--composer-background)] text-muted-foreground hover:bg-muted hover:text-foreground",
                ),
          )}
        >
          <SparklesIcon
            className={cn(
              "size-[1.125rem]",
              spark.status === "loading" && "animate-pulse",
            )}
            strokeWidth={1.5}
          />
          {!isMobilePlatform && (
            <span className="composer-command-label composer-side-label">
              {t`Ideas`}
            </span>
          )}
        </button>
      </TooltipTrigger>
      <TooltipContent side="top">{t`Ideas`}</TooltipContent>
    </Tooltip>
  );
}

interface SparkIdeaListProps {
  spark: SparkIdeas;
  isMobilePlatform: boolean;
}

export function SparkIdeaList({ spark, isMobilePlatform }: SparkIdeaListProps) {
  const { t } = useLingui();
  const rowClass = cn(
    "flex w-full items-center gap-2.5 px-3 text-start text-sm",
    isMobilePlatform ? "min-h-11 py-2" : "min-h-9 py-1.5",
  );
  const iconButtonClass = cn(
    "flex items-center justify-center rounded-xs text-muted-foreground transition-colors hover:bg-muted/50 hover:text-foreground disabled:pointer-events-none disabled:opacity-50",
    isMobilePlatform ? "size-10" : "size-8",
  );

  return (
    <div
      data-spark-ideas=""
      className="mb-2 flex overflow-hidden rounded-xs border border-border/75 bg-[var(--composer-background)] shadow-lg shadow-background/25"
    >
      <div className="min-w-0 flex-1 py-1">
        {spark.status === "loading" ? (
          <div role="status" aria-label={t`Getting ideas`}>
            {SKELETON_WIDTHS.map((width) => (
              <div key={width} className={rowClass}>
                <Skeleton className="size-4 shrink-0" />
                <Skeleton className={cn("h-3.5", width)} />
              </div>
            ))}
          </div>
        ) : spark.status === "error" ? (
          <p className={cn(rowClass, "text-muted-foreground")}>
            {t`Couldn't get ideas.`}
          </p>
        ) : (
          <div role="group" aria-label={t`Ideas`}>
            {spark.ideas.map((idea, index) => {
              const { Icon, color } = IDEA_ICONS[idea.mode];
              return (
                <button
                  key={`${index}-${idea.text}`}
                  type="button"
                  data-spark-idea=""
                  data-highlighted={spark.highlight === index ? "" : undefined}
                  onMouseDown={keepTypingFocus}
                  onClick={() => spark.pick(idea)}
                  className={cn(
                    rowClass,
                    "transition-colors",
                    spark.highlight === index
                      ? "bg-muted"
                      : "hover:bg-muted/50",
                  )}
                >
                  <Icon className={cn("size-4 shrink-0", color)} />
                  <span className="line-clamp-2 min-w-0">{idea.text}</span>
                </button>
              );
            })}
          </div>
        )}
      </div>
      <div className="flex shrink-0 flex-col gap-0.5 border-s border-border/50 p-0.5">
        <button
          type="button"
          aria-label={t`Close`}
          onMouseDown={keepTypingFocus}
          onClick={spark.close}
          className={iconButtonClass}
        >
          <XIcon className="size-4" />
        </button>
        <button
          type="button"
          aria-label={t`More ideas`}
          onMouseDown={keepTypingFocus}
          onClick={spark.more}
          disabled={spark.status === "loading"}
          className={iconButtonClass}
        >
          <RefreshCwIcon className="size-4" />
        </button>
      </div>
    </div>
  );
}
