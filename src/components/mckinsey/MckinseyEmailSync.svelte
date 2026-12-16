<script lang="ts">
  import Popup from '../Popup.svelte';
  import { looksLikeEmail } from './emailSyncUtils';

  interface Props {
    email: string;
    connected: boolean;
    syncedAt: string;
    status: 'idle' | 'syncing' | 'error';
    error: string;
    onRequestConfirmation: (email: string) => Promise<void>;
    onDisconnect: () => Promise<void>;
  }

  let { email, connected, syncedAt, status, error, onRequestConfirmation, onDisconnect }: Props =
    $props();

  let open = $state(false);
  let emailInput = $state('');
  let busy = $state(false);
  let localError = $state('');
  let sentTo = $state('');

  const shownError = $derived(localError || error);

  function close() {
    open = false;
    localError = '';
    sentTo = '';
    emailInput = '';
  }

  function formatSyncedAt(iso: string): string {
    const date = new Date(iso);
    if (Number.isNaN(date.getTime())) return iso;
    return date.toLocaleDateString('en-US', {
      month: 'short',
      day: 'numeric',
      year: 'numeric',
      hour: 'numeric',
      minute: '2-digit',
    });
  }

  async function submit(event: Event) {
    event.preventDefault();
    const trimmed = emailInput.trim();
    if (!looksLikeEmail(trimmed)) {
      localError = "That doesn't look like an email address.";
      return;
    }
    busy = true;
    localError = '';
    try {
      await onRequestConfirmation(trimmed);
      sentTo = trimmed;
      emailInput = '';
    } catch (e) {
      localError = e instanceof Error ? e.message : 'Something went wrong. Try again.';
    } finally {
      busy = false;
    }
  }

  async function disconnect() {
    busy = true;
    try {
      await onDisconnect();
      close();
    } finally {
      busy = false;
    }
  }
</script>

<span class="sync-wrap">
  <button
    type="button"
    class="sync-btn"
    class:sync-btn--on={connected}
    aria-haspopup="dialog"
    aria-expanded={open}
    onclick={() => (open ? close() : (open = true))}
  >
    Sync{connected ? ' · on' : ''}
  </button>

  <Popup {open} title="Sync across devices" onClose={close}>
    <div class="sync-body">
      {#if connected}
        <p class="sync-text">This browser is synced as <strong>{email}</strong>.</p>
        <p class="sync-meta">
          {#if status === 'syncing'}
            Syncing…
          {:else if syncedAt}
            Last synced {formatSyncedAt(syncedAt)}
          {/if}
        </p>
        <p class="sync-text">
          To sync another device, open this page there, enter the same email, and confirm the link
          from your mailbox on that device.
        </p>
        <div class="sync-actions">
          <button type="button" class="pill" onclick={disconnect} disabled={busy}>
            Disconnect this browser
          </button>
        </div>
      {:else if sentTo}
        <p class="sync-text">
          If <strong>{sentTo}</strong> can sync, a confirmation link is on its way. Open the email on
          whichever device you want to sync and click the link there.
        </p>
        <p class="sync-meta">
          The link works once and expires in 24 hours. A new confirmation email for the same address
          only goes out once every 10 minutes, so check your spam folder before requesting another.
          Until confirmed, this browser only stores your choices locally.
        </p>
        <div class="sync-actions">
          <button type="button" class="pill" onclick={close}>Done</button>
        </div>
      {:else}
        <p class="sync-text">
          Optional. Enter your email to sync excluded sections and title keywords across your
          devices. Every other section stays. Confirm the link from your mailbox to turn sync on for
          that browser. Without an email, your choices stay on this device only.
        </p>
        <form class="sync-join" onsubmit={submit}>
          <label class="sr-only" for="mckinsey-sync-email">Email</label>
          <input
            id="mckinsey-sync-email"
            class="search-input"
            type="email"
            name="email"
            autocomplete="email"
            maxlength="254"
            placeholder="you@example.com"
            bind:value={emailInput}
            disabled={busy}
          />
          <button type="submit" class="pill" disabled={busy || !emailInput.trim()}>
            {busy ? 'Sending…' : 'Send confirmation link'}
          </button>
        </form>
        <p class="sync-meta">
          A new confirmation email for the same address only goes out once every 10 minutes.
        </p>
        <p class="sync-meta">
          Typing someone else's email never reveals or changes their saved filters. Only the browser
          that opens the confirmation link gains access.
        </p>
      {/if}

      {#if shownError}
        <p class="sync-error" role="alert">{shownError}</p>
      {/if}
    </div>
  </Popup>
</span>

<style>
  .sync-wrap {
    position: relative;
    display: inline-block;
  }

  .sync-btn {
    font-family: inherit;
    font-size: var(--fs-xs);
    line-height: 1.5;
    color: var(--text-light);
    background: none;
    border: 1px solid var(--border);
    border-radius: var(--radius-sm);
    padding: 0.1em 0.4em;
    margin-left: 0.3em;
    cursor: pointer;
    white-space: nowrap;
  }

  .sync-btn:hover {
    border-color: rgba(0, 0, 0, 0.25);
    color: var(--text);
  }

  .sync-btn--on {
    color: var(--color-visual);
    border-color: var(--color-visual);
  }

  .sync-body {
    display: flex;
    flex-direction: column;
    gap: var(--space-xs);
    font-size: var(--fs-xs);
    line-height: 1.5;
  }

  .sync-text,
  .sync-meta {
    margin: 0;
    color: var(--text-light);
  }

  .sync-actions {
    display: flex;
    flex-wrap: wrap;
    gap: 0.3rem;
  }

  .sync-join {
    display: flex;
    flex-direction: column;
    gap: 0.3rem;
  }

  .sync-error {
    margin: 0;
    color: var(--color-pm);
  }
</style>
