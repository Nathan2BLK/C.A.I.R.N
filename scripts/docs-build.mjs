#!/usr/bin/env node
// npm run build --prefix docs-site: the Astro build with telemetry off, then the post-build step.
// Run through npm run docs:build from the repository root (it regenerates the reference pages first).
import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { SITE_DIR } from './docs-site-lib.mjs';

const astro = join(SITE_DIR, 'node_modules', 'astro', 'bin', 'astro.mjs');
if (!existsSync(astro)) {
  console.error('docs-build: the build tool is not installed. Run once: npm ci --prefix docs-site (needs the npm registry).');
  process.exit(1);
}
const env = { ...process.env, ASTRO_TELEMETRY_DISABLED: '1' };
const build = spawnSync(process.execPath, [astro, 'build'], { cwd: SITE_DIR, env, stdio: 'inherit' });
if (build.status !== 0) process.exit(build.status ?? 1);
const post = spawnSync(process.execPath, [join(SITE_DIR, '..', 'scripts', 'docs-postbuild.mjs')], { cwd: SITE_DIR, env, stdio: 'inherit' });
process.exit(post.status ?? 1);
