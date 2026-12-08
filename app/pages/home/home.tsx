import { Avatar, AvatarFallback } from "@/components/ui/avatar";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { ScrollArea } from "@/components/ui/scroll-area";
import { PlainTextExcerpt, ScenarioPreviewCard } from "@/components/scenario";
import { TaleConflictDialog } from "@/components/tales/tale-conflict-dialog";
import { useSettingsModalStore } from "@/store/useSettingsModalStore";
import { useAiProviderNoticeOpen, WhatsNewModal } from "@/components/layout";
import { ServerAnnouncementBanner } from "@/components/layout/server-announcement";
import placeholderImage from "@/assets/scen-ph.png";
import { useLoadTale } from "@/hooks/useGameSaves";
import { useScenariosList } from "@/hooks/useScenarios";
import {
  useCatalogClient,
  useCatalogScenarioList,
} from "@/hooks/useCatalogScenarios";
import { useGenerateScenario } from "@/hooks/useGenerateScenario";
import { useIsMobile } from "@/hooks/useIsMobile";
import { useTaleLibrary } from "@/hooks/useTaleLibrary";
import { imageBadgeClass } from "@/lib/card-badges";
import { NEW_SCENARIO_PATH } from "@/lib/routes";
import { unseenReleases, type ChangelogRelease } from "@/lib/changelog";
import { getSyncUiKind, getTaleSyncBadge } from "@/lib/sync-ui";
import { HAKAWATI_CLIENT_VERSION } from "@/services/cloud-capabilities";
import { createSyncTransport, registerSyncDevice } from "@/services/sync";
import { enableSyncProfile, loadSyncProfile } from "@/services/sync-profile";
import type { SyncProfile } from "@/types/sync.type";
import {
  addSyncChangedListener,
  notifySyncChanged,
  wakeSyncBackground,
} from "@/services/sync-wakeup";
import { useLastPlayedStore } from "@/store/useLastPlayedStore";
import { useSettingsStore } from "@/store/useSettingsStore";
import { useSyncSettingsStore } from "@/store/useSyncSettingsStore";
import { useTaleStore } from "@/store/useTaleStore";
import { useUpdateStore } from "@/store/useUpdateStore";
import { useVersionStore } from "@/store/useVersionStore";
import type { ScenarioHead } from "@/types/context.type";
import type { CatalogScenarioRecord } from "@/types/catalog.type";
import type { LibraryTaleItem } from "@/lib/tale-library";
import type { TaleConflictChoice } from "@/hooks/useTaleLibrary";
import { getVersion } from "@tauri-apps/api/app";
import { useNavigate } from "@tanstack/react-router";
import { Trans, useLingui } from "@lingui/react/macro";
import {
  AlertTriangle,
  ChevronRight,
  Loader2,
  Plus,
  Play,
  SettingsIcon,
  Sparkles,
  UserRound,
  WandSparkles,
} from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { toast } from "sonner";

const HOSTED_PROFILE_ID = "hosted";

function avatarInitial(label: string) {
  return (label.trim()[0] ?? "?").toUpperCase();
}

type ShelfProps = {
  title: React.ReactNode;
  action: React.ReactNode;
  children: React.ReactNode;
};

function useShelfFades(viewportRef: React.RefObject<HTMLDivElement | null>) {
  useEffect(() => {
    const viewport = viewportRef.current;
    const row = viewport?.firstElementChild;
    if (!viewport || !row) return;
    const update = () => {
      const scrolled = Math.abs(viewport.scrollLeft);
      const rest = viewport.scrollWidth - viewport.clientWidth - scrolled;
      const rtl = getComputedStyle(viewport).direction === "rtl";
      const [left, right] = rtl ? [rest, scrolled] : [scrolled, rest];
      viewport.style.setProperty(
        "--shelf-fade-left",
        left > 1 ? "3rem" : "0px",
      );
      viewport.style.setProperty(
        "--shelf-fade-right",
        right > 1 ? "3rem" : "0px",
      );
    };
    update();
    const resize = new ResizeObserver(update);
    resize.observe(viewport);
    const mutations = new MutationObserver(update);
    mutations.observe(row, { childList: true, subtree: true });
    viewport.addEventListener("scroll", update, { passive: true });
    return () => {
      resize.disconnect();
      mutations.disconnect();
      viewport.removeEventListener("scroll", update);
    };
  }, [viewportRef]);
}

function Shelf({ title, action, children }: ShelfProps) {
  const viewportRef = useRef<HTMLDivElement>(null);
  useShelfFades(viewportRef);

  return (
    <section className="min-w-0">
      <div className="mb-4 flex flex-wrap items-end justify-between gap-3">
        <div className="min-w-0">
          <h2 className="text-xl font-semibold tracking-tight">{title}</h2>
        </div>
        <div className="flex shrink-0 flex-wrap items-center justify-end gap-2">
          {action}
        </div>
      </div>
      <ScrollArea
        scrollbars="horizontal"
        className="w-full"
        viewportRef={viewportRef}
        viewportClassName="[mask-image:linear-gradient(to_right,transparent,#000_var(--shelf-fade-left,0px),#000_calc(100%-var(--shelf-fade-right,0px)),transparent)]"
      >
        <div className="flex snap-x gap-4 pb-3">{children}</div>
      </ScrollArea>
    </section>
  );
}

function ShelfState({ children }: { children: React.ReactNode }) {
  return (
    <div className="flex h-40 w-[60vw] max-w-56 shrink-0 snap-start items-center justify-center border border-dashed border-border/80 bg-card/35 p-2.5 text-center text-sm text-muted-foreground sm:w-60 sm:max-w-64 sm:p-3 lg:w-64">
      {children}
    </div>
  );
}

function catalogAssetUrl(baseUrl: string, path: string | null | undefined) {
  if (!path) return placeholderImage;
  if (/^https?:\/\//i.test(path)) return path;
  return `${baseUrl.replace(/\/+$/, "").replace(/\/v1$/, "")}${path}`;
}

function TaleCard({
  item,
  loading,
  disabled,
  syncActive,
  syncPaused,
  syncStatusLoading,
  onLoad,
}: {
  item: LibraryTaleItem;
  loading: boolean;
  disabled: boolean;
  syncActive: boolean;
  syncPaused: boolean;
  syncStatusLoading: boolean;
  onLoad: (item: LibraryTaleItem) => void;
}) {
  const { t } = useLingui();
  const isRemote = item.source === "remote";
  const title = isRemote
    ? item.remoteTale.title || t`Locked tale`
    : item.localTale.name;
  const description = isRemote
    ? item.remoteTale.lastEntryPreview ||
      item.remoteTale.description ||
      t`No description yet.`
    : item.localTale.lastLogEntry?.text ||
      item.localTale.description ||
      t`No description yet.`;
  const thumbnail = isRemote ? null : item.localTale.thumbnail;
  const badge = syncActive ? getTaleSyncBadge(item, syncPaused) : "local";
  const hasConflict = badge === "conflict";
  const syncStatusUnknown =
    syncActive && item.source === "local" && !item.sync && syncStatusLoading;
  const statusLabel = hasConflict
    ? t`Needs review`
    : badge === "cloud-full"
      ? t`Cloud full`
      : badge === "not-synced"
        ? t`Not synced`
        : badge === "paused"
          ? t`Sync paused`
          : badge === "cloud"
            ? t`Cloud`
            : t`Local`;

  return (
    <ScenarioPreviewCard
      variant="shelf"
      eyebrow={<Trans>Tale</Trans>}
      actionLabel={hasConflict ? <Trans>Review conflict</Trans> : undefined}
      title={title}
      summary={description}
      imageSrc={placeholderImage}
      imageBytes={thumbnail}
      imageAlt={t`${title} tale`}
      ariaLabel={t`Load ${title}`}
      disabled={disabled || loading}
      imageBadges={
        !loading && syncActive && !syncStatusUnknown ? (
          <Badge
            className={`${imageBadgeClass} ${
              badge === "local" || badge === "cloud" ? "" : "text-destructive"
            }`}
          >
            {statusLabel}
          </Badge>
        ) : null
      }
      footer={
        loading ? (
          <span className="flex items-center gap-1.5 text-xs text-muted-foreground">
            <Loader2 className="size-3 animate-spin" />
            <Trans>Loading…</Trans>
          </span>
        ) : null
      }
      onOpen={() => onLoad(item)}
    />
  );
}

function PublicScenarioCard({
  scenario,
  baseUrl,
  onView,
}: {
  scenario: CatalogScenarioRecord;
  baseUrl: string;
  onView: (scenario: CatalogScenarioRecord) => void;
}) {
  const { t } = useLingui();
  return (
    <ScenarioPreviewCard
      variant="shelf"
      eyebrow={<Trans>Public scenario</Trans>}
      title={scenario.title}
      summary={scenario.summary}
      imageSrc={catalogAssetUrl(baseUrl, scenario.thumbnail?.downloadUrl)}
      imageAlt={t`${scenario.title} public scenario`}
      ariaLabel={t`View ${scenario.title}`}
      onOpen={() => onView(scenario)}
    />
  );
}

function ScenarioCard({
  scenario,
  onView,
}: {
  scenario: ScenarioHead;
  onView: (id: string) => void;
}) {
  const { t } = useLingui();

  return (
    <ScenarioPreviewCard
      variant="shelf"
      eyebrow={
        scenario.initialGameMode === "gm" ? (
          <Trans>Game Master</Trans>
        ) : (
          <Trans>Story Teller</Trans>
        )
      }
      title={scenario.name}
      summary={scenario.description || t`No description yet.`}
      imageSrc={placeholderImage}
      imageBytes={scenario.thumbnail}
      imageAlt={t`${scenario.name} scenario`}
      ariaLabel={t`Open ${scenario.name}`}
      onOpen={() => onView(scenario.id)}
    />
  );
}

export default function Home() {
  const navigate = useNavigate();
  const { t } = useLingui();
  const narratorConfig = useSettingsStore((state) => state.modelRoles.narrator);
  const { name, description, log, id: currentTaleId } = useTaleStore();
  const lastEntry = log.at(-1);
  const { isMobilePlatform } = useIsMobile();
  const openSettings = useSettingsModalStore((state) => state.openSettings);
  const generateScenario = useGenerateScenario();
  const [whatsNew, setWhatsNew] = useState<{
    version: string;
    releases: ChangelogRelease[];
  } | null>(null);
  const [loadingTaleId, setLoadingTaleId] = useState<string | null>(null);
  const [conflictItem, setConflictItem] = useState<LibraryTaleItem | null>(
    null,
  );
  const [resolvingConflict, setResolvingConflict] = useState(false);
  const { lastPlayedTaleId } = useLastPlayedStore();
  const { load } = useLoadTale();
  const tales = useTaleLibrary(1, 6);
  const scenarios = useScenariosList(1, 6);
  const catalog = useCatalogClient();
  const publicScenarios = useCatalogScenarioList(catalog, {
    limit: 6,
    sort: "popular",
  });
  const publicScenariosLoading = catalog.loading || publicScenarios.loading;
  const publicScenariosUnavailable =
    Boolean(catalog.error || publicScenarios.error) ||
    (!catalog.loading && !catalog.enabled);
  const hasLoadedRef = useRef(false);
  const autoRegisterDeviceKeyRef = useRef("");
  const cloudBaseUrl = useSyncSettingsStore((state) => state.cloudBaseUrl);
  const personalBaseUrl = useSyncSettingsStore(
    (state) => state.personalBaseUrl,
  );
  const activeSyncMode = useSyncSettingsStore((state) => state.activeSyncMode);
  const accessToken = useSyncSettingsStore((state) => state.accessToken);
  const accessTokenExpiresAt = useSyncSettingsStore(
    (state) => state.accessTokenExpiresAt,
  );
  const hasRefreshToken = useSyncSettingsStore(
    (state) => state.hasRefreshToken,
  );
  const hostedRefreshFailed = useSyncSettingsStore(
    (state) => state.hostedRefreshFailed,
  );
  const cloudUpdateRequired = useSyncSettingsStore(
    (state) => state.cloudUpdateRequired,
  );
  const cloudSyncPaused = useSyncSettingsStore((state) =>
    Boolean(state.cloudSyncPaused),
  );
  const deviceId = useSyncSettingsStore((state) => state.deviceId);
  const accountId = useSyncSettingsStore((state) => state.accountId);
  const hostedDeviceIdsByAccountId = useSyncSettingsStore(
    (state) => state.hostedDeviceIdsByAccountId,
  );
  const deviceName = useSyncSettingsStore((state) => state.deviceName);
  const devicePlatform = useSyncSettingsStore((state) => state.devicePlatform);
  const accountDisplayName = useSyncSettingsStore(
    (state) => state.accountDisplayName,
  );
  const accountEmail = useSyncSettingsStore((state) => state.accountEmail);
  const pendingChangelogVersion = useUpdateStore(
    (state) => state.pendingChangelogVersion,
  );
  const clearPendingChangelog = useUpdateStore(
    (state) => state.clearPendingChangelog,
  );
  const { lastSeenVersion, setLastSeenVersion } = useVersionStore();
  const aiProviderNoticeOpen = useAiProviderNoticeOpen();

  const { hasIssues, issues } = useMemo(() => {
    const missing: string[] = [];
    if (!narratorConfig.baseUrl?.trim()) missing.push("Narrator API URL");
    if (!narratorConfig.model) missing.push("Narrator model");
    return { hasIssues: missing.length > 0, issues: missing };
  }, [narratorConfig]);

  const hasActiveGame = Boolean(name || description || log.length > 0);
  const canContinue = hasActiveGame && log.length > 0 && !hasIssues;
  const featuredItem =
    tales.items.find(
      (item) =>
        item.source === "local" &&
        item.localTale.id ===
          (hasActiveGame ? currentTaleId : lastPlayedTaleId),
    ) ?? (hasActiveGame ? undefined : tales.items[0]);
  const hasFeaturedTale = hasActiveGame || Boolean(featuredItem);
  const featuredTitle = hasActiveGame
    ? name
    : featuredItem?.source === "local"
      ? featuredItem.localTale.name
      : featuredItem?.remoteTale.title ||
        (featuredItem?.remoteTale.locked ? t`Locked tale` : undefined);
  const featuredExcerpt = hasActiveGame
    ? lastEntry?.text || description
    : featuredItem?.source === "local"
      ? featuredItem.localTale.lastLogEntry?.text ||
        featuredItem.localTale.description
      : featuredItem?.remoteTale.lastEntryPreview ||
        featuredItem?.remoteTale.description;
  const featuredId = hasActiveGame
    ? currentTaleId
    : featuredItem?.source === "local"
      ? featuredItem.localTale.id
      : featuredItem?.remoteTale.id;
  const featuredConflict =
    featuredItem?.source === "local" &&
    featuredItem.sync?.status === "conflict";
  const featuredLoading = Boolean(featuredId && loadingTaleId === featuredId);
  const accountLabel = accountDisplayName || accountEmail;
  const [homeSyncProfile, setHomeSyncProfile] = useState<{
    enabled: boolean;
    disabledReason: string | null;
  } | null>(null);
  const syncUiKind = getSyncUiKind({
    activeSyncMode,
    personalBaseUrl,
    accessToken,
    accessTokenExpiresAt,
    hasRefreshToken,
    accountLabel,
    syncEnabled: homeSyncProfile?.enabled,
    disabledReason: homeSyncProfile?.disabledReason,
    refreshFailed: hostedRefreshFailed,
  });
  const signedIn =
    syncUiKind === "signed-in" ||
    syncUiKind === "profile-incomplete" ||
    syncUiKind === "sync-off" ||
    syncUiKind === "device-limit";
  const showAccountStatus =
    signedIn || syncUiKind === "personal" || syncUiKind === "reconnecting";

  const hostedProfile = useMemo<SyncProfile>(
    () => ({
      id: HOSTED_PROFILE_ID,
      baseUrl: cloudBaseUrl.trim(),
      mode: "hosted",
      accountId: accountId || null,
      deviceId: accountId
        ? (hostedDeviceIdsByAccountId[accountId] ?? deviceId).trim()
        : deviceId.trim(),
    }),
    [accountId, cloudBaseUrl, deviceId, hostedDeviceIdsByAccountId],
  );
  const canRegisterHostedDevice =
    activeSyncMode === "hosted" &&
    hostedProfile.baseUrl.length > 0 &&
    deviceName.trim().length > 0 &&
    devicePlatform.trim().length > 0;

  useEffect(() => {
    let disposed = false;

    const refreshSyncProfile = () => {
      loadSyncProfile(hostedProfile.id)
        .then((profile) => {
          if (disposed) return;
          setHomeSyncProfile(
            profile
              ? {
                  enabled: profile.enabled === true,
                  disabledReason: profile.disabledReason ?? null,
                }
              : null,
          );
        })
        .catch(() => {
          if (!disposed) setHomeSyncProfile(null);
        });
    };

    refreshSyncProfile();
    const removeListener = addSyncChangedListener(refreshSyncProfile);
    return () => {
      disposed = true;
      removeListener();
    };
  }, [hostedProfile.id]);

  useEffect(() => {
    if (
      homeSyncProfile?.disabledReason !== "device_limit" ||
      !canRegisterHostedDevice ||
      !accountLabel.trim() ||
      !hostedProfile.deviceId ||
      accessToken.trim().length === 0 ||
      (accessTokenExpiresAt !== null && accessTokenExpiresAt <= Date.now())
    ) {
      return;
    }

    const currentDeviceId = hostedProfile.deviceId;
    const key = `${accountId}:${currentDeviceId}`;
    if (autoRegisterDeviceKeyRef.current === key) return;
    autoRegisterDeviceKeyRef.current = key;

    void (async () => {
      const appVersion = await getVersion().catch(
        () => HAKAWATI_CLIENT_VERSION,
      );
      await registerSyncDevice(
        createSyncTransport({
          profile: hostedProfile,
          accessToken: accessToken.trim(),
        }),
        {
          id: currentDeviceId,
          name: deviceName.trim(),
          platform: devicePlatform.trim(),
          appVersion,
        },
      );
      await enableSyncProfile(hostedProfile);
      setHomeSyncProfile({ enabled: true, disabledReason: null });
      wakeSyncBackground();
      notifySyncChanged();
    })().catch(() => undefined);
  }, [
    accessToken,
    accessTokenExpiresAt,
    accountId,
    accountLabel,
    canRegisterHostedDevice,
    deviceName,
    devicePlatform,
    homeSyncProfile?.disabledReason,
    hostedProfile,
  ]);

  const handleLoadTale = async (item: LibraryTaleItem) => {
    if (item.source === "local" && item.sync?.status === "conflict") {
      setConflictItem(item);
      return;
    }
    const id = item.source === "local" ? item.localTale.id : item.remoteTale.id;
    setLoadingTaleId(id);
    try {
      await tales.loadIntoGame(item);
      navigate({ to: "/play" });
    } catch (_error) {
      toast.error(t`Failed to load tales.`);
    } finally {
      setLoadingTaleId(null);
    }
  };

  const handleResolveConflict = async (choice: TaleConflictChoice) => {
    if (!conflictItem || conflictItem.source !== "local") return;
    setResolvingConflict(true);
    try {
      const taleId = await tales.resolveConflict(conflictItem, choice);
      await load(taleId);
      setConflictItem(null);
      toast.success(t`Conflict resolved`);
      navigate({ to: "/play" });
    } catch (error) {
      toast.error(
        error instanceof Error ? error.message : t`Failed to resolve conflict`,
      );
    } finally {
      setResolvingConflict(false);
    }
  };

  useEffect(() => {
    if (hasLoadedRef.current) return;
    hasLoadedRef.current = true;

    if (!lastPlayedTaleId || currentTaleId === lastPlayedTaleId) {
      return;
    }

    load(lastPlayedTaleId).catch((error) => {
      console.error("Failed to auto-load last played tale:", error);
    });
  }, [lastPlayedTaleId, currentTaleId, load]);

  useEffect(() => {
    let cancelled = false;
    getVersion()
      .then((currentVersion) => {
        if (cancelled || lastSeenVersion === currentVersion) return;
        // With nothing seen yet, only an install through the updater counts as an update;
        // otherwise this is a fresh install.
        const updated =
          lastSeenVersion !== null || pendingChangelogVersion !== null;
        const releases = updated
          ? unseenReleases(currentVersion, lastSeenVersion)
          : [];
        if (releases.length) {
          setWhatsNew({ version: currentVersion, releases });
        } else {
          setLastSeenVersion(currentVersion);
          clearPendingChangelog();
        }
      })
      .catch((error) => {
        console.error("Failed to check app version:", error);
      });
    return () => {
      cancelled = true;
    };
  }, [
    pendingChangelogVersion,
    lastSeenVersion,
    setLastSeenVersion,
    clearPendingChangelog,
  ]);

  const handleWhatsNewClose = () => {
    if (whatsNew) setLastSeenVersion(whatsNew.version);
    clearPendingChangelog();
    setWhatsNew(null);
  };

  const quickstartControl = (
    <Button
      variant={hasFeaturedTale ? "outline" : "default"}
      className="min-h-10"
      onClick={() => navigate({ to: "/quickstart" })}
      disabled={hasIssues}
    >
      <Sparkles />
      <Trans>Quickstart</Trans>
    </Button>
  );

  const accountControl = (
    <div className="flex min-w-0 items-center gap-2">
      <Button
        variant="outline"
        onClick={() => openSettings("cloud-sync")}
        className="h-11 w-auto max-w-64 justify-start gap-2 border-border/70 bg-card/60 px-3 shadow-none"
      >
        <Avatar className="size-7 shrink-0 border border-border/70">
          <AvatarFallback className="bg-primary/10 text-sm font-semibold text-primary">
            {signedIn && accountLabel ? (
              avatarInitial(accountLabel)
            ) : syncUiKind === "reconnecting" ? (
              <Loader2 className="size-4 animate-spin" />
            ) : (
              <UserRound className="size-4" />
            )}
          </AvatarFallback>
        </Avatar>
        <span className="grid min-w-0 flex-1 text-start leading-tight">
          <span className="truncate font-semibold">
            {signedIn && accountLabel ? (
              accountLabel
            ) : signedIn ? (
              <Trans>Complete profile</Trans>
            ) : syncUiKind === "reconnecting" ? (
              <Trans>Reconnecting...</Trans>
            ) : syncUiKind === "personal" ? (
              <Trans>Personal Sync</Trans>
            ) : (
              <Trans>Local profile</Trans>
            )}
          </span>
          {showAccountStatus && (
            <span className="truncate text-[11px] font-normal text-muted-foreground">
              {cloudUpdateRequired &&
              (syncUiKind === "signed-in" || syncUiKind === "personal") ? (
                <Trans>Update Hakawati to sync</Trans>
              ) : cloudSyncPaused &&
                (syncUiKind === "signed-in" || syncUiKind === "personal") ? (
                <Trans>Sync paused</Trans>
              ) : syncUiKind === "signed-in" ? (
                <Trans>Cloud sync on</Trans>
              ) : syncUiKind === "sync-off" ? (
                <Trans>Sync off</Trans>
              ) : syncUiKind === "reconnecting" ? (
                <Trans>Restoring session</Trans>
              ) : syncUiKind === "personal" ? (
                <Trans>Personal server</Trans>
              ) : syncUiKind === "device-limit" ? (
                <Trans>Device limit reached</Trans>
              ) : (
                <Trans>Local profile</Trans>
              )}
            </span>
          )}
        </span>
      </Button>
    </div>
  );

  return (
    <main className="relative min-h-full overflow-x-hidden">
      <ServerAnnouncementBanner
        announcements={catalog.capabilities?.announcements}
        baseUrl={catalog.baseUrl}
      />
      <div
        data-page-column=""
        className="mx-auto flex w-full max-w-6xl flex-col gap-8 px-4 py-6 sm:px-6 lg:py-8"
      >
        <header className="flex flex-wrap items-center justify-between gap-4">
          <div className="min-w-0">
            <h1 className="text-2xl font-semibold tracking-tight">
              <Trans>Your library</Trans>
            </h1>
          </div>
          <div className="flex min-w-0 items-center gap-2">
            {accountControl}
            {/* Phones have no title bar, so settings open from the library. */}
            {isMobilePlatform && (
              <Button
                variant="outline"
                size="icon"
                onClick={() => openSettings("appearance")}
                className="size-11 shrink-0 border-border/70 bg-card/60 shadow-none"
                aria-label={t`Settings`}
              >
                <SettingsIcon className="size-4" />
              </Button>
            )}
          </div>
        </header>

        {hasIssues && (
          <div className="flex flex-col gap-2 border border-destructive/40 bg-destructive/10 p-2.5 text-destructive sm:flex-row sm:items-center">
            <AlertTriangle className="h-4 w-4 shrink-0" />
            <div className="min-w-0 flex-1">
              <div className="font-semibold leading-tight">
                <Trans>Setup required</Trans>
              </div>
              <p className="text-sm">
                <Trans>
                  Missing settings: {issues.join(", ")}. Configure your API in
                  Settings.
                </Trans>
              </p>
            </div>
            <Button
              variant="destructive"
              onClick={() => openSettings("ai-setup")}
            >
              <Trans>Open Settings</Trans>
            </Button>
          </div>
        )}

        <section
          aria-label={t`Your next tale`}
          className="flex min-w-0 flex-col gap-4 rounded-xs border border-border bg-card p-4 text-card-foreground sm:flex-row sm:items-center sm:justify-between sm:gap-6"
        >
          <div className="flex min-w-0 flex-1 flex-col items-start gap-1.5">
            {hasFeaturedTale ? (
              <>
                <h2 className="line-clamp-2 max-w-full break-words text-lg font-semibold leading-snug">
                  {featuredTitle || t`Untitled`}
                </h2>
                {featuredExcerpt && (
                  <p className="line-clamp-2 max-w-[75ch] text-sm leading-normal text-muted-foreground sm:line-clamp-1">
                    <PlainTextExcerpt>{featuredExcerpt}</PlainTextExcerpt>
                  </p>
                )}
              </>
            ) : (
              <p className="text-sm leading-normal text-muted-foreground">
                <Trans>
                  Choose a scenario or click Quickstart to start a new tale.
                </Trans>
              </p>
            )}
          </div>
          <div className="flex shrink-0 flex-wrap items-center gap-2">
            {hasFeaturedTale && (
              <Button
                className="min-h-10"
                disabled={
                  hasIssues ||
                  featuredLoading ||
                  (hasActiveGame && !canContinue)
                }
                onClick={() => {
                  if (featuredItem && (!hasActiveGame || featuredConflict))
                    void handleLoadTale(featuredItem);
                  else if (hasActiveGame) navigate({ to: "/play" });
                }}
              >
                {featuredLoading ? (
                  <Loader2 className="size-4 animate-spin" />
                ) : (
                  <Play className="size-4" />
                )}
                {featuredLoading ? (
                  <Trans>Loading…</Trans>
                ) : featuredConflict ? (
                  <Trans>Review conflict</Trans>
                ) : (
                  <Trans>Continue</Trans>
                )}
              </Button>
            )}
            {quickstartControl}
            {!hasFeaturedTale && (
              <Button
                variant="outline"
                className="min-h-10"
                onClick={() => navigate({ to: "/scenarios" })}
              >
                <Trans>Browse scenarios</Trans>
                <ChevronRight className="size-4 rtl:rotate-180" />
              </Button>
            )}
          </div>
        </section>

        <div className="flex flex-col gap-8">
          <Shelf
            title={<Trans>Recent tales</Trans>}
            action={
              <Button
                variant="outline"
                size="sm"
                onClick={() => navigate({ to: "/tales" })}
              >
                <Trans>View all</Trans>
                <ChevronRight className="rtl:rotate-180" />
              </Button>
            }
          >
            {tales.loading && tales.items.length === 0 && (
              <ShelfState>
                <Trans>Loading…</Trans>
              </ShelfState>
            )}
            {Boolean(tales.error) && (
              <ShelfState>
                <Trans>Failed to load tales.</Trans>
              </ShelfState>
            )}
            {Boolean(tales.remoteError) && (
              <ShelfState>
                <Trans>Cloud tales are unavailable.</Trans>
              </ShelfState>
            )}
            {!tales.loading && !tales.error && tales.items.length === 0 && (
              <ShelfState>
                <Trans>No tales yet.</Trans>
              </ShelfState>
            )}
            {tales.items.map((tale) => (
              <TaleCard
                key={
                  tale.source === "local"
                    ? `local-${tale.localTale.id}`
                    : `remote-${tale.remoteTale.id}`
                }
                item={tale}
                loading={
                  loadingTaleId ===
                  (tale.source === "local"
                    ? tale.localTale.id
                    : tale.remoteTale.id)
                }
                disabled={hasIssues}
                syncActive={tales.syncActive}
                syncPaused={tales.syncPaused}
                syncStatusLoading={tales.syncStatesLoading}
                onLoad={handleLoadTale}
              />
            ))}
          </Shelf>

          {catalog.baseUrl ? (
            <Shelf
              title={<Trans>Public Scenarios</Trans>}
              action={
                <Button
                  variant="outline"
                  size="sm"
                  onClick={() =>
                    navigate({ to: "/scenarios", search: { tab: "discover" } })
                  }
                >
                  <Trans>Discover</Trans>
                  <ChevronRight className="rtl:rotate-180" />
                </Button>
              }
            >
              {publicScenariosLoading && publicScenarios.items.length === 0 && (
                <ShelfState>
                  <Trans>Loading...</Trans>
                </ShelfState>
              )}
              {!publicScenariosLoading && publicScenariosUnavailable && (
                <ShelfState>
                  <Trans>Public scenarios are unavailable.</Trans>
                </ShelfState>
              )}
              {!publicScenariosLoading &&
                !publicScenariosUnavailable &&
                publicScenarios.items.length === 0 && (
                  <ShelfState>
                    <Trans>No public scenarios yet.</Trans>
                  </ShelfState>
                )}
              {publicScenarios.items.map((scenario) => (
                <PublicScenarioCard
                  key={scenario.id}
                  scenario={scenario}
                  baseUrl={catalog.baseUrl}
                  onView={(item) =>
                    navigate({ to: `/scenarios/catalog/${item.id}` })
                  }
                />
              ))}
            </Shelf>
          ) : null}

          <Shelf
            title={<Trans>Your Scenarios</Trans>}
            action={
              <>
                <DropdownMenu>
                  <DropdownMenuTrigger asChild>
                    <Button
                      variant="outline"
                      size="sm"
                      aria-label={t`Create Scenario`}
                    >
                      <Plus className="h-4 w-4" />
                      <Trans>Create</Trans>
                    </Button>
                  </DropdownMenuTrigger>
                  <DropdownMenuContent align="end">
                    <DropdownMenuItem
                      onClick={() => navigate({ to: NEW_SCENARIO_PATH })}
                    >
                      <Plus className="h-4 w-4" />
                      <Trans>New scenario</Trans>
                    </DropdownMenuItem>
                    <DropdownMenuItem onClick={() => void generateScenario()}>
                      <WandSparkles className="h-4 w-4" />
                      <Trans>Generate Scenario</Trans>
                    </DropdownMenuItem>
                  </DropdownMenuContent>
                </DropdownMenu>
                <Button
                  variant="outline"
                  size="sm"
                  onClick={() => navigate({ to: "/scenarios" })}
                >
                  <Trans>View all</Trans>
                  <ChevronRight className="rtl:rotate-180" />
                </Button>
              </>
            }
          >
            {scenarios.loading && scenarios.items.length === 0 && (
              <ShelfState>
                <Trans>Loading…</Trans>
              </ShelfState>
            )}
            {Boolean(scenarios.error) && (
              <ShelfState>
                <Trans>Failed to load scenarios.</Trans>
              </ShelfState>
            )}
            {!scenarios.loading &&
              !scenarios.error &&
              scenarios.items.length === 0 && (
                <ShelfState>
                  <Trans>No scenarios yet.</Trans>
                </ShelfState>
              )}
            {scenarios.items.map((scenario) => (
              <ScenarioCard
                key={scenario.id}
                scenario={scenario}
                onView={(id) => navigate({ to: `/scenarios/${id}` })}
              />
            ))}
          </Shelf>
        </div>
      </div>

      <TaleConflictDialog
        item={conflictItem}
        open={Boolean(conflictItem)}
        resolving={resolvingConflict}
        onOpenChange={(open) => {
          if (!open && !resolvingConflict) setConflictItem(null);
        }}
        onResolve={handleResolveConflict}
      />
      {whatsNew && !aiProviderNoticeOpen && (
        <WhatsNewModal
          open
          onOpenChange={handleWhatsNewClose}
          version={whatsNew.version}
          releases={whatsNew.releases}
        />
      )}
    </main>
  );
}
