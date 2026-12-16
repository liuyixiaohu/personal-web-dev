// Optional cross-device sync keyed by a confirmed email address. Must be
// called during component initialisation. Off until the confirmation page
// writes an email + device token to this browser's localStorage.
//
// The first time this browser connects, keywords and handled decisions are
// merged with the mailbox and written back. Auto-push stays off until the
// opening pull finishes, so a snapshot from before that pull cannot replace
// the mailbox. After that, last write wins: pull when the tab becomes visible,
// and push local changes after a short pause.
import { onMount } from 'svelte';
import {
  EMAIL_SYNC_DEVICE_TOKEN_KEY,
  EMAIL_SYNC_EMAIL_KEY,
  EMAIL_SYNC_TIME_KEY,
  EmailSyncError,
  createEmailSyncController,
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
  const controller = createEmailSyncController({
    currentSettings: options.currentSettings,
    applySettings: options.applySettings,
    pullRemote: pullEmailSync,
    pushRemote: pushEmailSync,
  });

  let email = $state('');
  let deviceToken = $state('');
  let syncedAt = $state('');
  // Published only after a pull settles. Keeping this false for the whole
  // first pull means applySettings cannot schedule a push of the pre-merge list.
  let autoPushEnabled = $state(false);
  let status = $state<EmailSyncStatus>('idle');
  let error = $state('');

  function publish() {
    const snap = controller.snapshot();
    email = snap.email;
    deviceToken = snap.deviceToken;
    syncedAt = snap.syncedAt;
    autoPushEnabled = snap.autoPushEnabled;
    if (snap.syncedAt) localStorage.setItem(EMAIL_SYNC_TIME_KEY, snap.syncedAt);
  }

  function syncFailed(e: unknown, detail: string) {
    status = 'error';
    error =
      e instanceof EmailSyncError && e.status === 401
        ? 'This browser is no longer connected to that email. Reconnect to sync again.'
        : `${detail} Your choices are still saved on this device.`;
    console.error('events email sync failed:', e);
  }

  controller.connectFromStorage(
    localStorage.getItem(EMAIL_SYNC_EMAIL_KEY) ?? '',
    localStorage.getItem(EMAIL_SYNC_DEVICE_TOKEN_KEY) ?? '',
    localStorage.getItem(EMAIL_SYNC_TIME_KEY) ?? '',
  );
  publish();

  async function pull() {
    if (!email || !deviceToken) return;
    status = 'syncing';
    error = '';
    try {
      const result = await controller.runPull();
      // Publish after the pull, including its merge write, so the effect
      // below cannot send a snapshot taken before that write.
      publish();
      if (result.status === 'synced') status = 'idle';
    } catch (e) {
      publish();
      syncFailed(e, 'Sync failed.');
    }
  }

  $effect(() => {
    const json = canonicalJSON(options.currentSettings());
    if (!autoPushEnabled) return;
    const scheduled = controller.acceptDelayedPush(json);
    if (!scheduled) return;
    const timer = setTimeout(() => {
      void (async () => {
        if (!controller.delayedPushCurrent(scheduled)) return;
        status = 'syncing';
        try {
          const didPush = await controller.runDelayedPush(scheduled);
          publish();
          // A join pull that superseded this ticket owns the status field.
          if (didPush || controller.snapshot().generation === scheduled.generation) {
            status = 'idle';
          }
        } catch (e) {
          publish();
          syncFailed(e, 'Sync failed.');
        }
      })();
    }, 1500);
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
      controller.connectFromStorage(
        localStorage.getItem(EMAIL_SYNC_EMAIL_KEY) ?? '',
        localStorage.getItem(EMAIL_SYNC_DEVICE_TOKEN_KEY) ?? '',
        localStorage.getItem(EMAIL_SYNC_TIME_KEY) ?? '',
      );
      publish();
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
      controller.disconnect();
      publish();
      status = 'idle';
      error = '';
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
