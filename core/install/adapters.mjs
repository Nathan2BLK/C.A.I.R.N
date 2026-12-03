export const noOpAdapter = Object.freeze({
  id: 'noop',
  async render() {
    return [];
  },
});

export function adaptersFrom(options = {}) {
  const adapters = options.adapters ?? [noOpAdapter];
  if (!Array.isArray(adapters)) throw new Error('Install adapters must be an array');
  return adapters;
}
