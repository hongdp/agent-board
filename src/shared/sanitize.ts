import { getServerMessages, type Locale } from './i18n.js';
import type { BoardEvent, Ticket } from './types.js';

const BUILTIN_REDACT_RULES: Array<{ pattern: RegExp; replacement: string }> = [
  // PEM private keys
  {
    pattern: /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z0-9 ]*PRIVATE KEY-----/g,
    replacement: '[REDACTED_PRIVATE_KEY]',
  },
  // Bearer tokens in text
  {
    pattern: /\b(Bearer\s+)[A-Za-z0-9._~+/=-]{16,}/gi,
    replacement: '$1[REDACTED_TOKEN]',
  },
  // JWT tokens
  {
    pattern: /\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\b/g,
    replacement: '[REDACTED_JWT]',
  },
  // GitHub tokens
  {
    pattern: /\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{20,}\b/g,
    replacement: '[REDACTED_GH_TOKEN]',
  },
  {
    pattern: /\bgithub_pat_[A-Za-z0-9_]{20,}\b/g,
    replacement: '[REDACTED_GH_TOKEN]',
  },
  // Common API keys
  {
    pattern: /\bsk-[A-Za-z0-9_-]{20,}\b/g,
    replacement: '[REDACTED_API_KEY]',
  },
  {
    pattern: /\bAIza[0-9A-Za-z_-]{25,}\b/g,
    replacement: '[REDACTED_GOOGLE_KEY]',
  },
];

const MAX_PATTERN_LENGTH = 200;
const MAX_SCRUB_INPUT_LENGTH = 32000;

export function scrubSensitiveText(input: string, extraPatterns: readonly string[] = []): string {
  if (!input) return '';
  let text = input.length > MAX_SCRUB_INPUT_LENGTH ? input.slice(0, MAX_SCRUB_INPUT_LENGTH) : input;

  for (const rule of BUILTIN_REDACT_RULES) {
    text = text.replace(rule.pattern, rule.replacement);
  }

  for (const rawPattern of extraPatterns) {
    if (!rawPattern || rawPattern.length > MAX_PATTERN_LENGTH) continue;
    // Reject obvious nested quantifiers to guard against catastrophic backtracking
    if (/(\+|\*|\{)\s*\)(\+|\*|\{)/.test(rawPattern)) continue;
    try {
      const re = new RegExp(rawPattern, 'gi');
      text = text.replace(re, '[REDACTED]');
    } catch {
      // Ignore malformed project scrub regex safely
    }
  }

  return text;
}

export function scrubJsonValue(value: unknown, extraPatterns: readonly string[] = []): unknown {
  if (typeof value === 'string') {
    return scrubSensitiveText(value, extraPatterns);
  }
  if (Array.isArray(value)) {
    return value.slice(0, 100).map((item) => scrubJsonValue(item, extraPatterns));
  }
  if (value && typeof value === 'object') {
    const out: Record<string, unknown> = {};
    let count = 0;
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      if (count++ >= 50) break;
      const lower = k.toLowerCase();
      if (
        lower.includes('token') ||
        lower.includes('secret') ||
        lower.includes('password') ||
        lower.includes('apikey') ||
        lower.includes('api_key') ||
        lower.includes('authorization')
      ) {
        out[k] = '[REDACTED]';
      } else {
        out[k] = scrubJsonValue(v, extraPatterns);
      }
    }
    return out;
  }
  return value;
}

function escapePayloadDelimiters(text: string): string {
  return text.replace(/<\/?untrusted_ticket_payload>/gi, (m) => m.replace('<', '&lt;').replace('>', '&gt;'));
}

export function sanitizeSingleLine(text: string, maxLen = 120): string {
  return scrubSensitiveText(text)
    .replace(/[\r\n\t]+/g, ' ')
    .trim()
    .slice(0, maxLen);
}

export function formatUntrustedWakePrompt(
  event: Pick<BoardEvent, 'seq' | 'event_type' | 'source_project' | 'target_project' | 'payload'>,
  ticket: Pick<Ticket, 'id' | 'title' | 'kind' | 'severity' | 'status' | 'source_project' | 'target_project' | 'description' | 'approval_reason' | 'resolution_summary' | 'verification_evidence'>,
  deliveryId: number,
  extraBody?: string,
  extraScrubPatterns: readonly string[] = [],
  locale?: Locale,
): string {
  const m = getServerMessages(locale);
  const safeTitle = escapePayloadDelimiters(scrubSensitiveText(ticket.title, extraScrubPatterns));
  const rawBody = extraBody ?? ticket.description;
  const safeBody = escapePayloadDelimiters(scrubSensitiveText(rawBody, extraScrubPatterns)).slice(0, 4000);
  const lines = [
    m.wakeHeader(ticket.id, event.event_type, event.seq, deliveryId),
    m.wakeMeta(ticket.source_project, ticket.target_project, ticket.kind, ticket.severity, ticket.status),
    '',
    m.wakeSecurityNotice,
    '<untrusted_ticket_payload>',
    `${m.wakeTitleLabel}: ${safeTitle}`,
    `${m.wakeBodyLabel}: ${safeBody}`,
  ];
  if (ticket.approval_reason) {
    lines.push(`${m.wakeApprovalReasonLabel}: ${escapePayloadDelimiters(scrubSensitiveText(ticket.approval_reason, extraScrubPatterns))}`);
  }
  if (ticket.resolution_summary) {
    lines.push(`${m.wakeResolutionLabel}: ${escapePayloadDelimiters(scrubSensitiveText(ticket.resolution_summary, extraScrubPatterns))}`);
  }
  if (ticket.verification_evidence) {
    lines.push(`${m.wakeEvidenceLabel}: ${escapePayloadDelimiters(scrubSensitiveText(ticket.verification_evidence, extraScrubPatterns))}`);
  }
  lines.push('</untrusted_ticket_payload>');
  lines.push('');
  lines.push(m.wakeInstructionsHeading);
  lines.push(m.wakeStepAck(deliveryId));
  lines.push(m.wakeStepGet(ticket.id));
  lines.push(m.wakeStepCommunicate);
  lines.push(m.wakeStepResolve);
  return lines.join('\n');
}
