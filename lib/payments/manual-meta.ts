import type { SettingsMap } from '@/lib/admin/settings';

/**
 * Manual validation of a payment (docs/PAYMENTS.md §10).
 *
 * A method whose provider is not connected (card gateway, carrier billing, crypto addresses) can still be offered:
 * the payment intent stays PENDING and the customer only sees "in progress". A finance administrator checks that
 * the money arrived and validates it — through `confirmPaymentIntent`, the single path that marks a payment as
 * succeeded — or refuses it. Nothing here ever marks anything as paid.
 *
 * The state lives in `PaymentIntent.metadata.manual`. This file is pure (no database, no network) so the checkout,
 * the status page, the admin queue and the tests all read it the same way.
 */

/** Methods that can run without a provider connected. Wallet, gift cards and FLEX have their own flows. */
export const MANUAL_METHODS = ['CARD', 'OOREDOO', 'OMANTEL', 'CRYPTO'] as const;
export type ManualMethodId = (typeof MANUAL_METHODS)[number];

export function isManualMethod(id: string): id is ManualMethodId {
  return (MANUAL_METHODS as readonly string[]).includes(id);
}

export type ManualState = 'awaiting' | 'approved' | 'rejected' | 'cancelled';

export type ManualMeta = {
  state: ManualState;
  /** What the customer must do to pay, as typed by the owner when this payment was opened (a later edit does not change it). */
  note: string | null;
  /** What the customer says they sent: transfer number, phone number used, last digits… */
  reference: string | null;
  referenceAt: string | null;
  reviewedBy: string | null;
  reviewedAt: string | null;
  /** Reason given by staff when refusing: shown to the customer. */
  reviewNote: string | null;
};

export const MANUAL_REFERENCE_MIN = 3;
export const MANUAL_REFERENCE_MAX = 120;
export const MANUAL_NOTE_MAX = 500;

type ManualSettings = Pick<SettingsMap, 'manual.enabled' | 'manual.holdHours' | 'manual.note.CARD' | 'manual.note.OOREDOO' | 'manual.note.OMANTEL' | 'manual.note.CRYPTO'>;

export function manualEnabled(settings: Pick<ManualSettings, 'manual.enabled'>): boolean {
  return settings['manual.enabled'] === 1;
}

/** How long the order's stock is held while its payment waits for validation. */
export function manualHoldMs(settings: Pick<ManualSettings, 'manual.holdHours'>): number {
  return settings['manual.holdHours'] * 3_600_000;
}

export function manualNoteFor(settings: ManualSettings, method: ManualMethodId): string | null {
  const note = settings[`manual.note.${method}`];
  return typeof note === 'string' && note.trim() ? note.trim().slice(0, MANUAL_NOTE_MAX) : null;
}

/**
 * How a method runs right now: through its provider (`live`), by manual validation (`manual`), or not at all.
 * A connected provider always wins: manual validation never replaces an automatic confirmation.
 */
export function methodMode(method: string, providerConfigured: boolean, settings: Pick<ManualSettings, 'manual.enabled'>): 'live' | 'manual' | 'off' {
  if (providerConfigured) return 'live';
  return isManualMethod(method) && manualEnabled(settings) ? 'manual' : 'off';
}

export function newManualMeta(note: string | null): ManualMeta {
  return { state: 'awaiting', note, reference: null, referenceAt: null, reviewedBy: null, reviewedAt: null, reviewNote: null };
}

const STATES: readonly string[] = ['awaiting', 'approved', 'rejected', 'cancelled'];
const text = (v: unknown): string | null => (typeof v === 'string' && v.length > 0 ? v : null);

/** The manual-validation record of a payment, or null when the payment does not use it. */
export function readManualMeta(metadata: unknown): ManualMeta | null {
  if (!metadata || typeof metadata !== 'object' || Array.isArray(metadata)) return null;
  const m = (metadata as Record<string, unknown>).manual;
  if (!m || typeof m !== 'object' || Array.isArray(m)) return null;
  const r = m as Record<string, unknown>;
  if (typeof r.state !== 'string' || !STATES.includes(r.state)) return null;
  return {
    state: r.state as ManualState,
    note: text(r.note),
    reference: text(r.reference),
    referenceAt: text(r.referenceAt),
    reviewedBy: text(r.reviewedBy),
    reviewedAt: text(r.reviewedAt),
    reviewNote: text(r.reviewNote),
  };
}

/** `metadata` with the manual record replaced by `{ ...current, ...patch }` (everything else is kept). */
export function withManualMeta(metadata: unknown, patch: Partial<ManualMeta>): Record<string, unknown> {
  const base = metadata && typeof metadata === 'object' && !Array.isArray(metadata) ? (metadata as Record<string, unknown>) : {};
  const current = readManualMeta(base) ?? newManualMeta(null);
  return { ...base, manual: { ...current, ...patch } };
}

/** What a customer typed as the payment reference: one line of 3–120 printable characters, or null. */
export function cleanReference(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  // eslint-disable-next-line no-control-regex
  const s = raw.replace(/[\u0000-\u001f\u007f‎‏‪-‮⁦-⁩]/g, ' ').replace(/\s+/g, ' ').trim();
  return s.length >= MANUAL_REFERENCE_MIN && s.length <= MANUAL_REFERENCE_MAX ? s : null;
}

/** A payment link staff attach to an open payment: https only, no embedded credentials, at most 500 characters. */
export function safePaymentLink(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const s = raw.trim();
  if (!s || s.length > 500) return null;
  try {
    const u = new URL(s);
    if (u.protocol !== 'https:' || u.username || u.password || !u.hostname.includes('.')) return null;
    return u.toString();
  } catch {
    return null;
  }
}
