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
import { CreateTicketDialog } from './CreateTicketDialog.js';
import { DiagnosticsPanel } from './DiagnosticsPanel.js';
import { formatRelativeTime, projectLabel, severityClass, STATUS_LABELS, statusBadgeClass } from './labels.js';
import { TicketDrawer } from './TicketDrawer.js';

type StatusFilter = 'all' | 'ready' | 'open' | 'in_progress' | 'need_info' | 'waiting_human' | 'resolved';

const STATUS_FILTERS: Array<{ id: StatusFilter; label: string }> = [
  { id: 'all', label: '全部' },
  { id: 'ready', label: '可认领' },
  { id: 'open', label: '待处理' },
  { id: 'in_progress', label: '处理中' },
  { id: 'need_info', label: '待补充' },
  { id: 'waiting_human', label: '待审批' },
  { id: 'resolved', label: '已解决' },
];

const SEVERITY_ORDER: Record<TicketSeverity, number> = {
  P0: 0,
  P1: 1,
  P2: 2,
  P3: 3,
};

type ColumnKey = 'todo' | 'doing' | 'attention' | 'done';

const COLUMNS: Array<{ key: ColumnKey; title: string }> = [
  { key: 'todo', title: '待处理' },
  { key: 'doing', title: '处理中' },
  { key: 'attention', title: '需关注' },
  { key: 'done', title: '已解决' },
];

function ticketColumn(status: TicketStatus): ColumnKey {
  if (status === 'open' || status === 'triaged') return 'todo';
  if (status === 'in_progress') return 'doing';
  if (status === 'need_info' || status === 'waiting_human') return 'attention';
  return 'done';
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

  const appRef = useRef<App | null>(null);
  const pollInFlightRef = useRef(false);
  const filtersRef = useRef({ project: '', search: '' });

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

  const callTool = useCallback(async <T,>(name: string, args: Record<string, unknown>): Promise<T> => {
    const app = appRef.current;
    if (!app) {
      throw new Error('看板尚未连接');
    }
    const res = await app.callServerTool({ name, arguments: args });
    if (res.isError) {
      const firstText = res.content?.find((item) => item.type === 'text');
      throw new Error(firstText && 'text' in firstText ? firstText.text : '操作失败');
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
      setErrorMessage(err instanceof Error ? err.message : '无法连接看板服务');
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
        setDetailError(err instanceof Error ? err.message : '读取工单详情失败');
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

    app.ontoolresult = (result) => {
      if (cancelled) return;
      const sc = result.structuredContent as Partial<BoardSnapshot> & { offline?: boolean; error?: string } | undefined;
      if (sc?.offline) {
        setPhase('offline');
        setErrorMessage(sc.error || '看板服务未运行');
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
    };

    void (async () => {
      try {
        await app.connect();
        if (cancelled) return;
        const ctx = app.getHostContext();
        if (ctx?.theme) applyTheme(ctx.theme);
        if (ctx?.styles?.variables) applyHostStyleVariables(ctx.styles.variables);
        await refreshSnapshot();
      } catch (err) {
        if (!cancelled) {
          setPhase('offline');
          setErrorMessage(err instanceof Error ? err.message : '初始化失败');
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
    return all.filter((t) => matchStatusFilter(t, statusFilter));
  }, [snapshot?.tickets, statusFilter]);

  const groupedTickets = useMemo(() => {
    const map: Record<ColumnKey, Ticket[]> = { todo: [], doing: [], attention: [], done: [] };
    for (const t of visibleTickets) {
      map[ticketColumn(t.status)].push(t);
    }
    for (const key of Object.keys(map) as ColumnKey[]) {
      map[key].sort(compareTickets);
    }
    return map;
  }, [visibleTickets]);

  const projects = snapshot?.projects ?? [];
  const waitingHumanCount = snapshot?.stats.waiting_human_count ?? 0;
  const overdueCount = snapshot?.stats.overdue_delivery_count ?? 0;

  return (
    <div className="ab-shell">
      <header className="ab-header">
        <div className="ab-header-row">
          <h1 className="ab-title">跨项目协作看板</h1>
          <div className="ab-header-actions">
            <button
              type="button"
              className="ab-btn ab-btn-sm"
              aria-expanded={diagOpen}
              onClick={() => setDiagOpen((v) => !v)}
            >
              高级与诊断{overdueCount > 0 ? ` (${overdueCount})` : ''}
            </button>
            <button
              type="button"
              className="ab-btn ab-btn-primary ab-btn-sm"
              disabled={phase !== 'ready'}
              onClick={() => setCreateOpen(true)}
            >
              + 新建工单
            </button>
          </div>
        </div>

        <search className="ab-filter-bar" aria-label="工单筛选">
          <label htmlFor={projectSelectId} className="visually-hidden">
            项目筛选
          </label>
          <select
            id={projectSelectId}
            className="ab-select"
            value={projectFilter}
            onChange={(e) => setProjectFilter(e.target.value)}
          >
            <option value="">全部项目</option>
            {projects.map((p) => (
              <option key={p.slug} value={p.slug}>
                {p.display_name}
              </option>
            ))}
          </select>

          <label htmlFor={searchInputId} className="visually-hidden">
            搜索工单
          </label>
          <input
            id={searchInputId}
            type="search"
            className="ab-search-input"
            placeholder="搜索标题或单号…"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
          />

          {STATUS_FILTERS.map((f) => (
            <button
              key={f.id}
              type="button"
              className="ab-pill-btn"
              aria-pressed={statusFilter === f.id}
              onClick={() => setStatusFilter(f.id)}
            >
              {f.label}
              {f.id === 'waiting_human' && waitingHumanCount > 0 ? ` ${waitingHumanCount}` : ''}
            </button>
          ))}
        </search>
      </header>

      <main className="ab-main">
        {phase === 'loading' && (
          <div className="ab-empty-state">
            <span>正在加载看板数据…</span>
          </div>
        )}

        {phase === 'offline' && (
          <div className="ab-banner ab-banner-danger" role="alert">
            <span>看板服务暂不可用：{errorMessage || '连接失败'}</span>
            <button type="button" className="ab-btn ab-btn-sm" onClick={() => void refreshSnapshot()}>
              重试
            </button>
          </div>
        )}

        {phase === 'ready' && snapshot && (
          <>
            {waitingHumanCount > 0 && (
              <div className="ab-banner ab-banner-warn" role="status">
                <span>有 {waitingHumanCount} 张工单等待你的审批。</span>
                <button
                  type="button"
                  className="ab-btn ab-btn-sm"
                  onClick={() => setStatusFilter('waiting_human')}
                >
                  仅看待审批
                </button>
              </div>
            )}

            {diagOpen && (
              <DiagnosticsPanel
                snapshot={snapshot}
                onUpdatePolicy={handleUpdatePolicy}
                onRetryDelivery={handleRetryDelivery}
              />
            )}

            {visibleTickets.length === 0 ? (
              <div className="ab-empty-state">
                <strong>当前筛选条件下暂无工单</strong>
                <button type="button" className="ab-btn ab-btn-primary" onClick={() => setCreateOpen(true)}>
                  + 新建工单
                </button>
              </div>
            ) : (
              <div className="ab-columns">
                {COLUMNS.map((col) => {
                  const items = groupedTickets[col.key];
                  return (
                    <section key={col.key} className="ab-column" aria-label={col.title}>
                      <header className="ab-col-header">
                        <span>{col.title}</span>
                        <span className="ab-col-count">{items.length}</span>
                      </header>
                      <div className="ab-card-list">
                        {items.length === 0 ? (
                          <div className="ab-col-empty">暂无</div>
                        ) : (
                          items.map((t) => (
                            <button
                              key={t.id}
                              type="button"
                              className="ab-card"
                              onClick={() => handleSelectTicket(t.id)}
                            >
                              <div className="ab-card-top">
                                <span className="ab-ticket-id">{t.id}</span>
                                <span className={severityClass(t.severity)}>{t.severity}</span>
                                <span className={statusBadgeClass(t.status)}>{STATUS_LABELS[t.status]}</span>
                                {t.is_blocked && <span className="ab-badge ab-badge-warn">已阻塞</span>}
                                {t.report_count > 1 && (
                                  <span className="ab-badge ab-badge-warn">+{t.report_count}</span>
                                )}
                              </div>
                              <div className="ab-card-title">{t.title}</div>
                              {t.labels?.length > 0 && (
                                <div className="ab-card-labels">
                                  {t.labels.slice(0, 2).map((label) => (
                                    <span key={label} className="ab-label-pill">
                                      {label}
                                    </span>
                                  ))}
                                  {t.labels.length > 2 && (
                                    <span className="ab-label-pill">+{t.labels.length - 2}</span>
                                  )}
                                </div>
                              )}
                              <div className="ab-card-meta">
                                <span className="ab-route-pill">
                                  {projectLabel(t.source_project, projects)} → {projectLabel(t.target_project, projects)}
                                </span>
                                <time dateTime={t.updated_at}>{formatRelativeTime(t.updated_at)}</time>
                              </div>
                            </button>
                          ))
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
        onClose={() => setCreateOpen(false)}
        onCreate={handleCreateTicket}
      />
    </div>
  );
}
