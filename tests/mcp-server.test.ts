import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { startBoardDaemon, type DaemonHandle } from '../src/daemon/server.js';

describe('Stdio MCP Server & MCP App Metadata', () => {
  let tmpDir: string;
  let daemon: DaemonHandle;
  let client: Client;
  let transport: StdioClientTransport;

  beforeEach(async () => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-board-mcp-'));
    daemon = await startBoardDaemon({ host: '127.0.0.1', port: 0, dataDir: tmpDir });
    daemon.service.upsertProject({ slug: 'support-bot', display_name: 'Support Bot' });
    daemon.service.upsertProject({ slug: 'backend-api', display_name: 'Backend API' });
    daemon.service.upsertProject({ slug: 'web-client', display_name: 'Web Client' });

    transport = new StdioClientTransport({
      command: process.execPath,
      args: [path.resolve('dist/mcp/server.js')],
      env: {
        ...process.env,
        AGENT_BOARD_URL: daemon.url,
        AGENT_BOARD_DATA_DIR: tmpDir,
        AGENT_BOARD_UI_HTML: path.resolve('dist/ui/index.html'),
      },
    });
    client = new Client({ name: 'test-client', version: '1.0.0' });
    await client.connect(transport);
  });

  afterEach(async () => {
    await client.close();
    await daemon.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it('exposes agent tools, entrypoint _meta, app-only visibility, and valid ui:// HTML resource', async () => {
    const toolsRes = await client.listTools();
    const byName = new Map(toolsRes.tools.map((t) => [t.name, t]));

    expect(byName.has('board_create_ticket')).toBe(true);
    expect(byName.has('board_search_tickets')).toBe(true);
    expect(byName.has('board_post_comment')).toBe(true);
    expect(byName.has('board_watch_ticket')).toBe(true);
    expect(byName.has('board_unwatch_ticket')).toBe(true);
    expect(byName.has('board_claim_next')).toBe(true);
    expect(byName.has('board_claim_ticket')).toBe(true);
    expect(byName.has('board_release_ticket')).toBe(true);
    expect(byName.has('board_manage_dependencies')).toBe(true);
    expect(byName.has('board_resolve_ticket')).toBe(true);

    const openTool = byName.get('board_open_tracking_board');
    expect(openTool).toBeDefined();
    const openMeta = openTool?._meta as Record<string, unknown>;
    expect((openMeta?.ui as Record<string, unknown>)?.resourceUri).toBe('ui://agent-board/board.html');
    const agyUi = openMeta?.['com.google.antigravity/ui'] as { entrypoints?: Array<{ type: string }> };
    expect(agyUi?.entrypoints?.map((e) => e.type)).toEqual(['global', 'aux_pane']);

    const appTool = byName.get('board_app_human_decision');
    expect(appTool).toBeDefined();
    const appMeta = appTool?._meta as { ui?: { visibility?: string[] } };
    expect(appMeta?.ui?.visibility).toEqual(['app']);

    const res = await client.readResource({ uri: 'ui://agent-board/board.html' });
    expect(res.contents).toHaveLength(1);
    const content = res.contents[0] as { mimeType?: string; text?: string };
    expect(content.mimeType).toBe('text/html;profile=mcp-app');
    expect(content.text && content.text.length).toBeGreaterThan(1000);
    expect(Buffer.byteLength(content.text!, 'utf-8')).toBeLessThan(10 * 1024 * 1024);
  });

  it('creates ticket and enforces agent author_type (cannot spoof human)', async () => {
    const createRes = await client.callTool({
      name: 'board_create_ticket',
      arguments: {
        source_project: 'support-bot',
        target_project: 'backend-api',
        kind: 'bug',
        severity: 'P2',
        title: 'MCP create test',
        description: 'Created via real stdio MCP',
        source_conversation_id: 'conv-mcp-1',
      },
    });
    expect(createRes.isError).toBeFalsy();
    const ticketId = (createRes.structuredContent as { ticket: { id: string } }).ticket.id;

    await client.callTool({
      name: 'board_post_comment',
      arguments: {
        ticket_id: ticketId,
        comment_type: 'comment',
        body: 'attempting spoof',
        author_type: 'human',
      },
    });

    const detailRes = await client.callTool({
      name: 'board_get_ticket',
      arguments: { ticket_id: ticketId },
    });
    const detail = detailRes.structuredContent as { comments: Array<{ author_type: string }> };
    expect(detail.comments[0].author_type).toBe('agent');
  });

  it('supports board_post_comment(me_too), board_watch_ticket, and board_unwatch_ticket via stdio MCP', async () => {
    const createRes = await client.callTool({
      name: 'board_create_ticket',
      arguments: {
        source_project: 'support-bot',
        target_project: 'backend-api',
        title: 'MCP watch test',
        description: 'Initial report',
        source_conversation_id: 'conv-mcp-a',
      },
    });
    const ticketId = (createRes.structuredContent as { ticket: { id: string } }).ticket.id;

    const meTooRes = await client.callTool({
      name: 'board_post_comment',
      arguments: {
        ticket_id: ticketId,
        comment_type: 'me_too',
        body: 'Same issue here',
        author_project: 'support-bot',
        author_conversation_id: 'conv-mcp-b',
      },
    });
    expect(meTooRes.isError).toBeFalsy();
    expect((meTooRes.structuredContent as { ticket: { report_count: number } }).ticket.report_count).toBe(2);

    const watchRes = await client.callTool({
      name: 'board_watch_ticket',
      arguments: {
        ticket_id: ticketId,
        conversation_id: 'conv-mcp-c',
        project_slug: 'workspace',
        mode: 'pull',
        notify_on_progress: true,
      },
    });
    expect(watchRes.isError).toBeFalsy();

    const detail1 = (await client.callTool({
      name: 'board_get_ticket',
      arguments: { ticket_id: ticketId },
    })).structuredContent as { watchers: Array<{ conversation_id: string; notify_on_progress: boolean }> };
    expect(detail1.watchers.map((w) => w.conversation_id).sort()).toEqual(['conv-mcp-a', 'conv-mcp-b', 'conv-mcp-c']);
    expect(detail1.watchers.find((w) => w.conversation_id === 'conv-mcp-c')?.notify_on_progress).toBe(true);

    const unwatchRes = await client.callTool({
      name: 'board_unwatch_ticket',
      arguments: {
        ticket_id: ticketId,
        conversation_id: 'conv-mcp-c',
      },
    });
    expect(unwatchRes.isError).toBeFalsy();
    expect((unwatchRes.structuredContent as { ok: boolean }).ok).toBe(true);
  });

  it('supports priority queue, claim/release, and dependency MCP tools', async () => {
    const tBase = (await client.callTool({
      name: 'board_create_ticket',
      arguments: {
        source_project: 'support-bot',
        target_project: 'backend-api',
        severity: 'P1',
        priority_rank: 5,
        title: 'Base API endpoint',
        description: 'must finish first',
        labels: ['api'],
        milestone: 'v1.0',
      },
    })).structuredContent as { ticket: { id: string } };

    const tLow = (await client.callTool({
      name: 'board_create_ticket',
      arguments: {
        source_project: 'support-bot',
        target_project: 'backend-api',
        severity: 'P2',
        title: 'Docs follow-up',
        description: 'can run anytime',
      },
    })).structuredContent as { ticket: { id: string } };

    const tBlocked = (await client.callTool({
      name: 'board_create_ticket',
      arguments: {
        source_project: 'backend-api',
        target_project: 'backend-api',
        severity: 'P0',
        title: 'Blocked P0 task',
        description: 'depends on base',
        depends_on: [tBase.ticket.id],
      },
    })).structuredContent as { ticket: { id: string } };

    const searchRes = (await client.callTool({
      name: 'board_search_tickets',
      arguments: {
        target_project: 'backend-api',
        ready_only: true,
        sort: 'priority',
      },
    })).structuredContent as { tickets: Array<{ id: string }> };
    expect(searchRes.tickets.map((t) => t.id)).toEqual([tBase.ticket.id, tLow.ticket.id]);

    const claimNextRes = await client.callTool({
      name: 'board_claim_next',
      arguments: {
        project_slug: 'backend-api',
        conversation_id: 'conv-mcp-worker-1',
      },
    });
    expect(claimNextRes.isError).toBeFalsy();
    expect((claimNextRes.structuredContent as { claimed: boolean; ticket: { id: string } }).ticket.id).toBe(tBase.ticket.id);

    // Direct claim on blocked ticket returns isError=true
    const claimBlockedErr = await client.callTool({
      name: 'board_claim_ticket',
      arguments: {
        ticket_id: tBlocked.ticket.id,
        conversation_id: 'conv-mcp-worker-2',
      },
    });
    expect(claimBlockedErr.isError).toBe(true);

    // Direct claim on unblocked ticket succeeds
    const claimLowRes = await client.callTool({
      name: 'board_claim_ticket',
      arguments: {
        ticket_id: tLow.ticket.id,
        conversation_id: 'conv-mcp-worker-2',
      },
    });
    expect(claimLowRes.isError).toBeFalsy();

    // Release claimed ticket back to open
    const releaseRes = await client.callTool({
      name: 'board_release_ticket',
      arguments: {
        ticket_id: tLow.ticket.id,
        conversation_id: 'conv-mcp-worker-2',
        reason: 'switching priority',
      },
    });
    expect(releaseRes.isError).toBeFalsy();
    expect((releaseRes.structuredContent as { ticket: { status: string; assignee_conversation_id: string | null } }).ticket.status).toBe('open');

    // Cycle rejection via MCP tool
    const cycleRes = await client.callTool({
      name: 'board_manage_dependencies',
      arguments: {
        ticket_id: tBase.ticket.id,
        add: [tBlocked.ticket.id],
      },
    });
    expect(cycleRes.isError).toBe(true);

    // Removing dependency unblocks tBlocked
    const depRes = await client.callTool({
      name: 'board_manage_dependencies',
      arguments: {
        ticket_id: tBlocked.ticket.id,
        remove: [tBase.ticket.id],
      },
    });
    expect(depRes.isError).toBeFalsy();
    expect((depRes.structuredContent as { ticket: { is_blocked: boolean } }).ticket.is_blocked).toBe(false);
  });

  it('supports v0.2.0 scoped isolation fields, visibility, external_summary, and view=external via stdio MCP', async () => {
    const internalBase = (await client.callTool({
      name: 'board_create_ticket',
      arguments: {
        source_project: 'support-bot',
        target_project: 'backend-api',
        title: 'Internal root ticket',
        description: 'internal context',
      },
    })).structuredContent as { ticket: { id: string } };

    const scoped = (await client.callTool({
      name: 'board_create_ticket',
      arguments: {
        source_project: 'support-bot',
        target_project: 'backend-api',
        title: 'External ticket via MCP',
        description: 'external detail',
        requester_scope: 'gw:user-1',
        dedup_isolation: 'requester_scope',
        linked_ticket_id: internalBase.ticket.id,
      },
    })).structuredContent as { ticket: { id: string; requester_scope: string; dedup_isolation: string; linked_ticket_id: string } };
    expect(scoped.ticket.requester_scope).toBe('gw:user-1');
    expect(scoped.ticket.dedup_isolation).toBe('requester_scope');
    expect(scoped.ticket.linked_ticket_id).toBe(internalBase.ticket.id);

    await client.callTool({
      name: 'board_post_comment',
      arguments: {
        ticket_id: scoped.ticket.id,
        comment_type: 'progress',
        visibility: 'internal',
        body: 'PRIVATE_ENGINEER_NOTE',
      },
    });
    await client.callTool({
      name: 'board_post_comment',
      arguments: {
        ticket_id: scoped.ticket.id,
        comment_type: 'comment',
        visibility: 'external',
        body: 'PUBLIC_UPDATE',
      },
    });
    await client.callTool({
      name: 'board_resolve_ticket',
      arguments: {
        ticket_id: scoped.ticket.id,
        resolution_summary: 'INTERNAL_FIX_SUMMARY',
        verification_evidence: 'INTERNAL_EVIDENCE',
        external_summary: 'Issue resolved externally.',
      },
    });

    const extView = (await client.callTool({
      name: 'board_get_ticket',
      arguments: { ticket_id: scoped.ticket.id, view: 'external' },
    })).structuredContent as Record<string, unknown>;
    expect(extView.ticket_id).toBe(scoped.ticket.id);
    expect(extView.external_summary).toBe('Issue resolved externally.');
    expect(extView.linked_ticket_id).toBeUndefined();
    expect(JSON.stringify(extView)).toContain('PUBLIC_UPDATE');
    expect(JSON.stringify(extView)).not.toContain('PRIVATE_ENGINEER_NOTE');
    expect(JSON.stringify(extView)).not.toContain('INTERNAL_FIX_SUMMARY');

    const intView = (await client.callTool({
      name: 'board_get_ticket',
      arguments: { ticket_id: scoped.ticket.id },
    })).structuredContent as { ticket: { linked_ticket_id: string; resolution_summary: string } };
    expect(intView.ticket.linked_ticket_id).toBe(internalBase.ticket.id);
    expect(intView.ticket.resolution_summary).toBe('INTERNAL_FIX_SUMMARY');
  });
});
