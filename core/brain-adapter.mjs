export function defineBrainAdapter(adapter) {
  if (typeof adapter?.read !== 'function' || typeof adapter?.write !== 'function') {
    throw new TypeError('A brain adapter must provide read(dir) and write(notes, dir)');
  }
  return Object.freeze({ ...adapter });
}
