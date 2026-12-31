import { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import { App, applyDocumentTheme, applyHostStyleVariables } from '@modelcontextprotocol/ext-apps';
import type {
  BoardSnapshot,
  DispatchMode,
  Ticket,
  TicketDetail,
  TicketKind,
  TicketSeverity,
  TicketStatus,
} from '../shared/types.js';
import { normalizeLocale } from '../shared/i18n.js';
import { CreateTicketDialog } from './CreateTicketDialog.js';
import { DiagnosticsPanel } from './DiagnosticsPanel.js';
import {
  detectInitialLocale,
  formatRelativeTime,
  getUiMessages,
  getUrlLocaleOverride,
  LOCALE_OPTIONS,
  type Locale,
} from './i18n.js';
import { projectLabel, severityClass, statusBadgeClass } from './labels.js';
import { TicketDrawer } from './TicketDrawer.js';

type StatusFilter = 'all' | 'ready' | 'open' | 'in_progress' | 'need_info' | 'waiting_human' | 'resolved';

const STATUS_FILTER_IDS: StatusFilter[] = [
  'all',
  'ready',
  'open',
  'in_progress',
  'need_info',
  'waiting_human',
  'resolved',
];

const SEVERITY_ORDER: Record<TicketSeverity, number> = {
  P0: 0,
  P1: 1,
  P2: 2,
  P3: 3,
};

type ColumnKey = 'todo' | 'doing' | 'attention' | 'done';

const COLUMN_KEYS: ColumnKey[] = ['todo', 'doing', 'attention', 'done'];

function ticketColumn(status: TicketStatus): ColumnKey {
  if (status === 'open' || status === 'triaged') return 'todo';
  if (status === 'in_progress') return 'doing';
  if (status === 'need_info' || status === 'waiting_human') return 'attention';
  return 'done';
}

function shouldShowCardStatus(status: TicketStatus): boolean {
  // Omit redundant badges when card status matches its single-status column header
  return status !== 'open' && status !== 'in_progress' && status !== 'resolved';
}

function matchStatusFilter(ticket: Ticket, filter: StatusFilter): boolean {
  if (filter === 'all') return true;
  if (filter === 'ready') {
    return (ticket.status === 'open' || ticket.status === 'triaged') && !ticket.is_blocked;
  }
  if (filter === 'open') return ticket.status === 'open' || ticket.status === 'triaged';
  if (filter === 'resolved') {
    return ticket.status === 'resolved' || ticket.status === 'verified' || ticket.status === 'closed';
  }
  return ticket.status === filter;
}

function compareTickets(a: Ticket, b: Ticket): number {
  const blockedDiff = Number(Boolean(a.is_blocked)) - Number(Boolean(b.is_blocked));
  if (blockedDiff !== 0) return blockedDiff;
  const sevDiff = SEVERITY_ORDER[a.severity] - SEVERITY_ORDER[b.severity];
  if (sevDiff !== 0) return sevDiff;
  const rankDiff = (b.priority_rank ?? 0) - (a.priority_rank ?? 0);
  if (rankDiff !== 0) return rankDiff;
  const ta = Date.parse(a.created_at);
  const tb = Date.parse(b.created_at);
  if (Number.isFinite(ta) && Number.isFinite(tb) && ta !== tb) return ta - tb;
  return a.created_at.localeCompare(b.created_at);
}

type ViewPhase = 'loading' | 'offline' | 'ready';

export function BoardApp() {
  const projectSelectId = useId();
  const searchInputId = useId();
  const langSelectId = useId();

  const appRef = useRef<App | null>(null);
  const pollInFlightRef = useRef(false);
  const filtersRef = useRef({ project: '', search: '' });
  const manualLocaleRef = useRef(getUrlLocaleOverride() !== null);

  const [locale, setLocale] = useState<Locale>(() => detectInitialLocale());
  const t = useMemo(() => getUiMessages(locale), [locale]);
  const tRef = useRef(t);
  tRef.current = t;

  const [phase, setPhase] = useState<ViewPhase>('loading');
  const [snapshot, setSnapshot] = useState<BoardSnapshot | null>(null);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  const [projectFilter, setProjectFilter] = useState('');
  const [statusFilter, setStatusFilter] = useState<StatusFilter>('all');
  const [searchQuery, setSearchQuery] = useState('');

  const [selectedTicketId, setSelectedTicketId] = useState<string | null>(null);
  const [ticketDetail, setTicketDetail] = useState<TicketDetail | null>(null);
  const [detailLoading, setDetailLoading] = useState(false);
  const [detailError, setDetailError] = useState<string | null>(null);

  const [createOpen, setCreateOpen] = useState(false);
  const [diagOpen, setDiagOpen] = useState(false);

  filtersRef.current = { project: projectFilter, search: searchQuery };

  useEffect(() => {
    document.documentElement.lang = locale;
    document.title = t.appTitle;
  }, [locale, t.appTitle]);

  const callTool = useCallback(async <T,>(name: string, args: Record<string, unknown>): Promise<T> => {
    const app = appRef.current;
    if (!app) {
      throw new Error(tRef.current.notConnected);
    }
    const res = await app.callServerTool({ name, arguments: args });
    if (res.isError) {
      const firstText = res.content?.find((item) => item.type === 'text');
      throw new Error(firstText && 'text' in firstText ? firstText.text : tRef.current.actionFailed);
    }
    return (res.structuredContent ?? {}) as T;
  }, []);

  const refreshSnapshot = useCallback(async () => {
    if (!appRef.current || pollInFlightRef.current) return;
    pollInFlightRef.current = true;
    try {
      const data = await callTool<BoardSnapshot>('board_app_snapshot', {
        project: filtersRef.current.project || undefined,
        search: filtersRef.current.search.trim() || undefined,
      });
      if (Array.isArray(data.tickets)) {
        setSnapshot(data);
        setPhase('ready');
        setErrorMessage(null);
      }
    } catch (err) {
      setPhase((prev) => (prev === 'ready' ? prev : 'offline'));
      setErrorMessage(err instanceof Error ? err.message : tRef.current.connectionFailed);
    } finally {
      pollInFlightRef.current = false;
    }
  }, [callTool]);

  const loadTicketDetail = useCallback(
    async (ticketId: string) => {
      setDetailLoading(true);
      setDetailError(null);
      try {
        const data = await callTool<TicketDetail>('board_app_ticket_detail', { ticket_id: ticketId });
        setTicketDetail(data);
      } catch (err) {
        setDetailError(err instanceof Error ? err.message : tRef.current.loadDetailFailed);
      } finally {
        setDetailLoading(false);
      }
    },
    [callTool],
  );

  // Connect MCP App host bridge (register handlers BEFORE connect!)
  useEffect(() => {
    let cancelled = false;
    const app = new App({ name: 'AgentBoard', version: '0.1.0' }, {});
    appRef.current = app;

    const applyTheme = (theme: 'light' | 'dark' | undefined) => {
      if (!theme) return;
      document.documentElement.dataset.theme = theme;
      applyDocumentTheme(theme);
    };

    const applyHostLocale = (rawLocale: string | undefined) => {
      if (!rawLocale || manualLocaleRef.current) return;
      setLocale(normalizeLocale(rawLocale));
    };

    app.ontoolresult = (result) => {
      if (cancelled) return;
      const sc = result.structuredContent as Partial<BoardSnapshot> & { offline?: boolean; error?: string } | undefined;
      if (sc?.offline) {
        setPhase('offline');
        setErrorMessage(sc.error || tRef.current.daemonNotRunning);
        return;
      }
      if (sc && Array.isArray(sc.tickets) && Array.isArray(sc.projects)) {
        setSnapshot(sc as BoardSnapshot);
        setPhase('ready');
        setErrorMessage(null);
      }
    };

    app.onhostcontextchanged = (ctx) => {
      if (ctx.theme) applyTheme(ctx.theme);
      if (ctx.styles?.variables) applyHostStyleVariables(ctx.styles.variables);
      applyHostLocale((ctx as { locale?: string }).locale);
    };

    void (async () => {
      try {
        await app.connect();
        if (cancelled) return;
        const ctx = app.getHostContext();
        if (ctx?.theme) applyTheme(ctx.theme);
        if (ctx?.styles?.variables) applyHostStyleVariables(ctx.styles.variables);
        applyHostLocale((ctx as { locale?: string } | undefined)?.locale);
        await refreshSnapshot();
      } catch (err) {
        if (!cancelled) {
          setPhase('offline');
          setErrorMessage(err instanceof Error ? err.message : tRef.current.initFailed);
        }
      }
    })();

    return () => {
      cancelled = true;
      appRef.current = null;
    };
  }, [refreshSnapshot]);

  // Sequential polling every 3s (strictly 1 in-flight call, paused when tab hidden)
  useEffect(() => {
    const timer = window.setInterval(() => {
      if (document.hidden) return;
      void refreshSnapshot();
    }, 3000);
    return () => window.clearInterval(timer);
  }, [refreshSnapshot]);

  // Refresh immediately when server-side filter inputs change
  useEffect(() => {
    if (phase === 'ready') {
      void refreshSnapshot();
    }
  }, [projectFilter, searchQuery, phase, refreshSnapshot]);

  const handleSelectTicket = (ticketId: string) => {
    setSelectedTicketId(ticketId);
    setTicketDetail(null);
    void loadTicketDetail(ticketId);
  };

  const handleCloseDetail = () => {
    setSelectedTicketId(null);
    setTicketDetail(null);
    setDetailError(null);
  };

  const handleCreateTicket = async (input: {
    source_project: string;
    target_project: string;
    kind: TicketKind;
    severity: TicketSeverity;
    title: string;
    description: string;
    dedup_key?: string;
    labels?: string[];
    milestone?: string;
    depends_on?: string[];
    parent_id?: string;
  }) => {
    await callTool('board_app_create_ticket', input);
    await refreshSnapshot();
  };

  const handlePostComment = async (ticketId: string, body: string, notifyRequester: boolean) => {
    await callTool('board_app_human_comment', {
      ticket_id: ticketId,
      comment_type: 'human_directive',
      body,
      notify_requester: notifyRequester,
    });
    await Promise.all([loadTicketDetail(ticketId), refreshSnapshot()]);
  };

  const handleDecision = async (ticketId: string, decision: 'approve' | 'reject', note: string) => {
    await callTool('board_app_human_decision', {
      ticket_id: ticketId,
      decision,
      note: note || undefined,
    });
    await Promise.all([loadTicketDetail(ticketId), refreshSnapshot()]);
  };

  const handleUpdateStatus = async (ticketId: string, status: TicketStatus) => {
    await callTool('board_app_update_ticket', {
      ticket_id: ticketId,
      status,
    });
    await Promise.all([loadTicketDetail(ticketId), refreshSnapshot()]);
  };

  const handleRetryDelivery = async (deliveryId: number) => {
    await callTool('board_app_retry_delivery', { delivery_id: deliveryId });
    if (selectedTicketId) {
      await loadTicketDetail(selectedTicketId);
    }
    await refreshSnapshot();
  };

  const handleUpdatePolicy = async (slug: string, dispatchMode: DispatchMode, autoSpawn: boolean) => {
    await callTool('board_app_update_project_policy', {
      slug,
      dispatch_mode: dispatchMode,
      auto_spawn_on_missing: autoSpawn,
    });
    await refreshSnapshot();
  };

  const visibleTickets = useMemo(() => {
    const all = snapshot?.tickets ?? [];
    return all.filter((tItem) => matchStatusFilter(tItem, statusFilter));
  }, [snapshot?.tickets, statusFilter]);

  const groupedTickets = useMemo(() => {
    const map: Record<ColumnKey, Ticket[]> = { todo: [], doing: [], attention: [], done: [] };
    for (const item of visibleTickets) {
      map[ticketColumn(item.status)].push(item);
    }
    for (const key of COLUMN_KEYS) {
      map[key].sort(compareTickets);
    }
    return map;
  }, [visibleTickets]);

  const projects = snapshot?.projects ?? [];
  const waitingHumanCount = snapshot?.stats.waiting_human_count ?? 0;
  const overdueCount = snapshot?.stats.overdue_delivery_count ?? 0;
  const hasActiveFilters = Boolean(projectFilter || statusFilter !== 'all' || searchQuery.trim());

  const handleResetFilters = () => {
    setProjectFilter('');
    setStatusFilter('all');
    setSearchQuery('');
  };

  return (
    <div className="ab-shell">
      <header className="ab-header">
        <div className="ab-header-row">
          <h1 className="ab-title">{t.appTitle}</h1>
          <div className="ab-header-actions">
            <label htmlFor={langSelectId} className="visually-hidden">
              {t.languageLabel}
            </label>
            <select
              id={langSelectId}
              className="ab-select ab-lang-select"
              value={locale}
              onChange={(e) => {
                manualLocaleRef.current = true;
                setLocale(normalizeLocale(e.target.value));
              }}
            >
              {LOCALE_OPTIONS.map((opt) => (
                <option key={opt.code} value={opt.code}>
                  {opt.label}
                </option>
              ))}
            </select>
            <button
              type="button"
              className="ab-btn ab-btn-sm"
              aria-expanded={diagOpen}
              onClick={() => setDiagOpen((v) => !v)}
            >
              {t.diagnosticsBtn}{overdueCount > 0 ? ` (${overdueCount})` : ''}
            </button>
            <button
              type="button"
              className="ab-btn ab-btn-primary ab-btn-sm"
              disabled={phase !== 'ready'}
              onClick={() => setCreateOpen(true)}
            >
              {t.newTicketBtn}
            </button>
          </div>
        </div>

        <search className="ab-filter-bar" aria-label={t.filterAriaLabel}>
          <label htmlFor={projectSelectId} className="visually-hidden">
            {t.projectFilterLabel}
          </label>
          <select
            id={projectSelectId}
            className="ab-select"
            value={projectFilter}
            onChange={(e) => setProjectFilter(e.target.value)}
          >
            <option value="">{t.allProjects}</option>
            {projects.map((p) => (
              <option key={p.slug} value={p.slug}>
                {p.display_name}
              </option>
            ))}
          </select>

          <label htmlFor={searchInputId} className="visually-hidden">
            {t.searchLabel}
          </label>
          <input
            id={searchInputId}
            type="search"
            className="ab-search-input"
            placeholder={t.searchPlaceholder}
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
          />

          {STATUS_FILTER_IDS.map((filterId) => (
            <button
              key={filterId}
              type="button"
              className="ab-pill-btn"
              aria-pressed={statusFilter === filterId}
              onClick={() => setStatusFilter(filterId)}
            >
              {t.filters[filterId]}
              {filterId === 'waiting_human' && waitingHumanCount > 0 ? ` ${waitingHumanCount}` : ''}
            </button>
          ))}
        </search>
      </header>

      <main className="ab-main">
        {phase === 'loading' && (
          <div className="ab-empty-state">
            <span>{t.loadingBoard}</span>
          </div>
        )}

        {phase === 'offline' && (
          <div className="ab-banner ab-banner-danger" role="alert">
            <span>{t.offlineBanner(errorMessage || t.connectionFailed)}</span>
            <button type="button" className="ab-btn ab-btn-sm" onClick={() => void refreshSnapshot()}>
              {t.retryBtn}
            </button>
          </div>
        )}

        {phase === 'ready' && snapshot && (
          <>
            {waitingHumanCount > 0 && (
              <div className="ab-banner ab-banner-warn" role="status" aria-atomic="true">
                <span>{t.approvalBanner(waitingHumanCount)}</span>
                <button
                  type="button"
                  className="ab-btn ab-btn-sm"
                  onClick={() => setStatusFilter('waiting_human')}
                >
                  {t.viewPendingOnly}
                </button>
              </div>
            )}

            {diagOpen && (
              <DiagnosticsPanel
                snapshot={snapshot}
                messages={t}
                onUpdatePolicy={handleUpdatePolicy}
                onRetryDelivery={handleRetryDelivery}
              />
            )}

            {visibleTickets.length === 0 ? (
              <div className="ab-empty-state">
                <strong>{t.emptyStateTitle}</strong>
                <div className="ab-empty-actions">
                  {hasActiveFilters && (
                    <button type="button" className="ab-btn" onClick={handleResetFilters}>
                      {t.resetFiltersBtn}
                    </button>
                  )}
                  <button type="button" className="ab-btn ab-btn-primary" onClick={() => setCreateOpen(true)}>
                    {t.newTicketBtn}
                  </button>
                </div>
              </div>
            ) : (
              <div className="ab-columns">
                {COLUMN_KEYS.map((colKey) => {
                  const items = groupedTickets[colKey];
                  const colTitle = t.columns[colKey];
                  return (
                    <section key={colKey} className="ab-column" aria-label={colTitle}>
                      <header className="ab-col-header">
                        <span>{colTitle}</span>
                        <span className="ab-col-count">{items.length}</span>
                      </header>
                      <div className="ab-card-list">
                        {items.length === 0 ? (
                          <div className="ab-col-empty">{t.columnEmpty}</div>
                        ) : (
                          items.map((ticket) => {
                            const cardClass = [
                              'ab-card',
                              ticket.severity === 'P0' ? 'ab-card-p0' : '',
                              ticket.is_blocked ? 'ab-card-blocked' : '',
                            ]
                              .filter(Boolean)
                              .join(' ');
                            return (
                              <button
                                key={ticket.id}
                                type="button"
                                className={cardClass}
                                onClick={() => handleSelectTicket(ticket.id)}
                              >
                                <div className="ab-card-top">
                                  <span className="ab-ticket-id">{ticket.id}</span>
                                  <span className={severityClass(ticket.severity)}>{ticket.severity}</span>
                                  {shouldShowCardStatus(ticket.status) && (
                                    <span className={statusBadgeClass(ticket.status)}>{t.statuses[ticket.status]}</span>
                                  )}
                                  {ticket.is_blocked && <span className="ab-badge ab-badge-warn">{t.blockedBadge}</span>}
                                  {ticket.report_count > 1 && (
                                    <span className="ab-badge ab-badge-warn">+{ticket.report_count}</span>
                                  )}
                                </div>
                                <div className="ab-card-title">{ticket.title}</div>
                                {ticket.labels?.length > 0 && (
                                  <div className="ab-card-labels">
                                    {ticket.labels.slice(0, 2).map((label) => (
                                      <span key={label} className="ab-label-pill">
                                        {label}
                                      </span>
                                    ))}
                                    {ticket.labels.length > 2 && (
                                      <span className="ab-label-pill">+{ticket.labels.length - 2}</span>
                                    )}
                                  </div>
                                )}
                                <div className="ab-card-meta">
                                  <span className="ab-route-pill">
                                    {projectLabel(ticket.source_project, projects)} → {projectLabel(ticket.target_project, projects)}
                                  </span>
                                  <time dateTime={ticket.updated_at}>{formatRelativeTime(ticket.updated_at, t)}</time>
                                </div>
                              </button>
                            );
                          })
                        )}
                      </div>
                    </section>
                  );
                })}
              </div>
            )}
          </>
        )}
      </main>

      <TicketDrawer
        open={selectedTicketId !== null}
        loading={detailLoading}
        detail={ticketDetail}
        projects={projects}
        error={detailError}
        locale={locale}
        messages={t}
        onClose={handleCloseDetail}
        onPostComment={handlePostComment}
        onDecision={handleDecision}
        onUpdateStatus={handleUpdateStatus}
        onRetryDelivery={handleRetryDelivery}
      />

      <CreateTicketDialog
        open={createOpen}
        projects={projects}
        defaultTarget={projectFilter || undefined}
        messages={t}
        onClose={() => setCreateOpen(false)}
        onCreate={handleCreateTicket}
      />
    </div>
  );
}
