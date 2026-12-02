import { QueryClient } from '@tanstack/react-query';

/**
 * Shared defaults for every server-state query in Vinkup.
 *
 * - `staleTime` keeps data fresh for 30s so navigating back to a page does not
 *   immediately repeat the request.
 * - `gcTime` keeps unused data for 5 minutes, long enough for quick back-and-forth
 *   navigation but short enough that stale account data does not linger.
 * - `retry: 1` gives a transient network failure one more chance. Queries that
 *   already expose a manual "Try again" button can override this per query.
 * - Window focus refetching is off by default: the Electron app is long-lived and
 *   SSE already pushes changes. Reconnecting still revalidates because a dropped
 *   connection may have missed events.
 */
export const QUERY_DEFAULTS = {
  staleTime: 30_000,
  gcTime: 5 * 60_000,
  retry: 1,
  refetchOnWindowFocus: false,
  refetchOnReconnect: true,
} as const;

export type QueryClientOptions = {
  staleTime?: number;
  gcTime?: number;
  retry?: number | boolean;
  refetchOnWindowFocus?: boolean;
  refetchOnReconnect?: boolean;
};

/** Creates a client with the Vinkup defaults. Tests use this to get an isolated cache. */
export function createQueryClient(overrides: QueryClientOptions = {}): QueryClient {
  return new QueryClient({
    defaultOptions: {
      queries: {
        ...QUERY_DEFAULTS,
        ...overrides,
      },
      mutations: {
        retry: 0,
      },
    },
  });
}

/**
 * The one client used by the application. It must never be recreated while the app
 * is rendering, otherwise every render would lose the cache.
 */
export const queryClient = createQueryClient();

/**
 * Removes every query and mutation from the cache.
 *
 * Called by the auth flow when a session ends or a different account signs in, so
 * one account can never read data cached for another. Role-specific query keys are
 * still namespaced, but clearing is the only safe guarantee on account changes.
 */
export function clearQueryCache(client: QueryClient = queryClient): void {
  client.clear();
}
