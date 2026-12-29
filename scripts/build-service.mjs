// Bundle a Node service (plus the workspace packages it imports, which ship
// as TypeScript source) into dist/. Third-party dependencies stay external and
// are installed in the runtime image with `npm ci --omit=dev`.
import { build } from 'esbuild';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const cwd = process.cwd();
const pkg = JSON.parse(readFileSync(resolve(cwd, 'package.json'), 'utf8'));
const workspaceDeps = (deps) => Object.keys(deps ?? {}).filter((d) => d.startsWith('@driftline/'));

// Collect third-party deps of this service and every workspace package it pulls in.
const external = new Set();
const seen = new Set();
const visit = (dir) => {
  const p = JSON.parse(readFileSync(resolve(dir, 'package.json'), 'utf8'));
  for (const d of Object.keys(p.dependencies ?? {})) if (!d.startsWith('@driftline/')) external.add(d);
  for (const w of workspaceDeps(p.dependencies)) {
    if (seen.has(w)) continue;
    seen.add(w);
    visit(resolve(cwd, '../../packages', w.replace('@driftline/', '')));
  }
};
visit(cwd);

const entries = (process.env.ENTRIES ?? 'src/index.ts').split(',');
await build({
  entryPoints: entries,
  outdir: 'dist',
  bundle: true,
  platform: 'node',
  target: 'node22',
  format: 'esm',
  sourcemap: true,
  external: [...external],
  banner: { js: "import { createRequire as __cr } from 'node:module'; const require = __cr(import.meta.url);" },
  logLevel: 'warning',
});
console.warn(`built ${pkg.name} → dist/ (${entries.join(', ')})`);
