import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

// Run the real Worker and Durable Object locally; local data stays on this device.
const cli = fileURLToPath(new URL('../node_modules/wrangler/bin/wrangler.js', import.meta.url));
const args = process.argv.slice(2);
const port = args.some(arg => arg === '--port' || arg.startsWith('--port=')) ? [] : ['--port', process.env.PORT || '5173'];
const child = spawn(process.execPath, [
  cli, 'dev', '--ip', '127.0.0.1', ...port,
  '--show-interactive-dev-session=false', ...args,
], { stdio: 'inherit', env: { ...process.env, WRANGLER_SEND_METRICS: 'false' } });

for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, () => child.kill(signal));
child.on('error', error => { console.error(error.message); process.exitCode = 1; });
child.on('exit', code => process.exit(code ?? 0));
