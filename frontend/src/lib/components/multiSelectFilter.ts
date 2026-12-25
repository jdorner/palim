/**
 * Pure filter logic extracted from MultiSelect.svelte for testability.
 *
 * Filters a list of items by removing already-selected items, then applying
 * a case-insensitive substring search, and finally capping the result at maxDisplay.
 *
 * @param items - Full list of available option names
 * @param selected - Currently selected items to exclude
 * @param search - Search string for filtering (empty string returns all available)
 * @param maxDisplay - Maximum number of items to return
 * @param labelFor - Display label of an item; the search then matches the item or its label
 * @returns Filtered list of items matching the criteria
 */
export function filterMultiSelectItems(
  items: string[],
  selected: string[],
  search: string,
  maxDisplay: number,
  labelFor?: (item: string) => string | undefined,
): string[] {
  const term = search.toLowerCase();
  const available = items.filter((item) => !selected.includes(item));
  if (!term) return available.slice(0, maxDisplay);
  const matches = (item: string) =>
    item.toLowerCase().includes(term) || (labelFor?.(item)?.toLowerCase().includes(term) ?? false);
  return available.filter(matches).slice(0, maxDisplay);
}
