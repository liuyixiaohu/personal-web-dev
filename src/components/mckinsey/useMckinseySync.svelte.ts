// Optional cross-device sync keyed by a confirmed email. Off until the
// confirmation page writes an email and a device token into localStorage.
// A pull finishes before this browser pushes, so opening the page cannot
// overwrite another device's newer filters with a stale local copy.
import { onMount } from 'svelte';
import {
  canonicalFilterJSON,
  parseFilterSettings,
  type MckinseyFilterSettings,
} from '../../lib/mckinsey/filters';
import {
  EMAIL_SYNC_DEVICE_TOKEN_KEY,
  EMAIL_SYNC_EMAIL_KEY,
  EMAIL_SYNC_TIME_KEY,
  EmailSyncError,
  disconnectEmailSync,
  pullEmailSync,
  pushEmailSync,
  requestConfirmation,
} from './emailSyncUtils';

export type EmailSyncStatus = 'idle' | 'syncing' | 'error';

export interface MckinseySyncOptions {
  currentSettings: () => MckinseyFilterSettings;
  applySettings: (settings: MckinseyFilterSettings) => string;
}

export function createMckinseySync(options: MckinseySyncOptions) {
  let email = $state(localStorage.getItem(EMAIL_SYNC_EMAIL_KEY) ?? '');
  let deviceToken = $state(localStorage.getItem(EMAIL_SYNC_DEVICE_TOKEN_KEY) ?? '');
  let syncedAt = $state(localStorage.getItem(EMAIL_SYNC_TIME_KEY) ?? '');
  let status = $state<EmailSyncStatus>('idle');
  let error = $state('');
  let lastSyncedJSON = '';
  let pullSettled = $state(false);

  function syncFailed(e: unknown, detail: string) {
    status = 'error';
    error =
      e instanceof EmailSyncError && e.status === 401
        ? 'This browser is no longer connected to that email. Reconnect to sync again.'
        : `${detail} Your choices are still saved on this device.`;
    console.error('mckinsey email sync failed:', e);
  }

  async function push(json: string) {
    const currentEmail = email;
    const currentToken = deviceToken;
    if (!currentEmail || !currentToken) return;
    status = 'syncing';
    try {
      const settings = parseFilterSettings(JSON.parse(json));
      if (!settings) throw new EmailSyncError(400, 'Invalid settings');
      const { updated_at } = await pushEmailSync(currentEmail, currentToken, settings);
      lastSyncedJSON = json;
      syncedAt = updated_at;
      localStorage.setItem(EMAIL_SYNC_TIME_KEY, updated_at);
      status = 'idle';
    } catch (e) {
      syncFailed(e, 'Sync failed.');
    }
  }

  async function pull() {
    if (!email || !deviceToken) {
      pullSettled = false;
      return;
    }
    status = 'syncing';
    error = '';
    try {
      const remote = await pullEmailSync(email, deviceToken);
      if (!remote.settings || !remote.updated_at) {
        const json = canonicalFilterJSON(options.currentSettings());
        const parsed = parseFilterSettings(JSON.parse(json));
        if (!parsed) throw new EmailSyncError(400, 'Invalid settings');
        const { updated_at } = await pushEmailSync(email, deviceToken, parsed);
        lastSyncedJSON = json;
        syncedAt = updated_at;
        localStorage.setItem(EMAIL_SYNC_TIME_KEY, updated_at);
        status = 'idle';
        pullSettled = true;
        return;
      }
      const remoteSettings = parseFilterSettings(remote.settings);
      if (!remoteSettings) throw new EmailSyncError(400, 'Invalid settings');
      const remoteJSON = canonicalFilterJSON(remoteSettings);
      const localJSON = canonicalFilterJSON(options.currentSettings());
      const lastSeen = syncedAt;
      if (!lastSeen || remote.updated_at > lastSeen) {
        lastSyncedJSON = options.applySettings(remoteSettings);
        syncedAt = remote.updated_at;
        localStorage.setItem(EMAIL_SYNC_TIME_KEY, remote.updated_at);
        status = 'idle';
      } else if (remoteJSON !== localJSON) {
        pullSettled = true;
        await push(localJSON);
        return;
      } else {
        lastSyncedJSON = remoteJSON;
        status = 'idle';
      }
      pullSettled = true;
    } catch (e) {
      syncFailed(e, 'Sync failed.');
    }
  }

  $effect(() => {
    const json = canonicalFilterJSON(options.currentSettings());
    if (!email || !deviceToken || !pullSettled || json === lastSyncedJSON) return;
    const timer = setTimeout(() => {
      const latest = canonicalFilterJSON(options.currentSettings());
      if (latest === lastSyncedJSON) return;
      void push(latest);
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
    refreshFromStorage() {
      email = localStorage.getItem(EMAIL_SYNC_EMAIL_KEY) ?? '';
      deviceToken = localStorage.getItem(EMAIL_SYNC_DEVICE_TOKEN_KEY) ?? '';
      syncedAt = localStorage.getItem(EMAIL_SYNC_TIME_KEY) ?? '';
      lastSyncedJSON = '';
      pullSettled = false;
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
      pullSettled = false;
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
          console.error('mckinsey email sync disconnect failed:', e);
        }
      }
    },
  };
}
