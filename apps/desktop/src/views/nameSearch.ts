/** Keep the existing gallery order within each level of name relevance. */
export function prioritizeNames<T>(items: T[], query: string, getName: (item: T) => string): T[] {
  if (!query) return items;
  const exact: T[] = [], prefix: T[] = [], partial: T[] = [], other: T[] = [];
  for (const item of items) {
    const name = getName(item).trim().toLowerCase();
    if (name === query) exact.push(item);
    else if (name.startsWith(query)) prefix.push(item);
    else if (name.includes(query)) partial.push(item);
    else other.push(item);
  }
  return [...exact, ...prefix, ...partial, ...other];
}
