import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { spawnSync } from 'node:child_process';

const read = file => JSON.parse(readFileSync(file, 'utf8'));
const pinned = read('package.json').autopilotKit.version;
const manifest = '.kit/manifest.json';
const installed = 'kit/core/cli/src/main.ts';

function run(entry, args) {
  const result = spawnSync('bun', [entry, ...args], { stdio: 'inherit' });
  if (result.error) throw result.error;
  if (result.status !== 0) process.exit(result.status ?? 1);
}

const [command, ...args] = process.argv.slice(2);
if (command === 'setup') {
  if (!process.env.KIT_ROOT) throw new Error('Set KIT_ROOT to your licensed AutopilotKit directory.');
  const root = resolve(process.env.KIT_ROOT);
  const cli = resolve(root, 'host/cli/src/main.ts');
  if (read(resolve(root, 'kit.json')).version !== pinned) {
    throw new Error('Use the AutopilotKit release pinned in package.json.');
  }
  run(cli, ['license', 'check', '--json']);
  if (!existsSync(manifest)) run(cli, ['adopt', '--json']);
  if (read(manifest).kit.version !== pinned) {
    throw new Error('An existing installation needs review. Follow the kit update guide.');
  }
  if (!existsSync(installed)) run(cli, ['add', 'modules', '--json']);
  run(installed, ['gate', 'fast', '--json']);
} else {
  if (!existsSync(installed) || !existsSync(manifest)) {
    throw new Error('Run npm run kit:setup with your licensed kit first. See AGENTS.md.');
  }
  run(installed, [command, ...args].filter(Boolean));
}
