import { describe, expect, it, vi } from 'vitest';

const { fromPartition, resourcesSession } = vi.hoisted(() => {
  const resourcesSession = {
    clearStorageData: vi.fn(() => Promise.resolve()),
    clearCache: vi.fn(() => Promise.resolve()),
  };
  return { resourcesSession, fromPartition: vi.fn(() => resourcesSession) };
});

vi.mock('electron', () => ({
  app: { userAgentFallback: '' },
  session: { fromPartition },
  WebContentsView: vi.fn(),
}));

import { clearResourcesBrowsingData } from './browser';

describe('clearResourcesBrowsingData', () => {
  it("clears the Resources partition's cookies, storage and cache", async () => {
    await clearResourcesBrowsingData();

    expect(fromPartition).toHaveBeenCalledWith('persist:vinkup-resources');
    // No options: every kind of storage, cookies included.
    expect(resourcesSession.clearStorageData).toHaveBeenCalledWith();
    expect(resourcesSession.clearCache).toHaveBeenCalledOnce();
  });
});
