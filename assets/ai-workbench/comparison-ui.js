// Return null at the limit. Canonical job IDs and Owner checks stay in app.js.
export function toggleComparison(ids, id) {
  const next = new Set(ids);
  if (next.has(id)) next.delete(id);
  else { if (next.size >= 3) return null; next.add(id); }
  return next;
}
