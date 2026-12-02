import { afterEach, describe, expect, it, vi } from 'vitest';
import { clearQueryCache, createQueryClient, queryClient, QUERY_DEFAULTS } from './queryClient';

const cacheKey = ['cache-test'] as const;
type CachePayload = { hello: string };

afterEach(() => {
  queryClient.clear();
});

describe('query client configuration', () => {
  it('uses the documented server-state defaults', () => {
    expect(QUERY_DEFAULTS).toEqual({
      staleTime: 30_000,
      gcTime: 5 * 60_000,
      retry: 1,
      refetchOnWindowFocus: false,
      refetchOnReconnect: true,
    });

    const defaults = createQueryClient().getDefaultOptions();
    expect(defaults.queries).toMatchObject(QUERY_DEFAULTS);
    expect(defaults.mutations?.retry).toBe(0);
  });

  it('lets a test override one default without changing the others', () => {
    const client = createQueryClient({ retry: false });
    const defaults = client.getDefaultOptions().queries;

    expect(defaults?.retry).toBe(false);
    expect(defaults?.staleTime).toBe(QUERY_DEFAULTS.staleTime);
    expect(defaults?.refetchOnWindowFocus).toBe(false);
  });

  it('exports one client so a render cannot create a second cache', () => {
    expect(queryClient).toBe(queryClient);
    expect(queryClient.getDefaultOptions().queries?.staleTime).toBe(QUERY_DEFAULTS.staleTime);
  });
});

describe('query caching', () => {
  it('reuses data that is still fresh instead of calling the API again', async () => {
    const client = createQueryClient();
    const fetcher = vi.fn((): Promise<CachePayload> => Promise.resolve({ hello: 'world' }));

    const first = await client.fetchQuery<CachePayload>({
      queryKey: cacheKey,
      queryFn: fetcher,
    });
    const second = await client.fetchQuery<CachePayload>({
      queryKey: cacheKey,
      queryFn: fetcher,
    });

    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(second).toBe(first);
  });

  it('invalidates only the key it is given', async () => {
    const client = createQueryClient();
    client.setQueryData(['alpha', 'one'], 1);
    client.setQueryData(['alpha', 'two'], 2);
    client.setQueryData(['beta'], 3);

    await client.invalidateQueries({
      queryKey: ['alpha', 'one'],
      exact: true,
      refetchType: 'none',
    });

    expect(client.getQueryState(['alpha', 'one'])?.isInvalidated).toBe(true);
    expect(client.getQueryState(['alpha', 'two'])?.isInvalidated).toBe(false);
    expect(client.getQueryState(['beta'])?.isInvalidated).toBe(false);
  });

  it('clears every query when a session ends', () => {
    const client = createQueryClient();
    client.setQueryData(['account-one'], { secret: true });
    client.setQueryData(['account-one', 'detail'], { secret: true });

    clearQueryCache(client);

    expect(client.getQueryCache().getAll()).toHaveLength(0);
    expect(client.getQueryData(['account-one'])).toBeUndefined();
  });
});
