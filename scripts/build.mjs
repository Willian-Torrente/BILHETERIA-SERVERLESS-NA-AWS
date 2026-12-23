// Build: empacota cada Lambda num arquivo só (com o SDK da AWS dentro, versão fixa)
// e gera o site estático. O Terraform zipa dist/lambdas/<função> e envia dist/site ao S3.
import { build } from 'esbuild';
import { cp, rm, readdir, mkdir, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const dist = path.join(root, 'dist');
const handlersDir = path.join(root, 'services', 'handlers');

await rm(dist, { recursive: true, force: true });

const functions = (await readdir(handlersDir)).filter((f) => f.endsWith('.js')).map((f) => f.slice(0, -3));

await Promise.all(
  functions.map(async (fn) => {
    // O pacote é CommonJS: o package.json ao lado garante isso, na Lambda e no Node local.
    await mkdir(path.join(dist, 'lambdas', fn), { recursive: true });
    await writeFile(path.join(dist, 'lambdas', fn, 'package.json'), '{"type":"commonjs"}\n');
    return build({
      entryPoints: [path.join(handlersDir, `${fn}.js`)],
      outfile: path.join(dist, 'lambdas', fn, 'index.js'),
      bundle: true,
      platform: 'node',
      target: 'node22',
      format: 'cjs',
      minify: true,
      legalComments: 'none',
      logLevel: 'warning',
    });
  }),
);

await build({
  entryPoints: [path.join(root, 'frontend', 'src', 'app.js')],
  outfile: path.join(dist, 'site', 'app.js'),
  bundle: true,
  format: 'esm',
  target: 'es2020',
  minify: true,
  legalComments: 'none',
  logLevel: 'warning',
});
await cp(path.join(root, 'frontend', 'public'), path.join(dist, 'site'), { recursive: true });

console.log(`Lambdas: ${functions.join(', ')}`);
console.log('Site: dist/site');
