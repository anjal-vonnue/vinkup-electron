/* eslint-disable react-refresh/only-export-components */
import type { ReactElement, ReactNode } from 'react';
import { QueryClientProvider } from '@tanstack/react-query';
import { render, type RenderOptions } from '@testing-library/react';
import { createQueryClient } from '../lib/queryClient';

/**
 * A fresh client for each test. Retries are off so a rejection surfaces on the
 * first attempt instead of making the test wait for the production retry delay.
 */
export function createTestQueryClient() {
  return createQueryClient({ retry: false });
}

export function QueryClientWrapper({
  client,
  children,
}: {
  client: ReturnType<typeof createTestQueryClient>;
  children: ReactNode;
}) {
  return <QueryClientProvider client={client}>{children}</QueryClientProvider>;
}

/**
 * Renders `ui` inside a brand-new QueryClient.
 *
 * Returns the client too, so a test can inspect or seed the cache and assert how
 * a mutation or realtime event invalidated it.
 */
export function renderWithQueryClient(
  ui: ReactElement,
  options: Omit<RenderOptions, 'wrapper'> = {}
) {
  const queryClient = createTestQueryClient();
  const result = render(
    <QueryClientProvider client={queryClient}>{ui}</QueryClientProvider>,
    options
  );
  return { ...result, queryClient };
}
