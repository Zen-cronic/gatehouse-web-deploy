// Each reader supplies its own scoped request. Yield a page only after its continuation is sane.
export async function* itemPages(read) {
  const seen = new Set();
  let cursor;
  do {
    const page = await read('?limit=100' + (cursor ? '&cursor=' + encodeURIComponent(cursor) : ''));
    cursor = page?.next_cursor;
    if (!Array.isArray(page?.items) || (cursor != null && (typeof cursor !== 'string' || seen.has(cursor))))
      throw Object.assign(new Error('Invalid paginated response'), { status: 502, code: 'unavailable' });
    if (cursor) seen.add(cursor);
    yield page.items;
  } while (cursor);
}
