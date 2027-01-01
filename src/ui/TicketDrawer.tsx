import { useEffect, useId, useRef, useState, type FormEvent, type KeyboardEvent } from 'react';
import {
  TICKET_STATUSES,
  type Project,
  type TicketDetail,
  type TicketStatus,
} from '../shared/types.js';
import { formatDateTime, type Locale, type UiMessages } from './i18n.js';
import { projectLabel, severityClass, statusBadgeClass } from './labels.js';
import { Markdown } from './Markdown.js';

interface TicketDrawerProps {
  open: boolean;
  loading: boolean;
  detail: TicketDetail | null;
  projects: Project[];
  error: string | null;
  locale: Locale;
  messages: UiMessages;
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
  locale,
  messages: t,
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
      setLocalError(err instanceof Error ? err.message : t.drawer.sendFailed);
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
            setLocalError(err instanceof Error ? err.message : t.drawer.sendFailed);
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
      setLocalError(err instanceof Error ? err.message : t.drawer.decisionFailed);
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
      setLocalError(err instanceof Error ? err.message : t.drawer.statusUpdateFailed);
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
        ticket.linked_ticket_id ||
        ticket.milestone ||
        (ticket.labels?.length ?? 0) > 0),
  );

  return (
    <dialog
      ref={dialogRef}
      className="ab-dialog"
      aria-labelledby={titleId}
      onClose={handleCloseEvent}
      onClick={(e) => {
        if (e.target === dialogRef.current) {
          dialogRef.current.close();
        }
      }}
    >
      <div className="ab-dialog-header">
        <div>
          <h2 id={titleId} className="ab-dialog-title">
            {ticket ? `${ticket.id} · ${ticket.title}` : t.drawer.defaultTitle}
          </h2>
          {ticket && (
            <div className="ab-card-top">
              <span className={severityClass(ticket.severity)}>{ticket.severity}</span>
              <span className={statusBadgeClass(ticket.status)}>{t.statuses[ticket.status]}</span>
              {ticket.is_blocked && <span className="ab-badge ab-badge-warn">{t.blockedBadge}</span>}
              <span className="ab-badge ab-badge-p3">{t.kinds[ticket.kind]}</span>
              <span className="ab-route-pill">
                {projectLabel(ticket.source_project, projects)} → {projectLabel(ticket.target_project, projects)}
              </span>
              {ticket.report_count > 1 && (
                <span className="ab-badge ab-badge-warn">{t.reportCountBadge(ticket.report_count)}</span>
              )}
            </div>
          )}
        </div>
        <button type="button" className="ab-btn ab-btn-sm" onClick={() => dialogRef.current?.close()}>
          {t.drawer.closeBtn}
        </button>
      </div>

      <div className="ab-dialog-body">
        {loading && !detail && <p>{t.drawer.loading}</p>}
        {(error || localError) && (
          <p className="ab-status-msg" role="alert">
            {localError || error}
          </p>
        )}

        {ticket && detail && (
          <>
            {ticket.status === 'waiting_human' && (
              <section className="ab-banner ab-banner-danger ab-banner-approval" aria-label={t.drawer.approvalAriaLabel}>
                <div className="ab-field ab-banner-grow">
                  <strong>{t.drawer.approvalHeading}</strong>
                  <span>{ticket.approval_reason || t.drawer.approvalDefaultReason}</span>
                  <label htmlFor={noteId} className="visually-hidden">
                    {t.drawer.approvalNoteLabel}
                  </label>
                  <input
                    id={noteId}
                    type="text"
                    className="ab-input"
                    placeholder={t.drawer.approvalNotePlaceholder}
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
                    {t.drawer.approveBtn}
                  </button>
                  <button
                    type="button"
                    className="ab-btn ab-btn-danger"
                    disabled={submitting}
                    onClick={() => void handleDecision('reject')}
                  >
                    {t.drawer.rejectBtn}
                  </button>
                </div>
              </section>
            )}

            <section>
              <h3 className="ab-section-title">{t.drawer.descriptionHeading}</h3>
              <div className="ab-md-box">
                <Markdown
                  content={ticket.description}
                  tableAriaLabel={t.drawer.markdownTableLabel}
                  taskDoneLabel={t.drawer.taskDoneLabel}
                  taskTodoLabel={t.drawer.taskTodoLabel}
                />
              </div>
            </section>

            {hasPlanning && (
              <section>
                <h3 className="ab-section-title">{t.drawer.planningHeading}</h3>
                <dl className="ab-plan-grid">
                  {(ticket.depends_on?.length ?? 0) > 0 && (
                    <>
                      <dt>{t.drawer.dependsOnLabel}</dt>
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
                      <dt>{t.drawer.blockedByLabel}</dt>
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
                      <dt>{t.drawer.parentLabel}</dt>
                      <dd>
                        <span className="ab-label-pill ab-mono">{ticket.parent_id}</span>
                      </dd>
                    </>
                  )}
                  {ticket.linked_ticket_id && (
                    <>
                      <dt>{t.drawer.linkedTicketLabel}</dt>
                      <dd>
                        <span className="ab-label-pill ab-mono">{ticket.linked_ticket_id}</span>
                      </dd>
                    </>
                  )}
                  {ticket.milestone && (
                    <>
                      <dt>{t.drawer.milestoneLabel}</dt>
                      <dd>
                        <span>{ticket.milestone}</span>
                      </dd>
                    </>
                  )}
                  {(ticket.labels?.length ?? 0) > 0 && (
                    <>
                      <dt>{t.drawer.labelsLabel}</dt>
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
                <h3 className="ab-section-title">{t.drawer.resolutionHeading}</h3>
                <div className="ab-md-box ab-md-stack">
                  <Markdown
                    content={ticket.resolution_summary}
                    tableAriaLabel={t.drawer.markdownTableLabel}
                    taskDoneLabel={t.drawer.taskDoneLabel}
                    taskTodoLabel={t.drawer.taskTodoLabel}
                  />
                  {ticket.external_summary && (
                    <div>
                      <h4 className="ab-md-sublabel">{t.drawer.externalSummaryLabel}</h4>
                      <Markdown
                        content={ticket.external_summary}
                        tableAriaLabel={t.drawer.markdownTableLabel}
                        taskDoneLabel={t.drawer.taskDoneLabel}
                        taskTodoLabel={t.drawer.taskTodoLabel}
                      />
                    </div>
                  )}
                  {ticket.verification_evidence && (
                    <div>
                      <h4 className="ab-md-sublabel">{t.drawer.verificationEvidenceLabel}</h4>
                      <Markdown
                        content={ticket.verification_evidence}
                        tableAriaLabel={t.drawer.markdownTableLabel}
                        taskDoneLabel={t.drawer.taskDoneLabel}
                        taskTodoLabel={t.drawer.taskTodoLabel}
                      />
                    </div>
                  )}
                </div>
              </section>
            )}

            <section className="ab-row-actions">
              <label htmlFor={statusId} className="ab-inline-label">
                {t.drawer.statusLabel}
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
                    {t.statuses[s]}
                  </option>
                ))}
              </select>
            </section>

            <section>
              <h3 className="ab-section-title">{t.drawer.threadHeading(detail.comments.length)}</h3>
              <div className="ab-timeline">
                {detail.comments.length === 0 && <p className="ab-col-empty">{t.drawer.noComments}</p>}
                {detail.comments.map((c) => {
                  const isHuman = c.author_type === 'human';
                  const authorName = isHuman
                    ? t.drawer.authorYou
                    : c.author_project
                      ? projectLabel(c.author_project, projects)
                      : t.drawer.authorSystem;
                  return (
                    <article key={c.id} className={isHuman ? 'ab-msg ab-msg-human' : 'ab-msg'}>
                      <header className="ab-msg-header">
                        <span>
                          <strong>{authorName}</strong> · {t.commentTypes[c.comment_type]}
                          {c.visibility === 'external' && (
                            <>
                              {' '}
                              <span className="ab-badge ab-badge-info">{t.drawer.externalBadge}</span>
                            </>
                          )}
                        </span>
                        <time dateTime={c.created_at}>{formatDateTime(c.created_at, locale)}</time>
                      </header>
                      <div className="ab-msg-body">
                        <Markdown
                          content={c.body}
                          tableAriaLabel={t.drawer.markdownTableLabel}
                          taskDoneLabel={t.drawer.taskDoneLabel}
                          taskTodoLabel={t.drawer.taskTodoLabel}
                        />
                      </div>
                    </article>
                  );
                })}
              </div>
            </section>

            <form onSubmit={(e) => void handleReplySubmit(e)} className="ab-field">
              <label htmlFor={replyId}>{t.drawer.replyLabel}</label>
              <textarea
                id={replyId}
                className="ab-textarea"
                placeholder={t.drawer.replyPlaceholder}
                value={replyText}
                onChange={(e) => setReplyText(e.target.value)}
                onKeyDown={handleKeyDown}
                required
              />
              <div className="ab-row-between">
                <label htmlFor={notifyId} className="ab-checkbox-row">
                  <input
                    id={notifyId}
                    type="checkbox"
                    checked={notifyRequester}
                    onChange={(e) => setNotifyRequester(e.target.checked)}
                  />
                  {t.drawer.notifyRequester}
                </label>
                <button
                  type="submit"
                  className="ab-btn ab-btn-primary"
                  disabled={submitting || !replyText.trim()}
                >
                  {t.drawer.sendDirectiveBtn}
                </button>
              </div>
            </form>

            <details className="ab-details">
              <summary>{t.drawer.diagnosticsSummary}</summary>
              <div className="ab-details-content">
                <div>{t.drawer.hopCountLabel(ticket.hop_count, ticket.max_hops)}</div>
                {ticket.dedup_key && (
                  <div>
                    {t.drawer.dedupKeyLabel} <span className="ab-mono">{ticket.dedup_key}</span>
                  </div>
                )}
                {ticket.external_ref && (
                  <div>
                    {t.drawer.externalRefLabel} <span className="ab-mono">{ticket.external_ref}</span>
                  </div>
                )}
                {ticket.requester_scope && (
                  <div>
                    {t.drawer.requesterScopeLabel} <span className="ab-mono">{ticket.requester_scope}</span>
                  </div>
                )}
                {ticket.dedup_isolation && ticket.dedup_isolation !== 'global' && (
                  <div>
                    {t.drawer.dedupIsolationLabel} <span className="ab-mono">{ticket.dedup_isolation}</span>
                  </div>
                )}
                <div>
                  {t.drawer.watchersLabel(detail.watchers.length)}
                  {detail.watchers.length === 0
                    ? t.drawer.none
                    : detail.watchers
                        .map(
                          (w) =>
                            ` ${w.role}:${w.project_slug}[${w.mode}${w.notify_on_progress ? t.drawer.progressOptInSuffix : ''}]`,
                        )
                        .join(',')}
                </div>
                <div className="ab-table-scroll">
                  <table className="ab-diag-table">
                    <thead>
                      <tr>
                        <th>{t.drawer.colId}</th>
                        <th>{t.drawer.colTarget}</th>
                        <th>{t.drawer.colChannel}</th>
                        <th>{t.drawer.colStatus}</th>
                        <th>{t.drawer.colAction}</th>
                      </tr>
                    </thead>
                    <tbody>
                      {detail.deliveries.length === 0 && (
                        <tr>
                          <td colSpan={5}>{t.drawer.noDeliveries}</td>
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
                              {d.is_overdue ? t.drawer.overdueBadge : d.status}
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
                                {t.drawer.retryDeliveryBtn}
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
