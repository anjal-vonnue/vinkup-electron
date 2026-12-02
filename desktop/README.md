# Desktop (Electron)

Electron shell for Vinkup. Linux is the only supported target for now, and the
desktop build ships the **student** experience first.

The renderer is the existing Vite app, served over `http://127.0.0.1:43110`
instead of `file://` so that cookies, `localStorage` and IndexedDB keep
working.

## Layout

```
desktop/
  resources/resources-allowlist.json  Bundled approved-site list
  src/main/config.ts    App name, API URL, desktop port, frontend directory
  src/main/server.ts    Local static server + /api proxy
  src/main/index.ts     Window, menu, IPC handlers, security defaults
  src/main/workspace/   Host task workspaces: files, preview server, PTY, runs
  src/main/resources/   Allowlist validation + embedded Resources browser
  src/preload/index.ts  contextBridge surface (window.desktop)
  scripts/build.mjs     esbuild bundle for main + preload
  scripts/run-electron.mjs  dev/production launcher (XWayland on Wayland)
  scripts/after-pack.mjs    packaged launcher wrapper (XWayland on Wayland)
```

## Development

```bash
npm run dev:desktop
```

This starts Vite on port `5173` and then launches Electron. Closing either one
stops both. Electron loads `http://localhost:5173` so frontend changes hot-reload.
On multi-display setups, other displays are covered while the app is running.
Press `Ctrl+Alt+Shift+M` to move the fullscreen app to the next display;
moving the app away from focus opens a return-or-exit alert on every display.
Screen protection is enabled for trainee sessions and disabled for authenticated
mentor/manager staff sessions. The main process bases this on the authenticated
user's role; staff can use a normal window without display covers or focus
alerts. In GNOME sessions, 22 bindings are temporarily removed from GNOME
keybinding settings while a trainee is authenticated: Super+Arrow (all four
directions), Super+H, Super+D, Super+P, Super+KP_1–9, Alt+Space,
Alt+F5/F6/F10, F1 and Super+F1. Extension-defined bindings are included. This
affects other applications in that same desktop session until the trainee logs
out or VinkUp exits. The original bindings are saved and restored on logout/exit.
On GNOME, a background watchdog restores them if VinkUp is abruptly terminated,
and a login helper retries restoration after a system restart or power loss.
Recovery requires the saved state file to remain available in Vinkup's user data;
helper failures are recorded in `gnome-shortcut-recovery.log` there.
Display covers and focus alerts are paused while Google sign-in is active in the
system browser, then restored when sign-in completes or fails.
The certificate page saves PDFs directly to the Downloads folder, falling back
to Documents/VinkUp Certificates and then VinkUp app data if needed. Existing
files are preserved and duplicate names receive a numbered suffix. This avoids
opening a native print/save dialog, so focus protection remains active.

To temporarily disable display covers, focus alerts and fullscreen protection
for a developer run, add `VINKUP_DISABLE_SCREEN_PROTECTION=true` to
`desktop/.env.local` and restart Electron. GNOME shortcut removal is still
applied to authenticated trainees. The setting is read only by the desktop main
process and is not exposed to the renderer. Protection is enabled by default:
the value is trimmed and lower-cased, `true` disables it, `false`/blank/unset
keeps it enabled, and any other value fails at startup.

If you want to run them separately (for example, to restart only the shell):

```bash
npm run dev:frontend
npm run dev -w desktop
```

In development, Electron loads Vite directly. In production it loads the local
server that serves `frontend/dist`, so the frontend must be built before
`npm run start:desktop`. `npm run dist:desktop` builds it automatically.

Authentication uses the system browser and the backend's Google OAuth client. The
main process creates a PKCE transaction, opens Google in the system browser,
receives a one-time handoff code on a loopback listener, and exchanges it for a
short-lived access cookie plus an OS-encrypted refresh token. The renderer never
sees a token. See [docs/authentication.md](../docs/authentication.md) for the
flow, Google Cloud setup and security model.

For frontend-only UI work you can still use mock mode in
`frontend/.env.local`:

```bash
VITE_USE_MOCKS=true
```

## Resources browser

The Resources tab opens an embedded browser layered over the renderer. It is a
`WebContentsView`, not an `<iframe>`, because most documentation sites send
`X-Frame-Options` headers that prevent framing.

The allowlist lives in `resources/resources-allowlist.json` and is enforced in
the main process. Sites are grouped into categories for the Resources start page
(HTML, CSS, JavaScript, TypeScript, React, backend, testing, Git and practice).
The same site can appear in more than one category; navigation checks use the
deduplicated union of every category. A top-level `descriptions` map gives each
host a one-line summary on its card; keys must be approved hosts.

- every address-bar entry is resolved and checked there;
- links, server redirects, `target="_blank"` popups and in-page navigations are
  checked before they run;
- the embedded session denies all permission requests and downloads;
- subdomains of an approved host are allowed (`docs.github.com` covers
  `docs.github.com` and any deeper subdomain), but look-alike domains are not.

Only web addresses can be entered; there is no search box. Text that is not an
address is rejected, so students use the approved sites directly.

### Local dev pages

Loopback addresses are allowed, but only on ports the app itself serves: the
backend (`VINKUP_API_URL`, when it points at this machine), the Vite dev server,
Prisma Studio (`5555`) and any dev server a task workspace starts. The main
process polls the fixed ports and adds/removes workspace ports from
`server-ready` / `server-closed`, so a stopped service cannot be opened.
`localhost:PORT`, `127.0.0.1:PORT` and `[::1]:PORT` all work; any other local
port is blocked. The main Resources page shows "This local server is not
available"; the secondary overlay shows
`<host> is not available. Start the backend, React app or Prisma Studio, then try again.`
There is no mentor approval path for another program's port.

### Page tools

- **Find in page** — `Ctrl+F`, `Enter` for the next match, `Shift+Enter` for the
  previous one, `Esc` to close. Match counts come from `found-in-page`.
- **Shortcuts** — `Ctrl+L` address bar, `Alt+←/→` back/forward, `Ctrl+R`/`F5`
  reload, `Esc` stop loading or close the find bar.
- **Zoom** — `Ctrl++`, `Ctrl+-` and `Ctrl+0`, clamped to three steps either side
  of 100%. Chromium remembers the level per site.
- **Resume reading** — the last page that opened is stored in `localStorage`
  (`vinkup.resources.lastPage`) and offered on the start page.
- **Blocked and error panels** — show the full address with copy actions, and
  distinguish offline, unreachable and refused connections. The heading receives
  focus and an `aria-live` region announces navigation changes.

The app also tries to fetch a newer copy from `VINKUP_API_URL` +
`/api/resources/allowlist` at startup, validates it, and caches it in `userData`.
No backend route is mounted at that default path today, so the fetch fails
silently and the bundled or cached list is used. A failed fetch or an invalid
file is always ignored, so the list works offline. To point at a different
centrally hosted file, set `VINKUP_RESOURCES_ALLOWLIST_URL`; set it to an empty
string to disable remote updates.

## Workspace terminal prompt

Task folders live under the app's data directory, so the shell's default prompt
would print a long internal path. Each PTY starts with a generated startup file
in `<workspace>/.vinkup/shell/` that sources the trainee's own configuration and
then replaces only the prompt with a purple `vinkup$`. The label uses 256-colour
99, a mid-tone purple that stays readable on both the light and dark terminal
backgrounds:

- bash starts with `--rcfile` and sources `~/.bashrc`;
- zsh runs with `ZDOTDIR` set to that folder; the generated `.zshenv`/`.zshrc`
  source the real ones before setting `PROMPT`, `RPROMPT` and `PROMPT_COMMAND`;
- other shells keep their normal prompt.

`cd` and `pushd` are wrapped so the task folder is the limit: subfolders work,
while `cd ..` at the root, `cd /`, and symlinks that lead outside are refused.
A prompt hook (`PROMPT_COMMAND` in bash, `precmd` in zsh) also returns the shell
to the root if a command bypasses the wrapper with `builtin cd`. This is a
navigation guard, not a filesystem sandbox: commands can still read absolute
paths and can start subshells elsewhere.

The folder is ignored by the editor and the file watcher, and it is recreated
when a terminal opens, so nothing extra reaches the task or the backend.

## Production-like run

```bash
npm run build -w frontend
npm run start:desktop
```

This serves `frontend/dist` from the local server and loads it in Electron.

## PostgreSQL and Prisma tasks

The PostgreSQL and Prisma courses use PostgreSQL installed on this machine, not a
WebAssembly database. The workspace manager (`src/main/workspace/postgres.ts`)
finds `psql` on the login-shell PATH, verifies the server, and passes
`DATABASE_URL` / `VINKUP_TEST_DATABASE_URL` to `npm install`, Run and every
terminal. Databases are kept when a task closes, because later tasks continue
from them.

- **PostgreSQL days 1–5** run in the workspace terminal (`runtime: node`, no run
  command) and use one database, `support_tickets`. The trainee creates it with
  `createdb` on day 1, so the manager does not create it. Day 6 is a `pg`
  project; for that task the manager creates `support_tickets` and
  `support_tickets_test` first.
- **Prisma** creates `vinkup_prisma` and `vinkup_prisma_test` for every task.

Requirements: PostgreSQL 16 or newer, running, with a role allowed to create
databases (`createdb`, `prisma migrate dev`'s shadow database). By default the
app connects over the Unix socket with peer authentication; set
`VINKUP_DATABASE_URL` for a TCP server or a password. Opening one of these tasks
fails with an actionable message when the machine is not ready. See
`docs/postgresql-in-the-workspace.md` and `docs/prisma-in-the-workspace.md`.

## Checks

```bash
npm run typecheck -w desktop
npm run lint
```

## Packaging (Linux)

```bash
npm run dist:desktop
```

This builds the frontend first, then produces an AppImage and a `.deb` in
`desktop/release/`. Ensure `desktop/build/icon.png` (512×512) is present; it is
already tracked in the repository.

## Environment variables

| Variable                           | Default                                | Purpose                                                                                                                                 |
| ---------------------------------- | -------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------- |
| `VINKUP_API_URL`                   | `https://vinkup-electron.onrender.com` | Backend the `/api` proxy and desktop sign-in use. Defaults to `http://localhost:3000` when `NODE_ENV=development`.                      |
| `VINKUP_DESKTOP_PORT`              | `43110`                                | Local renderer port. Changing it changes the renderer origin, which clears stored state.                                                |
| `VINKUP_DATABASE_URL`              | local socket, peer auth                | PostgreSQL URL for the PostgreSQL and Prisma courses. One database per course (`support_tickets`, `vinkup_prisma`) plus a `_test` one.  |
| `VINKUP_DISABLE_SCREEN_PROTECTION` | `false`                                | Set to `true` to disable screen protection. Loaded from `desktop/.env.local` in development; packaged runs use the process environment. |
| `NODE_ENV`                         | unset                                  | `development` loads the Vite dev server and enables DevTools.                                                                           |
| `VINKUP_OZONE_PLATFORM`            | unset                                  | Set to `wayland` to use native Wayland instead of XWayland on Linux.                                                                    |
| `VINKUP_RESOURCES_ALLOWLIST_URL`   | API URL + `/api/resources/allowlist`   | Centrally hosted Resources allowlist JSON; the default path has no backend route today. An empty string disables remote updates.        |

## Linux troubleshooting

### Missing close/minimize buttons on Wayland

Electron on GNOME Wayland (Ubuntu 24.04+) can open a window without native
decorations. The dev launcher and the packaged launcher pass
`--ozone-platform=x11` on Wayland sessions, so the window gets normal title-bar
controls. Set `VINKUP_OZONE_PLATFORM=wayland` to opt out.

This must be a real command-line switch. `app.commandLine.appendSwitch` is too
late for the browser process to choose a different Ozone platform.

### `SUID sandbox helper binary ... is not configured correctly`

Ubuntu 24.04 restricts unprivileged user namespaces, so Electron cannot start
its sandbox when running from `node_modules`. Either:

- install the `.deb` (its post-install script configures the sandbox and an
  AppArmor profile), or
- run this once after each `npm install`:

```bash
sudo chown root:root node_modules/electron/dist/chrome-sandbox
sudo chmod 4755 node_modules/electron/dist/chrome-sandbox
```

Do **not** add `--no-sandbox` to the real app: the renderer displays
trainee-authored pages in sandboxed iframes and needs Chromium's sandbox.

The AppImage cannot configure the setuid helper without root, so its `AppRun`
falls back to `--no-sandbox` when unprivileged user namespaces are blocked. The
`.deb` is the recommended install for that reason.

### AppImage says `libfuse.so.2` is missing

Ubuntu 24.04 ships FUSE 3. Either install FUSE 2:

```bash
sudo apt install libfuse2t64
```

or run the AppImage with `--appimage-extract-and-run`.

## Current limitations

- Persistent desktop sessions need an OS keyring. On Linux, Chromium's
  `basic_text` backend is rejected, so the session stays in memory and does not
  survive a restart (`persistent: false`).
- Fullscreen tracking still uses the web implementation
  (`document.fullscreenElement`). `window.desktop.window` exposes native
  fullscreen events for the follow-up change.
- Activity time is not flushed on quit yet (see the `TODO` in
  `src/main/index.ts`).
- Mentor/manager routes are gated by `RoleRoute` in the renderer; the REST API
  remains the security boundary.
- Task runs need the desktop app: a plain browser build shows the Result pane
  with "Local workspaces are only available in the desktop app."
