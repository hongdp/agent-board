import { useEffect, useId, useRef, useState, type FormEvent } from 'react';
import {
  TICKET_KINDS,
  TICKET_SEVERITIES,
  type Project,
  type TicketKind,
  type TicketSeverity,
} from '../shared/types.js';
import type { UiMessages } from './i18n.js';

interface CreateTicketDialogProps {
  open: boolean;
  projects: Project[];
  defaultTarget?: string;
  messages: UiMessages;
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
  for (const part of raw.split(/[,，、]/)) {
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
  messages: t,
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
      setError(err instanceof Error ? err.message : t.create.createFailed);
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
      onClick={(e) => {
        if (e.target === dialogRef.current) {
          dialogRef.current.close();
        }
      }}
    >
      <div className="ab-dialog-header">
        <h2 id={titleId} className="ab-dialog-title">
          {t.create.title}
        </h2>
        <button type="button" className="ab-btn ab-btn-sm" onClick={() => dialogRef.current?.close()}>
          {t.create.cancelBtn}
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
              <label htmlFor={srcId}>{t.create.sourceProjectLabel}</label>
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
              <label htmlFor={dstId}>{t.create.targetProjectLabel}</label>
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
              <label htmlFor={kindId}>{t.create.kindLabel}</label>
              <select id={kindId} className="ab-select" value={kind} onChange={(e) => setKind(e.target.value as TicketKind)}>
                {TICKET_KINDS.map((k) => (
                  <option key={k} value={k}>
                    {t.kinds[k]}
                  </option>
                ))}
              </select>
            </div>
            <div className="ab-field">
              <label htmlFor={sevId}>{t.create.severityLabel}</label>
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
              <label htmlFor={labelsId}>{t.create.labelsLabel}</label>
              <input
                id={labelsId}
                type="text"
                className="ab-input"
                maxLength={200}
                value={labelsInput}
                onChange={(e) => setLabelsInput(e.target.value)}
                placeholder={t.create.labelsPlaceholder}
              />
            </div>
            <div className="ab-field">
              <label htmlFor={dependsId}>{t.create.dependsOnLabel}</label>
              <input
                id={dependsId}
                type="text"
                className="ab-input"
                maxLength={200}
                value={dependsOnInput}
                onChange={(e) => setDependsOnInput(e.target.value)}
                placeholder={t.create.dependsOnPlaceholder}
              />
            </div>
          </div>

          <div className="ab-field">
            <label htmlFor={subjectId}>{t.create.subjectLabel}</label>
            <input
              id={subjectId}
              type="text"
              className="ab-input"
              maxLength={200}
              required
              autoFocus
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              placeholder={t.create.subjectPlaceholder}
            />
          </div>

          <div className="ab-field">
            <label htmlFor={descId}>{t.create.descriptionLabel}</label>
            <textarea
              id={descId}
              className="ab-textarea"
              maxLength={16000}
              required
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              placeholder={t.create.descriptionPlaceholder}
            />
          </div>

          <div className="ab-field">
            <label htmlFor={dedupId}>{t.create.dedupKeyLabel}</label>
            <input
              id={dedupId}
              type="text"
              className="ab-input"
              maxLength={160}
              value={dedupKey}
              onChange={(e) => setDedupKey(e.target.value)}
              placeholder={t.create.dedupKeyPlaceholder}
            />
          </div>
        </div>

        <div className="ab-dialog-footer">
          <button type="button" className="ab-btn" onClick={() => dialogRef.current?.close()}>
            {t.create.cancelBtn}
          </button>
          <button type="submit" className="ab-btn ab-btn-primary" disabled={submitting}>
            {submitting ? t.create.submittingBtn : t.create.submitBtn}
          </button>
        </div>
      </form>
    </dialog>
  );
}
