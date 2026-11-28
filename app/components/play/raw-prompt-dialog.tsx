import { useMemo, useState } from "react";
import { CheckIcon, CopyIcon } from "lucide-react";
import { Trans, useLingui } from "@lingui/react/macro";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import type { NarratorContextSnapshot } from "@/services/llm/contextUsage";
import type { ChatMessage } from "@/services/llm/schema";
import { countMessageTokens } from "@/services/llm/tokenCounter";

function formatPromptForCopy(messages: readonly ChatMessage[]): string {
  return messages
    .map(
      (message, index) =>
        `--- ${index + 1}. ${message.role} ---\n${message.content}`,
    )
    .join("\n\n");
}

function CopyButton({
  text,
  label,
  compact = false,
}: {
  text: string;
  label: string;
  compact?: boolean;
}) {
  const [copied, setCopied] = useState(false);

  const handleCopy = () => {
    const clipboard = globalThis.navigator?.clipboard;
    if (!clipboard?.writeText) return;
    void clipboard.writeText(text).then(
      () => {
        setCopied(true);
        globalThis.setTimeout(() => setCopied(false), 1500);
      },
      () => undefined,
    );
  };

  if (compact) {
    return (
      <Button
        type="button"
        variant="ghost"
        size="icon"
        className="size-6 shrink-0 text-muted-foreground hover:text-foreground"
        aria-label={label}
        onClick={handleCopy}
      >
        {copied ? (
          <CheckIcon className="size-3.5 text-primary" />
        ) : (
          <CopyIcon className="size-3.5" />
        )}
      </Button>
    );
  }

  return (
    <Button
      type="button"
      variant="outline"
      size="sm"
      className="h-7 gap-1.5 px-2.5 text-xs"
      onClick={handleCopy}
    >
      {copied ? (
        <>
          <CheckIcon className="size-3.5 text-primary" />
          <Trans>Copied</Trans>
        </>
      ) : (
        <>
          <CopyIcon className="size-3.5" />
          <Trans>Copy all</Trans>
        </>
      )}
    </Button>
  );
}

export function RawPromptDialog({
  open,
  onOpenChange,
  snapshot,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  snapshot: NarratorContextSnapshot;
}) {
  const { t, i18n } = useLingui();
  const numberFormat = useMemo(
    () => new Intl.NumberFormat(i18n?.locale),
    [i18n?.locale],
  );

  const rows = useMemo(() => {
    if (!open) return [];
    return snapshot.messages.map((message, index) => ({
      index,
      message,
      tokens: countMessageTokens([message]),
    }));
  }, [open, snapshot.messages]);

  const roleLabel = (role: ChatMessage["role"]) => {
    if (role === "system") return t`System`;
    if (role === "assistant") return t`Assistant`;
    return t`User`;
  };

  const modelLabel = snapshot.modelName || snapshot.modelId;
  const totalUsed = numberFormat.format(snapshot.usedTokens);
  const messageCount = snapshot.messages.length;

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="flex max-h-[82vh] flex-col gap-3 overflow-hidden p-5 sm:max-w-2xl">
        <DialogHeader className="shrink-0 pe-6">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <DialogTitle className="text-base">
              <Trans>Last prompt sent</Trans>
            </DialogTitle>
            <CopyButton
              text={formatPromptForCopy(snapshot.messages)}
              label={t`Copy all`}
            />
          </div>
          <DialogDescription className="text-xs">
            <Trans>
              {modelLabel} · {messageCount} messages · ~{totalUsed} tokens
            </Trans>
          </DialogDescription>
        </DialogHeader>

        <div className="-mx-5 min-h-0 flex-1 overflow-x-hidden overflow-y-auto px-5">
          <div className="flex min-w-0 flex-col gap-2.5 pb-1">
            {rows.map(({ index, message, tokens }) => (
              <div
                key={index}
                className="min-w-0 shrink-0 overflow-hidden rounded-xs border border-border/70 bg-muted/20"
              >
                <div className="flex items-center justify-between gap-2 border-b border-border/50 bg-muted/40 px-2.5 py-1.5 text-xs">
                  <div className="flex items-center gap-2">
                    <span className="font-medium text-foreground">
                      {roleLabel(message.role)}
                    </span>
                    <span className="text-muted-foreground tabular-nums">
                      #{index + 1}
                    </span>
                  </div>
                  <div className="flex items-center gap-1.5">
                    <span className="text-muted-foreground tabular-nums">
                      ~{numberFormat.format(tokens)}
                    </span>
                    <CopyButton
                      compact
                      text={message.content}
                      label={t`Copy message`}
                    />
                  </div>
                </div>
                <pre
                  dir="auto"
                  className="max-h-72 overflow-y-auto px-3 py-2.5 font-mono text-xs leading-relaxed break-words whitespace-pre-wrap [overflow-wrap:anywhere] text-foreground/90"
                >
                  {message.content}
                </pre>
              </div>
            ))}
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}
