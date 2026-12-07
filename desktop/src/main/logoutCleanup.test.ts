import { describe, expect, it, vi } from 'vitest';
import { logoutAndClearLocalData } from './logoutCleanup';

function setup() {
  const calls: string[] = [];
  const step = (name: string, run: () => void | Promise<void> = () => undefined) => ({
    name,
    run: vi.fn(async () => {
      calls.push(name);
      await run();
    }),
  });
  const logout = vi.fn(() => {
    calls.push('logout');
    return Promise.resolve();
  });
  const logger = { error: vi.fn() };
  return { calls, step, logout, logger };
}

describe('logoutAndClearLocalData', () => {
  it('runs every cleanup step in order, then signs out', async () => {
    const { calls, step, logout, logger } = setup();
    const steps = [
      step('close the Resources browsers'),
      step('delete the task workspaces'),
      step('reset the practice databases'),
      step('clear the Resources browser data'),
    ];

    await logoutAndClearLocalData(steps, logout, logger);

    expect(calls).toEqual([
      'close the Resources browsers',
      'delete the task workspaces',
      'reset the practice databases',
      'clear the Resources browser data',
      'logout',
    ]);
    expect(logger.error).not.toHaveBeenCalled();
  });

  it('still runs the other steps and signs out when a step throws, and logs the error', async () => {
    const { calls, step, logout, logger } = setup();
    const failure = new Error('disk is busy');
    const steps = [
      step('delete the task workspaces', () => {
        throw failure;
      }),
      step('reset the practice databases', () => Promise.reject(new Error('server stopped'))),
      step('clear the Resources browser data'),
    ];

    await logoutAndClearLocalData(steps, logout, logger);

    expect(calls).toEqual([
      'delete the task workspaces',
      'reset the practice databases',
      'clear the Resources browser data',
      'logout',
    ]);
    expect(logger.error).toHaveBeenCalledWith(
      '[logout] Could not delete the task workspaces',
      failure
    );
    expect(logger.error).toHaveBeenCalledWith(
      '[logout] Could not reset the practice databases',
      expect.any(Error)
    );
    expect(logout).toHaveBeenCalledOnce();
  });

  it('passes a sign-out failure on to the caller', async () => {
    const { step, logger } = setup();
    const logout = vi.fn(() => Promise.reject(new Error('storage locked')));

    await expect(
      logoutAndClearLocalData([step('delete the task workspaces')], logout, logger)
    ).rejects.toThrow('storage locked');
  });
});
