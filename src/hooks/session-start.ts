import { buildHookInjection, readStdinJson, type HookInput } from './shared.js';

async function main() {
  try {
    const input = await readStdinJson<HookInput>();
    if (!input) {
      process.stdout.write('{}\n');
      return;
    }
    const output = await buildHookInjection(input);
    process.stdout.write(`${JSON.stringify(output)}\n`);
  } catch {
    process.stdout.write('{}\n');
  }
}

void main();
