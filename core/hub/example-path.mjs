// An example of a full path, in the shape this computer uses. The screens have their own copy, which reads
// the browser instead (hub/ui/lib/platform.mjs).
export function exampleFolder(name = 'Documents/brain', platform = process.platform) {
  if (platform === 'win32') return `C:\\Users\\you\\${name.replaceAll('/', '\\')}`;
  return `${platform === 'darwin' ? '/Users' : '/home'}/you/${name}`;
}
