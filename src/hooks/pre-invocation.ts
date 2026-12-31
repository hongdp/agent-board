import { buildHookInjection, readStdinJson, type HookInput } from './shared.js';

async function main() {
  try {
    const input = await readStdinJson<HookInput>();
    // PreInvocation fires on every model call inside a turn (0, 1, 2...);
    // only check inbox at the start of a user turn to prevent mid-turn context spam.
    if (!input || input.invocationNum !== 0) {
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
