import { spawn, spawnSync } from 'node:child_process';
import { chmod, copyFile, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { installGnomeShortcutRecovery } from './gnomeShortcutRecovery.js';

const helperSourcePath = fileURLToPath(new URL('./gnome-shortcut-recovery.py', import.meta.url));
const temporaryDirectories: string[] = [];

afterEach(async () => {
  await Promise.all(
    temporaryDirectories.splice(0).map((directory) => rm(directory, { recursive: true }))
  );
});

async function createTemporaryDirectory(): Promise<string> {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'vinkup-gnome-recovery-'));
  temporaryDirectories.push(directory);
  return directory;
}

async function createFakeGSettings(
  directory: string
): Promise<{ binPath: string; logPath: string }> {
  const binPath = path.join(directory, 'bin');
  const logPath = path.join(directory, 'gsettings.log');
  await mkdir(binPath);
  const executable = path.join(binPath, 'gsettings');
  await writeFile(executable, '#!/bin/sh\nprintf \'%s\\n\' "$*" >> "$VINKUP_GSETTINGS_LOG"\n');
  await chmod(executable, 0o755);
  return { binPath, logPath };
}

async function readProcessStartTime(processId: number): Promise<string> {
  for (let attempt = 0; attempt < 50; attempt += 1) {
    try {
      const stat = await readFile(`/proc/${processId}/stat`, 'utf8');
      const fieldsAfterCommand = stat
        .slice(stat.lastIndexOf(')') + 2)
        .trim()
        .split(/\s+/);
      const startTime = fieldsAfterCommand[19];
      if (startTime) return startTime;
    } catch {
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
  }
  throw new Error(`Could not read the start time for process ${processId}.`);
}

describe.skipIf(process.platform !== 'linux')('GNOME shortcut recovery installation', () => {
  it('installs an autostart recovery entry and launches a watchdog', async () => {
    const root = await createTemporaryDirectory();
    const userDataPath = path.join(root, 'user "data%');
    const configHome = path.join(root, 'config home');
    const launchWatchdog = vi.fn();

    await installGnomeShortcutRecovery(userDataPath, helperSourcePath, configHome, launchWatchdog);

    const helperPath = path.join(userDataPath, 'gnome-shortcut-recovery.py');
    const autostart = await readFile(
      path.join(configHome, 'autostart', 'vinkup-gnome-shortcut-recovery.desktop'),
      'utf8'
    );
    expect(await readFile(helperPath, 'utf8')).toContain('def watch_process');
    const escapedHelperPath = helperPath
      .replaceAll('\\', '\\\\')
      .replaceAll('"', '\\"')
      .replaceAll('`', '\\`')
      .replaceAll('$', '\\$')
      .replaceAll('%', '%%');
    expect(autostart).toContain(`Exec=/usr/bin/python3 "${escapedHelperPath}" --restore`);
    expect(launchWatchdog).toHaveBeenCalledWith(
      helperPath,
      process.pid,
      expect.stringMatching(/^\d+$/)
    );
  });

  it.skipIf(spawnSync('python3', ['--version']).status !== 0)(
    'restores saved bindings when the login recovery helper runs',
    async () => {
      const userDataPath = await createTemporaryDirectory();
      const helperPath = path.join(userDataPath, 'gnome-shortcut-recovery.py');
      const snapshotPath = path.join(userDataPath, 'gnome-shortcuts.json');
      const { binPath, logPath } = await createFakeGSettings(userDataPath);
      await copyFile(helperSourcePath, helperPath);
      await writeFile(
        snapshotPath,
        JSON.stringify({
          version: 1,
          bindings: [
            {
              schema: 'org.gnome.desktop.wm.keybindings',
              key: 'minimize',
              original: "['<Super>h']",
            },
          ],
        })
      );

      const result = spawnSync('python3', [helperPath, '--restore'], {
        encoding: 'utf8',
        env: {
          ...process.env,
          PATH: `${binPath}${path.delimiter}${process.env.PATH ?? ''}`,
          VINKUP_GSETTINGS_LOG: logPath,
        },
      });

      expect(result.status).toBe(0);
      expect(await readFile(logPath, 'utf8')).toContain(
        "set org.gnome.desktop.wm.keybindings minimize ['<Super>h']"
      );
      await expect(readFile(snapshotPath, 'utf8')).rejects.toMatchObject({ code: 'ENOENT' });
    }
  );

  it.skipIf(spawnSync('python3', ['--version']).status !== 0)(
    'restores the saved GNOME bindings after the watched app is force-killed',
    async () => {
      const userDataPath = await createTemporaryDirectory();
      const helperPath = path.join(userDataPath, 'gnome-shortcut-recovery.py');
      const snapshotPath = path.join(userDataPath, 'gnome-shortcuts.json');
      const { binPath, logPath } = await createFakeGSettings(userDataPath);
      await copyFile(helperSourcePath, helperPath);
      await writeFile(
        snapshotPath,
        JSON.stringify({
          version: 1,
          bindings: [
            {
              schema: 'org.gnome.desktop.wm.keybindings',
              key: 'minimize',
              original: "['<Super>h']",
            },
          ],
        })
      );

      const watchedProcess = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], {
        stdio: 'ignore',
      });
      if (!watchedProcess.pid) throw new Error('Could not start the test process.');
      const startTime = await readProcessStartTime(watchedProcess.pid);
      const watchdog = spawn(
        'python3',
        [helperPath, '--watch', String(watchedProcess.pid), startTime],
        {
          env: {
            ...process.env,
            PATH: `${binPath}${path.delimiter}${process.env.PATH ?? ''}`,
            VINKUP_GSETTINGS_LOG: logPath,
          },
          stdio: 'ignore',
        }
      );
      try {
        const watchdogExit = new Promise<void>((resolve, reject) => {
          const timeout = setTimeout(
            () => reject(new Error('Watchdog did not finish in time.')),
            5000
          );
          watchdog.once('error', (error) => {
            clearTimeout(timeout);
            reject(error);
          });
          watchdog.once('exit', (code) => {
            clearTimeout(timeout);
            if (code === 0) resolve();
            else reject(new Error(`Watchdog exited with status ${code}.`));
          });
        });
        watchedProcess.kill('SIGKILL');
        await watchdogExit;

        expect(await readFile(logPath, 'utf8')).toContain(
          "set org.gnome.desktop.wm.keybindings minimize ['<Super>h']"
        );
        await expect(readFile(snapshotPath, 'utf8')).rejects.toMatchObject({ code: 'ENOENT' });
      } finally {
        if (watchedProcess.exitCode === null) watchedProcess.kill('SIGKILL');
        if (watchdog.exitCode === null) watchdog.kill('SIGKILL');
      }
    }
  );
});
