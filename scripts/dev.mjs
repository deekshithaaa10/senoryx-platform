// Starts the backend and the website together. Ctrl+C stops both.
// Only this computer can open the site unless HOST says otherwise: sample sign-in codes are shown on screen.
import { spawn } from 'node:child_process';
const prod = process.argv.includes('--prod');
const node = (args, opts = {}) => spawn(process.execPath, args, { stdio: 'inherit', ...opts });
const watch = ['watch', '--clear-screen=false', '--include', 'services/**/*.ts', '--include', 'packages/**/*.ts'];
const all = [
  node(['node_modules/tsx/dist/cli.mjs', ...(prod ? [] : watch), 'services/gateway/server.ts']),
  node(['../../node_modules/next/dist/bin/next', prod ? 'start' : 'dev', '-p', process.env.PORT ?? '3000', '-H', process.env.HOST ?? 'localhost'], { cwd: 'apps/web' }),
];
const stop = () => { for (const p of all) p.kill(); };
for (const p of all) p.on('exit', (code) => { stop(); process.exitCode = code ?? 0; });
process.on('SIGINT', stop); process.on('SIGTERM', stop);
