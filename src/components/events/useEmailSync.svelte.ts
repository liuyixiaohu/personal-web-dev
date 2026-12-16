// Optional cross-device sync keyed by a confirmed email address. Must be
// called during component initialisation. Off until the confirmation page
// writes an email + device token to this browser's localStorage.
//
// Last write wins. A device pulls on load and when the tab becomes visible,
// and pushes its own changes after a short pause. Mirrors the shape of
// useEventSync.svelte.ts so the Events page can swap one for the other.
import { onMount } from 'svelte';
import {
  EMAIL_SYNC_DEVICE_TOKEN_KEY,
  EMAIL_SYNC_EMAIL_KEY,
  EMAIL_SYNC_TIME_KEY,
  EmailSyncError,
  disconnectEmailSync,
  mergeOnJoin,
  pullEmailSync,
  pushEmailSync,
  requestConfirmation,
} from './emailSyncUtils';
import { canonicalJSON, type SyncSettings } from './syncUtils';

export type EmailSyncStatus = 'idle' | 'syncing' | 'error';

export interface EmailSyncOptions {
  currentSettings: () => SyncSettings;
  /**
   * Replace local settings with remote ones and return the canonical JSON
   * of what was actually applied, so the sync loop can tell that applying
   * remote data must not echo back as a push.
   */
  applySettings: (settings: SyncSettings) => string;
}

export function createEmailSync(options: EmailSyncOptions) {
  let email = $state(localStorage.getItem(EMAIL_SYNC_EMAIL_KEY) ?? '');
  let deviceToken = $state(localStorage.getItem(EMAIL_SYNC_DEVICE_TOKEN_KEY) ?? '');
  let syncedAt = $state(localStorage.getItem(EMAIL_SYNC_TIME_KEY) ?? '');
  let status = $state<EmailSyncStatus>('idle');
  let error = $state('');
  // The JSON this device last sent or received. Compared with the current
  // settings so applying remote data does not echo back as a push.
  let lastSyncedJSON = '';

  function syncFailed(e: unknown, detail: string) {
    status = 'error';
    error =
      e instanceof EmailSyncError && e.status === 401
        ? 'This browser is no longer connected to that email. Reconnect to sync again.'
        : `${detail} Your choices are still saved on this device.`;
    console.error('events email sync failed:', e);
  }

  async function pull() {
    if (!email || !deviceToken) return;
    status = 'syncing';
    error = '';
    try {
      const remote = await pullEmailSync(email, deviceToken);
      if (!remote.settings || !remote.updated_at) {
        // First time this mailbox is used: push the local settings so the
        // server starts from this device's state rather than resetting it.
        const settings = options.currentSettings();
        const json = canonicalJSON(settings);
        const { updated_at } = await pushEmailSync(email, deviceToken, settings);
        lastSyncedJSON = json;
        syncedAt = updated_at;
        localStorage.setItem(EMAIL_SYNC_TIME_KEY, updated_at);
        status = 'idle';
        return;
      }
      const lastSeen = syncedAt;
      if (!lastSeen || remote.updated_at > lastSeen) {
        lastSyncedJSON = options.applySettings(remote.settings);
        syncedAt = remote.updated_at;
        localStorage.setItem(EMAIL_SYNC_TIME_KEY, remote.updated_at);
      }
      status = 'idle';
    } catch (e) {
      syncFailed(e, 'Sync failed.');
    }
  }

  async function push(json: string) {
    const currentEmail = email;
    const currentToken = deviceToken;
    if (!currentEmail || !currentToken) return;
    status = 'syncing';
    try {
      const { updated_at } = await pushEmailSync(
        currentEmail,
        currentToken,
        JSON.parse(json) as SyncSettings,
      );
      lastSyncedJSON = json;
      syncedAt = updated_at;
      localStorage.setItem(EMAIL_SYNC_TIME_KEY, updated_at);
      status = 'idle';
    } catch (e) {
      syncFailed(e, 'Sync failed.');
    }
  }

  $effect(() => {
    const json = canonicalJSON(options.currentSettings());
    if (!email || !deviceToken || json === lastSyncedJSON) return;
    const timer = setTimeout(() => void push(json), 1500);
    return () => clearTimeout(timer);
  });

  onMount(() => {
    const onVisible = () => {
      if (document.visibilityState === 'visible') void pull();
    };
    document.addEventListener('visibilitychange', onVisible);
    return () => document.removeEventListener('visibilitychange', onVisible);
  });

  return {
    get email() {
      return email;
    },
    get connected() {
      return Boolean(email && deviceToken);
    },
    get syncedAt() {
      return syncedAt;
    },
    get status() {
      return status;
    },
    get error() {
      return error;
    },
    /** Pull once if this device is already connected to a mailbox. */
    pullIfConnected() {
      if (email && deviceToken) void pull();
    },
    /** Rehydrate from localStorage, e.g. when returning from the confirm page. */
    refreshFromStorage() {
      email = localStorage.getItem(EMAIL_SYNC_EMAIL_KEY) ?? '';
      deviceToken = localStorage.getItem(EMAIL_SYNC_DEVICE_TOKEN_KEY) ?? '';
      syncedAt = localStorage.getItem(EMAIL_SYNC_TIME_KEY) ?? '';
      lastSyncedJSON = '';
      status = 'idle';
      error = '';
      if (email && deviceToken) void pull();
    },
    async requestConfirmation(targetEmail: string) {
      await requestConfirmation(targetEmail);
    },
    async disconnect() {
      const currentEmail = email;
      const currentToken = deviceToken;
      email = '';
      deviceToken = '';
      syncedAt = '';
      status = 'idle';
      error = '';
      lastSyncedJSON = '';
      localStorage.removeItem(EMAIL_SYNC_EMAIL_KEY);
      localStorage.removeItem(EMAIL_SYNC_DEVICE_TOKEN_KEY);
      localStorage.removeItem(EMAIL_SYNC_TIME_KEY);
      if (currentEmail && currentToken) {
        try {
          await disconnectEmailSync(currentEmail, currentToken);
        } catch (e) {
          console.error('events email sync disconnect failed:', e);
        }
      }
    },
    /** Expose the local-join merge for callers that want it. */
    mergeOnJoin,
  };
}
