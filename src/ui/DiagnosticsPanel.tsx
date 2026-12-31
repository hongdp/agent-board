import { useState } from 'react';
import type { BoardSnapshot, DispatchMode } from '../shared/types.js';
import { formatRelativeTime } from './labels.js';

interface DiagnosticsPanelProps {
  snapshot: BoardSnapshot;
  onUpdatePolicy: (slug: string, dispatchMode: DispatchMode, autoSpawn: boolean) => Promise<void>;
  onRetryDelivery: (deliveryId: number) => Promise<void>;
}

export function DiagnosticsPanel({
  snapshot,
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
    <section className="ab-details" aria-label="高级与诊断">
      <div className="ab-details-content">
        <div>
          <strong>项目派发策略</strong>
          <div className="ab-table-scroll">
            <table className="ab-diag-table">
              <thead>
                <tr>
                  <th>项目</th>
                  <th>派发模式</th>
                  <th>无订阅时自动新建会话</th>
                  <th>最大轮次</th>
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
                        aria-label={`${p.display_name} 派发模式`}
                        value={p.dispatch_mode}
                        disabled={busyKey === p.slug}
                        onChange={(e) =>
                          void handleModeChange(p.slug, e.target.value as DispatchMode, p.auto_spawn_on_missing)
                        }
                      >
                        <option value="persistent_subscriber">常驻订阅优先</option>
                        <option value="spawn_per_ticket">按单新建会话</option>
                        <option value="pull_only">仅拉取等待</option>
                      </select>
                    </td>
                    <td>
                      <input
                        type="checkbox"
                        aria-label={`${p.display_name} 无订阅时自动新建会话`}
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
          <strong>活跃订阅（{snapshot.stats.active_subscription_count}）</strong>
          <div className="ab-table-scroll">
            <table className="ab-diag-table">
              <thead>
                <tr>
                  <th>项目</th>
                  <th>模式</th>
                  <th>备注</th>
                  <th>更新</th>
                </tr>
              </thead>
              <tbody>
                {snapshot.subscriptions.filter((s) => s.active).length === 0 && (
                  <tr>
                    <td colSpan={4}>暂无活跃订阅会话</td>
                  </tr>
                )}
                {snapshot.subscriptions
                  .filter((s) => s.active)
                  .map((s) => (
                    <tr key={s.id}>
                      <td className="ab-mono">{s.project_slug}</td>
                      <td>{s.mode === 'push' ? '主动唤醒' : '长轮询'}</td>
                      <td>{s.label || s.conversation_id.slice(0, 8)}</td>
                      <td>{formatRelativeTime(s.updated_at)}</td>
                    </tr>
                  ))}
              </tbody>
            </table>
          </div>
        </div>

        {overdueOrFailed.length > 0 && (
          <div>
            <strong>异常/逾期投递（{overdueOrFailed.length}）</strong>
            <div className="ab-table-scroll">
              <table className="ab-diag-table">
                <thead>
                  <tr>
                    <th>工单</th>
                    <th>目标</th>
                    <th>状态</th>
                    <th>操作</th>
                  </tr>
                </thead>
                <tbody>
                  {overdueOrFailed.map((d) => (
                    <tr key={d.id}>
                      <td className="ab-mono">{d.ticket_id || '-'}</td>
                      <td>{d.target_project}</td>
                      <td>{d.is_overdue ? '逾期' : d.last_error || d.status}</td>
                      <td>
                        <button
                          type="button"
                          className="ab-btn ab-btn-sm"
                          onClick={() => void onRetryDelivery(d.id)}
                        >
                          重新投递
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
