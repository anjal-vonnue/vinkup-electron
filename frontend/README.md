# Vinkup frontend

The React app of Vinkup (React 19, TypeScript, Vite). Setup, scripts and the project overview are in
the [root README](../README.md); how the frontend is organised is in the
[architecture overview](../docs/architecture-overview.md#4-frontend), and coding rules are in the
[conventions](../docs/conventions.md#10-frontend).

Run it from the repository root:

```bash
npm run dev:frontend
```

Set `VITE_USE_MOCKS=true` in `frontend/.env.local` to run it on sample data without the backend.

## Server state

Pages read server data through [TanStack Query](https://tanstack.com/query). The shared client is in
`src/lib/queryClient.ts`; `App.tsx` mounts the single `QueryClientProvider`, so every route uses the
same cache.

- **Defaults:** data is fresh for 30 seconds, stays in memory for 5 minutes, retries once, and does
  not refetch when the window regains focus. A reconnect does refetch, because the realtime stream
  may have missed an event. Tests use `createQueryClient({ retry: false })` through
  `src/test/renderWithQueryClient.tsx`.
- **Keys:** `src/lib/queryKeys.ts` is the only place query keys are built. Each key starts with its
  owner (`admin`, `manager`, `dashboard`, `courses`, `days`, `leave`), so an event can invalidate just
  the affected list or detail. Realtime handlers invalidate those keys; they never call
  `queryClient.clear()`.
- **Hooks:** reads live in `src/hooks/queries/`, writes in `src/hooks/mutations/`. Mutation hooks write
  the returned row/status into the cache and invalidate only the lists whose counts or rows changed.
- **Sessions:** `AuthProvider` clears the whole cache when logout finishes, a 401 signs the user out,
  or Electron reports a different account. The renderer still keeps no auth token.
- **Not server state:** the task workspace, autosave, terminals, timers and form/UI state stay in
  component state; only data that comes from the API belongs in the query cache.

