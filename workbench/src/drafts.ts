// A late receipt may finish only the value that was submitted from this editor.
export function writeStoredValue(previous: Record<string, unknown>, key: string, value: unknown, expected?: unknown) {
  if (expected !== undefined && previous[key] !== expected) return previous;
  if (value === undefined) {
    if (!Object.hasOwn(previous, key)) return previous;
    const next = { ...previous };
    delete next[key];
    return next;
  }
  return { ...previous, [key]: value };
}

export function draftBelongsHere(draft: { project: string; origin: string }, project: string, origin: string) {
  return draft.project === project && draft.origin === origin;
}
