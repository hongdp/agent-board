import { DEFAULT_LOCALE, normalizeLocale, type Locale } from '../shared/i18n.js';
import type { CommentType, TicketKind, TicketStatus } from '../shared/types.js';
import { EN_UI_MESSAGES } from './locales/en.js';
import { JA_UI_MESSAGES } from './locales/ja.js';
import { ZH_CN_UI_MESSAGES } from './locales/zh-CN.js';

export type { Locale };

export const LOCALE_OPTIONS: ReadonlyArray<{ code: Locale; label: string }> = [
  { code: 'en', label: 'EN' },
  { code: 'zh-CN', label: '中文' },
  { code: 'ja', label: '日本語' },
];

export interface UiMessages {
  appTitle: string;
  languageLabel: string;
  diagnosticsBtn: string;
  newTicketBtn: string;
  filterAriaLabel: string;
  projectFilterLabel: string;
  allProjects: string;
  searchLabel: string;
  searchPlaceholder: string;
  filters: {
    all: string;
    ready: string;
    open: string;
    in_progress: string;
    need_info: string;
    waiting_human: string;
    resolved: string;
  };
  columns: {
    todo: string;
    doing: string;
    attention: string;
    done: string;
  };
  loadingBoard: string;
  offlineBanner: (reason: string) => string;
  connectionFailed: string;
  daemonNotRunning: string;
  initFailed: string;
  notConnected: string;
  actionFailed: string;
  loadDetailFailed: string;
  retryBtn: string;
  approvalBanner: (count: number) => string;
  viewPendingOnly: string;
  emptyStateTitle: string;
  resetFiltersBtn: string;
  columnEmpty: string;
  blockedBadge: string;
  reportCountBadge: (count: number) => string;
  relativeJustNow: string;
  relativeMinutesAgo: (n: number) => string;
  relativeHoursAgo: (n: number) => string;
  relativeDaysAgo: (n: number) => string;
  statuses: Record<TicketStatus, string>;
  kinds: Record<TicketKind, string>;
  commentTypes: Record<CommentType, string>;
  drawer: {
    defaultTitle: string;
    closeBtn: string;
    loading: string;
    approvalAriaLabel: string;
    approvalHeading: string;
    approvalDefaultReason: string;
    approvalNoteLabel: string;
    approvalNotePlaceholder: string;
    approveBtn: string;
    rejectBtn: string;
    descriptionHeading: string;
    planningHeading: string;
    dependsOnLabel: string;
    blockedByLabel: string;
    parentLabel: string;
    milestoneLabel: string;
    labelsLabel: string;
    linkedTicketLabel: string;
    resolutionHeading: string;
    externalSummaryLabel: string;
    verificationEvidenceLabel: string;
    externalBadge: string;
    requesterScopeLabel: string;
    dedupIsolationLabel: string;
    markdownTableLabel: string;
    taskDoneLabel: string;
    taskTodoLabel: string;
    statusLabel: string;
    threadHeading: (count: number) => string;
    noComments: string;
    authorYou: string;
    authorSystem: string;
    replyLabel: string;
    replyPlaceholder: string;
    notifyRequester: string;
    sendDirectiveBtn: string;
    sendFailed: string;
    decisionFailed: string;
    statusUpdateFailed: string;
    diagnosticsSummary: string;
    hopCountLabel: (current: number, max: number) => string;
    dedupKeyLabel: string;
    externalRefLabel: string;
    watchersLabel: (count: number) => string;
    none: string;
    progressOptInSuffix: string;
    colId: string;
    colTarget: string;
    colChannel: string;
    colStatus: string;
    colAction: string;
    noDeliveries: string;
    overdueBadge: string;
    retryDeliveryBtn: string;
  };
  create: {
    title: string;
    cancelBtn: string;
    sourceProjectLabel: string;
    targetProjectLabel: string;
    kindLabel: string;
    severityLabel: string;
    labelsLabel: string;
    labelsPlaceholder: string;
    dependsOnLabel: string;
    dependsOnPlaceholder: string;
    subjectLabel: string;
    subjectPlaceholder: string;
    descriptionLabel: string;
    descriptionPlaceholder: string;
    dedupKeyLabel: string;
    dedupKeyPlaceholder: string;
    submitBtn: string;
    submittingBtn: string;
    createFailed: string;
  };
  diagnostics: {
    ariaLabel: string;
    projectPolicyHeading: string;
    colProject: string;
    colDispatchMode: string;
    colAutoSpawn: string;
    colMaxHops: string;
    dispatchModeAria: (name: string) => string;
    autoSpawnAria: (name: string) => string;
    dispatchModes: {
      persistent_subscriber: string;
      spawn_per_ticket: string;
      pull_only: string;
    };
    activeSubsHeading: (count: number) => string;
    colMode: string;
    colNote: string;
    colUpdated: string;
    noActiveSubs: string;
    modePush: string;
    modePull: string;
    overdueHeading: (count: number) => string;
    colTicket: string;
    colTarget: string;
    colStatus: string;
    colAction: string;
    overdueBadge: string;
    retryDeliveryBtn: string;
  };
}

const UI_CATALOG: Record<Locale, UiMessages> = {
  en: EN_UI_MESSAGES,
  'zh-CN': ZH_CN_UI_MESSAGES,
  ja: JA_UI_MESSAGES,
};

export function getUiMessages(locale: Locale): UiMessages {
  return UI_CATALOG[locale] ?? UI_CATALOG[DEFAULT_LOCALE];
}

export function getUrlLocaleOverride(): Locale | null {
  if (typeof window === 'undefined') return null;
  const raw = new URLSearchParams(window.location.search).get('lang');
  return raw && raw.trim().length > 0 ? normalizeLocale(raw) : null;
}

export function detectInitialLocale(hostLocale?: string): Locale {
  const urlOverride = getUrlLocaleOverride();
  if (urlOverride) return urlOverride;
  if (hostLocale && hostLocale.trim().length > 0) {
    return normalizeLocale(hostLocale);
  }
  if (typeof navigator !== 'undefined' && navigator.language) {
    return normalizeLocale(navigator.language);
  }
  return DEFAULT_LOCALE;
}

export function formatRelativeTime(iso: string, m: UiMessages): string {
  const ts = Date.parse(iso);
  if (!Number.isFinite(ts)) return '';
  const diffSec = Math.max(0, Math.floor((Date.now() - ts) / 1000));
  if (diffSec < 60) return m.relativeJustNow;
  const diffMin = Math.floor(diffSec / 60);
  if (diffMin < 60) return m.relativeMinutesAgo(diffMin);
  const diffHour = Math.floor(diffMin / 60);
  if (diffHour < 24) return m.relativeHoursAgo(diffHour);
  const diffDay = Math.floor(diffHour / 24);
  return m.relativeDaysAgo(diffDay);
}

export function formatDateTime(iso: string, locale: Locale): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleString(locale, {
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
  });
}
