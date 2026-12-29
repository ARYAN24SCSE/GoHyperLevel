import { useEffect, useMemo, useRef, useState } from 'react';
import { CalendarCheck, DollarSign, MessageSquare, PhoneCall } from 'lucide-react';
import { api } from '../api';
import type { Session } from '../session';
import { Modal, Spinner, act, toast, useLoad } from '../ui';
import {
  formatRelativeTime,
  formatServiceType,
  setHvacSimple,
} from '../utils/hvacSimpleMode';
import './hvac-owner.css';

type OwnerTab = 'calls' | 'texts' | 'jobs' | 'money';

interface HvacEvent {
  id: string;
  contact_id: string | null;
  customer_name: string;
  customer_phone: string;
  customer_address: string;
  service_type: string;
  county: string | null;
  in_service_area: boolean;
  is_emergency: boolean;
  estimate_eligible: boolean;
  language: 'en' | 'es';
  summary: string;
  status: 'new' | 'dispatched' | 'acknowledged' | 'closed';
  created_at: string;
}

interface ThreadRow {
  id: string;
  contact_id: string;
  first_name?: string;
  last_name?: string;
  phone?: string;
  email?: string;
  last_message?: string;
  last_message_at?: string;
  unread?: number;
  tags?: string[];
  custom?: Record<string, any>;
}

interface DraftContactTarget {
  contact_id: string;
  name: string;
  phone: string;
  isSpanish: boolean;
}

const TZ = 'America/New_York';

function usd(cents: number): string {
  const n = (Number(cents) || 0) / 100;
  return new Intl.NumberFormat('en-US', {
    style: 'currency',
    currency: 'USD',
    minimumFractionDigits: Number.isInteger(n) ? 0 : 2,
    maximumFractionDigits: 2,
  }).format(n);
}

function usdFromDollars(dollars: number): string {
  return usd(Math.round((Number(dollars) || 0) * 100));
}

function cleanPhoneHref(phone: string | undefined | null): string {
  const s = String(phone ?? '').trim();
  if (!s || s === 'unknown') return '';
  return `tel:${s.replace(/[^\d+]/g, '')}`;
}

function displayCaller(name: string | undefined | null, phone?: string | null): string {
  const clean = String(name ?? '').trim();
  if (clean && clean.toLowerCase() !== 'unknown') return clean;
  const p = String(phone ?? '').trim();
  return p && p.toLowerCase() !== 'unknown' ? p : 'Caller';
}

function isSpanishThread(t: { tags?: string[]; custom?: Record<string, any> } | null | undefined): boolean {
  if (!t) return false;
  if (String(t.custom?.preferred_language ?? '').toLowerCase() === 'es') return true;
  return Array.isArray(t.tags) && t.tags.includes('lang:es');
}

function splitName(full: string): { first_name: string; last_name: string } {
  const parts = full.trim().split(/\s+/).filter(Boolean);
  if (!parts.length) return { first_name: 'Customer', last_name: '' };
  return { first_name: parts[0], last_name: parts.slice(1).join(' ') };
}

function ymdInMiami(date: Date): string {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: TZ,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(date);
}

function formatVisitTime(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return 'Time TBD';
  return new Intl.DateTimeFormat('en-US', {
    timeZone: TZ,
    hour: 'numeric',
    minute: '2-digit',
  }).format(d);
}

function formatShortDate(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  return new Intl.DateTimeFormat('en-US', {
    timeZone: TZ,
    weekday: 'short',
    month: 'short',
    day: 'numeric',
  }).format(d);
}

function formatMessageTime(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  return new Intl.DateTimeFormat('en-US', {
    timeZone: TZ,
    month: 'short',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
  }).format(d);
}

function toUtcIsoFromMiamiInput(ymd: string, hm: string): string {
  // Parse YYYY-MM-DD + HH:MM in America/New_York without extra libraries
  const [y, m, d] = ymd.split('-').map(Number);
  const [hh, mm] = hm.split(':').map(Number);
  const guess = new Date(Date.UTC(y, (m || 1) - 1, d || 1, hh || 9, mm || 0, 0));
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: TZ,
    hour12: false,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
  }).formatToParts(guess);
  const get = (type: string) => Number(parts.find((p) => p.type === type)?.value ?? 0);
  const asTzUtc = Date.UTC(get('year'), get('month') - 1, get('day'), get('hour') === 24 ? 0 : get('hour'), get('minute'), 0);
  const offsetMs = asTzUtc - guess.getTime();
  return new Date(guess.getTime() - offsetMs).toISOString();
}

export function HvacOwnerApp({ session }: { session: Session }) {
  const [tab, setTab] = useState<OwnerTab>('calls');
  const [textDraftTarget, setTextDraftTarget] = useState<DraftContactTarget | null>(null);
  const [urgentCount, setUrgentCount] = useState(0);

  const locName = session.locations.find((l) => l.id === session.locationId)?.name || 'Rocket HVACR';

  const openTextForCaller = (target: DraftContactTarget) => {
    setTextDraftTarget(target);
    setTab('texts');
  };

  return (
    <div className="hvac-owner-shell">
      <aside className="hvac-owner-side" aria-label="Main Menu">
        <div>
          <div className="hvac-owner-brand">
            <div className="hvac-owner-brand-title">{locName}</div>
            <div className="hvac-owner-brand-sub">Owner View</div>
          </div>
          <nav className="hvac-owner-nav">
            <button className={`hvac-owner-nav-btn${tab === 'calls' ? ' active' : ''}`} onClick={() => setTab('calls')}>
              <PhoneCall size={22} />
              <span>Calls</span>
              {urgentCount > 0 && <span className="hvac-owner-nav-badge">{urgentCount}</span>}
            </button>
            <button className={`hvac-owner-nav-btn${tab === 'texts' ? ' active' : ''}`} onClick={() => setTab('texts')}>
              <MessageSquare size={22} />
              <span>Texts</span>
            </button>
            <button className={`hvac-owner-nav-btn${tab === 'jobs' ? ' active' : ''}`} onClick={() => setTab('jobs')}>
              <CalendarCheck size={22} />
              <span>Jobs</span>
            </button>
            <button className={`hvac-owner-nav-btn${tab === 'money' ? ' active' : ''}`} onClick={() => setTab('money')}>
              <DollarSign size={22} />
              <span>Money</span>
            </button>
          </nav>
        </div>
        <button className="hvac-owner-escape-desk" onClick={() => setHvacSimple(false)}>
          Switch to full CRM
        </button>
      </aside>

      <main className="hvac-owner-main" key={session.locationId}>
        {tab === 'calls' && <CallsTab onOpenText={openTextForCaller} onUrgentChange={setUrgentCount} />}
        {tab === 'texts' && <TextsTab target={textDraftTarget} onClearTarget={() => setTextDraftTarget(null)} />}
        {tab === 'jobs' && <JobsTab />}
        {tab === 'money' && <MoneyTab />}

        <div className="hvac-owner-escape-mobile">
          <button onClick={() => setHvacSimple(false)}>Switch to full CRM</button>
        </div>
      </main>

      <nav className="hvac-owner-bottom-bar" aria-label="Bottom Navigation">
        <button className={`hvac-owner-bottom-btn${tab === 'calls' ? ' active' : ''}`} onClick={() => setTab('calls')}>
          <PhoneCall size={22} />
          <span>Calls</span>
          {urgentCount > 0 && <span className="hvac-owner-bottom-dot">{urgentCount}</span>}
        </button>
        <button className={`hvac-owner-bottom-btn${tab === 'texts' ? ' active' : ''}`} onClick={() => setTab('texts')}>
          <MessageSquare size={22} />
          <span>Texts</span>
        </button>
        <button className={`hvac-owner-bottom-btn${tab === 'jobs' ? ' active' : ''}`} onClick={() => setTab('jobs')}>
          <CalendarCheck size={22} />
          <span>Jobs</span>
        </button>
        <button className={`hvac-owner-bottom-btn${tab === 'money' ? ' active' : ''}`} onClick={() => setTab('money')}>
          <DollarSign size={22} />
          <span>Money</span>
        </button>
      </nav>
    </div>
  );
}

/* ============================================================================
 * TAB 1: CALLS
 * ============================================================================ */

function CallsTab({
  onOpenText,
  onUrgentChange,
}: {
  onOpenText: (t: DraftContactTarget) => void;
  onUrgentChange: (n: number) => void;
}) {
  const [view, setView] = useState<'waiting' | 'done'>('waiting');
  const [search, setSearch] = useState('');
  const [notesOpen, setNotesOpen] = useState<Record<string, boolean>>({});

  const events = useLoad(() => api.get<HvacEvent[]>('/api/hvac/events?limit=100'), []);
  const list = events.data ?? [];

  const emergencies = useMemo(
    () => list.filter((e) => e.is_emergency && e.status !== 'acknowledged' && e.status !== 'closed'),
    [list],
  );

  useEffect(() => {
    onUrgentChange(emergencies.length);
  }, [emergencies.length, onUrgentChange]);

  const acknowledge = async (id: string) => {
    const updated = await act(() => api.patch<HvacEvent>(`/api/hvac/events/${id}/ack`, {}), 'Marked as done');
    if (updated) {
      events.setData(list.map((e) => (e.id === id ? updated : e)));
    }
  };

  if (events.loading && !events.data) return <Spinner />;

  const q = search.trim().toLowerCase();
  const qDigits = search.replace(/\D+/g, '');

  const visible = list.filter((ev) => {
    const isWaiting = ev.status === 'new' || ev.status === 'dispatched';
    if (view === 'waiting' && !isWaiting) return false;
    if (view === 'done' && isWaiting) return false;
    if (!q) return true;
    const nameMatch = ev.customer_name.toLowerCase().includes(q) || ev.customer_phone.toLowerCase().includes(q);
    const phoneDigits = ev.customer_phone.replace(/\D+/g, '');
    const digitMatch = qDigits.length >= 3 && phoneDigits.includes(qDigits);
    return nameMatch || digitMatch;
  });

  return (
    <section>
      <div className="hvac-owner-head">
        <h1 className="hvac-owner-title">Calls</h1>
        <div className="hvac-owner-seg" role="tablist" aria-label="Call status">
          <button className={view === 'waiting' ? 'active' : ''} onClick={() => setView('waiting')}>
            Waiting ({list.filter((e) => e.status === 'new' || e.status === 'dispatched').length})
          </button>
          <button className={view === 'done' ? 'active' : ''} onClick={() => setView('done')}>
            Done ({list.filter((e) => e.status === 'acknowledged' || e.status === 'closed').length})
          </button>
        </div>
      </div>

      {emergencies.map((em) => {
        const tel = cleanPhoneHref(em.customer_phone);
        const headline = formatServiceType(em.service_type);
        return (
          <div key={em.id} className="hvac-owner-emergency" role="alert">
            <div className="hvac-owner-emergency-head">EMERGENCY — {headline}</div>
            <div style={{ fontSize: 19, fontWeight: 700, color: '#0f172a', marginBottom: 4 }}>
              {displayCaller(em.customer_name, em.customer_phone)}
              {em.language === 'es' && (
                <span className="hvac-owner-pill blue" style={{ marginLeft: 8 }}>
                  Spanish
                </span>
              )}
            </div>
            <div style={{ fontSize: 17, marginBottom: 12 }}>
              {em.customer_address && em.customer_address !== 'unknown' ? em.customer_address : 'Address not provided'} ·{' '}
              <strong>{em.county || 'Outside Area'}</strong>
            </div>
            {em.summary && <div style={{ marginBottom: 14, color: '#450a0a' }}>{em.summary}</div>}
            <div className="hvac-owner-row">
              {tel && (
                <a className="hvac-owner-btn danger" href={tel}>
                  Call Now
                </a>
              )}
              <button className="hvac-owner-btn secondary" onClick={() => acknowledge(em.id)}>
                I Handled It
              </button>
            </div>
          </div>
        );
      })}

      <input
        className="hvac-owner-search"
        type="search"
        placeholder="Search name or phone…"
        value={search}
        onChange={(e) => setSearch(e.target.value)}
        aria-label="Search name or phone"
      />

      {!visible.length && (
        <div className="hvac-owner-card" style={{ textAlign: 'center', padding: 32 }}>
          <div style={{ fontSize: 20, fontWeight: 700, marginBottom: 6 }}>
            {view === 'waiting' ? 'All caught up' : 'No completed calls yet'}
          </div>
          <div style={{ color: '#475569' }}>
            {view === 'waiting' ? 'New customer calls will show up here right away.' : 'Calls you mark Done will appear here.'}
          </div>
        </div>
      )}

      {visible.map((ev) => {
        const tel = cleanPhoneHref(ev.customer_phone);
        const caller = displayCaller(ev.customer_name, ev.customer_phone);
        const countyLabel = ev.county || 'Outside Area';
        const isWaiting = ev.status === 'new' || ev.status === 'dispatched';
        const showNotes = !!notesOpen[ev.id];
        return (
          <div key={ev.id} className="hvac-owner-card">
            {/* Line 1: Caller Name + County pill + Spanish pill */}
            <div className="hvac-owner-row" style={{ marginBottom: 8 }}>
              <span className="hvac-owner-card-title">{caller}</span>
              <span className={`hvac-owner-pill${ev.in_service_area ? '' : ' red'}`}>{countyLabel}</span>
              {ev.language === 'es' && <span className="hvac-owner-pill blue">Spanish</span>}
            </div>

            {/* Line 2: What they need + time ago */}
            <div className="hvac-owner-row" style={{ marginBottom: 14, color: '#334155' }}>
              <span style={{ fontWeight: 700 }}>{formatServiceType(ev.service_type)}</span>
              <span>—</span>
              <span className={`hvac-owner-pill ${ev.estimate_eligible ? 'green' : 'amber'}`}>
                {ev.estimate_eligible ? 'Free Estimate' : 'Paid Visit'}
              </span>
              <span style={{ color: '#64748b', marginLeft: 'auto' }}>{formatRelativeTime(ev.created_at)}</span>
            </div>

            {/* Line 3: Call · Text · Done · Read notes */}
            <div className="hvac-owner-row">
              {tel && (
                <a className="hvac-owner-btn call" href={tel}>
                  Call
                </a>
              )}
              {ev.contact_id && (
                <button
                  className="hvac-owner-btn primary"
                  onClick={() =>
                    onOpenText({
                      contact_id: ev.contact_id!,
                      name: caller,
                      phone: ev.customer_phone !== 'unknown' ? ev.customer_phone : '',
                      isSpanish: ev.language === 'es',
                    })
                  }
                >
                  Text
                </button>
              )}
              {isWaiting && (
                <button className="hvac-owner-btn secondary" onClick={() => acknowledge(ev.id)}>
                  Done
                </button>
              )}
              <button
                className="hvac-owner-link-btn"
                onClick={() => setNotesOpen((prev) => ({ ...prev, [ev.id]: !prev[ev.id] }))}
              >
                {showNotes ? 'Hide notes' : 'Read notes'}
              </button>
            </div>

            {showNotes && (
              <div className="hvac-owner-notes">
                <div style={{ marginBottom: 6 }}>
                  <strong>Address:</strong>{' '}
                  {ev.customer_address && ev.customer_address !== 'unknown' ? ev.customer_address : 'Not given'}
                </div>
                {ev.customer_phone && ev.customer_phone !== 'unknown' && (
                  <div style={{ marginBottom: 6 }}>
                    <strong>Phone:</strong> {ev.customer_phone}
                  </div>
                )}
                <div>
                  <strong>Call Summary:</strong> {ev.summary || 'No summary recorded.'}
                </div>
              </div>
            )}
          </div>
        );
      })}
    </section>
  );
}

/* ============================================================================
 * TAB 2: TEXTS
 * ============================================================================ */

function TextsTab({
  target,
  onClearTarget,
}: {
  target: DraftContactTarget | null;
  onClearTarget: () => void;
}) {
  const convs = useLoad(() => api.get<ThreadRow[]>('/api/conversations'), []);
  const [selectedId, setSelectedId] = useState<string>('');
  const [draft, setDraft] = useState<DraftContactTarget | null>(target);
  const [messages, setMessages] = useState<any[]>([]);
  const [loadingMsgs, setLoadingMsgs] = useState(false);
  const [reply, setReply] = useState('');
  const [sending, setSending] = useState(false);
  const [testMode, setTestMode] = useState(false);
  const endRef = useRef<HTMLDivElement>(null);

  const list = convs.data ?? [];

  // Match incoming jump from Calls tab
  useEffect(() => {
    if (!target) return;
    const matched = list.find((c) => c.contact_id === target.contact_id);
    if (matched) {
      setSelectedId(matched.id);
      setDraft(null);
      onClearTarget();
    } else if (!convs.loading) {
      setSelectedId('');
      setDraft(target);
      setMessages([]);
    }
  }, [target, list, convs.loading, onClearTarget]);

  // Auto-select first thread on initial open
  useEffect(() => {
    if (!selectedId && !draft && list.length > 0) {
      setSelectedId(list[0].id);
    }
  }, [selectedId, draft, list]);

  // Load messages for selected thread
  useEffect(() => {
    if (!selectedId) return;
    let alive = true;
    setLoadingMsgs(true);
    api
      .get<{ conversation: ThreadRow; contact: any; messages: any[] }>(`/api/conversations/${selectedId}/messages`)
      .then((res) => {
        if (!alive) return;
        const rows = res.messages ?? [];
        setMessages(rows);
        if (rows.some((m) => m.direction === 'out' && m.status === 'logged')) {
          setTestMode(true);
        }
        setLoadingMsgs(false);
      })
      .catch(() => alive && setLoadingMsgs(false));
    return () => {
      alive = false;
    };
  }, [selectedId]);

  useEffect(() => {
    endRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [messages.length]);

  const activeThread = list.find((c) => c.id === selectedId) ?? null;
  const activeName = activeThread
    ? displayCaller(`${activeThread.first_name ?? ''} ${activeThread.last_name ?? ''}`.trim(), activeThread.phone)
    : draft?.name || 'Customer';
  const activePhone = activeThread?.phone || draft?.phone || '';
  const activeContactId = activeThread?.contact_id || draft?.contact_id || '';
  const activeSpanish = activeThread ? isSpanishThread(activeThread) : !!draft?.isSpanish;
  const activeTel = cleanPhoneHref(activePhone);

  const send = async () => {
    const body = reply.trim();
    if (!body || !activeContactId) return;
    setSending(true);
    const res = await act(() =>
      api.post<any>('/api/messages', {
        contact_id: activeContactId,
        channel: 'sms',
        body,
      }),
    );
    setSending(false);
    if (!res) return;
    if (res.status === 'logged') setTestMode(true);
    if (res.status === 'failed') {
      toast(`Text could not send: ${res.error || 'Try again'}`);
    }
    setReply('');
    setMessages((prev) => [...prev, res]);
    const refreshed = await api.get<ThreadRow[]>('/api/conversations').catch(() => null);
    if (refreshed) {
      convs.setData(refreshed);
      const found = refreshed.find((c) => c.contact_id === activeContactId);
      if (found) {
        setSelectedId(found.id);
        setDraft(null);
        onClearTarget();
      }
    }
  };

  if (convs.loading && !convs.data) return <Spinner />;

  return (
    <section>
      <div className="hvac-owner-head">
        <h1 className="hvac-owner-title">Texts</h1>
      </div>

      {!list.length && !draft ? (
        <div className="hvac-owner-card" style={{ textAlign: 'center', padding: 32 }}>
          <div style={{ fontSize: 20, fontWeight: 700, marginBottom: 6 }}>No customer texts yet</div>
          <div style={{ color: '#475569' }}>Tap Text on any call in Calls to start messaging a customer.</div>
        </div>
      ) : (
        <div className="hvac-texts-wrap">
          <div className="hvac-texts-list">
            {list.map((c) => {
              const cname = displayCaller(`${c.first_name ?? ''} ${c.last_name ?? ''}`.trim(), c.phone);
              const es = isSpanishThread(c);
              return (
                <button
                  key={c.id}
                  className={`hvac-texts-item${c.id === selectedId && !draft ? ' active' : ''}`}
                  onClick={() => {
                    setDraft(null);
                    onClearTarget();
                    setSelectedId(c.id);
                  }}
                >
                  <div className="hvac-owner-row" style={{ marginBottom: 4 }}>
                    <strong style={{ fontSize: 18, color: '#0f172a' }}>{cname}</strong>
                    {es && <span className="hvac-owner-pill blue">Spanish</span>}
                  </div>
                  <div style={{ fontSize: 15, color: '#475569', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                    {c.last_message || 'No messages yet'}
                  </div>
                </button>
              );
            })}
          </div>

          <div className="hvac-texts-pane">
            <div className="hvac-texts-pane-head">
              <div>
                <div className="hvac-owner-row">
                  <strong style={{ fontSize: 21 }}>{activeName}</strong>
                  {activeSpanish && <span className="hvac-owner-pill blue">Spanish</span>}
                </div>
                {activePhone && <div style={{ fontSize: 15, color: '#475569' }}>{activePhone}</div>}
              </div>
              {activeTel && (
                <a className="hvac-owner-btn call" href={activeTel}>
                  Call
                </a>
              )}
            </div>

            {testMode && (
              <div className="hvac-texts-banner">
                Test mode: texts are saved here until your phone line is connected.
              </div>
            )}

            <div className="hvac-texts-stream">
              {loadingMsgs && <Spinner />}
              {!loadingMsgs && messages.length === 0 && (
                <div style={{ color: '#64748b', textAlign: 'center', marginTop: 28 }}>
                  No messages yet. Type below to send a text to {activeName}.
                </div>
              )}
              {messages.map((m) => (
                <div key={m.id} className={`hvac-bubble ${m.direction === 'out' ? 'out' : 'in'}`}>
                  <div>{m.body || '(Empty message)'}</div>
                  <div className="hvac-bubble-time">{formatMessageTime(m.created_at)}</div>
                </div>
              ))}
              <div ref={endRef} />
            </div>

            <div className="hvac-texts-compose">
              <textarea
                rows={2}
                placeholder={`Write a text to ${activeName}…`}
                value={reply}
                onChange={(e) => setReply(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && !e.shiftKey) {
                    e.preventDefault();
                    void send();
                  }
                }}
              />
              <button className="hvac-owner-btn primary" disabled={sending || !reply.trim() || !activeContactId} onClick={send}>
                Send
              </button>
            </div>
          </div>
        </div>
      )}
    </section>
  );
}

/* ============================================================================
 * TAB 3: JOBS
 * ============================================================================ */

interface JobCardItem {
  id: string;
  source: 'appt' | 'opp';
  group: 'today' | 'tomorrow' | 'upcoming';
  sortTime: number;
  timeLabel: string;
  customerName: string;
  phone: string;
  serviceLabel: string;
  isFreeEstimate: boolean;
}

function JobsTab() {
  const [showAdd, setShowAdd] = useState(false);

  const appts = useLoad(() => api.get<any[]>('/api/appointments'), []);
  const opps = useLoad(() => api.get<any[]>('/api/opportunities?status=open'), []);
  const cals = useLoad(() => api.get<any[]>('/api/calendars'), []);

  const reloadAll = () => {
    appts.reload();
    opps.reload();
  };

  const todayYmd = ymdInMiami(new Date());
  const tomorrowYmd = ymdInMiami(new Date(Date.now() + 864e5));

  const items = useMemo(() => {
    const out: JobCardItem[] = [];
    const scheduledContacts = new Set<string>();

    for (const a of appts.data ?? []) {
      if (a.status === 'cancelled' || a.status === 'noshow' || a.status === 'blocked' || a.status === 'showed') continue;
      if (a.contact_id) scheduledContacts.add(a.contact_id);
      const ymd = ymdInMiami(new Date(a.start_at));
      const group: JobCardItem['group'] = ymd <= todayYmd ? 'today' : ymd === tomorrowYmd ? 'tomorrow' : 'upcoming';
      const cname = displayCaller(`${a.first_name ?? ''} ${a.last_name ?? ''}`.trim(), a.phone);
      const rawTitle = String(a.title || a.calendar_name || 'Service Visit');
      const isFree = /free|install|estimate/i.test(`${a.calendar_name ?? ''} ${a.title ?? ''} ${a.notes ?? ''}`);
      out.push({
        id: a.id,
        source: 'appt',
        group,
        sortTime: Date.parse(a.start_at) || 0,
        timeLabel: group === 'upcoming' ? `${formatShortDate(a.start_at)} · ${formatVisitTime(a.start_at)}` : formatVisitTime(a.start_at),
        customerName: cname,
        phone: a.phone ?? '',
        serviceLabel: rawTitle.includes('—') ? rawTitle.split('—')[0].trim() : formatServiceType(rawTitle),
        isFreeEstimate: isFree,
      });
    }

    for (const o of opps.data ?? []) {
      if (o.status !== 'open') continue;
      if (o.contact_id && scheduledContacts.has(o.contact_id)) continue;
      const cname = displayCaller(`${o.first_name ?? ''} ${o.last_name ?? ''}`.trim(), o.phone);
      const isFree = /install|estimate/i.test(String(o.name ?? '')) || (Number(o.value) || 0) >= 3000;
      out.push({
        id: o.id,
        source: 'opp',
        group: 'upcoming',
        sortTime: Date.parse(o.created_at) || Number.MAX_SAFE_INTEGER,
        timeLabel: o.value > 0 ? `Needs time · ${usdFromDollars(o.value)}` : 'Needs time',
        customerName: cname,
        phone: o.phone ?? '',
        serviceLabel: String(o.name || 'HVAC Job').split('—')[0].trim(),
        isFreeEstimate: isFree,
      });
    }

    out.sort((a, b) => a.sortTime - b.sortTime);
    return out;
  }, [appts.data, opps.data, todayYmd, tomorrowYmd]);

  const markDone = async (item: JobCardItem) => {
    if (item.source === 'appt') {
      const ok = await act(() => api.patch(`/api/appointments/${item.id}`, { status: 'showed' }), 'Job marked done');
      if (ok) reloadAll();
    } else {
      const ok = await act(() => api.patch(`/api/opportunities/${item.id}`, { status: 'won' }), 'Job marked done');
      if (ok) reloadAll();
    }
  };

  const groups: { key: JobCardItem['group']; label: string }[] = [
    { key: 'today', label: 'Today' },
    { key: 'tomorrow', label: 'Tomorrow' },
    { key: 'upcoming', label: 'Coming Up' },
  ];

  if (appts.loading && !appts.data) return <Spinner />;

  return (
    <section>
      <div className="hvac-owner-head">
        <h1 className="hvac-owner-title">Jobs</h1>
        <button className="hvac-owner-btn primary" onClick={() => setShowAdd(true)}>
          + Add Job
        </button>
      </div>

      {items.length === 0 && (
        <div className="hvac-owner-card" style={{ textAlign: 'center', padding: 32 }}>
          <div style={{ fontSize: 20, fontWeight: 700, marginBottom: 8 }}>No jobs scheduled yet</div>
          <button className="hvac-owner-btn primary" onClick={() => setShowAdd(true)}>
            + Add Job
          </button>
        </div>
      )}

      {groups.map((g) => {
        const rows = items.filter((i) => i.group === g.key);
        if (!rows.length) return null;
        return (
          <div key={g.key} style={{ marginBottom: 24 }}>
            <h2 style={{ fontSize: 21, fontWeight: 800, margin: '0 0 10px', color: '#1e293b' }}>{g.label}</h2>
            {rows.map((item) => {
              const tel = cleanPhoneHref(item.phone);
              return (
                <div key={`${item.source}-${item.id}`} className="hvac-owner-card">
                  <div className="hvac-owner-row" style={{ marginBottom: 8 }}>
                    <span className="hvac-owner-pill">{item.timeLabel}</span>
                    <span className="hvac-owner-card-title">{item.customerName}</span>
                  </div>
                  <div className="hvac-owner-row" style={{ marginBottom: 14 }}>
                    <span style={{ fontWeight: 700, color: '#334155' }}>{item.serviceLabel}</span>
                    <span className={`hvac-owner-pill ${item.isFreeEstimate ? 'green' : 'amber'}`}>
                      {item.isFreeEstimate ? 'Free Estimate' : 'Paid Visit'}
                    </span>
                  </div>
                  <div className="hvac-owner-row">
                    {tel && (
                      <a className="hvac-owner-btn call" href={tel}>
                        Call
                      </a>
                    )}
                    <button className="hvac-owner-btn secondary" onClick={() => markDone(item)}>
                      Done
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        );
      })}

      {showAdd && (
        <AddJobModal
          calendars={cals.data ?? []}
          onClose={() => setShowAdd(false)}
          onSaved={() => {
            setShowAdd(false);
            reloadAll();
          }}
        />
      )}
    </section>
  );
}

function AddJobModal({
  calendars,
  onClose,
  onSaved,
}: {
  calendars: any[];
  onClose: () => void;
  onSaved: () => void;
}) {
  const [customerName, setCustomerName] = useState('');
  const [phone, setPhone] = useState('');
  const [kind, setKind] = useState<'free' | 'paid'>('free');
  const [date, setDate] = useState(() => ymdInMiami(new Date()));
  const [time, setTime] = useState('10:00');
  const [busy, setBusy] = useState(false);

  const save = async () => {
    if (!customerName.trim() || !phone.trim() || !date || !time) return;
    setBusy(true);
    try {
      const { first_name, last_name } = splitName(customerName);
      const contact = await act(() =>
        api.post<any>('/api/contacts', {
          first_name,
          last_name,
          phone: phone.trim(),
          tags: [kind === 'free' ? 'hvac:free-estimate' : 'hvac:paid-diagnostic'],
        }),
      );
      if (!contact?.id) {
        setBusy(false);
        return;
      }

      let cal =
        kind === 'free'
          ? calendars.find((c) => /free|estimate|install/i.test(String(c.name ?? '')))
          : calendars.find((c) => /paid|service|diagnostic|repair/i.test(String(c.name ?? '')));
      if (!cal) cal = calendars[0];
      if (!cal) {
        cal = await act(() =>
          api.post<any>('/api/calendars', {
            name: kind === 'free' ? 'Free AC Install Estimate' : 'Paid Service Call / Diagnostic',
            duration: 60,
            interval: 60,
          }),
        );
      }
      if (!cal?.id) {
        setBusy(false);
        return;
      }

      const startIso = toUtcIsoFromMiamiInput(date, time);
      const endIso = new Date(Date.parse(startIso) + 60 * 60_000).toISOString();
      const serviceTitle = kind === 'free' ? 'New AC Install' : 'AC Repair';
      const appt = await act(
        () =>
          api.post<any>('/api/appointments', {
            calendar_id: cal.id,
            contact_id: contact.id,
            start_at: startIso,
            end_at: endIso,
            notes: kind === 'free' ? 'Free AC Install Estimate' : 'Paid Service Call',
            force: true,
          }),
        'Job added',
      );
      if (appt?.id) {
        await api.patch(`/api/appointments/${appt.id}`, { title: `${serviceTitle} — ${customerName.trim()}` }).catch(() => null);
        onSaved();
      }
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal
      title="Add Job"
      onClose={onClose}
      footer={
        <>
          <button className="hvac-owner-btn secondary" onClick={onClose}>
            Cancel
          </button>
          <button
            className="hvac-owner-btn primary"
            disabled={busy || !customerName.trim() || !phone.trim() || !date || !time}
            onClick={save}
          >
            Save Job
          </button>
        </>
      }
    >
      <div className="hvac-owner-modal-field">
        <label htmlFor="hvac-job-name">Customer Name</label>
        <input id="hvac-job-name" value={customerName} onChange={(e) => setCustomerName(e.target.value)} placeholder="e.g. Carlos Rivera" />
      </div>
      <div className="hvac-owner-modal-field">
        <label htmlFor="hvac-job-phone">Phone Number</label>
        <input id="hvac-job-phone" type="tel" value={phone} onChange={(e) => setPhone(e.target.value)} placeholder="(305) 555-0142" />
      </div>
      <div className="hvac-owner-modal-field">
        <label>What do they need?</label>
        <label className={`hvac-radio-choice${kind === 'free' ? ' selected' : ''}`}>
          <input type="radio" name="hvac-job-kind" checked={kind === 'free'} onChange={() => setKind('free')} />
          <span>Free AC Install Estimate</span>
        </label>
        <label className={`hvac-radio-choice${kind === 'paid' ? ' selected' : ''}`}>
          <input type="radio" name="hvac-job-kind" checked={kind === 'paid'} onChange={() => setKind('paid')} />
          <span>Paid Service Call</span>
        </label>
      </div>
      <div className="hvac-owner-modal-field" style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10 }}>
        <div>
          <label htmlFor="hvac-job-date">Date</label>
          <input id="hvac-job-date" type="date" value={date} onChange={(e) => setDate(e.target.value)} />
        </div>
        <div>
          <label htmlFor="hvac-job-time">Time</label>
          <input id="hvac-job-time" type="time" value={time} onChange={(e) => setTime(e.target.value)} />
        </div>
      </div>
    </Modal>
  );
}

/* ============================================================================
 * TAB 4: MONEY
 * ============================================================================ */

function MoneyTab() {
  const [view, setView] = useState<'unpaid' | 'paid'>('unpaid');
  const [showNew, setShowNew] = useState(false);

  const invoices = useLoad(() => api.get<any[]>('/api/invoices'), []);
  const contacts = useLoad(() => api.get<{ contacts: any[] }>('/api/contacts?limit=200'), []);

  const list = invoices.data ?? [];

  const owedCents = useMemo(
    () =>
      list
        .filter((i) => i.status === 'sent' || i.status === 'overdue' || i.status === 'partial')
        .reduce((sum, i) => sum + Math.max(0, (i.total_cents ?? 0) - (i.paid_cents ?? 0)), 0),
    [list],
  );

  const paidCents = useMemo(
    () => list.filter((i) => i.status === 'paid').reduce((sum, i) => sum + (i.total_cents ?? 0), 0),
    [list],
  );

  const visible = list.filter((i) => {
    if (i.status === 'void') return false;
    if (view === 'paid') return i.status === 'paid';
    return i.status !== 'paid';
  });

  const sendBill = async (inv: any) => {
    const contact = contacts.data?.contacts?.find((c) => c.id === inv.contact_id);
    const hasEmail = !!inv.email || !!contact?.email;
    let res: any = null;
    if (hasEmail) {
      res = await act(() => api.post(`/api/invoices/${inv.id}/send`, {}), 'Invoice sent');
    } else {
      res = await act(() => api.patch(`/api/invoices/${inv.id}`, { action: 'send' }), 'Marked as waiting for payment');
    }
    if (res) invoices.reload();
  };

  const markPaid = async (inv: any) => {
    const remaining = Math.max(0, (inv.total_cents ?? 0) - (inv.paid_cents ?? 0));
    const res = await act(
      () =>
        api.post(`/api/invoices/${inv.id}/payments`, {
          amount_cents: remaining || inv.total_cents || 0,
          method: 'Card',
        }),
      'Marked paid',
    );
    if (res) invoices.reload();
  };

  if (invoices.loading && !invoices.data) return <Spinner />;

  const statusText = (s: string) => {
    if (s === 'paid') return 'Paid';
    if (s === 'draft') return 'Draft';
    return 'Waiting for Payment';
  };

  return (
    <section>
      <div className="hvac-owner-head">
        <h1 className="hvac-owner-title">Money</h1>
        <button className="hvac-owner-btn primary" onClick={() => setShowNew(true)}>
          + New Bill
        </button>
      </div>

      <div className="hvac-owner-summary-grid">
        <div className="hvac-owner-stat-card">
          <div className="hvac-owner-stat-label">Owed to You</div>
          <div className="hvac-owner-stat-num owed">{usd(owedCents)}</div>
        </div>
        <div className="hvac-owner-stat-card">
          <div className="hvac-owner-stat-label">Paid</div>
          <div className="hvac-owner-stat-num paid">{usd(paidCents)}</div>
        </div>
      </div>

      <div style={{ marginBottom: 16 }}>
        <div className="hvac-owner-seg" role="tablist" aria-label="Invoice filter">
          <button className={view === 'unpaid' ? 'active' : ''} onClick={() => setView('unpaid')}>
            Unpaid ({list.filter((i) => i.status !== 'paid' && i.status !== 'void').length})
          </button>
          <button className={view === 'paid' ? 'active' : ''} onClick={() => setView('paid')}>
            Paid ({list.filter((i) => i.status === 'paid').length})
          </button>
        </div>
      </div>

      {!visible.length && (
        <div className="hvac-owner-card" style={{ textAlign: 'center', padding: 32 }}>
          <div style={{ fontSize: 20, fontWeight: 700, marginBottom: 6 }}>
            {view === 'unpaid' ? 'Nothing unpaid right now' : 'No paid bills yet'}
          </div>
          <div style={{ color: '#475569' }}>Tap + New Bill to create an invoice in seconds.</div>
        </div>
      )}

      {visible.map((inv) => {
        const customer = displayCaller(`${inv.first_name ?? ''} ${inv.last_name ?? ''}`.trim() || inv.company, '');
        const jobDesc = inv.title || inv.items?.[0]?.name || 'HVAC Service';
        const pillTone = inv.status === 'paid' ? 'green' : inv.status === 'draft' ? '' : 'amber';
        return (
          <div key={inv.id} className="hvac-owner-card">
            <div className="hvac-owner-row" style={{ justifyContent: 'space-between', marginBottom: 8 }}>
              <span className="hvac-owner-card-title">{customer}</span>
              <span style={{ fontSize: 26, fontWeight: 800, color: '#0f172a' }}>{usd(inv.total_cents)}</span>
            </div>
            <div className="hvac-owner-row" style={{ marginBottom: inv.status !== 'paid' ? 14 : 0 }}>
              <span style={{ color: '#334155', fontWeight: 600 }}>{jobDesc}</span>
              <span className={`hvac-owner-pill ${pillTone}`}>{statusText(inv.status)}</span>
            </div>
            {inv.status === 'draft' && (
              <div className="hvac-owner-row">
                <button className="hvac-owner-btn primary" onClick={() => sendBill(inv)}>
                  Send Invoice
                </button>
              </div>
            )}
            {inv.status !== 'draft' && inv.status !== 'paid' && (
              <div className="hvac-owner-row">
                <button className="hvac-owner-btn call" onClick={() => markPaid(inv)}>
                  Mark Paid
                </button>
              </div>
            )}
          </div>
        );
      })}

      {showNew && (
        <NewBillModal
          contacts={contacts.data?.contacts ?? []}
          onClose={() => setShowNew(false)}
          onSaved={() => {
            setShowNew(false);
            invoices.reload();
            contacts.reload();
          }}
        />
      )}
    </section>
  );
}

function NewBillModal({
  contacts,
  onClose,
  onSaved,
}: {
  contacts: any[];
  onClose: () => void;
  onSaved: () => void;
}) {
  const [customerName, setCustomerName] = useState('');
  const [description, setDescription] = useState('');
  const [amount, setAmount] = useState('');
  const [busy, setBusy] = useState(false);

  const save = async () => {
    const cleanAmount = parseFloat(amount.replace(/[^\d.]/g, ''));
    if (!customerName.trim() || !description.trim() || !(cleanAmount > 0)) return;
    setBusy(true);
    try {
      const targetLower = customerName.trim().toLowerCase();
      let contact = contacts.find((c) => `${c.first_name ?? ''} ${c.last_name ?? ''}`.trim().toLowerCase() === targetLower);
      if (!contact) {
        const { first_name, last_name } = splitName(customerName);
        contact = await act(() =>
          api.post<any>('/api/contacts', {
            first_name,
            last_name,
          }),
        );
      }
      if (!contact?.id) {
        setBusy(false);
        return;
      }

      const cents = Math.round(cleanAmount * 100);
      const created = await act(
        () =>
          api.post<any>('/api/invoices', {
            kind: 'invoice',
            contact_id: contact.id,
            title: description.trim(),
            currency: 'USD',
            tax_mode: 'exempt',
            items: [{ name: description.trim(), qty: 1, price_cents: cents, tax_rate: 0 }],
          }),
        'Bill saved',
      );
      if (created?.id) onSaved();
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal
      title="New Bill"
      onClose={onClose}
      footer={
        <>
          <button className="hvac-owner-btn secondary" onClick={onClose}>
            Cancel
          </button>
          <button
            className="hvac-owner-btn primary"
            disabled={busy || !customerName.trim() || !description.trim() || !(parseFloat(amount.replace(/[^\d.]/g, '')) > 0)}
            onClick={save}
          >
            Save Bill
          </button>
        </>
      }
    >
      <div className="hvac-owner-modal-field">
        <label htmlFor="hvac-bill-customer">Customer Name</label>
        <input
          id="hvac-bill-customer"
          list="hvac-bill-customers"
          value={customerName}
          onChange={(e) => setCustomerName(e.target.value)}
          placeholder="e.g. Marcus Jenkins"
        />
        <datalist id="hvac-bill-customers">
          {contacts.map((c) => {
            const full = `${c.first_name ?? ''} ${c.last_name ?? ''}`.trim();
            return full ? <option key={c.id} value={full} /> : null;
          })}
        </datalist>
      </div>
      <div className="hvac-owner-modal-field">
        <label htmlFor="hvac-bill-desc">Description</label>
        <input
          id="hvac-bill-desc"
          value={description}
          onChange={(e) => setDescription(e.target.value)}
          placeholder="e.g. AC Diagnostic & Fan Capacitor"
        />
      </div>
      <div className="hvac-owner-modal-field">
        <label htmlFor="hvac-bill-amount">Amount ($)</label>
        <input
          id="hvac-bill-amount"
          inputMode="decimal"
          value={amount}
          onChange={(e) => setAmount(e.target.value)}
          placeholder="129"
        />
      </div>
    </Modal>
  );
}
