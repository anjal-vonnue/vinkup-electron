import { spawn } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

const AUTOSTART_FILE = 'vinkup-gnome-shortcut-recovery.desktop';

type WatchdogLauncher = (helperPath: string, processId: number, startTime: string) => void;

export async function installGnomeShortcutRecovery(
  userDataPath: string,
  helperSourcePath: string,
  configHome = process.env.XDG_CONFIG_HOME || path.join(os.homedir(), '.config'),
  launchWatchdog: WatchdogLauncher = startWatchdog
): Promise<void> {
  await mkdir(userDataPath, { recursive: true, mode: 0o700 });
  const helperPath = path.join(userDataPath, 'gnome-shortcut-recovery.py');
  const helperContents = await readFile(helperSourcePath);
  await replaceFile(`${helperPath}.${process.pid}.tmp`, helperPath, helperContents, 0o700);

  const autostartPath = path.join(configHome, 'autostart', AUTOSTART_FILE);
  const autostartContents = [
    '[Desktop Entry]',
    'Type=Application',
    'Name=Vinkup shortcut recovery',
    'Comment=Restore GNOME shortcuts after an interrupted Vinkup session',
    `Exec=/usr/bin/python3 ${quoteDesktopExecArgument(helperPath)} --restore`,
    'X-GNOME-Autostart-enabled=true',
    'NoDisplay=true',
    '',
  ].join('\n');
  await mkdir(path.dirname(autostartPath), { recursive: true, mode: 0o700 });
  const existingAutostart = await readFile(autostartPath, 'utf8').catch(
    (error: NodeJS.ErrnoException) => {
      if (error.code === 'ENOENT') return null;
      throw error;
    }
  );
  if (existingAutostart !== autostartContents) {
    await replaceFile(
      `${autostartPath}.${process.pid}.tmp`,
      autostartPath,
      autostartContents,
      0o600
    );
  }

  launchWatchdog(helperPath, process.pid, getProcessStartTime(process.pid));
}

function quoteDesktopExecArgument(argument: string): string {
  const escaped = argument
    .replaceAll('\\', '\\\\')
    .replaceAll('"', '\\"')
    .replaceAll('`', '\\`')
    .replaceAll('$', '\\$')
    .replaceAll('%', '%%');
  return `"${escaped}"`;
}

async function replaceFile(
  temporaryPath: string,
  destinationPath: string,
  contents: string | Buffer,
  mode: number
): Promise<void> {
  await writeFile(temporaryPath, contents, { mode });
  await rename(temporaryPath, destinationPath);
}

function getProcessStartTime(processId: number): string {
  const stat = readFileSync(`/proc/${processId}/stat`, 'utf8');
  const fieldsAfterCommand = stat
    .slice(stat.lastIndexOf(')') + 2)
    .trim()
    .split(/\s+/);
  const startTime = fieldsAfterCommand[19];
  if (!startTime) throw new Error(`Could not read the start time for process ${processId}.`);
  return startTime;
}

function startWatchdog(helperPath: string, processId: number, startTime: string): void {
  const watchdog = spawn('python3', [helperPath, '--watch', String(processId), startTime], {
    detached: true,
    stdio: 'ignore',
  });
  watchdog.once('error', (error) => {
    console.error('[desktop] Failed to start GNOME shortcut recovery watchdog', error);
  });
  watchdog.unref();
}
