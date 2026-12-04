export const NODE_VERSION_FLOORS = Object.freeze({
  22: '22.23.4',
  24: '24.22.1',
  26: '26.12.1',
});

function parts(version) {
  const match = /^(\d+)\.(\d+)\.(\d+)(?:[-+].*)?$/.exec(String(version));
  if (!match) return null;
  return match.slice(1).map(Number);
}

function compare(left, right) {
  for (let index = 0; index < 3; index += 1) {
    if (left[index] !== right[index]) return left[index] - right[index];
  }
  return 0;
}

export function assessNodeVersion(version = process.versions.node) {
  const current = parts(version);
  const minimum = current ? NODE_VERSION_FLOORS[current[0]] : null;
  const supported = Boolean(current && minimum && compare(current, parts(minimum)) >= 0);
  return {
    version: String(version),
    major: current?.[0] ?? null,
    minimum: minimum ?? null,
    supported,
    status: supported ? 'ok' : 'warn',
    message: supported
      ? null
      : minimum
        ? `Node ${version} is below the patched security floor; update to ${minimum} or later`
        : `Node ${version} is unsupported; use patched Node 22, 24, or 26`,
  };
}
