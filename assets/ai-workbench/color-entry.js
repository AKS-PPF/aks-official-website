// A one-navigation UI intent, never authorization or permission to generate.
// Ordinary picker selections also write ?color=, so they cannot arm this flow.
export function takeColorEntryIntent({ location, history, performance, colors }) {
  const query = new URLSearchParams(location.search);
  const marked = query.getAll('entry').length === 1 && query.get('entry') === 'color-card';
  const navigation = performance.getEntriesByType('navigation')[0]?.type;
  const valid = query.getAll('color').length === 1 && !query.has('colors')
    && colors.some(color => color.id === query.get('color'));
  if (query.has('entry')) {
    query.delete('entry');
    history.replaceState(history.state, '', location.pathname + (query.size ? '?' + query : '') + location.hash);
  }
  return marked && valid && navigation !== 'reload' && navigation !== 'back_forward';
}
