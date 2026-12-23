import { build } from 'esbuild';
import { copyFile, mkdir, readFile } from 'node:fs/promises';

const manifest = JSON.parse(await readFile('manifest.json', 'utf8'));
const out = 'dist/' + manifest.id;
await mkdir(out, { recursive: true });
await build({
  entryPoints: ['src/main.ts'],
  bundle: true,
  format: 'cjs',
  target: 'es2020',
  external: ['obsidian', '@codemirror/*'],
  outfile: out + '/main.js',
  charset: 'utf8',
  logLevel: 'info',
});
for (const file of ['manifest.json', 'styles.css']) {
  await copyFile(file, out + '/' + file);
}
