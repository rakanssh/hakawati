import { i18n } from "@lingui/core";
import { I18nProvider } from "@lingui/react";
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { Cloud } from "lucide-react";
import SettingsCloudSync, { CloudSyncTitle } from "./cloud-sync";
import { SettingsShell } from "./settings-shell";
import { deleteHostedRefreshToken } from "@/services/secret-store";
import {
  decideAllTaleSyncPreferences,
  listUndecidedTales,
} from "@/services/new-tale-sync";
import {
  forgetCloudEncryptionStatus,
  useCloudEncryptionStore,
  type CloudEncryptionStatus,
} from "@/services/cloud-encryption";

i18n.load("en", {});
i18n.activate("en");

vi.mock("@lingui/core/macro", () => ({
  plural: (count: number, forms: { one: string; other: string }) =>
    (count === 1 ? forms.one : forms.other).replace("#", String(count)),
}));

vi.mock("@lingui/react/macro", () => ({
  Trans: ({ children }: { children: unknown }) => children,
  useLingui: () => ({
    t: (parts: TemplateStringsArray, ...values: unknown[]) =>
      parts.reduce(
        (text, part, index) => `${text}${part}${values[index] ?? ""}`,
        "",
      ),
  }),
}));

const syncStoreState = vi.hoisted(() => ({
  cloudBaseUrl: "https://sync.example",
  personalBaseUrl: "",
  activeSyncMode: "hosted" as "hosted" | "personal",
  accessToken: "token",
  accessTokenExpiresAt: null as number | null,
  hasRefreshToken: true,
  hostedRefreshFailed: false,
  cloudUpdateRequired: false,
  deviceId: "device-1",
  accountId: "account-1",
  hostedDeviceIdsByAccountId: { "account-1": "device-1" },
  deviceName: "Laptop",
  devicePlatform: "windows",
  accountDisplayName: "Player",
  accountEmail: "player@example.com",
  setCloudBaseUrl: vi.fn(),
  setPersonalBaseUrl: vi.fn(),
  setActiveSyncMode: vi.fn(),
  setAccessToken: vi.fn(),
  setAccount: vi.fn(),
  getOrCreateHostedDeviceId: vi.fn((accountId: string) =>
    accountId === "account-1" ? "device-1" : `device-${accountId}`,
  ),
  clearSession: vi.fn(),
  setDeviceName: vi.fn(),
  setDevicePlatform: vi.fn(),
}));

const syncRepoMocks = vi.hoisted(() => ({
  getSyncProfile: vi.fn(),
  setSyncProfileDisabled: vi.fn(),
  upsertSyncProfile: vi.fn(),
}));

const syncServiceMocks = vi.hoisted(() => ({
  createSyncTransport: vi.fn(() => ({})),
  getHostedAccount: vi.fn(),
  fetchHostedAccountUsage: vi.fn(),
  fetchSyncCapabilities: vi.fn(),
  listHostedDevices: vi.fn(),
  prepareHostedSync: vi.fn(),
  registerSyncDevice: vi.fn(),
  signInHostedSync: vi.fn(),
  isHostedSignInCancelledError: vi.fn(() => false),
  HostedSignInCancelledError: class extends Error {},
  updateHostedAccountProfile: vi.fn(),
  unregisterHostedDevice: vi.fn(),
}));

const taleLibraryMocks = vi.hoisted(() => ({
  removeLibraryTaleFromCloud: vi.fn(),
  remoteError: null as unknown,
}));

const syncWakeMocks = vi.hoisted(() => ({
  addSyncChangedListener: vi.fn(() => () => undefined),
  notifySyncChanged: vi.fn(),
  wakeSyncBackground: vi.fn(),
}));

const toastMocks = vi.hoisted(() => ({
  error: vi.fn(),
  success: vi.fn(),
}));

const tauriCore = vi.hoisted(() => ({
  invoke: vi.fn(async (command: string) => {
    if (command === "cloud_key_new_recovery") {
      return {
        recoveryKey: "NEWK-EYAB-CDEF-GHJK-MNPQ-RSTV-WXYZ",
        recoveryWrappedKey: {},
        keyProof: "proof",
      };
    }
    if (command === "cloud_key_begin_setup") {
      return {
        keyId: "key-1",
        keyCheck: "check",
        recoveryWrappedKey: {},
        recoveryKey: "ABCD-EFGH-JKMN-PQRS-TVWX-YZ01-2345",
      };
    }
    throw new Error("Native commands are unavailable");
  }),
}));
vi.mock("@tauri-apps/api/core", () => tauriCore);

vi.mock("@tauri-apps/api/app", () => ({
  getVersion: vi.fn().mockResolvedValue("0.15.2"),
}));

vi.mock("@/store", () => ({
  defaultCloudBaseUrl: () => "https://default.example",
  useSyncSettingsStore: (selector: (state: typeof syncStoreState) => unknown) =>
    selector(syncStoreState),
}));

vi.mock("@/repositories/sync.repository", () => syncRepoMocks);
vi.mock("@/services/sync", () => syncServiceMocks);
vi.mock("@/services/sync-wakeup", () => syncWakeMocks);
const deletedAccountMocks = vi.hoisted(() => ({
  deleteCloudAccount: vi.fn(),
}));
vi.mock("@/services/deleted-accounts", () => deletedAccountMocks);
vi.mock("@/services/secret-store", () => ({
  deleteHostedRefreshToken: vi.fn(),
  setHostedRefreshToken: vi.fn(),
}));
vi.mock("@/services/new-tale-sync", () => ({
  decideAllTaleSyncPreferences: vi.fn(),
  decideTaleSyncPreference: vi.fn(),
  listUndecidedTales: vi.fn().mockResolvedValue([]),
}));
vi.mock("@/hooks/useTaleLibrary", () => ({
  useTaleLibrary: () => ({
    items: [
      {
        source: "remote",
        profileId: "hosted",
        remoteTale: {
          id: "remote-1",
          title: "Remote Tale",
          description: "Cloud tale",
          gameMode: "story_teller",
          coverAssetId: null,
          thumbnailAssetId: null,
          contentRev: 1,
          metadataRev: 1,
          turnCount: 1,
          entryCount: 1,
          storageBytes: 2048,
          updatedAt: "2026-06-21T00:00:00.000Z",
          lastEntryPreview: null,
        },
      },
    ],
    total: 12,
    remoteLoading: false,
    syncListLoading: false,
    remoteError: taleLibraryMocks.remoteError,
    removeLibraryTaleFromCloud: taleLibraryMocks.removeLibraryTaleFromCloud,
  }),
}));
vi.mock("sonner", () => ({
  toast: toastMocks,
}));

function render() {
  const container = document.createElement("div");
  document.body.appendChild(container);
  const root = createRoot(container);
  act(() => {
    root.render(
      createElement(
        I18nProvider,
        { i18n },
        createElement(SettingsShell<"cloud-sync">, {
          open: true,
          onOpenChange: () => {},
          title: createElement("span", null, "Settings"),
          description: createElement("span", null, "Settings"),
          sections: [
            {
              id: "cloud-sync",
              label: createElement("span", null, "Account & Sync"),
              description: createElement("span", null, "Account"),
              groupId: "account",
              group: createElement("span", null, "Account"),
              icon: Cloud,
              component: SettingsCloudSync,
              subpageTitle: CloudSyncTitle,
            },
          ],
        }),
      ),
    );
  });
  return {
    container,
    cleanup() {
      act(() => root.unmount());
      container.remove();
      document.body.innerHTML = "";
    },
  };
}

async function flush() {
  await act(async () => {
    await Promise.resolve();
    await Promise.resolve();
  });
}

function device(id: string, name = "Laptop") {
  return {
    id,
    name,
    platform: "windows",
    appVersion: "0.15.2",
    createdAt: "2026-06-20T00:00:00.000Z",
    lastSeenAt: "2026-06-21T00:00:00.000Z",
  };
}

describe("SettingsCloudSync storage usage", () => {
  beforeEach(() => {
    (
      globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }
    ).IS_REACT_ACT_ENVIRONMENT = true;
    vi.clearAllMocks();
    Object.assign(syncStoreState, {
      cloudBaseUrl: "https://sync.example",
      personalBaseUrl: "",
      activeSyncMode: "hosted",
      accessToken: "token",
      accessTokenExpiresAt: null,
      accountId: "account-1",
      hostedDeviceIdsByAccountId: { "account-1": "device-1" },
      accountDisplayName: "Player",
      accountEmail: "player@example.com",
      hasRefreshToken: true,
      cloudUpdateRequired: false,
    });
    syncStoreState.getOrCreateHostedDeviceId.mockImplementation(
      (accountId: string) =>
        accountId === "account-1" ? "device-1" : `device-${accountId}`,
    );
    syncRepoMocks.getSyncProfile.mockResolvedValue({
      enabled: true,
      disabledReason: null,
    });
    syncRepoMocks.setSyncProfileDisabled.mockResolvedValue(undefined);
    vi.mocked(deleteHostedRefreshToken).mockResolvedValue(undefined);
    syncServiceMocks.fetchHostedAccountUsage.mockResolvedValue({
      storage: { usedBytes: 1.5 * 1024 * 1024, limitBytes: 30 * 1024 * 1024 },
    });
    syncServiceMocks.listHostedDevices.mockResolvedValue([
      device("device-1", "Laptop"),
      device("device-2", "Tablet"),
    ]);
    syncServiceMocks.unregisterHostedDevice.mockResolvedValue(undefined);
    syncServiceMocks.registerSyncDevice.mockResolvedValue(device("device-1"));
    taleLibraryMocks.removeLibraryTaleFromCloud.mockResolvedValue(undefined);
  });

  it("resets the cloud URL to the build default and clears the previous server session", async () => {
    const view = render();
    await flush();
    const cloudSection = [...document.body.querySelectorAll("button")].find(
      (button) => button.textContent === "Cloud service settings",
    )!;
    act(() => cloudSection.click());
    const reset = [...document.body.querySelectorAll("button")].find(
      (button) => button.textContent === "Reset to Default",
    )!;
    expect(reset.disabled).toBe(false);
    await act(async () => reset.click());

    expect(syncStoreState.setCloudBaseUrl).toHaveBeenCalledExactlyOnceWith(
      "https://default.example",
    );
    expect(deleteHostedRefreshToken).toHaveBeenCalledExactlyOnceWith("hosted");
    expect(syncStoreState.clearSession).toHaveBeenCalledOnce();
    expect(syncRepoMocks.setSyncProfileDisabled).toHaveBeenCalledWith(
      "hosted",
      "signed_out",
    );
    expect(document.body.textContent).toContain(
      "Cloud URL changed. Sign in again to continue.",
    );
    view.cleanup();
  });

  it("disables resetting an already-default cloud URL without signing out", async () => {
    syncStoreState.cloudBaseUrl = "https://default.example";
    const view = render();
    await flush();
    const cloudSection = [...document.body.querySelectorAll("button")].find(
      (button) => button.textContent === "Cloud service settings",
    )!;
    act(() => cloudSection.click());
    const reset = [...document.body.querySelectorAll("button")].find(
      (button) => button.textContent === "Reset to Default",
    )!;
    expect(reset.disabled).toBe(true);
    act(() => reset.click());
    expect(syncStoreState.setCloudBaseUrl).not.toHaveBeenCalled();
    expect(deleteHostedRefreshToken).not.toHaveBeenCalled();
    expect(syncStoreState.clearSession).not.toHaveBeenCalled();
    view.cleanup();
  });

  it("hides personal sync even when an old preference selected it", async () => {
    Object.assign(syncStoreState, {
      personalBaseUrl: "http://personal.example",
      activeSyncMode: "personal",
    });

    const view = render();
    await flush();

    expect(document.body.textContent).not.toContain("Personal sync server");
    expect(document.body.textContent).not.toContain("Connect Personal Sync");
    expect(document.body.textContent).toContain("On for this device");

    view.cleanup();
  });

  it("asks for an app update when the cloud refuses this version", async () => {
    syncStoreState.cloudUpdateRequired = true;

    const view = render();
    await flush();

    expect(document.body.textContent).toContain("Update Hakawati to sync");
    expect(document.body.textContent).not.toContain("On for this device");

    view.cleanup();
  });

  it("shows hosted usage limits", async () => {
    const view = render();
    await flush();

    expect(document.body.textContent).toContain("1.5 MB of 30 MB used");
    // The bars stay on the cloud tales page.
    expect(
      document.body.querySelectorAll('[data-slot="progress"]'),
    ).toHaveLength(0);

    view.cleanup();
  });

  it("removes a cloud tale from the cloud tales page and refreshes usage", async () => {
    const view = render();
    await flush();

    const manage = [...document.body.querySelectorAll("button")].find(
      (button) => button.textContent?.includes("Tales in the cloud"),
    );
    if (!manage) throw new Error("Tales in the cloud did not render");
    act(() => {
      manage.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    });
    await flush();

    expect(document.body.textContent).toContain("Remote Tale");
    const bars = [
      ...document.body.querySelectorAll('[data-slot="progress-indicator"]'),
    ];
    expect(bars).toHaveLength(1);
    expect(bars[0]?.getAttribute("style")).toContain("translateX(-95%)");
    expect(document.body.textContent).toContain("1.5 MB of 30 MB");

    const remove = [...document.body.querySelectorAll("button")].find(
      (button) => button.textContent?.includes("Remove from cloud"),
    );
    if (!remove) throw new Error("Remove button did not render");
    await act(async () => {
      remove.dispatchEvent(new MouseEvent("click", { bubbles: true }));
      await Promise.resolve();
    });

    expect(taleLibraryMocks.removeLibraryTaleFromCloud).toHaveBeenCalled();
    expect(syncServiceMocks.fetchHostedAccountUsage).toHaveBeenCalledTimes(2);

    view.cleanup();
  });

  it("lists hosted devices and disables unregister for the current device", async () => {
    const view = render();
    await flush();

    const manage = [...document.body.querySelectorAll("button")].find(
      (button) => button.textContent?.startsWith("Devices"),
    );
    if (!manage) throw new Error("Devices did not render");
    act(() => {
      manage.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    });
    await flush();

    expect(document.body.textContent).toContain("2 of 3");
    expect(document.body.textContent).toContain("Laptop");
    expect(document.body.textContent).toContain("Tablet");
    expect(document.body.textContent).toContain("This device");
    // Only the other device can be unregistered.
    const unregister = [...document.body.querySelectorAll("button")].filter(
      (button) => button.textContent === "Unregister",
    );
    expect(unregister).toHaveLength(1);

    view.cleanup();
  });

  it("shows the device limit the server reports", async () => {
    syncServiceMocks.fetchHostedAccountUsage.mockResolvedValue({
      storage: { usedBytes: 0, limitBytes: 30 * 1024 * 1024 },
      devices: { used: 2, limit: 5 },
    });
    const view = render();
    await flush();

    const manage = [...document.body.querySelectorAll("button")].find(
      (button) => button.textContent?.startsWith("Devices"),
    );
    if (!manage) throw new Error("Devices did not render");
    expect(manage.textContent).toContain("2 of 5");
    act(() => {
      manage.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    });
    await flush();

    expect(document.body.textContent).toContain("2 of 5");

    view.cleanup();
  });

  it("waits for account usage before showing the device limit", async () => {
    syncServiceMocks.fetchHostedAccountUsage.mockReturnValue(
      new Promise(() => undefined),
    );
    const view = render();
    await flush();

    const manage = [...document.body.querySelectorAll("button")].find(
      (button) => button.textContent?.startsWith("Devices"),
    );
    if (!manage) throw new Error("Devices did not render");
    expect(manage.textContent).not.toContain(" of ");

    view.cleanup();
  });

  it("reads the device limit while sync is off at the device limit", async () => {
    syncRepoMocks.getSyncProfile.mockResolvedValue({
      enabled: false,
      disabledReason: "device_limit",
    });
    syncServiceMocks.fetchHostedAccountUsage.mockResolvedValue({
      storage: { usedBytes: 0, limitBytes: 30 * 1024 * 1024 },
      devices: { used: 2, limit: 5 },
    });
    const view = render();
    await flush();

    expect(syncServiceMocks.fetchHostedAccountUsage).toHaveBeenCalled();
    const manage = [...document.body.querySelectorAll("button")].find(
      (button) => button.textContent?.startsWith("Devices"),
    );
    if (!manage) throw new Error("Devices did not render");
    expect(manage.textContent).toContain("2 of 5");

    view.cleanup();
  });

  it("unregisters another hosted device and refreshes the list", async () => {
    syncServiceMocks.listHostedDevices
      .mockResolvedValueOnce([
        device("device-1", "Laptop"),
        device("device-2", "Tablet"),
      ])
      .mockResolvedValueOnce([device("device-1", "Laptop")]);
    const view = render();
    await flush();

    const manage = [...document.body.querySelectorAll("button")].find(
      (button) => button.textContent?.startsWith("Devices"),
    );
    if (!manage) throw new Error("Devices did not render");
    act(() => {
      manage.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    });
    await flush();

    const unregister = [...document.body.querySelectorAll("button")].find(
      (button) => button.textContent?.includes("Unregister"),
    );
    if (!unregister) throw new Error("Unregister button did not render");
    await act(async () => {
      unregister.dispatchEvent(new MouseEvent("click", { bubbles: true }));
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(syncServiceMocks.unregisterHostedDevice).toHaveBeenCalledWith(
      {},
      "device-2",
    );
    expect(syncServiceMocks.listHostedDevices).toHaveBeenCalledTimes(2);

    view.cleanup();
  });

  it("registers the current hosted device after freeing a slot", async () => {
    syncRepoMocks.getSyncProfile.mockResolvedValue({
      enabled: false,
      disabledReason: "device_limit",
    });
    syncServiceMocks.listHostedDevices
      .mockResolvedValueOnce([
        device("device-2", "Tablet"),
        device("device-3", "Phone"),
      ])
      .mockResolvedValueOnce([device("device-3", "Phone")])
      .mockResolvedValueOnce([
        device("device-1", "Laptop"),
        device("device-3", "Phone"),
      ]);
    const view = render();
    await flush();

    const manage = [...document.body.querySelectorAll("button")].find(
      (button) => button.textContent?.startsWith("Devices"),
    );
    if (!manage) throw new Error("Devices did not render");
    act(() => {
      manage.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    });
    await flush();

    const unregister = [...document.body.querySelectorAll("button")].find(
      (button) => button.textContent?.includes("Unregister"),
    );
    if (!unregister) throw new Error("Unregister button did not render");
    await act(async () => {
      unregister.dispatchEvent(new MouseEvent("click", { bubbles: true }));
      await Promise.resolve();
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(syncServiceMocks.registerSyncDevice).toHaveBeenCalledWith(
      {},
      {
        id: "device-1",
        name: "Laptop",
        platform: "windows",
        appVersion: "0.15.2",
      },
    );
    expect(syncRepoMocks.upsertSyncProfile).toHaveBeenCalledWith(
      expect.objectContaining({
        id: "hosted",
        enabled: true,
        disabledReason: null,
      }),
    );
    expect(syncWakeMocks.wakeSyncBackground).toHaveBeenCalled();
    expect(syncWakeMocks.notifySyncChanged).toHaveBeenCalled();

    view.cleanup();
  });

  it("stays on the devices page when current device registration fails", async () => {
    syncRepoMocks.getSyncProfile.mockResolvedValue({
      enabled: false,
      disabledReason: "device_limit",
    });
    syncServiceMocks.listHostedDevices
      .mockResolvedValueOnce([
        device("device-2", "Tablet"),
        device("device-3", "Phone"),
      ])
      .mockResolvedValueOnce([device("device-3", "Phone")]);
    syncServiceMocks.registerSyncDevice.mockRejectedValue(
      new Error("Device limit reached"),
    );
    const view = render();
    await flush();

    const manage = [...document.body.querySelectorAll("button")].find(
      (button) => button.textContent?.startsWith("Devices"),
    );
    if (!manage) throw new Error("Devices did not render");
    act(() => {
      manage.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    });
    await flush();

    const unregister = [...document.body.querySelectorAll("button")].find(
      (button) => button.textContent?.includes("Unregister"),
    );
    if (!unregister) throw new Error("Unregister button did not render");
    await act(async () => {
      unregister.dispatchEvent(new MouseEvent("click", { bubbles: true }));
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(
      document.querySelector('[data-slot="dialog-title"]')?.textContent,
    ).toBe("Devices");
    expect(document.body.textContent).toContain("Devices are unavailable.");
    expect(toastMocks.error).toHaveBeenCalledWith("Device limit reached");

    view.cleanup();
  });
  it("shows a signed-out player the same page with a sign-in button", async () => {
    Object.assign(syncStoreState, {
      accessToken: "",
      hasRefreshToken: false,
      accountId: "",
      accountDisplayName: "",
      accountEmail: "",
    });
    const view = render();
    await flush();

    expect(document.body.textContent).toContain("Not signed in");
    expect(document.body.textContent).toContain("Sign in to sync");
    expect(document.body.textContent).toContain(
      "Your 12 tales are only on this device.",
    );
    const signIn = [...document.body.querySelectorAll("button")].find(
      (button) => button.textContent === "Sign in",
    );
    expect(signIn?.disabled).toBe(false);
    const toggle = document.querySelector<HTMLButtonElement>('[role="switch"]');
    expect(toggle?.disabled).toBe(true);
    expect(toggle?.getAttribute("aria-checked")).toBe("false");
    expect(document.body.textContent).not.toContain("Sign out");

    syncServiceMocks.signInHostedSync.mockRejectedValue(
      new Error("Sign-in failed"),
    );
    await act(async () => signIn!.click());
    expect(syncServiceMocks.signInHostedSync).toHaveBeenCalled();
    expect(toastMocks.error).toHaveBeenCalledWith("Sign-in failed");

    view.cleanup();
  });

  it("turns sync off from the switch", async () => {
    const view = render();
    await flush();

    const toggle = document.querySelector<HTMLButtonElement>('[role="switch"]');
    expect(toggle?.getAttribute("aria-checked")).toBe("true");
    await act(async () => toggle!.click());

    expect(syncRepoMocks.setSyncProfileDisabled).toHaveBeenCalledWith(
      "hosted",
      "user_disabled",
    );
    expect(toggle?.getAttribute("aria-checked")).toBe("false");
    expect(document.body.textContent).toContain("Off for this device");

    view.cleanup();
  });

  it("renames the account from Edit", async () => {
    syncServiceMocks.updateHostedAccountProfile.mockResolvedValue({
      id: "account-1",
      displayName: "Hero",
      emailNormalized: "player@example.com",
    });
    const view = render();
    await flush();

    const edit = [...document.body.querySelectorAll("button")].find(
      (button) => button.textContent === "Edit",
    )!;
    act(() => edit.click());
    const input =
      document.querySelector<HTMLInputElement>("#sync-display-name")!;
    expect(input.value).toBe("Player");
    act(() => {
      Object.getOwnPropertyDescriptor(
        HTMLInputElement.prototype,
        "value",
      )!.set!.call(input, "Hero");
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
    const save = [...document.body.querySelectorAll("button")].find(
      (button) => button.textContent === "Save",
    )!;
    await act(async () => save.click());

    expect(syncServiceMocks.updateHostedAccountProfile).toHaveBeenCalledWith(
      {},
      { displayName: "Hero" },
    );
    expect(syncStoreState.setAccount).toHaveBeenCalledWith({
      id: "account-1",
      displayName: "Hero",
      email: "player@example.com",
    });
    expect(document.querySelector("#sync-display-name")).toBeNull();

    view.cleanup();
  });

  describe("deleting the account", () => {
    function button(label: string, within: ParentNode = document.body) {
      return [...within.querySelectorAll("button")].find(
        (element) => element.textContent === label,
      );
    }

    const signedInAccount = {
      id: "account-1",
      displayName: "Player",
      emailNormalized: "player@example.com",
    };

    async function openConfirmation() {
      await act(async () => button("Delete account")!.click());
      await flush();
      return document.querySelector('[role="alertdialog"]');
    }

    async function confirmDelete() {
      const dialog = (await openConfirmation())!;
      expect(dialog.textContent).toContain("Tales on this device stay.");
      await act(async () => button("Delete account", dialog)!.click());
      await flush();
    }

    beforeEach(() => {
      syncServiceMocks.getHostedAccount.mockResolvedValue(signedInAccount);
    });

    it("deletes it after confirming, then signs out", async () => {
      deletedAccountMocks.deleteCloudAccount.mockResolvedValue(undefined);
      const view = render();
      await flush();

      await confirmDelete();

      expect(deletedAccountMocks.deleteCloudAccount).toHaveBeenCalledWith(
        {},
        "account-1",
      );
      expect(syncStoreState.clearSession).toHaveBeenCalled();
      expect(syncRepoMocks.setSyncProfileDisabled).toHaveBeenCalledWith(
        "hosted",
        "signed_out",
      );
      expect(toastMocks.success).toHaveBeenCalledWith("Account deleted");
      expect(document.querySelector('[role="alertdialog"]')).toBeNull();

      view.cleanup();
    });

    it("names and cleans up the account the sign-in belongs to, not the one shown", async () => {
      syncServiceMocks.getHostedAccount.mockResolvedValue({
        id: "account-2",
        displayName: "Other",
        emailNormalized: "other@example.com",
      });
      deletedAccountMocks.deleteCloudAccount.mockResolvedValue(undefined);
      const view = render();
      await flush();

      const dialog = (await openConfirmation())!;
      expect(dialog.textContent).toContain("other@example.com");
      await act(async () => button("Delete account", dialog)!.click());
      await flush();

      expect(deletedAccountMocks.deleteCloudAccount).toHaveBeenCalledWith(
        {},
        "account-2",
      );

      view.cleanup();
    });

    it("stays signed in and keeps the dialog open when deletion fails", async () => {
      deletedAccountMocks.deleteCloudAccount.mockRejectedValue(
        new Error("Network down"),
      );
      const view = render();
      await flush();

      await confirmDelete();

      expect(toastMocks.error).toHaveBeenCalledWith("Network down");
      expect(syncStoreState.clearSession).not.toHaveBeenCalled();
      expect(document.querySelector('[role="alertdialog"]')).not.toBeNull();

      view.cleanup();
    });

    it("doesn't ask when the server can't say whose sign-in this is", async () => {
      syncServiceMocks.getHostedAccount.mockRejectedValue(
        new Error("Invalid access token"),
      );
      const view = render();
      await flush();

      expect(await openConfirmation()).toBeNull();
      expect(toastMocks.error).toHaveBeenCalledWith("Invalid access token");
      expect(deletedAccountMocks.deleteCloudAccount).not.toHaveBeenCalled();

      view.cleanup();
    });

    it("isn't offered until the sign-in is current", async () => {
      syncStoreState.accessToken = "";
      const view = render();
      await flush();

      expect(button("Delete account")).toBeUndefined();

      view.cleanup();
    });
  });
  it("stays on the page you moved to when saving tale choices finishes", async () => {
    vi.mocked(listUndecidedTales).mockResolvedValue([
      { id: "tale-1", name: "Lost Tale", description: "", updatedAt: 0 },
    ]);
    let finish!: () => void;
    vi.mocked(decideAllTaleSyncPreferences).mockReturnValue(
      new Promise<void>((resolve) => {
        finish = resolve;
      }),
    );
    const view = render();
    await flush();
    const button = (start: string) =>
      [...document.body.querySelectorAll<HTMLButtonElement>("button")].find(
        (element) => element.textContent?.startsWith(start),
      )!;
    const title = () =>
      document.querySelector('[data-slot="dialog-title"]')?.textContent;

    act(() => button("Tales waiting for a choice").click());
    await flush();
    expect(title()).toBe("Tales waiting for a choice");
    act(() => button("Sync all").click());
    act(() =>
      [...document.querySelectorAll<HTMLButtonElement>("header button")]
        .find((element) => element.textContent === "Account & Sync")!
        .click(),
    );
    act(() => button("Devices").click());
    await flush();
    expect(title()).toBe("Devices");

    await act(async () => {
      finish();
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(title()).toBe("Devices");

    vi.mocked(listUndecidedTales).mockResolvedValue([]);
    view.cleanup();
  });
});

describe("SettingsCloudSync encryption", () => {
  const info = {
    state: "client" as const,
    keyId: "key-1",
    keyCheck: "check",
    recoveryWrappedKey: null,
    serverTaleCount: 0,
  };

  function withStatus(status: CloudEncryptionStatus) {
    useCloudEncryptionStore
      .getState()
      .setStatus("https://sync.example account-1", status);
  }

  function click(label: string) {
    const button = [...document.body.querySelectorAll("button")].find(
      (candidate) => candidate.textContent?.startsWith(label),
    );
    if (!button) throw new Error(`${label} did not render`);
    act(() => {
      button.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    });
  }

  beforeEach(() => {
    taleLibraryMocks.remoteError = null;
    syncServiceMocks.createSyncTransport.mockReturnValue({});
    (
      globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }
    ).IS_REACT_ACT_ENVIRONMENT = true;
    vi.clearAllMocks();
    forgetCloudEncryptionStatus();
    Object.assign(syncStoreState, {
      cloudBaseUrl: "https://sync.example",
      activeSyncMode: "hosted",
      accessToken: "token",
      accessTokenExpiresAt: null,
      accountId: "account-1",
      hostedDeviceIdsByAccountId: { "account-1": "device-1" },
      accountDisplayName: "Player",
      accountEmail: "player@example.com",
      hasRefreshToken: true,
      cloudUpdateRequired: false,
    });
    syncRepoMocks.getSyncProfile.mockResolvedValue({
      enabled: true,
      disabledReason: null,
    });
    syncServiceMocks.fetchHostedAccountUsage.mockResolvedValue({
      storage: { usedBytes: 0, limitBytes: 30 * 1024 * 1024 },
    });
    syncServiceMocks.listHostedDevices.mockResolvedValue([device("device-1")]);
  });

  it("asks a locked desktop to unlock with a code or the recovery key", async () => {
    withStatus({ kind: "locked", reason: "missing", info });
    const view = render();
    await flush();

    expect(document.body.textContent).toContain("Unlock this device to sync");
    click("Unlock");
    await flush();
    expect(document.body.textContent).toContain("Show a code");
    expect(document.body.textContent).toContain("Enter recovery key");
    expect(document.body.textContent).not.toContain("Scan a code");

    click("Reset cloud saves");
    await flush();
    expect(document.body.textContent).toContain(
      "1 cloud tale isn't on this device and will be lost.",
    );

    view.cleanup();
  });

  it("won't reset while cloud tales can't be counted", async () => {
    taleLibraryMocks.remoteError = new Error("offline");
    withStatus({ kind: "locked", reason: "missing", info });
    const view = render();
    await flush();

    click("Unlock");
    await flush();
    click("Reset cloud saves");
    await flush();
    expect(document.body.textContent).toContain(
      "Cloud tales couldn’t be loaded.",
    );
    const reset = [...document.body.querySelectorAll("button")].find(
      (button) => button.textContent === "Reset",
    );
    expect(reset?.disabled).toBe(true);

    view.cleanup();
  });

  it("opens encryption settings once this device is unlocked", async () => {
    withStatus({
      kind: "ready",
      info,
      session: {
        serverOrigin: "https://sync.example",
        accountId: "account-1",
        keyId: "key-1",
        acceptServerTales: false,
      },
    });
    const view = render();
    await flush();

    expect(document.body.textContent).not.toContain("Unlock this device");
    click("Encryption");
    await flush();
    expect(document.body.textContent).toContain("Show a code");
    expect(document.body.textContent).toContain("New recovery key");
    expect(document.body.textContent).toContain("Reset cloud saves");

    view.cleanup();
  });

  it("says when encrypting cloud saves stopped", async () => {
    const scope = "https://sync.example account-1";
    withStatus({
      kind: "ready",
      info: { ...info, state: "migrating", serverTaleCount: 1 },
      session: {
        serverOrigin: "https://sync.example",
        accountId: "account-1",
        keyId: "key-1",
        acceptServerTales: true,
      },
    });
    const { setMigrationFailure } = useCloudEncryptionStore.getState();
    const view = render();
    try {
      await flush();
      expect(document.body.textContent).toContain("Encrypting cloud saves…");

      act(() => setMigrationFailure(scope, "quota_exceeded"));
      expect(document.body.textContent).toContain("Cloud full");
      expect(document.body.textContent).not.toContain(
        "Encrypting cloud saves…",
      );

      act(() => setMigrationFailure(scope, "content_conflict"));
      expect(document.body.textContent).toContain(
        "Couldn’t encrypt some cloud saves",
      );

      act(() => setMigrationFailure(scope, null));
      expect(document.body.textContent).toContain("Encrypting cloud saves…");
    } finally {
      setMigrationFailure(scope, null);
      view.cleanup();
    }
  });

  it("shows a new recovery key before the server replaces the old one", async () => {
    const put = vi.fn().mockResolvedValue({
      state: "client",
      keyId: "key-1",
      keyCheck: "check",
      recoveryWrappedKey: {},
      serverTaleCount: 0,
    });
    syncServiceMocks.createSyncTransport.mockReturnValue({ put });
    withStatus({
      kind: "ready",
      info,
      session: {
        serverOrigin: "https://sync.example",
        accountId: "account-1",
        keyId: "key-1",
        acceptServerTales: false,
      },
    });
    const view = render();
    await flush();

    click("Encryption");
    await flush();
    click("New recovery key");
    await flush();
    click("Create");
    await flush();
    expect(document.body.textContent).toContain(
      "NEWK-EYAB-CDEF-GHJK-MNPQ-RSTV-WXYZ",
    );
    expect(put).not.toHaveBeenCalled();

    const saved = document.body.querySelector<HTMLElement>('[role="checkbox"]');
    act(() => {
      saved?.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    });
    click("Continue");
    await flush();
    expect(put).toHaveBeenCalledWith("/v1/accounts/me/cloud-key/recovery", {
      keyProof: "proof",
      recoveryWrappedKey: {},
    });

    view.cleanup();
  });

  it("shows the recovery key once and waits for the player to save it", async () => {
    withStatus({
      kind: "setup",
      info: { ...info, state: "server", keyId: null },
    });
    const view = render();
    await flush();

    click("Set up");
    await flush();
    expect(document.body.textContent).toContain("Save your recovery key");
    expect(document.body.textContent).toContain(
      "ABCD-EFGH-JKMN-PQRS-TVWX-YZ01-2345",
    );
    expect(tauriCore.invoke).toHaveBeenCalledWith("cloud_key_begin_setup", {
      scope: { serverOrigin: "https://sync.example", accountId: "account-1" },
    });
    const next = [...document.body.querySelectorAll("button")].find(
      (button) => button.textContent === "Continue",
    );
    expect(next?.disabled).toBe(true);

    view.cleanup();
  });
});
