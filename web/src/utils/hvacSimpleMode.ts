import { useSyncExternalStore } from 'react';

export const HVAC_SIMPLE_KEY = 'pghl.hvac.simple';
const HVAC_EVENT = 'pghl:hvac-mode';

const listeners = new Set<() => void>();
const notify = () => listeners.forEach((fn) => fn());

if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
  window.addEventListener(HVAC_EVENT, notify);
  window.addEventListener('storage', (e) => {
    if (e.key === HVAC_SIMPLE_KEY) notify();
  });
}

export function isHvacSimple(): boolean {
  try {
    return localStorage.getItem(HVAC_SIMPLE_KEY) !== '0';
  } catch {
    return true;
  }
}

export function setHvacSimple(next: boolean): void {
  try {
    localStorage.setItem(HVAC_SIMPLE_KEY, next ? '1' : '0');
  } catch {
    /* ignore storage errors */
  }
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new Event(HVAC_EVENT));
  }
  notify();
}

export function toggleHvacSimple(): boolean {
  const next = !isHvacSimple();
  setHvacSimple(next);
  return next;
}

const subscribe = (fn: () => void) => {
  listeners.add(fn);
  return () => {
    listeners.delete(fn);
  };
};

export function useHvacSimple(): boolean {
  return useSyncExternalStore(subscribe, isHvacSimple, () => true);
}

const TAG_LABELS: Record<string, string> = {
  'hvac:emergency': 'Emergency',
  'hvac:out-of-area': 'Outside Area',
  'hvac:free-estimate': 'Free Estimate',
  'hvac:paid-diagnostic': 'Paid Service Call',
  'lang:es': 'Spanish',
  'lang:en': 'English',
};

/**
 * Formats internal CRM/HVAC tags into plain English for the business owner.
 * Internal or unknown colon-prefixed tags return null so they stay hidden.
 */
export function formatHvacTag(tag: string): string | null {
  const clean = String(tag ?? '').trim();
  if (!clean) return null;
  const lower = clean.toLowerCase();
  if (lower in TAG_LABELS) return TAG_LABELS[lower];
  if (clean.includes(':')) return null;
  return clean;
}

const SERVICE_MAP: Record<string, string> = {
  new_ac_install: 'New AC Install',
  ac_install: 'New AC Install',
  ac_installation: 'New AC Install',
  ac_replacement: 'New AC Install',
  ac_repair: 'AC Repair',
  repair: 'AC Repair',
  maintenance: 'Tune-Up / Maintenance',
  tune_up: 'Tune-Up / Maintenance',
  'tune-up': 'Tune-Up / Maintenance',
  commercial_refrigeration: 'Walk-In Cooler / Commercial',
  walk_in: 'Walk-In Cooler / Commercial',
  refrigeration: 'Walk-In Cooler / Commercial',
  unknown: 'General Service Inquiry',
};

export function formatServiceType(raw: string | undefined | null): string {
  const s = String(raw ?? '').trim();
  if (!s) return 'General Service Inquiry';
  const key = s.toLowerCase();
  if (key in SERVICE_MAP) return SERVICE_MAP[key];
  if (/new[_\s-]*ac|install|replacement|aire[_\s-]*nuevo|instalaci/i.test(s)) return 'New AC Install';
  if (/walk[\s-]*in|cooler|freezer|refrigeration|cuarto/i.test(s)) return 'Walk-In Cooler / Commercial';
  if (/maint|tune/i.test(s)) return 'Tune-Up / Maintenance';
  if (/repair|not cooling|broken/i.test(s)) return 'AC Repair';
  return s;
}

export function formatBookingRule(eligible: boolean): 'Free Estimate' | 'Paid Service Call' {
  return eligible ? 'Free Estimate' : 'Paid Service Call';
}

export function formatRelativeTime(iso: string | undefined | null): string {
  if (!iso) return '';
  const ts = Date.parse(iso);
  if (Number.isNaN(ts)) return '';
  const diffMin = Math.max(0, Math.floor((Date.now() - ts) / 60_000));
  if (diffMin < 1) return 'Just now';
  if (diffMin < 60) return `${diffMin} min ago`;
  const diffHr = Math.floor(diffMin / 60);
  if (diffHr < 24) return `${diffHr} hr ago`;
  const diffDays = Math.floor(diffHr / 24);
  return diffDays === 1 ? '1 day ago' : `${diffDays} days ago`;
}
