import { useEffect, useId, useRef, useState, type FormEvent, type KeyboardEvent } from 'react';
import {
  TICKET_STATUSES,
  type Project,
  type TicketDetail,
  type TicketStatus,
} from '../shared/types.js';
import {
  COMMENT_TYPE_LABELS,
  formatDateTime,
  KIND_LABELS,
  projectLabel,
  severityClass,
  STATUS_LABELS,
  statusBadgeClass,
} from './labels.js';

interface TicketDrawerProps {
  open: boolean;
  loading: boolean;
  detail: TicketDetail | null;
  projects: Project[];
  error: string | null;
  onClose: () => void;
  onPostComment: (ticketId: string, body: string, notifyRequester: boolean) => Promise<void>;
  onDecision: (ticketId: string, decision: 'approve' | 'reject', note: string) => Promise<void>;
  onUpdateStatus: (ticketId: string, status: TicketStatus) => Promise<void>;
  onRetryDelivery: (deliveryId: number) => Promise<void>;
}

export function TicketDrawer({
  open,
  loading,
  detail,
  projects,
  error,
  onClose,
  onPostComment,
  onDecision,
  onUpdateStatus,
  onRetryDelivery,
}: TicketDrawerProps) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  const replyId = useId();
  const statusId = useId();
  const notifyId = useId();
  const noteId = useId();

  const [replyText, setReplyText] = useState('');
  const [notifyRequester, setNotifyRequester] = useState(false);
  const [decisionNote, setDecisionNote] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [localError, setLocalError] = useState<string | null>(null);

  useEffect(() => {
    const dlg = dialogRef.current;
    if (!dlg) return;
    if (open && !dlg.open) {
      dlg.showModal();
    } else if (!open && dlg.open) {
      dlg.close();
    }
  }, [open]);

  useEffect(() => {
    setLocalError(null);
    setReplyText('');
    setDecisionNote('');
    setNotifyRequester(false);
  }, [detail?.ticket.id]);

  const handleCloseEvent = () => {
    const dlg = dialogRef.current;
    if (dlg) {
      dlg.returnValue = '';
    }
    onClose();
  };

  const handleReplySubmit = async (e: FormEvent) => {
    e.preventDefault();
    if (!detail || !replyText.trim() || submitting) return;
    setSubmitting(true);
    setLocalError(null);
    try {
      await onPostComment(detail.ticket.id, replyText.trim(), notifyRequester);
      setReplyText('');
    } catch (err) {
      setLocalError(err instanceof Error ? err.message : '发送失败');
    } finally {
      setSubmitting(false);
    }
  };

  const handleKeyDown = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if ((e.metaKey || e.ctrlKey) && e.key === 'Enter' && !e.nativeEvent.isComposing) {
      e.preventDefault();
      if (detail && replyText.trim() && !submitting) {
        void (async () => {
          setSubmitting(true);
          setLocalError(null);
          try {
            await onPostComment(detail.ticket.id, replyText.trim(), notifyRequester);
            setReplyText('');
          } catch (err) {
            setLocalError(err instanceof Error ? err.message : '发送失败');
          } finally {
            setSubmitting(false);
          }
        })();
      }
    }
  };

  const handleDecision = async (decision: 'approve' | 'reject') => {
    if (!detail || submitting) return;
    setSubmitting(true);
    setLocalError(null);
    try {
      await onDecision(detail.ticket.id, decision, decisionNote.trim());
      setDecisionNote('');
    } catch (err) {
      setLocalError(err instanceof Error ? err.message : '审批操作失败');
    } finally {
      setSubmitting(false);
    }
  };

  const handleStatusChange = async (next: TicketStatus) => {
    if (!detail || submitting || next === detail.ticket.status) return;
    setSubmitting(true);
    setLocalError(null);
    try {
      await onUpdateStatus(detail.ticket.id, next);
    } catch (err) {
      setLocalError(err instanceof Error ? err.message : '状态更新失败');
    } finally {
      setSubmitting(false);
    }
  };

  const ticket = detail?.ticket;
  const hasPlanning = Boolean(
    ticket &&
      ((ticket.depends_on?.length ?? 0) > 0 ||
        (ticket.blocked_by?.length ?? 0) > 0 ||
        ticket.parent_id ||
        ticket.milestone ||
        (ticket.labels?.length ?? 0) > 0),
  );

  return (
    <dialog
      ref={dialogRef}
      className="ab-dialog"
      aria-labelledby={titleId}
      onClose={handleCloseEvent}
    >
      <div className="ab-dialog-header">
        <div>
          <h1 id={titleId} className="ab-dialog-title">
            {ticket ? `${ticket.id} · ${ticket.title}` : '工单详情'}
          </h1>
          {ticket && (
            <div className="ab-card-top">
              <span className={severityClass(ticket.severity)}>{ticket.severity}</span>
              <span className={statusBadgeClass(ticket.status)}>{STATUS_LABELS[ticket.status]}</span>
              {ticket.is_blocked && <span className="ab-badge ab-badge-warn">已阻塞</span>}
              <span className="ab-badge ab-badge-p3">{KIND_LABELS[ticket.kind]}</span>
              <span className="ab-route-pill">
                {projectLabel(ticket.source_project, projects)} → {projectLabel(ticket.target_project, projects)}
              </span>
              {ticket.report_count > 1 && (
                <span className="ab-badge ab-badge-warn">+{ticket.report_count} 次反馈</span>
              )}
            </div>
          )}
        </div>
        <button type="button" className="ab-btn ab-btn-sm" onClick={() => dialogRef.current?.close()}>
          关闭
        </button>
      </div>

      <div className="ab-dialog-body">
        {loading && !detail && <p>加载中…</p>}
        {(error || localError) && (
          <p className="ab-status-msg" role="alert">
            {localError || error}
          </p>
        )}

        {ticket && detail && (
          <>
            {ticket.status === 'waiting_human' && (
              <section className="ab-banner ab-banner-danger" aria-label="等待人工审批">
                <div className="ab-field ab-banner-grow">
                  <strong>需要你的批准才能继续</strong>
                  <span>{ticket.approval_reason || '涉及需审批操作，已暂停自动执行。'}</span>
                  <label htmlFor={noteId} className="visually-hidden">
                    审批备注
                  </label>
                  <input
                    id={noteId}
                    type="text"
                    className="ab-input"
                    placeholder="可选备注…"
                    value={decisionNote}
                    onChange={(e) => setDecisionNote(e.target.value)}
                  />
                </div>
                <div className="ab-row-actions">
                  <button
                    type="button"
                    className="ab-btn ab-btn-approve"
                    disabled={submitting}
                    onClick={() => void handleDecision('approve')}
                  >
                    批准继续
                  </button>
                  <button
                    type="button"
                    className="ab-btn ab-btn-danger"
                    disabled={submitting}
                    onClick={() => void handleDecision('reject')}
                  >
                    驳回
                  </button>
                </div>
              </section>
            )}

            <section>
              <h2 className="ab-section-title">问题描述</h2>
              <pre className="ab-pre-text">{ticket.description}</pre>
            </section>

            {hasPlanning && (
              <section>
                <h2 className="ab-section-title">任务规划与依赖</h2>
                <dl className="ab-plan-grid">
                  {(ticket.depends_on?.length ?? 0) > 0 && (
                    <>
                      <dt>前置依赖</dt>
                      <dd>
                        {ticket.depends_on.map((dep) => (
                          <span key={dep} className="ab-label-pill ab-mono">
                            {dep}
                          </span>
                        ))}
                      </dd>
                    </>
                  )}
                  {(ticket.blocked_by?.length ?? 0) > 0 && (
                    <>
                      <dt>当前阻塞项</dt>
                      <dd>
                        {ticket.blocked_by.map((dep) => (
                          <span key={dep} className="ab-badge ab-badge-danger ab-mono">
                            {dep}
                          </span>
                        ))}
                      </dd>
                    </>
                  )}
                  {ticket.parent_id && (
                    <>
                      <dt>父任务</dt>
                      <dd>
                        <span className="ab-label-pill ab-mono">{ticket.parent_id}</span>
                      </dd>
                    </>
                  )}
                  {ticket.milestone && (
                    <>
                      <dt>里程碑</dt>
                      <dd>
                        <span>{ticket.milestone}</span>
                      </dd>
                    </>
                  )}
                  {(ticket.labels?.length ?? 0) > 0 && (
                    <>
                      <dt>标签</dt>
                      <dd>
                        {ticket.labels.map((label) => (
                          <span key={label} className="ab-label-pill">
                            {label}
                          </span>
                        ))}
                      </dd>
                    </>
                  )}
                </dl>
              </section>
            )}

            {ticket.resolution_summary && (
              <section>
                <h2 className="ab-section-title">修复结论与验证</h2>
                <pre className="ab-pre-text">
                  {ticket.resolution_summary}
                  {ticket.verification_evidence ? `\n\n验证依据：\n${ticket.verification_evidence}` : ''}
                </pre>
              </section>
            )}

            <section className="ab-row-actions">
              <label htmlFor={statusId} className="ab-inline-label">
                状态
              </label>
              <select
                id={statusId}
                className="ab-select"
                value={ticket.status}
                disabled={submitting}
                onChange={(e) => void handleStatusChange(e.target.value as TicketStatus)}
              >
                {TICKET_STATUSES.map((s) => (
                  <option key={s} value={s}>
                    {STATUS_LABELS[s]}
                  </option>
                ))}
              </select>
            </section>

            <section>
              <h2 className="ab-section-title">协作记录（{detail.comments.length}）</h2>
              <div className="ab-timeline">
                {detail.comments.length === 0 && <p className="ab-col-empty">暂无对话记录</p>}
                {detail.comments.map((c) => {
                  const isHuman = c.author_type === 'human';
                  const authorName = isHuman
                    ? '你'
                    : c.author_project
                      ? projectLabel(c.author_project, projects)
                      : '系统';
                  return (
                    <article key={c.id} className={isHuman ? 'ab-msg ab-msg-human' : 'ab-msg'}>
                      <header className="ab-msg-header">
                        <span>
                          <strong>{authorName}</strong> · {COMMENT_TYPE_LABELS[c.comment_type]}
                        </span>
                        <time dateTime={c.created_at}>{formatDateTime(c.created_at)}</time>
                      </header>
                      <p className="ab-msg-body">{c.body}</p>
                    </article>
                  );
                })}
              </div>
            </section>

            <form onSubmit={(e) => void handleReplySubmit(e)} className="ab-field">
              <label htmlFor={replyId}>下达指示或补充信息</label>
              <textarea
                id={replyId}
                className="ab-textarea"
                placeholder="输入给处理方项目的指示（Ctrl+Enter 发送）…"
                value={replyText}
                onChange={(e) => setReplyText(e.target.value)}
                onKeyDown={handleKeyDown}
                required
              />
              <div className="ab-row-actions">
                <label htmlFor={notifyId} className="ab-checkbox-row">
                  <input
                    id={notifyId}
                    type="checkbox"
                    checked={notifyRequester}
                    onChange={(e) => setNotifyRequester(e.target.checked)}
                  />
                  同时通知提交方项目
                </label>
                <button
                  type="submit"
                  className="ab-btn ab-btn-primary"
                  disabled={submitting || !replyText.trim()}
                >
                  发送指示
                </button>
              </div>
            </form>

            <details className="ab-details">
              <summary>诊断与投递记录</summary>
              <div className="ab-details-content">
                <div>
                  自动往返轮次：{ticket.hop_count} / {ticket.max_hops}
                </div>
                {ticket.dedup_key && (
                  <div>
                    去重键：<span className="ab-mono">{ticket.dedup_key}</span>
                  </div>
                )}
                {ticket.external_ref && (
                  <div>
                    关联引用：<span className="ab-mono">{ticket.external_ref}</span>
                  </div>
                )}
                <div>
                  关注者（{detail.watchers.length}）：
                  {detail.watchers.length === 0
                    ? ' 无'
                    : detail.watchers
                        .map(
                          (w) =>
                            ` ${w.role}:${w.project_slug}[${w.mode}${w.notify_on_progress ? ',含进度' : ''}]`,
                        )
                        .join(',')}
                </div>
                <div className="ab-table-scroll">
                  <table className="ab-diag-table">
                    <thead>
                      <tr>
                        <th>ID</th>
                        <th>目标</th>
                        <th>通道</th>
                        <th>状态</th>
                        <th>操作</th>
                      </tr>
                    </thead>
                    <tbody>
                      {detail.deliveries.length === 0 && (
                        <tr>
                          <td colSpan={5}>暂无投递记录</td>
                        </tr>
                      )}
                      {detail.deliveries.map((d) => (
                        <tr key={d.id}>
                          <td className="ab-mono">#{d.id}</td>
                          <td>
                            {d.target_project} ({d.recipient_role})
                          </td>
                          <td className="ab-mono">{d.channel}</td>
                          <td>
                            <span className={d.is_overdue || d.status === 'failed' ? 'ab-badge ab-badge-danger' : 'ab-badge ab-badge-p3'}>
                              {d.is_overdue ? '逾期' : d.status}
                            </span>
                            {d.last_error ? ` · ${d.last_error}` : ''}
                          </td>
                          <td>
                            {(d.status === 'failed' || d.is_overdue) && (
                              <button
                                type="button"
                                className="ab-btn ab-btn-sm"
                                onClick={() => void onRetryDelivery(d.id)}
                              >
                                重新投递
                              </button>
                            )}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
            </details>
          </>
        )}
      </div>
    </dialog>
  );
}
