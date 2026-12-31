import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { resolveNodeId } from '../shared/auth.js';
import { BoardClient } from '../shared/client.js';
import { formatUntrustedWakePrompt, sanitizeSingleLine, scrubSensitiveText } from '../shared/sanitize.js';
import type { BoardEvent, Delivery, Project, Ticket } from '../shared/types.js';

const execFileAsync = promisify(execFile);

interface PendingDelivery extends Delivery {
  ticket: Ticket | null;
  event: BoardEvent | null;
  target_project_record: Project | null;
}

export interface DispatcherOptions {
  client?: BoardClient;
  nodeId?: string;
  debounceMs?: number;
  watchdogIntervalMs?: number;
  lsAddress?: string;
  csrfToken?: string;
  agentApiExe?: string;
  log?: (msg: string) => void;
}

function resolveAgentApiCall(args: string[], overrideExe?: string): { file: string; args: string[] } {
  const exe = (overrideExe ?? process.env.ANTIGRAVITY_AGENTAPI_EXE)?.trim();
  if (exe) {
    return { file: exe, args: ['agentapi', ...args] };
  }
  return { file: 'agentapi', args };
}

async function callAgentApi(
  args: string[],
  overrideExe?: string,
  timeoutMs = 15_000,
): Promise<{ stdout: string; stderr: string }> {
  const cmd = resolveAgentApiCall(args, overrideExe);
  const { stdout, stderr } = await execFileAsync(cmd.file, cmd.args, {
    shell: false,
    timeout: timeoutMs,
    maxBuffer: 1024 * 1024,
  });
  return { stdout: String(stdout ?? ''), stderr: String(stderr ?? '') };
}

function parseSseFrames(chunk: string): { events: Array<{ id?: string; event?: string; data?: string }>; remainder: string } {
  const normalized = chunk.replace(/\r\n/g, '\n');
  const blocks = normalized.split('\n\n');
  const remainder = blocks.pop() ?? '';
  const events: Array<{ id?: string; event?: string; data?: string }> = [];

  for (const block of blocks) {
    if (!block.trim()) continue;
    let id: string | undefined;
    let event: string | undefined;
    const dataLines: string[] = [];
    for (const line of block.split('\n')) {
      if (line.startsWith(':')) continue;
      if (line.startsWith('id:')) {
        id = line.slice(3).trim();
      } else if (line.startsWith('event:')) {
        event = line.slice(6).trim();
      } else if (line.startsWith('data:')) {
        dataLines.push(line.slice(5).trimStart());
      }
    }
    if (dataLines.length > 0) {
      events.push({ id, event, data: dataLines.join('\n') });
    }
  }
  return { events, remainder };
}

export class BoardDispatcher {
  private readonly client: BoardClient;
  private readonly nodeId: string;
  private readonly debounceMs: number;
  private readonly watchdogIntervalMs: number;
  private readonly lsAddress?: string;
  private readonly csrfToken?: string;
  private readonly agentApiExe?: string;
  private readonly log: (msg: string) => void;

  private running = false;
  private abortController: AbortController | null = null;
  private watchdogTimer: NodeJS.Timeout | null = null;
  private lastSeq = 0;
  private readonly debounceTimers = new Map<string, NodeJS.Timeout>();
  private readonly pendingGroups = new Map<string, Map<number, PendingDelivery>>();
  private readonly inFlightKeys = new Set<string>();

  constructor(options: DispatcherOptions = {}) {
    this.client = options.client ?? new BoardClient();
    this.nodeId = options.nodeId?.trim() || resolveNodeId();
    this.debounceMs = options.debounceMs ?? 1200;
    this.watchdogIntervalMs = options.watchdogIntervalMs ?? 30_000;
    this.lsAddress = options.lsAddress ?? process.env.ANTIGRAVITY_LS_ADDRESS?.trim();
    this.csrfToken = options.csrfToken ?? process.env.ANTIGRAVITY_CSRF_TOKEN?.trim();
    this.agentApiExe = options.agentApiExe;
    this.log = options.log ?? ((msg) => console.error(`[agent-board-dispatcher] ${msg}`));
  }

  async start(): Promise<void> {
    if (this.running) return;
    this.running = true;
    this.abortController = new AbortController();

    this.log(`Starting dispatcher (board=${this.client.getUrl()}, node=${this.nodeId})`);
    await this.sweepPending();

    this.watchdogTimer = setInterval(() => {
      void this.sweepPending();
    }, this.watchdogIntervalMs);

    void this.streamLoop(this.abortController.signal);
  }

  stop(): void {
    this.running = false;
    this.abortController?.abort();
    this.abortController = null;
    if (this.watchdogTimer) {
      clearInterval(this.watchdogTimer);
      this.watchdogTimer = null;
    }
    for (const timer of this.debounceTimers.values()) {
      clearTimeout(timer);
    }
    this.debounceTimers.clear();
    this.pendingGroups.clear();
  }

  async sweepPending(eventSeq?: number): Promise<void> {
    if (!this.running && eventSeq === undefined) return;
    try {
      const { deliveries } = await this.client.listPendingPushDeliveries(eventSeq, this.nodeId);
      if (deliveries.length === 0) return;

      // Group deliveries by (ticket_id, recipient_key) so bursts coalesce into a single wake
      const groups = new Map<string, PendingDelivery[]>();
      for (const d of deliveries) {
        const key = `${d.ticket_id ?? 'none'}:${d.channel}:${d.recipient_conversation_id ?? d.target_project}`;
        const list = groups.get(key) ?? [];
        list.push(d);
        groups.set(key, list);
      }

      for (const [groupKey, group] of groups) {
        this.scheduleGroup(groupKey, group);
      }
    } catch (err) {
      this.log(`Pending sweep error: ${err instanceof Error ? err.message : 'unknown'}`);
    }
  }

  private scheduleGroup(groupKey: string, items: PendingDelivery[]): void {
    let bucket = this.pendingGroups.get(groupKey);
    if (!bucket) {
      bucket = new Map();
      this.pendingGroups.set(groupKey, bucket);
    }
    for (const item of items) {
      bucket.set(item.id, item);
    }

    if (this.inFlightKeys.has(groupKey)) return;
    const existing = this.debounceTimers.get(groupKey);
    if (existing) clearTimeout(existing);

    const delay = this.debounceMs;
    if (delay <= 0) {
      const merged = [...bucket.values()];
      this.pendingGroups.delete(groupKey);
      void this.dispatchGroup(groupKey, merged);
      return;
    }
    const timer = setTimeout(() => {
      this.debounceTimers.delete(groupKey);
      const current = this.pendingGroups.get(groupKey);
      this.pendingGroups.delete(groupKey);
      if (current && current.size > 0) {
        void this.dispatchGroup(groupKey, [...current.values()]);
      }
    }, delay);
    this.debounceTimers.set(groupKey, timer);
  }

  async dispatchGroup(groupKey: string, items: PendingDelivery[]): Promise<void> {
    if (items.length === 0 || this.inFlightKeys.has(groupKey)) return;
    this.inFlightKeys.add(groupKey);
    try {
      // Latest item drives the prompt content; earlier items in the coalesced burst are marked dispatched together
      const primary = items[items.length - 1];
      const ticket = primary.ticket;
      const event = primary.event;
      if (!ticket || !event) {
        for (const d of items) {
          await this.client.updateDispatchState(d.id, { state: 'failed', error: 'Missing ticket or event record' });
        }
        return;
      }

      const scrubPatterns = primary.target_project_record?.policy.scrub_patterns ?? [];
      const extraBody =
        typeof event.payload.preview === 'string' && event.payload.preview.length > 0
          ? event.payload.preview
          : undefined;
      const prompt = formatUntrustedWakePrompt(event, ticket, primary.id, extraBody, scrubPatterns);

      if (primary.channel === 'push_spawn') {
        await this.dispatchSpawn(items, ticket, primary.target_project_record, prompt);
        return;
      }

      // push_existing
      const targetConvId = primary.recipient_conversation_id;
      if (!targetConvId) {
        if (primary.target_project_record?.auto_spawn_on_missing && primary.target_project_record.antigravity_project_id) {
          await this.dispatchSpawn(items, ticket, primary.target_project_record, prompt);
        } else {
          for (const d of items) {
            await this.client.updateDispatchState(d.id, {
              state: 'failed',
              error: 'No recipient conversation ID configured',
            });
          }
        }
        return;
      }

      // Check conversation metadata first; if archived/missing and auto_spawn is allowed, spawn instead
      let conversationMissing = false;
      try {
        const meta = await callAgentApi(['get-conversation-metadata', targetConvId], this.agentApiExe, 8000);
        if (/"archived"\s*:\s*true/.test(meta.stdout)) {
          conversationMissing = true;
        }
      } catch (err) {
        const msg = err instanceof Error ? err.message : '';
        if (/not found|unknown|404/i.test(msg)) {
          conversationMissing = true;
        }
      }

      if (conversationMissing) {
        if (primary.target_project_record?.auto_spawn_on_missing && primary.target_project_record.antigravity_project_id) {
          await this.dispatchSpawn(items, ticket, primary.target_project_record, prompt);
          return;
        }
        for (const d of items) {
          await this.client.updateDispatchState(d.id, {
            state: 'failed',
            error: 'Subscribed conversation is archived or missing',
          });
        }
        return;
      }

      const wakeTitle = sanitizeSingleLine(`Agent Board: ${ticket.id}`, 80);
      try {
        try {
          await callAgentApi(
            ['send-message', '--as-user', `--title=${wakeTitle}`, targetConvId, prompt],
            this.agentApiExe,
          );
        } catch (asUserErr) {
          this.log(`send-message --as-user failed for ${ticket.id}, retrying without --as-user`);
          await callAgentApi(
            ['send-message', `--title=${wakeTitle}`, targetConvId, prompt],
            this.agentApiExe,
          );
          void asUserErr;
        }

        for (const d of items) {
          await this.client.updateDispatchState(d.id, {
            state: 'dispatched',
            recipient_conversation_id: targetConvId,
            channel: 'push_existing',
          });
        }
        this.log(`Dispatched ${ticket.id} -> existing ${targetConvId} (${items.length} coalesced)`);
      } catch (err) {
        const errText = scrubSensitiveText(err instanceof Error ? err.message : 'agentapi send-message failed').slice(0, 300);
        for (const d of items) {
          await this.client.updateDispatchState(d.id, { state: 'failed', error: errText });
        }
        this.log(`Failed dispatching ${ticket.id} -> ${targetConvId}: ${errText}`);
      }
    } finally {
      this.inFlightKeys.delete(groupKey);
      const leftover = this.pendingGroups.get(groupKey);
      if (leftover && leftover.size > 0) {
        this.scheduleGroup(groupKey, []);
      }
    }
  }

  private async dispatchSpawn(
    items: PendingDelivery[],
    ticket: Ticket,
    project: Project | null,
    prompt: string,
  ): Promise<void> {
    const projectId = project?.antigravity_project_id;
    if (!projectId) {
      for (const d of items) {
        await this.client.updateDispatchState(d.id, {
          state: 'failed',
          error: 'Target project has no antigravity_project_id configured for spawn',
        });
      }
      return;
    }

    if (!this.lsAddress || !this.csrfToken) {
      for (const d of items) {
        await this.client.updateDispatchState(d.id, {
          state: 'failed',
          error: 'ANTIGRAVITY_LS_ADDRESS or ANTIGRAVITY_CSRF_TOKEN unavailable',
        });
      }
      return;
    }

    const endpoint = `http://${this.lsAddress}/product.v1.ConversationService/CreateConversation`;
    const title = sanitizeSingleLine(`[${ticket.id}] ${ticket.title}`, 100);
    const model = project.policy.spawn_model || 'flash';

    try {
      const res = await fetch(endpoint, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Connect-Protocol-Version': '1',
          'x-antigravity-csrf-token': this.csrfToken,
        },
        body: JSON.stringify({
          projectId,
          title,
          tags: ['agent-board', `ticket:${ticket.id}`, `project:${ticket.target_project}`],
          model,
          prompt: [{ text: prompt }],
        }),
        signal: AbortSignal.timeout(15_000),
      });

      const raw = await res.text();
      if (!res.ok) {
        throw new Error(`CreateConversation HTTP ${res.status}`);
      }
      const parsed = JSON.parse(raw) as { conversation?: { id?: string } };
      const spawnedId = parsed.conversation?.id;
      if (!spawnedId) {
        throw new Error('CreateConversation returned no conversation.id');
      }

      for (const d of items) {
        await this.client.updateDispatchState(d.id, {
          state: 'dispatched',
          recipient_conversation_id: spawnedId,
          set_ticket_assignee: true,
          channel: 'push_spawn',
        });
      }
      this.log(`Spawned conversation ${spawnedId} for ${ticket.id} in project ${project.slug}`);
    } catch (err) {
      const errText = scrubSensitiveText(err instanceof Error ? err.message : 'CreateConversation failed').slice(0, 300);
      for (const d of items) {
        await this.client.updateDispatchState(d.id, { state: 'failed', error: errText });
      }
      this.log(`Failed spawning conversation for ${ticket.id}: ${errText}`);
    }
  }

  private async streamLoop(signal: AbortSignal): Promise<void> {
    let backoffMs = 1000;
    while (this.running && !signal.aborted) {
      try {
        const url = new URL('/events/stream', this.client.getUrl());
        if (this.lastSeq > 0) {
          url.searchParams.set('since_seq', String(this.lastSeq));
        }

        const res = await fetch(url, {
          method: 'GET',
          headers: {
            Authorization: `Bearer ${this.client.getToken()}`,
            Accept: 'text/event-stream',
          },
          signal,
        });

        if (!res.ok || !res.body) {
          throw new Error(`SSE HTTP ${res.status}`);
        }

        backoffMs = 1000;
        const reader = res.body.getReader();
        const decoder = new TextDecoder();
        let buffer = '';

        while (this.running && !signal.aborted) {
          const { value, done } = await reader.read();
          if (done) break;
          buffer += decoder.decode(value, { stream: true });
          const parsed = parseSseFrames(buffer);
          buffer = parsed.remainder;

          for (const frame of parsed.events) {
            if (frame.id) {
              const seqNum = Number(frame.id);
              if (Number.isFinite(seqNum) && seqNum > this.lastSeq) {
                this.lastSeq = seqNum;
                await this.sweepPending(seqNum);
              }
            }
          }
        }
      } catch (err) {
        if (!this.running || signal.aborted) break;
        this.log(`SSE disconnected (${err instanceof Error ? err.message : 'unknown'}), retrying in ${backoffMs}ms`);
        await new Promise<void>((resolve) => {
          const t = setTimeout(resolve, backoffMs);
          signal.addEventListener('abort', () => {
            clearTimeout(t);
            resolve();
          }, { once: true });
        });
        backoffMs = Math.min(15_000, Math.floor(backoffMs * 1.8));
      }
    }
  }
}

const isMain = process.argv[1] && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url;
if (isMain) {
  const dispatcher = new BoardDispatcher();
  void dispatcher.start();
  const shutdown = () => {
    dispatcher.stop();
    process.exit(0);
  };
  process.once('SIGINT', shutdown);
  process.once('SIGTERM', shutdown);
}
