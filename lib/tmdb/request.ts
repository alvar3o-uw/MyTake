import "server-only";

export class TmdbError extends Error {
  readonly digest: string;

  constructor(readonly code: "not-found" | "unavailable") {
    super(code === "not-found" ? "TMDB title not found" : "TMDB unavailable", { cause: undefined });
    this.name = "TmdbError";
    this.digest = `MYTAKE_TMDB_${code}`;
  }
}

type RequestOptions = {
  path: string;
  params: Record<string, string>;
  title?: boolean;
};

export type LibraryLookup = { signal: AbortSignal; onStart: () => void };

type RequestState = {
  starts: number[];
  queue: {
    start: () => Promise<unknown>;
    resolve: (body: unknown) => void;
    reject: (error: TmdbError) => void;
    lookup?: LibraryLookup;
  }[];
  active: number;
  wakeup?: ReturnType<typeof setTimeout>;
  pausedUntil: number;
};

// Turbopack can load this module separately for route handlers and Server Components.
// Share timestamps and the queue across those bundles for the life of the clock.
const server = globalThis as typeof globalThis & { myTakeTmdbRequests?: WeakMap<Performance, RequestState> };
const requestStates = (server.myTakeTmdbRequests ??= new WeakMap());

function drainLibraryQueue(state: RequestState) {
  clearTimeout(state.wakeup);
  state.wakeup = undefined;

  const { starts, queue } = state;
  const now = performance.now();
  if (now < state.pausedUntil) {
    for (const task of queue.splice(0)) task.reject(new TmdbError("unavailable"));
    return;
  }

  while (starts.length && starts[0] <= now - 1000) starts.shift();
  while (queue.length && state.active < 8 && starts.length < 20) {
    const task = queue.shift()!;
    if (task.lookup?.signal.aborted) {
      task.reject(new TmdbError("unavailable"));
      continue;
    }
    task.lookup?.onStart();
    state.active++;
    starts.push(performance.now());
    void task.start().then(task.resolve, task.reject).finally(() => {
      state.active--;
      drainLibraryQueue(state);
    });
  }

  if (queue.length && state.active < 8) {
    state.wakeup = setTimeout(drainLibraryQueue, starts[0] + 1000 - performance.now(), state);
  }
}

function pauseRequests(state: RequestState, retryAfter: string | null) {
  const value = retryAfter?.trim() ?? "";
  const delay = /^\d+$/.test(value) ? Number(value) * 1000 : Date.parse(value) - Date.now();
  state.pausedUntil = Math.max(state.pausedUntil, performance.now() + (Number.isFinite(delay) ? Math.max(0, delay) : 10000));
  drainLibraryQueue(state);
}

async function fetchTmdb({ path, params, title }: RequestOptions, state: RequestState): Promise<unknown> {
  const token = process.env.TMDB_READ_ACCESS_TOKEN;
  if (!token || performance.now() < state.pausedUntil) throw new TmdbError("unavailable");

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 5000);
  try {
    console.info(`TMDB GET ${path}`);
    const response = await fetch(`https://api.themoviedb.org${path}?${new URLSearchParams(params)}`, {
      headers: { Authorization: `Bearer ${token}` },
      signal: controller.signal,
      redirect: "error",
      cache: "no-store",
    });
    if (!response.ok) {
      if (response.status === 429) pauseRequests(state, response.headers.get("Retry-After"));
      void response.body?.cancel().catch(() => {});
      throw new TmdbError(response.status === 404 && title ? "not-found" : "unavailable");
    }
    return await response.json();
  } catch (error) {
    if (error instanceof TmdbError) throw error;
    throw new TmdbError("unavailable");
  } finally {
    clearTimeout(timeout);
  }
}

export function requestTmdb(
  options: RequestOptions,
  priority: "library" | "interactive" = "interactive",
  lookup?: LibraryLookup,
) {
  let state = requestStates.get(performance);
  if (!state) {
    state = { starts: [], queue: [], active: 0, pausedUntil: 0 };
    requestStates.set(performance, state);
  }
  if (priority === "interactive") return fetchTmdb(options, state);
  const requestState = state;
  return new Promise<unknown>((resolve, reject) => {
    requestState.queue.push({ start: () => fetchTmdb(options, requestState), resolve, reject, lookup });
    drainLibraryQueue(requestState);
  });
}
