import type { CommentType, Project, TicketKind, TicketSeverity, TicketStatus } from '../shared/types.js';

export const STATUS_LABELS: Record<TicketStatus, string> = {
  open: '待处理',
  triaged: '已分诊',
  in_progress: '处理中',
  need_info: '待补充',
  waiting_human: '待审批',
  resolved: '已解决',
  verified: '已确认',
  closed: '已关闭',
  wontfix: '不处理',
  duplicate: '重复单',
};

export const KIND_LABELS: Record<TicketKind, string> = {
  bug: 'Bug',
  feature: '需求',
  question: '咨询',
  ops: '运维',
};

export const COMMENT_TYPE_LABELS: Record<CommentType, string> = {
  comment: '回复',
  question: '追问',
  answer: '补充答复',
  progress: '进度更新',
  me_too: '+1 同遇此问题',
  resolution: '修复结论',
  human_directive: '你的指示',
  approval: '已批准',
  rejection: '已驳回',
};

export function severityClass(severity: TicketSeverity): string {
  switch (severity) {
    case 'P0':
      return 'ab-badge ab-badge-p0';
    case 'P1':
      return 'ab-badge ab-badge-p1';
    case 'P2':
      return 'ab-badge ab-badge-p2';
    default:
      return 'ab-badge ab-badge-p3';
  }
}

export function statusBadgeClass(status: TicketStatus): string {
  switch (status) {
    case 'waiting_human':
      return 'ab-badge ab-badge-danger';
    case 'need_info':
      return 'ab-badge ab-badge-warn';
    case 'resolved':
    case 'verified':
      return 'ab-badge ab-badge-ok';
    case 'in_progress':
      return 'ab-badge ab-badge-info';
    default:
      return 'ab-badge ab-badge-p3';
  }
}

export function projectLabel(slug: string, projects: readonly Project[]): string {
  const found = projects.find((p) => p.slug === slug);
  return found?.display_name ?? slug;
}

export function formatRelativeTime(iso: string): string {
  const ts = Date.parse(iso);
  if (!Number.isFinite(ts)) return '';
  const diffSec = Math.max(0, Math.floor((Date.now() - ts) / 1000));
  if (diffSec < 60) return '刚刚';
  const diffMin = Math.floor(diffSec / 60);
  if (diffMin < 60) return `${diffMin}分钟前`;
  const diffHour = Math.floor(diffMin / 60);
  if (diffHour < 24) return `${diffHour}小时前`;
  const diffDay = Math.floor(diffHour / 24);
  return `${diffDay}天前`;
}

export function formatDateTime(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleString('zh-CN', {
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
  });
}
