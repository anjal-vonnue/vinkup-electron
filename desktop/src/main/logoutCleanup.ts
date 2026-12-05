/** One cleanup job: `name` finishes the sentence "Could not …" in the log. */
export type LogoutCleanupStep = {
  name: string;
  run: () => void | Promise<void>;
};

/**
 * Logout on a shared computer: removes what the signed-in person left on this machine,
 * then signs out. Every step runs even when an earlier one fails, failures are logged,
 * and the sign-out always happens.
 */
export async function logoutAndClearLocalData(
  steps: LogoutCleanupStep[],
  logout: () => Promise<void>,
  logger: Pick<Console, 'error'> = console
): Promise<void> {
  for (const step of steps) {
    try {
      await step.run();
    } catch (error) {
      logger.error(`[logout] Could not ${step.name}`, error);
    }
  }
  await logout();
}
