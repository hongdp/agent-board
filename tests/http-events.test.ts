import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { startBoardDaemon, type DaemonHandle } from '../src/daemon/server.js';
import { BoardClient } from '../src/shared/client.js';

describe('HTTP Daemon, Auth, Rate Limit & Events', () => {
  let tmpDir: string;
  let daemon: DaemonHandle;

  beforeEach(async () => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-board-http-'));
    daemon = await startBoardDaemon({
      host: '127.0.0.1',
      port: 0,
      dataDir: tmpDir,
      rateLimitPerMin: 120,
      createLimitPerMin: 5,
    });
    daemon.service.upsertProject({ slug: 'support-bot', display_name: 'Support Bot' });
    daemon.service.upsertProject({ slug: 'backend-api', display_name: 'Backend API' });
    daemon.service.upsertProject({ slug: 'web-client', display_name: 'Web Client' });
  });

  afterEach(async () => {
    await daemon.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it('enforces fail-closed bearer auth, rejects query tokens, CORS origin, and sets security headers', async () => {
    const health = await fetch(`${daemon.url}/api/health`);
    expect(health.status).toBe(200);
    expect(health.headers.get('x-content-type-options')).toBe('nosniff');
    expect(health.headers.get('x-frame-options')).toBe('DENY');
    expect(health.headers.get('cache-control')).toBe('no-store');
    expect(health.headers.get('access-control-allow-origin')).toBeNull();

    const noAuth = await fetch(`${daemon.url}/api/projects`);
    expect(noAuth.status).toBe(401);

    const badAuth = await fetch(`${daemon.url}/api/projects`, {
      headers: { Authorization: 'Bearer wrong-token-1234567890' },
    });
    expect(badAuth.status).toBe(401);

    const queryTok = await fetch(`${daemon.url}/api/projects?token=${daemon.token}`);
    expect(queryTok.status).toBe(400);

    const cors = await fetch(`${daemon.url}/api/health`, {
      headers: { Origin: 'https://evil.example' },
    });
    expect(cors.status).toBe(403);

    const ok = await fetch(`${daemon.url}/api/projects`, {
      headers: { Authorization: `Bearer ${daemon.token}` },
    });
    expect(ok.status).toBe(200);
  });

  it('refuses to bind non-loopback host', async () => {
    await expect(
      startBoardDaemon({ host: '0.0.0.0', port: 0, dataDir: tmpDir }),
    ).rejects.toThrow(/Refusing to bind non-loopback host/);
  });

  it('rate-limits ticket creation bursts with 429', async () => {
    const statuses: number[] = [];
    for (let i = 0; i < 6; i++) {
      const res = await fetch(`${daemon.url}/api/tickets`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${daemon.token}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          source_project: 'support-bot',
          target_project: 'backend-api',
          title: `Burst ${i}`,
          description: 'desc',
        }),
      });
      statuses.push(res.status);
    }
    expect(statuses.slice(0, 5).every((s) => s === 201)).toBe(true);
    expect(statuses[5]).toBe(429);
  });

  it('wakes GET /events/wait immediately and coalesces rapid events', async () => {
    const client = new BoardClient({ baseUrl: daemon.url, token: daemon.token });
    const start = Date.now();

    const waitPromise = client.waitForEvents({
      project: 'backend-api',
      since_seq: 0,
      timeout_sec: 10,
      debounce_ms: 150,
    });

    setTimeout(() => {
      void client
        .createTicket({
          source_project: 'support-bot',
          target_project: 'backend-api',
          title: 'First rapid',
          description: 'one',
        })
        .then(() =>
          client.createTicket({
            source_project: 'support-bot',
            target_project: 'backend-api',
            title: 'Second rapid',
            description: 'two',
          }),
        );
    }, 50);

    const res = await waitPromise;
    const elapsed = Date.now() - start;
    expect(res.timed_out).toBe(false);
    expect(elapsed).toBeLessThan(1500);
    expect(res.events.length).toBe(2);
    expect(res.latest_seq).toBeGreaterThanOrEqual(2);
  });

  it('streams events over SSE GET /events/stream', async () => {
    const controller = new AbortController();
    const res = await fetch(`${daemon.url}/events/stream?since_seq=0`, {
      headers: { Authorization: `Bearer ${daemon.token}` },
      signal: controller.signal,
    });
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toContain('text/event-stream');

    const reader = res.body!.getReader();
    const decoder = new TextDecoder();
    const client = new BoardClient({ baseUrl: daemon.url, token: daemon.token });
    await client.createTicket({
      source_project: 'support-bot',
      target_project: 'backend-api',
      title: 'SSE ping ticket',
      description: 'sse check',
    });

    let collected = '';
    const deadline = Date.now() + 3000;
    while (Date.now() < deadline && !collected.includes('ticket.created')) {
      const { value, done } = await reader.read();
      if (done) break;
      collected += decoder.decode(value, { stream: true });
    }
    controller.abort();
    expect(collected).toContain('event: ticket.created');
    expect(collected).toContain('SSE ping ticket');
  });

  it('supports priority queue, claim/release, and dependency HTTP endpoints', async () => {
    const authHeaders = {
      Authorization: `Bearer ${daemon.token}`,
      'Content-Type': 'application/json',
    };
    const client = new BoardClient({ baseUrl: daemon.url, token: daemon.token });

    const tLow = await client.createTicket({
      source_project: 'support-bot',
      target_project: 'backend-api',
      severity: 'P2',
      title: 'Low prio API task',
      description: 'later',
      labels: ['api'],
      milestone: 'v1.0',
    });
    const tHigh = await client.createTicket({
      source_project: 'support-bot',
      target_project: 'backend-api',
      severity: 'P1',
      priority_rank: 10,
      title: 'High prio API task',
      description: 'first',
      labels: ['api', 'auth'],
      milestone: 'v1.0',
    });
    const tBlocked = await client.createTicket({
      source_project: 'support-bot',
      target_project: 'backend-api',
      severity: 'P0',
      title: 'Blocked P0 task',
      description: 'blocked by high',
      labels: ['api'],
      milestone: 'v1.0',
      depends_on: [tHigh.ticket.id],
    });

    const qRes = await fetch(
      `${daemon.url}/api/tickets?ready_only=true&sort=priority&label=api&milestone=v1.0`,
      { headers: authHeaders },
    );
    expect(qRes.status).toBe(200);
    const qBody = (await qRes.json()) as { tickets: Array<{ id: string }> };
    expect(qBody.tickets.map((t) => t.id)).toEqual([tHigh.ticket.id, tLow.ticket.id]);

    // claim-next picks tHigh
    const cnRes = await fetch(`${daemon.url}/api/tickets/claim-next`, {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({
        project_slug: 'backend-api',
        conversation_id: 'conv-http-1',
        label: 'api',
        milestone: 'v1.0',
      }),
    });
    expect(cnRes.status).toBe(200);
    const cnBody = (await cnRes.json()) as { claimed: boolean; ticket: { id: string } };
    expect(cnBody.claimed).toBe(true);
    expect(cnBody.ticket.id).toBe(tHigh.ticket.id);

    // Competing claim returns 409
    const competeRes = await fetch(`${daemon.url}/api/tickets/${tHigh.ticket.id}/claim`, {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({ conversation_id: 'conv-http-2' }),
    });
    expect(competeRes.status).toBe(409);

    // Non-owner release returns 409
    const badRel = await fetch(`${daemon.url}/api/tickets/${tHigh.ticket.id}/release`, {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({ conversation_id: 'conv-http-2' }),
    });
    expect(badRel.status).toBe(409);

    // Owner release returns 200
    const okRel = await fetch(`${daemon.url}/api/tickets/${tHigh.ticket.id}/release`, {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({ conversation_id: 'conv-http-1', reason: 'paused' }),
    });
    expect(okRel.status).toBe(200);

    // Cycle rejected with 400
    const cycleRes = await fetch(`${daemon.url}/api/tickets/${tHigh.ticket.id}/dependencies`, {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({ add: [tBlocked.ticket.id] }),
    });
    expect(cycleRes.status).toBe(400);

    // Remove dependency clears blocked_by
    const remRes = await fetch(`${daemon.url}/api/tickets/${tBlocked.ticket.id}/dependencies`, {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({ remove: [tHigh.ticket.id] }),
    });
    expect(remRes.status).toBe(200);
    const remBody = (await remRes.json()) as { ticket: { is_blocked: boolean; blocked_by: string[] } };
    expect(remBody.ticket.is_blocked).toBe(false);
    expect(remBody.ticket.blocked_by).toEqual([]);

    // Now tBlocked can be claimed directly
    const claimBlockedNow = await fetch(`${daemon.url}/api/tickets/${tBlocked.ticket.id}/claim`, {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({ conversation_id: 'conv-http-2' }),
    });
    expect(claimBlockedNow.status).toBe(200);
  });

  it('filters GET /api/dispatch/pending by node_id (includes matching + null, excludes other nodes)', async () => {
    daemon.service.upsertProject({ slug: 'proj-desk', display_name: 'Desk Project', node_id: 'desktop-a' });
    daemon.service.upsertProject({ slug: 'proj-srv', display_name: 'Server Project', node_id: 'server-b' });
    daemon.service.upsertProject({ slug: 'proj-legacy', display_name: 'Legacy Project', node_id: null });

    daemon.service.subscribe({ project_slug: 'proj-desk', conversation_id: 'conv-desk', node_id: 'desktop-a', mode: 'push' });
    daemon.service.subscribe({ project_slug: 'proj-srv', conversation_id: 'conv-srv', node_id: 'server-b', mode: 'push' });
    daemon.service.subscribe({ project_slug: 'proj-legacy', conversation_id: 'conv-legacy', mode: 'push' });

    const client = new BoardClient({ baseUrl: daemon.url, token: daemon.token });
    await client.createTicket({ source_project: 'support-bot', target_project: 'proj-desk', title: 'Desk ticket', description: 'd' });
    await client.createTicket({ source_project: 'support-bot', target_project: 'proj-srv', title: 'Srv ticket', description: 's' });
    await client.createTicket({ source_project: 'support-bot', target_project: 'proj-legacy', title: 'Legacy ticket', description: 'l' });

    const res = await fetch(`${daemon.url}/api/dispatch/pending?node_id=desktop-a`, {
      headers: { Authorization: `Bearer ${daemon.token}` },
    });
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      deliveries: Array<{ recipient_conversation_id: string; recipient_node_id: string | null }>;
    };
    const recipients = body.deliveries.map((d) => d.recipient_conversation_id).sort();
    expect(recipients).toEqual(['conv-desk', 'conv-legacy']);
  });

  it('supports ticket watchers CRUD API and GET /events/wait?ticket_id filtering', async () => {
    const client = new BoardClient({ baseUrl: daemon.url, token: daemon.token });
    const t1 = await client.createTicket({
      source_project: 'support-bot',
      target_project: 'backend-api',
      title: 'Watched ticket 1',
      description: 'one',
    });
    const t2 = await client.createTicket({
      source_project: 'support-bot',
      target_project: 'backend-api',
      title: 'Unwatched ticket 2',
      description: 'two',
    });

    const wRes = await client.watchTicket(t1.ticket.id, {
      conversation_id: 'conv-watcher-http',
      project_slug: 'support-bot',
      role: 'observer',
      mode: 'pull',
      notify_on_progress: true,
    });
    expect(wRes.watcher.notify_on_progress).toBe(true);

    const listRes = await client.listTicketWatchers(t1.ticket.id);
    expect(listRes.watchers.some((w) => w.conversation_id === 'conv-watcher-http')).toBe(true);

    const waitPromise = client.waitForEvents({
      ticket_id: t1.ticket.id,
      since_seq: t2.event_seq,
      timeout_sec: 10,
      debounce_ms: 80,
    });

    await client.postComment(t2.ticket.id, {
      comment_type: 'progress',
      body: 'noise on t2',
      author_project: 'backend-api',
    });
    await new Promise((r) => setTimeout(r, 120));
    await client.postComment(t1.ticket.id, {
      comment_type: 'progress',
      body: 'signal on t1',
      author_project: 'backend-api',
    });

    const waited = await waitPromise;
    expect(waited.timed_out).toBe(false);
    expect(waited.events).toHaveLength(1);
    expect(waited.events[0].ticket_id).toBe(t1.ticket.id);

    const delRes = await client.unwatchTicket(t1.ticket.id, 'conv-watcher-http');
    expect(delRes.ok).toBe(true);
    const afterList = await client.listTicketWatchers(t1.ticket.id);
    expect(afterList.watchers.some((w) => w.conversation_id === 'conv-watcher-http')).toBe(false);
  });
});
