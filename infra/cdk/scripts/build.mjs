// Bundles the three functions into infra/cdk/dist/{api,worker,migrator}/index.mjs.
// The migration function also gets a copy of db/migrations, because migrate() reads them from disk.
import { cpSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { build } from 'esbuild';

const root = join(import.meta.dirname, '..', '..', '..');
const out = join(root, 'infra', 'cdk', 'dist');
rmSync(out, { recursive: true, force: true });
for (const name of ['api', 'worker', 'migrator']) {
  const dir = join(out, name);
  mkdirSync(dir, { recursive: true });
  await build({
    entryPoints: [join(root, 'infra', 'cdk', 'lambda', `${name}.ts`)], outfile: join(dir, 'index.mjs'),
    bundle: true, platform: 'node', target: 'node22', format: 'esm', sourcemap: true, minify: true,
    // The AWS SDK is part of the Lambda runtime. PGlite is only used on developers' machines.
    external: ['@aws-sdk/*', '@electric-sql/*', 'pg-native'],
    banner: { js: "import { createRequire } from 'node:module'; const require = createRequire(import.meta.url);" },
    logLevel: 'warning',
  });
  writeFileSync(join(dir, 'package.json'), '{ "type": "module" }\n');
}
cpSync(join(root, 'db', 'migrations'), join(out, 'migrator', 'db', 'migrations'), { recursive: true });
console.log(`Built ${out}`);
