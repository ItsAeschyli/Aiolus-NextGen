import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

const scriptDir = path.dirname(fileURLToPath(import.meta.url));
const desktopRoot = path.resolve(scriptDir, '..');
const repoRoot = path.resolve(desktopRoot, '../..');
const distDir = path.join(desktopRoot, 'dist');
const entry = path.join(desktopRoot, 'src', 'main.ts');
const outfile = path.join(distDir, 'main.js');

const requiredInputs = [
  'apps/web/dist/index.html',
  path.join('data', 'generated', 'boundaries', 'manifest.json'),
];
for (const relativePath of requiredInputs) {
  if (!fs.existsSync(path.join(repoRoot, relativePath))) {
    console.error(`[desktop] Missing build input: ${relativePath}`);
    console.error('[desktop] Run "npm run build" before building the desktop app.');
    process.exit(1);
  }
}

await fs.promises.mkdir(distDir, { recursive: true });

await build({
  entryPoints: [entry],
  outfile,
  bundle: true,
  platform: 'node',
  format: 'esm',
  target: 'node22',
  external: ['electron'],
  sourcemap: false,
  legalComments: 'none',
  banner: {
    js: "import { createRequire as __aiolusCreateRequire } from 'node:module'; const require = __aiolusCreateRequire(import.meta.url);",
  },
});

console.log(`[desktop] Built ${path.relative(repoRoot, outfile)}`);
