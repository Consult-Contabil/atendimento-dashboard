const officeParts = new Intl.DateTimeFormat('en-GB', {
  timeZone: 'America/Sao_Paulo',
  weekday: 'short',
  hour: '2-digit',
  minute: '2-digit',
  hourCycle: 'h23'
});

const BUSINESS_DAYS = new Set(['Mon', 'Tue', 'Wed', 'Thu', 'Fri']);
const MAX_BACKOFF_MS = 15 * 60_000;
const TOKEN_WATCH_INTERVAL_MS = 30_000;

export function isBusinessHours(timestamp = Date.now()) {
  const parts = Object.fromEntries(officeParts.formatToParts(timestamp).map(p => [p.type, p.value]));
  if (!BUSINESS_DAYS.has(parts.weekday)) return false;
  const minutes = Number(parts.hour) * 60 + Number(parts.minute);
  return minutes >= 7 * 60 + 30 && minutes < 17 * 60 + 30;
}

export function createSnapshotPoller({
  client,
  reader,
  pollBusinessMs = 120_000,
  pollOffhoursMs = 900_000,
  now = () => Date.now(),
  setTimeoutFn = setTimeout,
  clearTimeoutFn = clearTimeout,
  logger = console
}) {
  let snapshot = null;
  let publishedAt = null;
  let stale = false;
  let consecutiveErrors = 0;
  let lastErrorCode = null;
  let lastPollAt = null;
  let nextPollAt = null;
  let inFlight = null;
  let pollTimer = null;
  let tokenWatchTimer = null;
  let running = false;

  function currentBaseIntervalMs() {
    return isBusinessHours(now()) ? pollBusinessMs : pollOffhoursMs;
  }

  function nextDelayMs() {
    const baseMs = currentBaseIntervalMs();
    if (consecutiveErrors <= 0) return baseMs;
    const expDelay = baseMs * Math.pow(2, consecutiveErrors - 1);
    return Math.min(MAX_BACKOFF_MS, expDelay);
  }

  function clearTimers() {
    if (pollTimer !== null) {
      clearTimeoutFn(pollTimer);
      pollTimer = null;
    }
    if (tokenWatchTimer !== null) {
      clearTimeoutFn(tokenWatchTimer);
      tokenWatchTimer = null;
    }
  }

  function scheduleTokenWatch() {
    if (!running) return;
    if (tokenWatchTimer !== null) {
      clearTimeoutFn(tokenWatchTimer);
      tokenWatchTimer = null;
    }
    if (consecutiveErrors === 0) return;

    tokenWatchTimer = setTimeoutFn(async () => {
      tokenWatchTimer = null;
      if (!running || consecutiveErrors === 0) return;
      try {
        if (await client.hasTokenFileChangedSinceFailure?.()) {
          await pollOnce();
          scheduleNext();
          return;
        }
      } catch {
        // Ignore watch errors and try again on next tick.
      }
      scheduleTokenWatch();
    }, TOKEN_WATCH_INTERVAL_MS);
    tokenWatchTimer.unref?.();
  }

  function scheduleNext() {
    if (!running) return;
    clearTimers();
    const delay = nextDelayMs();
    nextPollAt = now() + delay;
    pollTimer = setTimeoutFn(async () => {
      pollTimer = null;
      if (!running) return;
      await pollOnce();
      scheduleNext();
    }, delay);
    pollTimer.unref?.();
    scheduleTokenWatch();
  }

  async function pollOnce() {
    if (inFlight) return inFlight;

    inFlight = (async () => {
      const startedAt = now();
      lastPollAt = startedAt;
      try {
        const nextSnapshot = await reader(path => client.get(path), startedAt);
        snapshot = nextSnapshot;
        publishedAt = now();
        stale = false;
        consecutiveErrors = 0;
        lastErrorCode = null;
        return {ok: true};
      } catch (error) {
        consecutiveErrors += 1;
        if (snapshot !== null) stale = true;
        lastErrorCode =
          typeof error?.code === 'string' && error.code
            ? error.code
            : Number.isInteger(error?.status)
              ? `http_${error.status}`
              : 'poll_error';
        logger.error?.(
          `[poller] falha na coleta (${lastErrorCode}, tentativa #${consecutiveErrors}): ${error?.message || 'erro desconhecido'}`
        );
        return {ok: false, errorCode: lastErrorCode};
      }
    })().finally(() => {
      inFlight = null;
    });

    return inFlight;
  }

  function start() {
    if (running) return;
    running = true;
    void pollOnce().finally(() => {
      if (running) scheduleNext();
    });
  }

  function stop() {
    running = false;
    nextPollAt = null;
    clearTimers();
  }

  function getSnapshotPayload() {
    const pollIntervalMs = currentBaseIntervalMs();
    const staleAfterMs = Math.max(pollIntervalMs * 2 + 60_000, 5 * 60_000);
    return {
      ready: snapshot !== null,
      publishedAt,
      snapshot,
      pollIntervalMs,
      staleAfterMs,
      stale
    };
  }

  function getHealthPayload() {
    return {
      ok: true,
      hasSnapshot: snapshot !== null,
      publishedAt,
      stale,
      consecutiveErrors,
      lastErrorCode,
      pollIntervalMs: currentBaseIntervalMs(),
      lastPollAt,
      nextPollAt
    };
  }

  return {
    start,
    stop,
    pollOnce,
    getSnapshotPayload,
    getHealthPayload
  };
}
