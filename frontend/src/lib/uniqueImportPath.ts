/** Returns `path` if free; otherwise adds `_<suffix>` before the extension (and a counter if still taken). */
export function uniqueImportPath(path: string, suffix: string, taken: Set<string>): string {
  if (!taken.has(path)) return path;
  const slash = path.lastIndexOf('/') + 1;
  const dot = path.lastIndexOf('.');
  const hasExt = dot > slash;
  const base = hasExt ? path.slice(0, dot) : path;
  const ext = hasExt ? path.slice(dot) : '';
  let candidate = `${base}_${suffix}${ext}`;
  for (let n = 2; taken.has(candidate); n++) candidate = `${base}_${suffix}_${n}${ext}`;
  return candidate;
}
