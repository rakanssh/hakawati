import {
  memo,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ComponentType,
  type MouseEvent,
  type ReactNode,
} from "react";
import { plural } from "@lingui/core/macro";
import { Trans, useLingui } from "@lingui/react/macro";
import { useNavigate, useRouter, useRouterState } from "@tanstack/react-router";
import { openUrl } from "@tauri-apps/plugin-opener";
import ReactMarkdown, { type Components } from "react-markdown";
import remarkGfm from "remark-gfm";
import { toast } from "sonner";
import {
  BrainCircuitIcon,
  ChevronDownIcon,
  CircleAlertIcon,
  ImagePlusIcon,
  MessageSquarePlusIcon,
  PencilLineIcon,
  RefreshCwIcon,
  SendIcon,
  SquareIcon,
  Trash2Icon,
  WrenchIcon,
  XIcon,
} from "lucide-react";
import { LinkRow, SetupList } from "@/components/layout/settings/settings-rows";
import { RoleIcon } from "@/components/layout/settings/ai-setup/parts";
import {
  SpeechActivity,
  SpeechButton,
  useSpeechInput,
} from "@/components/speech/speech-input";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { FezIcon } from "@/components/ui/fez-icon";
import { Textarea } from "@/components/ui/textarea";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@/components/ui/tooltip";
import { NEW_SCENARIO_PATH } from "@/hooks/useGenerateScenario";
import { useIsMobile } from "@/hooks/useIsMobile";
import { clearDeletedTale, useLoadTale } from "@/hooks/useGameSaves";
import { useStickToBottom } from "@/hooks/useStickToBottom";
import {
  foldTimeline,
  replyTimeline,
  stepCount,
  type TimelinePart,
} from "@/lib/assistant-timeline";
import { chatImageFromFile, MAX_CHAT_IMAGES } from "@/lib/chat-image";
import { appendTranscriptToInput } from "@/lib/speech-recording";
import { cn } from "@/lib/utils";
import {
  removeAssistantThread,
  retryAssistantReply,
  selectAssistantThread,
  sendAssistantMessage,
  startNewAssistantChat,
  stopAssistant,
  syncAssistantScope,
} from "@/services/assistant/session";
import type { AssistantUi } from "@/services/assistant/tools/define";
import { useAssistantStore } from "@/store/useAssistantStore";
import { useSettingsModalStore } from "@/store/useSettingsModalStore";
import { useStoryPanelStore } from "@/store/useStoryPanelStore";
import {
  isModelRoleConfigured,
  useSettingsStore,
} from "@/store/useSettingsStore";
import { useTaleStore } from "@/store/useTaleStore";
import type {
  AssistantActivity,
  AssistantChange,
  AssistantMessageStatus,
} from "@/types/assistant.type";
import { ActivityChip } from "./activity-chip";
import { ChangeChips, UndoReplyButton } from "./change-list";
import { ConfirmCard } from "./confirm-card";

function ErrorLine({ children }: { children: React.ReactNode }) {
  return (
    <p
      data-log-error=""
      role="alert"
      className="flex items-start gap-1.5 text-sm text-destructive"
    >
      <CircleAlertIcon
        aria-hidden="true"
        className="mt-[0.2em] size-[1em] shrink-0"
      />
      <span dir="auto" className="min-w-0 whitespace-pre-wrap break-words">
        {children}
      </span>
    </p>
  );
}

const REMARK_PLUGINS = [remarkGfm];

function Heading({ children }: { children?: React.ReactNode }) {
  return <p className="mt-3 mb-1 font-semibold">{children}</p>;
}

function useMarkdownComponents(): Components {
  const { t } = useLingui();
  return useMemo<Components>(
    () => ({
      p: ({ children }) => (
        <p className="my-2 first:mt-0 last:mb-0">{children}</p>
      ),
      ul: ({ children }) => (
        <ul className="my-2 list-disc space-y-1 ps-5">{children}</ul>
      ),
      ol: ({ children }) => (
        <ol className="my-2 list-decimal space-y-1 ps-5">{children}</ol>
      ),
      h1: Heading,
      h2: Heading,
      h3: Heading,
      h4: Heading,
      strong: ({ children }) => (
        <strong className="font-semibold text-sidebar-foreground">
          {children}
        </strong>
      ),
      blockquote: ({ children }) => (
        <blockquote className="my-2 border-s-2 border-border ps-3 text-muted-foreground">
          {children}
        </blockquote>
      ),
      code: ({ children }) => (
        <code className="rounded-xs bg-muted/70 px-1 py-px font-mono text-[0.85em]">
          {children}
        </code>
      ),
      pre: ({ children }) => (
        <pre className="my-2 max-w-full overflow-x-auto rounded-xs border border-border/60 bg-background/60 p-2.5 font-mono text-xs [&_code]:bg-transparent [&_code]:p-0">
          {children}
        </pre>
      ),
      hr: () => <hr className="my-3 border-border/60" />,
      table: ({ children }) => (
        <div className="my-2 max-w-full overflow-x-auto">
          <table className="w-full border-collapse text-xs">{children}</table>
        </div>
      ),
      th: ({ children }) => (
        <th className="border border-border/60 px-2 py-1 text-start font-semibold">
          {children}
        </th>
      ),
      td: ({ children }) => (
        <td className="border border-border/60 px-2 py-1">{children}</td>
      ),
      a: ({ href, children }) => (
        <a
          href={href}
          onClick={(event: MouseEvent<HTMLAnchorElement>) => {
            event.preventDefault();
            void openUrl(event.currentTarget.href).catch(() => {
              toast.error(t`Could not open the link`);
            });
          }}
          className="font-medium text-primary underline underline-offset-4 hover:text-primary/80"
        >
          {children}
        </a>
      ),
    }),
    [t],
  );
}

function PlayerMessage({
  content,
  images,
}: {
  content: string;
  images?: string[];
}) {
  return (
    <div className="flex max-w-[88%] flex-col items-end gap-1.5 self-end">
      {images?.length ? (
        <div className="flex flex-wrap justify-end gap-1.5">
          {images.map((src, index) => (
            <img
              key={index}
              src={src}
              alt=""
              className="size-20 rounded-xs border border-sidebar-border/80 object-cover"
            />
          ))}
        </div>
      ) : null}
      <div className="rounded-md rounded-ee-xs border border-sidebar-border/80 bg-sidebar-accent/50 px-3 py-2">
        <div
          data-log-entry-text=""
          dir="auto"
          className="text-sm leading-relaxed whitespace-pre-wrap break-words [overflow-wrap:anywhere] text-sidebar-foreground/95"
        >
          {content}
        </div>
      </div>
    </div>
  );
}

const keepInView = (node: HTMLElement | null) =>
  node?.scrollIntoView({ block: "nearest" });

function FoldToggle({
  icon: Icon,
  open,
  onToggle,
  pulse,
  label,
  children,
}: {
  icon: ComponentType<{ className?: string }>;
  open: boolean;
  onToggle: () => void;
  pulse?: boolean;
  label?: string;
  children: ReactNode;
}) {
  return (
    <button
      type="button"
      aria-expanded={open}
      aria-label={label}
      onClick={onToggle}
      className="inline-flex h-7 items-center gap-1.5 text-xs text-muted-foreground transition-colors hover:text-foreground"
    >
      <Icon className={cn("size-3.5", pulse && "animate-pulse text-primary")} />
      <span className={cn(pulse && "animate-pulse")}>{children}</span>
      <ChevronDownIcon
        className={cn("size-3.5 transition-transform", open && "rotate-180")}
      />
    </button>
  );
}

const Reply = memo(function Reply({
  content,
  thinking,
  activity,
  changes,
  status,
  messageId,
  live,
  toolRunning,
  onRetry,
}: {
  content: string;
  thinking?: string;
  activity?: AssistantActivity[];
  changes?: AssistantChange[];
  status?: AssistantMessageStatus;
  messageId?: string;
  live?: boolean;
  toolRunning?: boolean;
  onRetry?: () => void;
}) {
  const { t } = useLingui();
  const [stepsOpen, setStepsOpen] = useState(false);
  const [thinkingOpen, setThinkingOpen] = useState(false);
  const [changesOpen, setChangesOpen] = useState(false);
  const thinkingVisibility = useSettingsStore(
    (state) => state.thinkingVisibility,
  );
  const components = useMarkdownComponents();
  const parts = replyTimeline(content, activity ?? [], Boolean(toolRunning));
  const { folded, shown } = foldTimeline(parts);
  const foldedSteps = stepCount(folded);
  const changeList = changes ?? [];
  const showThinking = Boolean(thinking) && thinkingVisibility !== "none";
  const thinkingLive =
    showThinking && Boolean(live) && !content && !toolRunning;
  const lastPart = parts.at(-1);
  const caret = (
    <span
      data-log-caret=""
      className="ms-0.5 inline-block h-[1.1em] w-0.5 animate-pulse bg-primary/70 align-middle"
    />
  );
  const waiting =
    live && !toolRunning && !thinkingLive && lastPart?.kind !== "text";

  const renderPart = (part: TimelinePart, index: number, inFold: boolean) =>
    part.kind === "steps" ? (
      <div key={index} className="flex w-full flex-col gap-2">
        <div className="flex max-w-full flex-wrap gap-1">
          {part.steps.map((step, stepIndex) => (
            <ActivityChip
              key={stepIndex}
              activity={step.activity}
              running={step.running}
            />
          ))}
        </div>
        {live && !inFold
          ? part.steps.map(({ activity: step }, stepIndex) =>
              step.confirm && !step.confirm.answer ? (
                <ConfirmCard key={stepIndex} confirm={step.confirm} />
              ) : null,
            )
          : null}
      </div>
    ) : (
      <div
        key={index}
        dir="auto"
        className={cn(
          "w-full leading-relaxed break-words [overflow-wrap:anywhere]",
          inFold
            ? "text-xs text-muted-foreground"
            : "text-sm text-sidebar-foreground/95",
        )}
      >
        <ReactMarkdown remarkPlugins={REMARK_PLUGINS} components={components}>
          {part.text}
        </ReactMarkdown>
        {live && part === lastPart ? caret : null}
      </div>
    );

  return (
    <div className="flex min-w-0 flex-col items-start gap-2">
      {foldedSteps ? (
        <FoldToggle
          icon={WrenchIcon}
          open={stepsOpen}
          onToggle={() => setStepsOpen((open) => !open)}
        >
          {plural(foldedSteps, { one: "# step", other: "# steps" })}
        </FoldToggle>
      ) : null}
      {foldedSteps && stepsOpen ? (
        <div className="flex w-full flex-col gap-2 border-s border-sidebar-border ps-3">
          {folded.map((part, index) => renderPart(part, index, true))}
        </div>
      ) : null}
      {shown.map((part, index) => renderPart(part, index, false))}
      {waiting ? caret : null}
      {showThinking || changeList.length || onRetry ? (
        <div className="flex w-full flex-col gap-1.5">
          <div
            data-log-meta=""
            className="flex w-full flex-wrap items-center gap-1.5"
          >
            {showThinking ? (
              <FoldToggle
                icon={BrainCircuitIcon}
                open={thinkingOpen}
                onToggle={() => setThinkingOpen((open) => !open)}
                pulse={thinkingLive}
                label={t`Toggle thinking output`}
              >
                <Trans>Thinking</Trans>
              </FoldToggle>
            ) : null}
            {changeList.length === 1 ? (
              <ChangeChips changes={changeList} />
            ) : changeList.length ? (
              <FoldToggle
                icon={PencilLineIcon}
                open={changesOpen}
                onToggle={() => setChangesOpen((open) => !open)}
              >
                <span
                  className={cn(
                    changeList.every((change) => change.undone) &&
                      "line-through",
                  )}
                >
                  {plural(changeList.length, {
                    one: "# change",
                    other: "# changes",
                  })}
                </span>
              </FoldToggle>
            ) : null}
            {changeList.length ? (
              <UndoReplyButton changes={changeList} messageId={messageId} />
            ) : null}
            {onRetry ? (
              <Button
                type="button"
                variant="ghost"
                size="sm"
                className="h-7 gap-1.5 px-2 text-xs text-muted-foreground hover:text-foreground"
                onClick={onRetry}
              >
                <RefreshCwIcon className="size-3.5" />
                <Trans>Retry</Trans>
              </Button>
            ) : null}
          </div>
          {showThinking && thinkingOpen ? (
            <div
              ref={keepInView}
              className="rounded-xs border border-border/60 bg-card/60 p-2.5 shadow-sm backdrop-blur-sm"
            >
              <p
                dir="auto"
                className="text-xs leading-relaxed whitespace-pre-wrap text-muted-foreground"
              >
                {thinking}
              </p>
            </div>
          ) : null}
          {changesOpen && changeList.length > 1 ? (
            <div ref={keepInView} className="flex w-full flex-wrap gap-1">
              <ChangeChips changes={changeList} />
            </div>
          ) : null}
        </div>
      ) : null}
      {status === "stopped" ? (
        <p className="text-xs text-muted-foreground">
          <Trans>Stopped</Trans>
        </p>
      ) : status === "failed" ? (
        <ErrorLine>
          <Trans>Request failed</Trans>
        </ErrorLine>
      ) : null}
    </div>
  );
});

function Suggestions({
  pathname,
  onPick,
}: {
  pathname: string;
  onPick: (text: string) => void;
}) {
  const { t } = useLingui();
  const items = pathname.startsWith("/play")
    ? [
        t`Recap the story so far`,
        t`Who have I met so far?`,
        t`Add a twist to the plot`,
      ]
    : pathname === NEW_SCENARIO_PATH
      ? [t`Surprise me with a scenario`, t`Help me shape my idea`]
      : [t`Catch me up on my latest tale`, t`What scenarios do I have?`];
  return (
    <div className="flex w-full flex-col gap-1.5">
      {items.map((item) => (
        <button
          key={item}
          type="button"
          dir="auto"
          onClick={() => onPick(item)}
          className="rounded-xs border border-sidebar-border/80 bg-sidebar-accent/35 px-3 py-2 text-start text-sm text-sidebar-foreground/85 transition-colors hover:border-primary/45 hover:bg-sidebar-accent/70 hover:text-sidebar-foreground focus-visible:ring-2 focus-visible:ring-ring/50 focus-visible:outline-none dark:border-sidebar-foreground/20 dark:bg-sidebar-accent/50"
        >
          {item}
        </button>
      ))}
    </div>
  );
}

function ChatMenu({ pathname }: { pathname: string }) {
  const { t } = useLingui();
  const threads = useAssistantStore((state) => state.threads);
  const threadId = useAssistantStore((state) => state.threadId);
  const running = useAssistantStore((state) => Boolean(state.run));
  const current = threads.find((thread) => thread.id === threadId);

  return (
    <div className="flex shrink-0 items-center gap-1 px-3 pt-2 pb-1">
      <DropdownMenu>
        <DropdownMenuTrigger asChild disabled={running}>
          <Button
            variant="ghost"
            size="sm"
            className="h-8 min-w-0 flex-1 justify-between gap-1 px-2 text-sm font-medium text-sidebar-foreground/85 hover:text-sidebar-foreground"
          >
            <span dir="auto" className="truncate">
              {current?.title ?? t`New chat`}
            </span>
            <ChevronDownIcon className="size-3.5 shrink-0 opacity-60" />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="start" className="max-h-80 w-64">
          {threads.map((thread) => (
            <DropdownMenuItem
              key={thread.id}
              onSelect={() => void selectAssistantThread(thread.id)}
              className={cn(thread.id === threadId && "font-semibold")}
            >
              <span dir="auto" className="truncate">
                {thread.title}
              </span>
            </DropdownMenuItem>
          ))}
          {current ? (
            <>
              {threads.length ? <DropdownMenuSeparator /> : null}
              <DropdownMenuItem
                variant="destructive"
                onSelect={() =>
                  void removeAssistantThread(current.id, pathname)
                }
              >
                <Trash2Icon className="size-4" />
                <Trans>Delete chat</Trans>
              </DropdownMenuItem>
            </>
          ) : null}
        </DropdownMenuContent>
      </DropdownMenu>
      <Tooltip>
        <TooltipTrigger asChild>
          <Button
            variant="ghost"
            size="icon"
            className="size-8 shrink-0 text-sidebar-foreground/70 hover:text-sidebar-foreground"
            disabled={running || !threadId}
            onClick={() => startNewAssistantChat(pathname)}
            aria-label={t`New chat`}
          >
            <MessageSquarePlusIcon className="size-4" />
          </Button>
        </TooltipTrigger>
        <TooltipContent side="bottom">
          <Trans>New chat</Trans>
        </TooltipContent>
      </Tooltip>
    </div>
  );
}

export function HakawatiChat() {
  const { t } = useLingui();
  const router = useRouter();
  const navigate = useNavigate();
  const { load: loadTale } = useLoadTale();
  const pathname = useRouterState({
    select: (state) => state.location.pathname ?? "/",
  });
  const isPlay = pathname.startsWith("/play");
  const taleId = useTaleStore((state) => state.id);
  const playTaleId = isPlay && taleId ? taleId : null;
  const messages = useAssistantStore((state) => state.messages);
  const run = useAssistantStore((state) => state.run);
  const undoingId = useAssistantStore((state) => state.undoingId);
  const error = useAssistantStore((state) => state.error);
  const configured = useSettingsStore((state) =>
    isModelRoleConfigured(state.modelRoles.hakawati),
  );
  const imagesAllowed = useSettingsStore(
    (state) => state.modelRoles.hakawati.model?.supportsImages !== false,
  );
  const { isMobilePlatform } = useIsMobile();
  const openSettings = useSettingsModalStore((state) => state.openSettings);
  const last = messages.at(-1);
  const canContinue =
    configured &&
    !run &&
    last?.role === "assistant" &&
    last.status === "paused";
  const canRetry =
    configured && !run && !undoingId && last?.role === "assistant";
  const { viewportRef, handleScroll, stickToBottom, scrollToBottom } =
    useStickToBottom({ scrollBehavior: "auto" });

  useEffect(() => {
    void syncAssistantScope(playTaleId);
  }, [playTaleId]);

  useEffect(() => {
    if (stickToBottom) scrollToBottom("auto");
  }, [messages, run, error, stickToBottom, scrollToBottom]);

  const closePanelOnPhone = () => {
    if (isMobilePlatform) useStoryPanelStore.getState().setOpen(false);
  };
  const ui: AssistantUi = {
    navigate: async (to, options) => {
      closePanelOnPhone();
      await navigate({
        to,
        ...(options?.search ? { search: options.search } : {}),
        ...(options?.state
          ? { state: (previous) => ({ ...(previous ?? {}), ...options.state }) }
          : {}),
      } as Parameters<typeof navigate>[0]);
    },
    openTale: async (taleId) => {
      await loadTale(taleId);
      useStoryPanelStore.getState().setTab("hakawati");
      closePanelOnPhone();
      await navigate({ to: "/play" });
    },
    forgetTale: clearDeletedTale,
    showSettings: (tab) => {
      closePanelOnPhone();
      openSettings(tab);
    },
    showPanelTab: (tab) => {
      const panel = useStoryPanelStore.getState();
      panel.setTab(tab);
      panel.setOpen(true);
    },
  };

  const runOptions = {
    getPathname: () => router.state.location.pathname,
    ui,
  };
  const send = (text: string, images?: string[]) => {
    if (!configured || run) return;
    void sendAssistantMessage(text, { ...runOptions, images });
    scrollToBottom("auto");
  };
  const retry = (messageId: string) => {
    void retryAssistantReply(messageId, runOptions);
    scrollToBottom("auto");
  };

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <ChatMenu pathname={pathname} />
      <div
        ref={viewportRef}
        onScroll={handleScroll}
        className="min-h-0 flex-1 overflow-x-hidden overflow-y-auto px-4 pt-2 pb-4"
      >
        {messages.length === 0 && !run && !error ? (
          <div className="flex h-full flex-col">
            <div className="flex flex-1 items-center justify-center">
              <FezIcon className="size-12 text-sidebar-foreground/20" />
            </div>
            {configured ? (
              <Suggestions pathname={pathname} onPick={(text) => send(text)} />
            ) : null}
          </div>
        ) : (
          <div className="flex flex-col gap-4">
            {messages.map((message) =>
              message.role === "user" ? (
                <PlayerMessage
                  key={message.id}
                  content={message.content}
                  images={message.images}
                />
              ) : (
                <Reply
                  key={message.id}
                  content={message.content}
                  thinking={message.thinking}
                  activity={message.activity}
                  changes={message.changes}
                  status={message.status}
                  messageId={message.id}
                  onRetry={
                    canRetry && message === last
                      ? () => retry(message.id)
                      : undefined
                  }
                />
              ),
            )}
            {canContinue ? (
              <Button
                variant="outline"
                size="sm"
                className="self-start"
                onClick={() => send(t`Continue`)}
              >
                <Trans>Continue</Trans>
              </Button>
            ) : null}
            {run ? (
              <Reply
                content={run.content}
                thinking={run.thinking}
                activity={run.activity}
                changes={run.changes}
                live
                toolRunning={run.toolRunning}
              />
            ) : null}
            {error ? <ErrorLine>{error}</ErrorLine> : null}
          </div>
        )}
      </div>
      <div className="flex shrink-0 flex-col gap-2 px-3 pt-1 pb-3">
        {configured ? null : (
          <SetupList>
            <LinkRow
              leading={<RoleIcon role="hakawati" off />}
              title={<Trans>Set up Hakawati</Trans>}
              onClick={() => openSettings("ai-setup")}
            />
          </SetupList>
        )}
        <Composer
          configured={configured}
          running={Boolean(run)}
          imagesAllowed={imagesAllowed}
          onSend={send}
        />
      </div>
    </div>
  );
}

/** The message box, apart from the chat so typing doesn't re-render the replies. */
function Composer({
  configured,
  running,
  imagesAllowed,
  onSend,
}: {
  configured: boolean;
  running: boolean;
  imagesAllowed: boolean;
  onSend: (text: string, images: string[]) => void;
}) {
  const { t } = useLingui();
  const draft = useAssistantStore((state) => state.draft);
  const draftImages = useAssistantStore((state) => state.draftImages);
  const setDraft = useAssistantStore((state) => state.setDraft);
  const setDraftImages = useAssistantStore((state) => state.setDraftImages);
  const focusComposer = useAssistantStore((state) => state.focusComposer);
  const composerRef = useRef<HTMLTextAreaElement>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const { isMobilePlatform } = useIsMobile();
  const recorder = useSpeechInput((text) =>
    setDraft(appendTranscriptToInput(useAssistantStore.getState().draft, text)),
  );
  const canAttach =
    configured && imagesAllowed && draftImages.length < MAX_CHAT_IMAGES;

  useEffect(() => {
    if (!focusComposer) return;
    const timer = window.setTimeout(() => {
      const composer = composerRef.current;
      composer?.focus();
      composer?.setSelectionRange(composer.value.length, composer.value.length);
      useAssistantStore.getState().clearComposerFocus();
    });
    return () => window.clearTimeout(timer);
  }, [focusComposer]);

  const addImages = async (files: Iterable<File>) => {
    const picked = [...files].filter((file) => file.type.startsWith("image/"));
    const room =
      MAX_CHAT_IMAGES - useAssistantStore.getState().draftImages.length;
    if (picked.length > room)
      toast.info(t`Up to ${MAX_CHAT_IMAGES} images per message.`);
    const added: string[] = [];
    for (const file of picked.slice(0, Math.max(0, room))) {
      try {
        added.push(await chatImageFromFile(file));
      } catch {
        toast.error(t`Couldn't read that image.`);
      }
    }
    if (added.length)
      setDraftImages(
        [...useAssistantStore.getState().draftImages, ...added].slice(
          0,
          MAX_CHAT_IMAGES,
        ),
      );
  };

  const send = () => onSend(draft, draftImages);

  return (
    <div
      data-composer-surface=""
      className="flex min-w-0 flex-col gap-1 overflow-hidden rounded-xs border border-border/75 bg-[var(--composer-background)] p-1 shadow-lg shadow-background/25 transition-[border-color,box-shadow] focus-within:border-ring/55 focus-within:ring-2 focus-within:ring-ring/18"
      onDragOver={(event) => {
        if (canAttach && event.dataTransfer.types.includes("Files"))
          event.preventDefault();
      }}
      onDrop={(event) => {
        if (!canAttach || !event.dataTransfer.files.length) return;
        event.preventDefault();
        void addImages(event.dataTransfer.files);
      }}
    >
      {draftImages.length ? (
        <div className="flex flex-wrap gap-1.5 px-1 pt-1">
          {draftImages.map((src, index) => (
            <div key={index} className="relative">
              <img
                src={src}
                alt=""
                className="size-14 rounded-xs border border-border/75 object-cover"
              />
              <button
                type="button"
                className="absolute -end-1.5 -top-1.5 flex size-5 items-center justify-center rounded-full border border-border bg-background text-muted-foreground hover:text-foreground"
                onClick={() =>
                  setDraftImages(draftImages.filter((_, i) => i !== index))
                }
                aria-label={t`Remove image`}
              >
                <XIcon className="size-3" />
              </button>
            </div>
          ))}
        </div>
      ) : null}
      {recorder.status !== "idle" ? (
        <SpeechActivity recorder={recorder} />
      ) : (
        <div className="flex min-w-0 items-end gap-1">
          <Tooltip>
            <TooltipTrigger asChild>
              <span className="shrink-0">
                <Button
                  type="button"
                  variant="ghost"
                  size="icon"
                  className="size-10 rounded-xs text-muted-foreground hover:text-foreground"
                  disabled={!canAttach}
                  onClick={() => fileRef.current?.click()}
                  aria-label={t`Add image`}
                >
                  <ImagePlusIcon className="size-5" strokeWidth={1.5} />
                </Button>
              </span>
            </TooltipTrigger>
            <TooltipContent side="top">
              {imagesAllowed
                ? t`Add image`
                : t`Hakawati's model doesn't take images`}
            </TooltipContent>
          </Tooltip>
          <Textarea
            ref={composerRef}
            data-hakawati-composer=""
            value={draft}
            onChange={(event) => setDraft(event.target.value)}
            onKeyDown={(event) => {
              if (
                event.key === "Enter" &&
                !event.shiftKey &&
                !isMobilePlatform
              ) {
                event.preventDefault();
                send();
              }
            }}
            onPaste={(event) => {
              const files = [...event.clipboardData.files].filter((file) =>
                file.type.startsWith("image/"),
              );
              if (!files.length || !canAttach) return;
              event.preventDefault();
              void addImages(files);
            }}
            rows={1}
            disabled={!configured}
            placeholder={t`Ask Hakawati`}
            aria-label={t`Message Hakawati`}
            className="max-h-40 min-h-10 resize-none border-0 !bg-transparent px-1.5 py-2 text-sm shadow-none focus-visible:border-transparent focus-visible:ring-0 md:text-sm dark:!bg-transparent"
          />
          <SpeechButton recorder={recorder} disabled={!configured} />
          {running ? (
            <Button
              type="button"
              size="icon"
              data-composer-send=""
              className="size-10 shrink-0 rounded-xs"
              onClick={stopAssistant}
              aria-label={t`Stop`}
            >
              <SquareIcon className="size-4 fill-current" />
            </Button>
          ) : (
            <Button
              type="button"
              size="icon"
              data-composer-send=""
              className="size-10 shrink-0 rounded-xs"
              disabled={!configured || !draft.trim()}
              onClick={send}
              aria-label={t`Send`}
            >
              <SendIcon className="size-4" />
            </Button>
          )}
        </div>
      )}
      <input
        ref={fileRef}
        type="file"
        accept="image/*"
        multiple
        hidden
        onChange={(event) => {
          if (event.target.files) void addImages(event.target.files);
          event.target.value = "";
        }}
      />
    </div>
  );
}
