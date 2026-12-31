import { EventEmitter } from 'node:events';
import type { BoardEvent } from '../shared/types.js';

export interface EventFilter {
  projectSlug?: string;
  conversationId?: string;
  ticketId?: string;
  sinceSeq: number;
  timeoutMs: number;
  debounceMs: number;
  signal?: AbortSignal;
}

export interface WaitResult {
  events: BoardEvent[];
  latest_seq: number;
  timed_out: boolean;
}

export class EventBus {
  private readonly emitter = new EventEmitter();

  constructor(
    private readonly readEventsSince: (params: {
      sinceSeq: number;
      projectSlug?: string;
      conversationId?: string;
      ticketId?: string;
    }) => BoardEvent[],
    private readonly readLatestSeq: () => number,
  ) {
    this.emitter.setMaxListeners(100);
  }

  publish(event: BoardEvent): void {
    this.emitter.emit('event', event);
  }

  subscribe(handler: (event: BoardEvent) => void): () => void {
    this.emitter.on('event', handler);
    return () => {
      this.emitter.off('event', handler);
    };
  }

  waitForEvents(filter: EventFilter): Promise<WaitResult> {
    const existing = this.readEventsSince({
      sinceSeq: filter.sinceSeq,
      projectSlug: filter.projectSlug,
      conversationId: filter.conversationId,
      ticketId: filter.ticketId,
    });
    if (existing.length > 0) {
      return Promise.resolve({
        events: existing,
        latest_seq: Math.max(this.readLatestSeq(), ...existing.map((e) => e.seq)),
        timed_out: false,
      });
    }

    const timeoutMs = Math.max(50, Math.min(300_000, filter.timeoutMs));
    const debounceMs = Math.max(0, Math.min(5_000, filter.debounceMs));

    return new Promise<WaitResult>((resolve) => {
      let settled = false;
      let timeoutTimer: NodeJS.Timeout | undefined;
      let debounceTimer: NodeJS.Timeout | undefined;

      const finish = (timedOut: boolean) => {
        if (settled) return;
        settled = true;
        if (timeoutTimer) clearTimeout(timeoutTimer);
        if (debounceTimer) clearTimeout(debounceTimer);
        this.emitter.off('event', onEvent);
        filter.signal?.removeEventListener('abort', onAbort);

        const events = timedOut
          ? []
          : this.readEventsSince({
              sinceSeq: filter.sinceSeq,
              projectSlug: filter.projectSlug,
              conversationId: filter.conversationId,
              ticketId: filter.ticketId,
            });
        resolve({
          events,
          latest_seq: Math.max(this.readLatestSeq(), ...events.map((e) => e.seq), filter.sinceSeq),
          timed_out: timedOut && events.length === 0,
        });
      };

      const onEvent = () => {
        if (settled) return;
        // Double-check DB filter to avoid waking unrelated project waiters
        const matching = this.readEventsSince({
          sinceSeq: filter.sinceSeq,
          projectSlug: filter.projectSlug,
          conversationId: filter.conversationId,
          ticketId: filter.ticketId,
        });
        if (matching.length === 0) return;

        if (debounceMs === 0) {
          finish(false);
          return;
        }
        if (!debounceTimer) {
          debounceTimer = setTimeout(() => finish(false), debounceMs);
        }
      };

      const onAbort = () => {
        finish(true);
      };

      if (filter.signal?.aborted) {
        finish(true);
        return;
      }

      this.emitter.on('event', onEvent);
      filter.signal?.addEventListener('abort', onAbort, { once: true });
      timeoutTimer = setTimeout(() => finish(true), timeoutMs);
    });
  }
}
