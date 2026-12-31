import type { Project, TicketSeverity, TicketStatus } from '../shared/types.js';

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
