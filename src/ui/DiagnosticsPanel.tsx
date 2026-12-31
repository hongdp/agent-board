import { useState } from 'react';
import type { BoardSnapshot, DispatchMode } from '../shared/types.js';
import { formatRelativeTime, type UiMessages } from './i18n.js';

interface DiagnosticsPanelProps {
  snapshot: BoardSnapshot;
  messages: UiMessages;
  onUpdatePolicy: (slug: string, dispatchMode: DispatchMode, autoSpawn: boolean) => Promise<void>;
  onRetryDelivery: (deliveryId: number) => Promise<void>;
}

export function DiagnosticsPanel({
  snapshot,
  messages: t,
  onUpdatePolicy,
  onRetryDelivery,
}: DiagnosticsPanelProps) {
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const overdueOrFailed = snapshot.deliveries.filter((d) => d.is_overdue || d.status === 'failed');

  const handleModeChange = async (slug: string, mode: DispatchMode, autoSpawn: boolean) => {
    setBusyKey(slug);
    try {
      await onUpdatePolicy(slug, mode, autoSpawn);
    } finally {
      setBusyKey(null);
    }
  };

  return (
    <section className="ab-details" aria-label={t.diagnostics.ariaLabel}>
      <div className="ab-details-content">
        <div>
          <strong>{t.diagnostics.projectPolicyHeading}</strong>
          <div className="ab-table-scroll">
            <table className="ab-diag-table">
              <thead>
                <tr>
                  <th>{t.diagnostics.colProject}</th>
                  <th>{t.diagnostics.colDispatchMode}</th>
                  <th>{t.diagnostics.colAutoSpawn}</th>
                  <th>{t.diagnostics.colMaxHops}</th>
                </tr>
              </thead>
              <tbody>
                {snapshot.projects.map((p) => (
                  <tr key={p.slug}>
                    <td>
                      {p.display_name} <span className="ab-mono">({p.slug})</span>
                    </td>
                    <td>
                      <select
                        className="ab-select"
                        aria-label={t.diagnostics.dispatchModeAria(p.display_name)}
                        value={p.dispatch_mode}
                        disabled={busyKey === p.slug}
                        onChange={(e) =>
                          void handleModeChange(p.slug, e.target.value as DispatchMode, p.auto_spawn_on_missing)
                        }
                      >
                        <option value="persistent_subscriber">{t.diagnostics.dispatchModes.persistent_subscriber}</option>
                        <option value="spawn_per_ticket">{t.diagnostics.dispatchModes.spawn_per_ticket}</option>
                        <option value="pull_only">{t.diagnostics.dispatchModes.pull_only}</option>
                      </select>
                    </td>
                    <td>
                      <input
                        type="checkbox"
                        aria-label={t.diagnostics.autoSpawnAria(p.display_name)}
                        checked={p.auto_spawn_on_missing}
                        disabled={busyKey === p.slug}
                        onChange={(e) => void handleModeChange(p.slug, p.dispatch_mode, e.target.checked)}
                      />
                    </td>
                    <td>{p.policy.max_agent_hops}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>

        <div>
          <strong>{t.diagnostics.activeSubsHeading(snapshot.stats.active_subscription_count)}</strong>
          <div className="ab-table-scroll">
            <table className="ab-diag-table">
              <thead>
                <tr>
                  <th>{t.diagnostics.colProject}</th>
                  <th>{t.diagnostics.colMode}</th>
                  <th>{t.diagnostics.colNote}</th>
                  <th>{t.diagnostics.colUpdated}</th>
                </tr>
              </thead>
              <tbody>
                {snapshot.subscriptions.filter((s) => s.active).length === 0 && (
                  <tr>
                    <td colSpan={4}>{t.diagnostics.noActiveSubs}</td>
                  </tr>
                )}
                {snapshot.subscriptions
                  .filter((s) => s.active)
                  .map((s) => (
                    <tr key={s.id}>
                      <td className="ab-mono">{s.project_slug}</td>
                      <td>{s.mode === 'push' ? t.diagnostics.modePush : t.diagnostics.modePull}</td>
                      <td>{s.label || s.conversation_id.slice(0, 8)}</td>
                      <td>{formatRelativeTime(s.updated_at, t)}</td>
                    </tr>
                  ))}
              </tbody>
            </table>
          </div>
        </div>

        {overdueOrFailed.length > 0 && (
          <div>
            <strong>{t.diagnostics.overdueHeading(overdueOrFailed.length)}</strong>
            <div className="ab-table-scroll">
              <table className="ab-diag-table">
                <thead>
                  <tr>
                    <th>{t.diagnostics.colTicket}</th>
                    <th>{t.diagnostics.colTarget}</th>
                    <th>{t.diagnostics.colStatus}</th>
                    <th>{t.diagnostics.colAction}</th>
                  </tr>
                </thead>
                <tbody>
                  {overdueOrFailed.map((d) => (
                    <tr key={d.id}>
                      <td className="ab-mono">{d.ticket_id || '-'}</td>
                      <td>{d.target_project}</td>
                      <td>{d.is_overdue ? t.diagnostics.overdueBadge : d.last_error || d.status}</td>
                      <td>
                        <button
                          type="button"
                          className="ab-btn ab-btn-sm"
                          onClick={() => void onRetryDelivery(d.id)}
                        >
                          {t.diagnostics.retryDeliveryBtn}
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        )}
      </div>
    </section>
  );
}
