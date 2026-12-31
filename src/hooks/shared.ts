import fs from 'node:fs';
import path from 'node:path';
import { BoardClient } from '../shared/client.js';

export interface HookInput {
  conversationId?: string;
  workspacePaths?: string[];
  artifactDirectoryPath?: string;
  invocationNum?: number;
  hookEventName?: string;
}

interface HookState {
  seenSeqs: number[];
}

export async function readStdinJson<T>(): Promise<T | null> {
  const chunks: Buffer[] = [];
  for await (const chunk of process.stdin) {
    chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
  }
  const raw = Buffer.concat(chunks).toString('utf-8').trim();
  if (!raw) return null;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return null;
  }
}

function safeStateFilePath(artifactDir: string | undefined): string | null {
  if (!artifactDir || typeof artifactDir !== 'string') return null;
  const resolvedRoot = path.resolve(artifactDir);
  const candidate = path.resolve(resolvedRoot, 'scratch', '.agent-board-hook-state.json');
  if (!candidate.startsWith(resolvedRoot + path.sep)) {
    return null;
  }
  return candidate;
}

function readSeenSeqs(statePath: string | null): Set<number> {
  if (!statePath || !fs.existsSync(statePath)) return new Set();
  try {
    const parsed = JSON.parse(fs.readFileSync(statePath, 'utf-8')) as HookState;
    if (Array.isArray(parsed.seenSeqs)) {
      return new Set(parsed.seenSeqs.filter((n) => typeof n === 'number' && Number.isFinite(n)));
    }
  } catch {
    // Ignore corrupt cache and treat as empty
  }
  return new Set();
}

function writeSeenSeqs(statePath: string | null, seqs: Set<number>): void {
  if (!statePath) return;
  try {
    const dir = path.dirname(statePath);
    fs.mkdirSync(dir, { recursive: true });
    const sorted = [...seqs].sort((a, b) => a - b).slice(-200);
    fs.writeFileSync(statePath, JSON.stringify({ seenSeqs: sorted }), 'utf-8');
  } catch {
    // Best-effort state persistence; never fail hook
  }
}

export async function buildHookInjection(input: HookInput): Promise<Record<string, unknown>> {
  const convId = input.conversationId?.trim();
  const wsPath = Array.isArray(input.workspacePaths) && input.workspacePaths.length > 0 ? input.workspacePaths[0] : undefined;
  if (!convId && !wsPath) return {};

  try {
    const client = new BoardClient({ timeoutMs: 800 });
    const inbox = await client.listInbox({
      conversation_id: convId,
      workspace_path: wsPath,
      limit: 20,
    });
    if (!inbox.deliveries || inbox.deliveries.length === 0) return {};

    const statePath = safeStateFilePath(input.artifactDirectoryPath);
    const seen = readSeenSeqs(statePath);
    const unseen = inbox.deliveries.filter((d) => !seen.has(d.event_seq));
    if (unseen.length === 0) return {};

    for (const d of unseen) {
      seen.add(d.event_seq);
    }
    writeSeenSeqs(statePath, seen);

    const ticketIds = [...new Set(unseen.map((d) => d.ticket_id).filter(Boolean))].slice(0, 5);
    const preview = ticketIds.length > 0 ? `（${ticketIds.join(', ')}）` : '';
    const msg = `[Agent Board] 你有 ${unseen.length} 条未确认的跨项目工单通知${preview}。请在适当时机调用 board_list_inbox / board_get_ticket 查看并确认（board_ack_delivery）。`;

    return {
      injectSteps: [
        {
          systemMessage: {
            systemMessage: msg,
          },
        },
      ],
    };
  } catch {
    // Fail open: daemon stopped or timeout must never block an active agent session
    return {};
  }
}
