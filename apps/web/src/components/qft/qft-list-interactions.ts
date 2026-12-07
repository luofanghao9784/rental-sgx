export function getFrozenConditions<T>(
  filters: T,
  frozen: boolean,
  fields: ReadonlyArray<{ key: string; label: string; display: (filters: T) => string }>,
) {
  if (!frozen) return [];

  return fields.flatMap(({ key, label, display }) => {
    const value = display(filters).trim();
    return value ? [{ key, label, value }] : [];
  });
}

export function getFormCloseAction(dirty: boolean, busy: boolean) {
  if (busy) return 'keep-open';
  return dirty ? 'confirm' : 'close';
}
