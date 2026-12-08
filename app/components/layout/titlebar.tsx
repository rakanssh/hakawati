import { HomeIcon, MinusIcon, SquareIcon, XIcon } from "lucide-react";
import { SettingsButton } from "./settings";
import { HakawatiButton } from "@/components/assistant/hakawati-button";
import { TaleSearchButton } from "@/components/play/tale-search-button";
import { Tooltip, TooltipContent, TooltipTrigger } from "../ui/tooltip";
import { Button } from "../ui/button";
import { useNavigate, useRouterState } from "@tanstack/react-router";
import fez from "@/assets/fez-offwh-bg-sqc.svg";
import { useIsMobile } from "@/hooks/useIsMobile";
import { useEffect } from "react";
import { toast } from "sonner";
import { flushPendingAutoSaves } from "@/lib/pending-auto-saves";
import { useUpdateStore } from "@/store/useUpdateStore";
import { useTaleStore } from "@/store/useTaleStore";
import { Trans, useLingui } from "@lingui/react/macro";

const titlebarButtonClass = "h-7 w-7 rounded-xs p-0";
const isBrowserPreview =
  import.meta.env.DEV && import.meta.env.MODE === "browser-preview";

async function getAppWindow() {
  const { getCurrentWebviewWindow } = await import(
    "@tauri-apps/api/webviewWindow"
  );
  return getCurrentWebviewWindow();
}

export function Titlebar() {
  const { t } = useLingui();
  const navigate = useNavigate();
  const routerState = useRouterState();
  const isShowButtons = true;
  const { isMobilePlatform } = useIsMobile();
  const isPlayRoute = routerState.location.pathname?.startsWith("/play");
  const taleName = useTaleStore((state) => state.name);
  const title = isPlayRoute && taleName.trim() ? taleName : "Hakawati";
  useEffect(() => {
    if (isMobilePlatform || !("__TAURI_INTERNALS__" in window)) return;
    let disposed = false;
    let unlisten: (() => void) | undefined;
    void getAppWindow()
      .then((appWindow) =>
        appWindow.onCloseRequested(async (event) => {
          if (useUpdateStore.getState().phase === "installing") {
            event.preventDefault();
            return;
          }
          try {
            await flushPendingAutoSaves();
          } catch (error) {
            event.preventDefault();
            toast.error(
              error instanceof Error
                ? error.message
                : "Failed to save progress. Please try closing again.",
            );
          }
        }),
      )
      .then((stop) => {
        if (disposed) stop();
        else unlisten = stop;
      })
      .catch((error) =>
        console.error("Unable to register save on close:", error),
      );
    return () => {
      disposed = true;
      unlisten?.();
    };
  }, [isMobilePlatform]);
  if (isMobilePlatform) return null;
  return (
    <div
      dir="ltr"
      data-titlebar=""
      className="fixed top-0 left-0 right-0 z-50 h-8 border-b"
    >
      <div data-tauri-drag-region className="titlebar-drag absolute inset-0" />
      <div className="relative grid grid-cols-[8rem_minmax(0,1fr)_8rem] items-center h-full px-2 select-none pointer-events-none">
        <div className="titlebar-no-drag pointer-events-auto flex items-center gap-1">
          {isShowButtons && (
            <>
              <Tooltip>
                <TooltipTrigger asChild>
                  <Button
                    variant="ghost"
                    size="icon"
                    className={titlebarButtonClass}
                    onClick={() => navigate({ to: "/" })}
                    aria-label={t`Home`}
                  >
                    <HomeIcon className="" />
                  </Button>
                </TooltipTrigger>
                <TooltipContent side="top">
                  <Trans>Home</Trans>
                </TooltipContent>
              </Tooltip>
              <SettingsButton className={titlebarButtonClass} />
              <HakawatiButton className={titlebarButtonClass} />
              {isPlayRoute && (
                <TaleSearchButton className={titlebarButtonClass} />
              )}
            </>
          )}
        </div>
        <div className="flex min-w-0 justify-center items-center mb-1 px-1">
          <div className="flex min-w-0 max-w-full items-center gap-1">
            <img src={fez} alt="Hakawati" className="w-5 h-5 shrink-0" />
            <span
              dir="auto"
              data-titlebar-title=""
              className="truncate text-sm font-medium text-foreground"
              title={title}
            >
              {title}
            </span>
            {isBrowserPreview && (
              <span
                className="ml-1 shrink-0 text-xs text-muted-foreground"
                title="Sample data resets on reload. Narrator responses are scripted. Cloud and native features require the desktop app."
              >
                · <span className="hidden sm:inline">Browser </span>preview
              </span>
            )}
          </div>
        </div>
        {!isBrowserPreview && (
          <div className="titlebar-no-drag pointer-events-auto flex justify-end gap-1 w-fit absolute right-0">
            <button
              aria-label={t`Minimize`}
              className="inline-flex h-8 w-8 items-center justify-center rounded hover:bg-foreground/10 text-foreground/80 hover:text-foreground"
              onClick={async () => {
                if (typeof window === "undefined") return;
                const appWindow = await getAppWindow();
                await appWindow.minimize();
              }}
            >
              <MinusIcon className="w-4 h-4" />
            </button>
            <button
              aria-label={t`Maximize`}
              className="inline-flex h-8 w-8 items-center justify-center rounded hover:bg-foreground/10 text-foreground/80 hover:text-foreground"
              onClick={async () => {
                if (typeof window === "undefined") return;
                const appWindow = await getAppWindow();
                const isMax = await appWindow.isMaximized();
                if (isMax) {
                  await appWindow.unmaximize();
                } else {
                  await appWindow.maximize();
                }
              }}
            >
              <SquareIcon className="w-3.5 h-3.5" />
            </button>
            <button
              aria-label={t`Close`}
              className="inline-flex h-8 w-8 items-center justify-center rounded hover:bg-foreground/10 text-foreground/80 hover:text-foreground"
              onClick={async () => {
                if (typeof window === "undefined") return;
                const appWindow = await getAppWindow();
                await appWindow.close();
              }}
            >
              <XIcon className="w-4 h-4" />
            </button>
          </div>
        )}
      </div>
    </div>
  );
}
