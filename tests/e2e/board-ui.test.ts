import { execFile, execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { describe, expect, it } from 'vitest';
import { startBoardDaemon } from '../../src/daemon/server.js';

const execFileAsync = promisify(execFile);

function resolvePlaywrightPython(): string {
  const fromEnv = process.env.PLAYWRIGHT_PYTHON?.trim();
  if (fromEnv) return fromEnv;
  try {
    const pwBin = execFileSync('which', ['playwright'], { encoding: 'utf-8' }).trim();
    if (pwBin && fs.existsSync(pwBin)) {
      const firstLine = fs.readFileSync(pwBin, 'utf-8').split(/\r?\n/, 1)[0]?.trim() ?? '';
      if (firstLine.startsWith('#!')) {
        const shebang = firstLine.slice(2).trim();
        const parts = shebang.split(/\s+/);
        if (parts[0] === '/usr/bin/env' && parts[1]) {
          return parts[1];
        }
        if (parts[0]) {
          return parts[0];
        }
      }
    }
  } catch {
    // Fall back to python3
  }
  return 'python3';
}

const PYTHON_PW = resolvePlaywrightPython();
const SHOT_DIR = process.env.E2E_SHOT_DIR || path.join(os.tmpdir(), 'agent-board-e2e-shots');

describe('MCP App UI Real Browser E2E', () => {
  it('renders cleanly across 380/760/1280 viewports, light/dark themes, priority filters, and persists real mutations', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-board-e2e-'));
    const daemon = await startBoardDaemon({ host: '127.0.0.1', port: 0, dataDir: tmpDir });
    try {
      const { stdout, stderr } = await execFileAsync(
        PYTHON_PW,
        [path.resolve('tests/e2e/board_ui_e2e.py')],
        {
          env: {
            ...process.env,
            E2E_BOARD_URL: daemon.url,
            E2E_BOARD_TOKEN: daemon.token,
            E2E_UI_HTML: path.resolve('dist/ui/index.html'),
            E2E_SHOT_DIR: SHOT_DIR,
          },
          timeout: 55_000,
        },
      );
      expect(stdout).toContain('E2E_OK');
      expect(stderr.trim()).toBe('');
    } finally {
      await daemon.close();
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});
