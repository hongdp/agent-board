import { useEffect, useId, useRef, useState, type FormEvent } from 'react';
import {
  TICKET_KINDS,
  TICKET_SEVERITIES,
  type Project,
  type TicketKind,
  type TicketSeverity,
} from '../shared/types.js';
import { KIND_LABELS } from './labels.js';

interface CreateTicketDialogProps {
  open: boolean;
  projects: Project[];
  defaultTarget?: string;
  onClose: () => void;
  onCreate: (input: {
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
  }) => Promise<void>;
}

function parseCsvList(raw: string): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const part of raw.split(/[,，]/)) {
    const value = part.trim();
    if (!value || seen.has(value)) continue;
    seen.add(value);
    out.push(value);
  }
  return out;
}

export function CreateTicketDialog({
  open,
  projects,
  defaultTarget,
  onClose,
  onCreate,
}: CreateTicketDialogProps) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  const srcId = useId();
  const dstId = useId();
  const kindId = useId();
  const sevId = useId();
  const subjectId = useId();
  const descId = useId();
  const dedupId = useId();
  const labelsId = useId();
  const dependsId = useId();

  const [sourceProject, setSourceProject] = useState('workspace');
  const [targetProject, setTargetProject] = useState(() => defaultTarget || projects[0]?.slug || 'workspace');
  const [kind, setKind] = useState<TicketKind>('bug');
  const [severity, setSeverity] = useState<TicketSeverity>('P2');
  const [title, setTitle] = useState('');
  const [description, setDescription] = useState('');
  const [dedupKey, setDedupKey] = useState('');
  const [labelsInput, setLabelsInput] = useState('');
  const [dependsOnInput, setDependsOnInput] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const dlg = dialogRef.current;
    if (!dlg) return;
    if (open && !dlg.open) {
      if (projects.length > 0) {
        if (!projects.some((p) => p.slug === sourceProject)) {
          setSourceProject(projects[0].slug);
        }
        const preferred = defaultTarget && projects.some((p) => p.slug === defaultTarget) ? defaultTarget : projects[0].slug;
        if (!projects.some((p) => p.slug === targetProject)) {
          setTargetProject(preferred);
        }
      }
      dlg.showModal();
    } else if (!open && dlg.open) {
      dlg.close();
    }
  }, [open, projects, defaultTarget, sourceProject, targetProject]);

  const handleCloseEvent = () => {
    const dlg = dialogRef.current;
    if (dlg) dlg.returnValue = '';
    setError(null);
    onClose();
  };

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    if (!title.trim() || !description.trim() || submitting) return;
    setSubmitting(true);
    setError(null);
    try {
      const labels = parseCsvList(labelsInput);
      const dependsOn = parseCsvList(dependsOnInput);
      await onCreate({
        source_project: sourceProject,
        target_project: targetProject,
        kind,
        severity,
        title: title.trim(),
        description: description.trim(),
        ...(dedupKey.trim() ? { dedup_key: dedupKey.trim() } : {}),
        ...(labels.length > 0 ? { labels } : {}),
        ...(dependsOn.length > 0 ? { depends_on: dependsOn } : {}),
      });
      setTitle('');
      setDescription('');
      setDedupKey('');
      setLabelsInput('');
      setDependsOnInput('');
      dialogRef.current?.close();
    } catch (err) {
      setError(err instanceof Error ? err.message : '创建工单失败');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <dialog
      ref={dialogRef}
      className="ab-dialog"
      aria-labelledby={titleId}
      onClose={handleCloseEvent}
    >
      <div className="ab-dialog-header">
        <h1 id={titleId} className="ab-dialog-title">
          新建协作工单
        </h1>
        <button type="button" className="ab-btn ab-btn-sm" onClick={() => dialogRef.current?.close()}>
          取消
        </button>
      </div>

      <form onSubmit={(e) => void handleSubmit(e)}>
        <div className="ab-dialog-body">
          {error && (
            <p className="ab-status-msg" role="alert">
              {error}
            </p>
          )}
          <div className="ab-form-grid">
            <div className="ab-field">
              <label htmlFor={srcId}>来源项目</label>
              <select
                id={srcId}
                className="ab-select"
                value={sourceProject}
                onChange={(e) => setSourceProject(e.target.value)}
              >
                {projects.map((p) => (
                  <option key={p.slug} value={p.slug}>
                    {p.display_name}
                  </option>
                ))}
              </select>
            </div>
            <div className="ab-field">
              <label htmlFor={dstId}>目标项目</label>
              <select
                id={dstId}
                className="ab-select"
                value={targetProject}
                onChange={(e) => setTargetProject(e.target.value)}
              >
                {projects.map((p) => (
                  <option key={p.slug} value={p.slug}>
                    {p.display_name}
                  </option>
                ))}
              </select>
            </div>
            <div className="ab-field">
              <label htmlFor={kindId}>类型</label>
              <select id={kindId} className="ab-select" value={kind} onChange={(e) => setKind(e.target.value as TicketKind)}>
                {TICKET_KINDS.map((k) => (
                  <option key={k} value={k}>
                    {KIND_LABELS[k]}
                  </option>
                ))}
              </select>
            </div>
            <div className="ab-field">
              <label htmlFor={sevId}>优先级</label>
              <select
                id={sevId}
                className="ab-select"
                value={severity}
                onChange={(e) => setSeverity(e.target.value as TicketSeverity)}
              >
                {TICKET_SEVERITIES.map((s) => (
                  <option key={s} value={s}>
                    {s}
                  </option>
                ))}
              </select>
            </div>
            <div className="ab-field">
              <label htmlFor={labelsId}>标签（可选，逗号分隔）</label>
              <input
                id={labelsId}
                type="text"
                className="ab-input"
                maxLength={200}
                value={labelsInput}
                onChange={(e) => setLabelsInput(e.target.value)}
                placeholder="如 backend, auth"
              />
            </div>
            <div className="ab-field">
              <label htmlFor={dependsId}>前置工单（可选，逗号分隔，如 T-1001）</label>
              <input
                id={dependsId}
                type="text"
                className="ab-input"
                maxLength={200}
                value={dependsOnInput}
                onChange={(e) => setDependsOnInput(e.target.value)}
                placeholder="如 T-1001, T-1002"
              />
            </div>
          </div>

          <div className="ab-field">
            <label htmlFor={subjectId}>标题</label>
            <input
              id={subjectId}
              type="text"
              className="ab-input"
              maxLength={200}
              required
              autoFocus
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              placeholder="简要概括问题或需求"
            />
          </div>

          <div className="ab-field">
            <label htmlFor={descId}>详细描述</label>
            <textarea
              id={descId}
              className="ab-textarea"
              maxLength={16000}
              required
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              placeholder="补充现象、期望结果与已脱敏上下文"
            />
          </div>

          <div className="ab-field">
            <label htmlFor={dedupId}>去重键（可选）</label>
            <input
              id={dedupId}
              type="text"
              className="ab-input"
              maxLength={160}
              value={dedupKey}
              onChange={(e) => setDedupKey(e.target.value)}
              placeholder="同类反馈填写相同键会自动合并"
            />
          </div>
        </div>

        <div className="ab-dialog-footer">
          <button type="button" className="ab-btn" onClick={() => dialogRef.current?.close()}>
            取消
          </button>
          <button type="submit" className="ab-btn ab-btn-primary" disabled={submitting}>
            {submitting ? '提交中…' : '创建工单'}
          </button>
        </div>
      </form>
    </dialog>
  );
}
