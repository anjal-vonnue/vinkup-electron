/** Sort a manager list by name, the order both manager tables have always used. */
export function byName<T extends { name: string }>(items: T[]): T[] {
  return [...items].sort((a, b) => a.name.localeCompare(b.name));
}

/**
 * Insert a saved record or replace it by id, then keep the list sorted by name.
 * Used to update the manager cache with the response of a mutation without
 * throwing away the other rows.
 */
export function upsertById<T extends { id: string; name: string }>(items: T[], record: T): T[] {
  const exists = items.some((item) => item.id === record.id);
  const next = exists
    ? items.map((item) => (item.id === record.id ? record : item))
    : [...items, record];
  return byName(next);
}
