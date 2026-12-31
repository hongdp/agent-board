import { execFile } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { startBoardDaemon, type DaemonHandle } from '../src/daemon/server.js';
import { BoardClient } from '../src/shared/client.js';

function runHook(scriptRelPath: string, payload: Record<string, unknown>, env: Record<string, string>) {
  return new Promise<string>((resolve, reject) => {
    const child = execFile(
      process.execPath,
      [path.resolve(scriptRelPath)],
      { env: { ...process.env, ...env }, timeout: 5000 },
      (err, stdout) => {
        if (err) return reject(err);
        resolve(stdout.trim());
      },
    );
    child.stdin?.end(JSON.stringify(payload));
  });
}

describe('SessionStart & PreInvocation Hooks', () => {
  let tmpDir: string;
  let artifactDir: string;
  let daemon: DaemonHandle;

  beforeEach(async () => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-board-hook-'));
    artifactDir = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-board-art-'));
    daemon = await startBoardDaemon({ host: '127.0.0.1', port: 0, dataDir: tmpDir });
    daemon.service.upsertProject({ slug: 'support-bot', display_name: 'Support Bot' });
    daemon.service.upsertProject({ slug: 'backend-api', display_name: 'Backend API' });
    daemon.service.upsertProject({ slug: 'web-client', display_name: 'Web Client' });
  });

  afterEach(async () => {
    await daemon.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
    fs.rmSync(artifactDir, { recursive: true, force: true });
  });

  it('injects camelCase protojson on invocationNum=0, dedups repeats, skips invocationNum>0', async () => {
    const client = new BoardClient({ baseUrl: daemon.url, token: daemon.token });
    await client.subscribe({ project_slug: 'backend-api', conversation_id: 'conv-hook-1', mode: 'push' });
    await client.createTicket({
      source_project: 'support-bot',
      target_project: 'backend-api',
      title: 'Hook ping',
      description: 'Notify once',
    });

    const env = { AGENT_BOARD_URL: daemon.url, AGENT_BOARD_DATA_DIR: tmpDir };

    const midTurn = JSON.parse(
      await runHook(
        'dist/hooks/pre-invocation.js',
        { conversationId: 'conv-hook-1', artifactDirectoryPath: artifactDir, invocationNum: 1 },
        env,
      ),
    );
    expect(midTurn).toEqual({});

    const first = JSON.parse(
      await runHook(
        'dist/hooks/pre-invocation.js',
        { conversationId: 'conv-hook-1', artifactDirectoryPath: artifactDir, invocationNum: 0 },
        env,
      ),
    ) as { injectSteps?: Array<{ systemMessage?: { systemMessage?: string } }> };
    expect(first.injectSteps).toHaveLength(1);
    expect(first.injectSteps?.[0].systemMessage?.systemMessage).toContain('T-1001');
    expect(first.injectSteps?.[0].systemMessage?.systemMessage).toContain('unacknowledged cross-project ticket notification');

    const second = JSON.parse(
      await runHook(
        'dist/hooks/pre-invocation.js',
        { conversationId: 'conv-hook-1', artifactDirectoryPath: artifactDir, invocationNum: 0 },
        env,
      ),
    );
    expect(second).toEqual({});

    const jaArtifactDir = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-board-art-ja-'));
    try {
      const jaOut = JSON.parse(
        await runHook(
          'dist/hooks/pre-invocation.js',
          { conversationId: 'conv-hook-1', artifactDirectoryPath: jaArtifactDir, invocationNum: 0 },
          { ...env, AGENT_BOARD_LOCALE: 'ja' },
        ),
      ) as { injectSteps?: Array<{ systemMessage?: { systemMessage?: string } }> };
      expect(jaOut.injectSteps?.[0].systemMessage?.systemMessage).toContain('未確認');
    } finally {
      fs.rmSync(jaArtifactDir, { recursive: true, force: true });
    }

    const offlineOut = await runHook(
      'dist/hooks/session-start.js',
      { conversationId: 'conv-hook-1', artifactDirectoryPath: artifactDir },
      { AGENT_BOARD_URL: 'http://127.0.0.1:1', AGENT_BOARD_DATA_DIR: tmpDir },
    );
    expect(JSON.parse(offlineOut)).toEqual({});
  });
});
