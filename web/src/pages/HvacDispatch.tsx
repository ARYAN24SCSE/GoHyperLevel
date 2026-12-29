import { useState } from 'react';
import { api } from '../api';
import { Badge, Empty, Field, Input, Spinner, Tabs, act, navigate, toast, useLoad } from '../ui';
import {
  formatBookingRule,
  formatRelativeTime,
  formatServiceType,
} from '../utils/hvacSimpleMode';

interface HvacEvent {
  id: string;
  contact_id: string | null;
  call_sid: string;
  customer_name: string;
  customer_phone: string;
  customer_address: string;
  service_type: string;
  call_type: string;
  zip: string;
  county: string | null;
  in_service_area: boolean;
  is_emergency: boolean;
  estimate_eligible: boolean;
  booking_type: 'free_estimate' | 'paid_diagnostic';
  language: 'en' | 'es';
  transcript_url: string;
  summary: string;
  status: 'new' | 'dispatched' | 'acknowledged' | 'closed';
  created_at: string;
}

interface HvacSettings {
  webhookUrl: string;
  secretSet: boolean;
  secretHint: string;
  secret?: string;
}

const TAP_BTN = { minHeight: 44, display: 'inline-flex', alignItems: 'center', justifyContent: 'center' } as const;

export function HvacDispatch() {
  const [filter, setFilter] = useState<'open' | 'emergency' | 'all'>('open');
  const [toolsTab, setToolsTab] = useState<'none' | 'check' | 'setup'>('none');
  const [expandedId, setExpandedId] = useState<string>('');
  const [techOpenId, setTechOpenId] = useState<string>('');
  const [textTarget, setTextTarget] = useState<HvacEvent | null>(null);
  const [textBody, setTextBody] = useState('');

  const events = useLoad(() => api.get<HvacEvent[]>('/api/hvac/events?limit=100'), []);
  const settings = useLoad(() => api.get<HvacSettings>('/api/hvac/settings'), []);

  const [checkAddress, setCheckAddress] = useState('');
  const [checkService, setCheckService] = useState('ac_repair');
  const [checkResult, setCheckResult] = useState<any>(null);
  const [revealedSecret, setRevealedSecret] = useState('');

  if (events.loading && !events.data) return <Spinner />;
  if (events.error) return <p className="muted">{events.error}</p>;

  const list = events.data ?? [];
  const activeEmergencies = list.filter((e) => e.is_emergency && e.status !== 'acknowledged' && e.status !== 'closed');
  const callsWaiting = list.filter((e) => e.status === 'new' || e.status === 'dispatched').length;
  const freeEstimates = list.filter((e) => e.estimate_eligible).length;

  const visible = list.filter((e) => {
    if (filter === 'emergency') return e.is_emergency;
    if (filter === 'open') return e.status === 'new' || e.status === 'dispatched';
    return true;
  });

  const acknowledge = async (id: string) => {
    const updated = await act(() => api.patch<HvacEvent>(`/api/hvac/events/${id}/ack`, {}), 'Got it — marked as handled');
    if (updated) {
      events.setData(list.map((e) => (e.id === id ? updated : e)));
    }
  };

  const openTextBox = (ev: HvacEvent) => {
    const greeting =
      ev.language === 'es'
        ? `Hola${ev.customer_name !== 'unknown' ? ` ${ev.customer_name}` : ''}, somos Rocket HVACR. Recibimos tu llamada y te contactamos enseguida.`
        : `Hi${ev.customer_name !== 'unknown' ? ` ${ev.customer_name}` : ''}, this is Rocket HVACR following up on your call.`;
    setTextTarget(ev);
    setTextBody(greeting);
  };

  const sendQuickText = async () => {
    if (!textTarget?.contact_id || !textBody.trim()) return;
    const res = await act(() =>
      api.post('/api/messages', {
        contact_id: textTarget.contact_id,
        channel: 'sms',
        body: textBody.trim(),
      }),
    );
    if (res) {
      if (res.status === 'failed') {
        toast(`Could not send: ${res.error || 'SMS error'}`);
      } else if (res.status === 'logged') {
        toast('Saved in test mode (Twilio not connected yet)');
      } else {
        toast('Text sent');
      }
      setTextTarget(null);
      setTextBody('');
    }
  };

  const runCheck = async () => {
    const res = await act(() =>
      api.post('/api/hvac/triage', {
        customer_address: checkAddress,
        service_type: checkService,
      }),
    );
    if (res) setCheckResult(res);
  };

  const generateSecret = async () => {
    const res = await act(() => api.put<HvacSettings>('/api/hvac/settings', { generate: true }), 'New connection key created');
    if (res) {
      settings.setData(res);
      if (res.secret) setRevealedSecret(res.secret);
    }
  };

  const copyText = async (value: string, label: string) => {
    try {
      await navigator.clipboard.writeText(value);
      toast(`${label} copied`);
    } catch {
      toast('Copy failed — select manually');
    }
  };

  const topEmergency = activeEmergencies[0];

  return (
    <div style={{ display: 'grid', gap: 16, maxWidth: 820 }}>
      {/* Screen Header — max 1 primary button */}
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 10 }}>
        <div>
          <h1 style={{ margin: 0 }}>My Call Sheet</h1>
          <p className="muted small" style={{ margin: '2px 0 0' }}>
            Rocket HVACR Inc. &middot; Miami-Dade, Broward &amp; Palm Beach
          </p>
        </div>
        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
          <button
            className="btn secondary"
            onClick={() => setToolsTab((t) => (t === 'check' ? 'none' : 'check'))}
          >
            Check Address
          </button>
          <button
            className="btn secondary"
            onClick={() => setToolsTab((t) => (t === 'setup' ? 'none' : 'setup'))}
          >
            Harris Setup
          </button>
          <button className="btn" style={TAP_BTN} onClick={() => events.reload()}>
            Refresh
          </button>
        </div>
      </div>

      {/* Pinned Emergency Alert Strip */}
      {topEmergency && (
        <div
          className="card"
          style={{
            borderLeft: '6px solid var(--danger, #dc2626)',
            background: 'color-mix(in srgb, var(--danger, #dc2626) 8%, transparent)',
            display: 'grid',
            gap: 10,
          }}
        >
          <div>
            <strong style={{ color: 'var(--danger, #dc2626)', fontSize: 16 }}>
              Emergency Alert ({activeEmergencies.length} waiting)
            </strong>
            <div style={{ marginTop: 4 }}>
              <strong>{topEmergency.customer_name === 'unknown' ? 'Urgent Caller' : topEmergency.customer_name}</strong>
              {' — '}
              {formatServiceType(topEmergency.service_type)}
              {topEmergency.county ? ` (${topEmergency.county})` : ''}
            </div>
            {topEmergency.customer_address !== 'unknown' && (
              <div className="small muted">{topEmergency.customer_address}</div>
            )}
          </div>
          <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap' }}>
            {topEmergency.customer_phone !== 'unknown' && (
              <a
                className="btn"
                href={`tel:${topEmergency.customer_phone}`}
                style={{ ...TAP_BTN, background: '#16a34a', borderColor: '#16a34a', color: '#fff', flex: '1 1 140px' }}
              >
                Call Back {topEmergency.customer_phone}
              </a>
            )}
            <button
              className="btn secondary"
              style={{ ...TAP_BTN, flex: '1 1 140px' }}
              onClick={() => acknowledge(topEmergency.id)}
            >
              Got It / Handled
            </button>
          </div>
        </div>
      )}

      {/* 3 Plain Numbers */}
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, minmax(0, 1fr))', gap: 10 }}>
        <div className="card">
          <div className="muted small">Emergencies</div>
          <div style={{ fontSize: 28, fontWeight: 700, color: activeEmergencies.length > 0 ? 'var(--danger, #dc2626)' : 'inherit' }}>
            {activeEmergencies.length}
          </div>
        </div>
        <div className="card">
          <div className="muted small">Calls Waiting</div>
          <div style={{ fontSize: 28, fontWeight: 700 }}>{callsWaiting}</div>
        </div>
        <div className="card">
          <div className="muted small">Free AC Estimates</div>
          <div style={{ fontSize: 28, fontWeight: 700 }}>{freeEstimates}</div>
        </div>
      </div>

      {/* Quiet Secondary Drawers */}
      {toolsTab === 'check' && (
        <div className="card">
          <h3 style={{ marginTop: 0 }}>Check Address &amp; Estimate Rule</h3>
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))', gap: 10 }}>
            <Field label="Address or 5-digit ZIP">
              <Input
                value={checkAddress}
                onChange={setCheckAddress}
                placeholder="4500 NW 183rd St, Miami Gardens, FL 33055"
              />
            </Field>
            <Field label="What does the customer need?">
              <select
                className="input"
                value={checkService}
                onChange={(e) => setCheckService(e.target.value)}
                style={{ width: '100%', padding: '8px 10px', borderRadius: 8, border: '1px solid var(--border, #ccc)', background: 'inherit', color: 'inherit' }}
              >
                <option value="ac_repair">AC Repair (Paid Service Call)</option>
                <option value="new_ac_install">New AC Install (Free Estimate)</option>
                <option value="maintenance">Tune-Up / Maintenance (Paid Service Call)</option>
                <option value="commercial_refrigeration">Walk-In Cooler / Commercial (Paid Service Call)</option>
              </select>
            </Field>
          </div>
          <button className="btn" style={TAP_BTN} onClick={runCheck}>
            Check Now
          </button>
          {checkResult && (
            <div className="small" style={{ marginTop: 10, padding: 10, borderRadius: 8, background: 'var(--bg-muted, rgba(128,128,128,0.08))' }}>
              <div>
                <strong>Service Area:</strong>{' '}
                {checkResult.area.inServiceArea
                  ? `Covered — ${checkResult.area.county} (${checkResult.area.zip})`
                  : `Outside Area (${checkResult.area.zip || 'No ZIP found'})`}
              </div>
              <div>
                <strong>Booking Rule:</strong> {formatBookingRule(!!checkResult.estimate.estimateEligible)}
              </div>
            </div>
          )}
        </div>
      )}

      {toolsTab === 'setup' && settings.data && (
        <div className="card">
          <h3 style={{ marginTop: 0 }}>Harris (AI Receptionist) Connection</h3>
          <p className="muted small">
            Copy this link and key into Fish.ai so every call lands on your Call Sheet.
          </p>
          <Field label="Harris Call Link">
            <div style={{ display: 'flex', gap: 8 }}>
              <Input value={settings.data.webhookUrl} onChange={() => undefined} readOnly />
              <button className="btn secondary" onClick={() => copyText(settings.data!.webhookUrl, 'Link')}>
                Copy
              </button>
            </div>
          </Field>
          <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
            <span className="small muted">
              Connection Key: {settings.data.secretSet ? `Active (${settings.data.secretHint})` : 'Not set yet'}
            </span>
            <button className="btn secondary" onClick={generateSecret}>
              {settings.data.secretSet ? 'Create New Key' : 'Create Connection Key'}
            </button>
          </div>
          {revealedSecret && (
            <div className="small" style={{ marginTop: 10, padding: 10, borderRadius: 8, background: 'var(--bg-muted, rgba(128,128,128,0.08))' }}>
              <div><strong>Copy this key now (shown once):</strong></div>
              <div style={{ display: 'flex', gap: 8, marginTop: 4, alignItems: 'center' }}>
                <code style={{ wordBreak: 'break-all' }}>{revealedSecret}</code>
                <button className="btn secondary" onClick={() => copyText(revealedSecret, 'Key')}>
                  Copy
                </button>
              </div>
            </div>
          )}
        </div>
      )}

      {/* Quick Inline Text Reply Box */}
      {textTarget && (
        <div className="card">
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 8 }}>
            <strong>
              Text {textTarget.customer_name === 'unknown' ? textTarget.customer_phone : textTarget.customer_name}
            </strong>
            <button className="btn small secondary" onClick={() => setTextTarget(null)}>
              Cancel
            </button>
          </div>
          <Field label={textTarget.language === 'es' ? 'Message (Spanish)' : 'Message (English)'}>
            <Input value={textBody} onChange={setTextBody} />
          </Field>
          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
            <button className="btn" style={TAP_BTN} onClick={sendQuickText}>
              Send Text
            </button>
            {textTarget.contact_id && (
              <button
                type="button"
                className="btn secondary"
                style={TAP_BTN}
                onClick={() => navigate(`conversations?contact=${encodeURIComponent(textTarget.contact_id!)}`)}
              >
                Open Thread
              </button>
            )}
          </div>
        </div>
      )}

      {/* Filter Tabs */}
      <Tabs
        tabs={[
          ['open', `Calls Waiting (${callsWaiting})`],
          ['emergency', `Emergencies (${list.filter((e) => e.is_emergency).length})`],
          ['all', `All Calls (${list.length})`],
        ]}
        value={filter}
        onChange={(v) => setFilter(v as 'open' | 'emergency' | 'all')}
      />

      {/* Clean 3-Line Mobile-First Call Cards */}
      {visible.length === 0 ? (
        <Empty
          action={
            filter !== 'all' ? (
              <button className="btn" style={TAP_BTN} onClick={() => setFilter('all')}>
                View All Calls
              </button>
            ) : (
              <button className="btn" style={TAP_BTN} onClick={() => events.reload()}>
                Check for New Calls
              </button>
            )
          }
        >
          No calls waiting right now — you&apos;re all caught up.
        </Empty>
      ) : (
        <div style={{ display: 'grid', gap: 10 }}>
          {visible.map((ev) => {
            const isOpen = ev.status !== 'acknowledged' && ev.status !== 'closed';
            const showDetails = expandedId === ev.id;
            const showTech = techOpenId === ev.id;
            return (
              <div
                key={ev.id}
                className="card"
                style={{
                  borderLeft: ev.is_emergency ? '4px solid var(--danger, #dc2626)' : undefined,
                  display: 'grid',
                  gap: 10,
                }}
              >
                {/* Line 1: Caller Name + County Badge + ES badge */}
                <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                  <strong style={{ fontSize: 16 }}>
                    {ev.customer_name === 'unknown' ? 'Unknown Caller' : ev.customer_name}
                  </strong>
                  <Badge tone={ev.in_service_area ? 'blue' : 'gray'}>
                    {ev.in_service_area ? ev.county! : 'Outside Area'}
                  </Badge>
                  {ev.language === 'es' && <Badge tone="purple">ES</Badge>}
                  {ev.is_emergency && <Badge tone="red">Emergency</Badge>}
                </div>

                {/* Line 2: Service Needed + Estimate Rule Chip + Time Ago */}
                <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                  <span>{formatServiceType(ev.service_type)}</span>
                  <Badge tone={ev.estimate_eligible ? 'green' : 'yellow'}>
                    {formatBookingRule(ev.estimate_eligible)}
                  </Badge>
                  <span className="muted small">{formatRelativeTime(ev.created_at)}</span>
                </div>

                {/* Line 3: Large 1-Thumb Tap Targets + Subtle Details Link */}
                <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                  {ev.customer_phone !== 'unknown' && (
                    <a
                      className="btn"
                      href={`tel:${ev.customer_phone}`}
                      style={{ ...TAP_BTN, flex: '1 1 110px' }}
                    >
                      Call Back
                    </a>
                  )}
                  {ev.contact_id && (
                    <button
                      className="btn secondary"
                      style={{ ...TAP_BTN, flex: '1 1 90px' }}
                      onClick={() => openTextBox(ev)}
                    >
                      Text
                    </button>
                  )}
                  {isOpen ? (
                    <button
                      className="btn secondary"
                      style={{ ...TAP_BTN, flex: '1 1 110px' }}
                      onClick={() => acknowledge(ev.id)}
                    >
                      Handled
                    </button>
                  ) : (
                    <span className="muted small">Handled</span>
                  )}
                  <button
                    type="button"
                    className="btn small ghost"
                    onClick={() => setExpandedId(showDetails ? '' : ev.id)}
                  >
                    {showDetails ? 'Hide Details' : 'Details'}
                  </button>
                </div>

                {/* Expanded Details (Address, Harris Summary, Transcript, Tech Info) */}
                {showDetails && (
                  <div className="small" style={{ paddingTop: 8, borderTop: '1px solid var(--line, #e5e7eb)', display: 'grid', gap: 6 }}>
                    <div>
                      <strong>Address:</strong>{' '}
                      {ev.customer_address === 'unknown' ? 'Not provided' : ev.customer_address}
                    </div>
                    {ev.summary && (
                      <div>
                        <strong>Harris Notes:</strong> {ev.summary}
                      </div>
                    )}
                    <div style={{ display: 'flex', gap: 12, flexWrap: 'wrap', alignItems: 'center' }}>
                      {ev.contact_id && (
                        <a
                          href={`#/conversations?contact=${encodeURIComponent(ev.contact_id)}`}
                          onClick={(e) => {
                            e.preventDefault();
                            navigate(`conversations?contact=${encodeURIComponent(ev.contact_id!)}`);
                          }}
                        >
                          Open Thread
                        </a>
                      )}
                      {ev.contact_id && (
                        <a
                          href={`#/contacts/${ev.contact_id}`}
                          onClick={(e) => {
                            e.preventDefault();
                            navigate(`contacts/${ev.contact_id}`);
                          }}
                        >
                          Open Customer Record
                        </a>
                      )}
                      {ev.transcript_url && (
                        <a href={ev.transcript_url} target="_blank" rel="noreferrer">
                          Call Transcript
                        </a>
                      )}
                      <button
                        type="button"
                        className="btn small ghost"
                        onClick={() => setTechOpenId(showTech ? '' : ev.id)}
                      >
                        {showTech ? 'Hide Tech Info' : 'Tech Info'}
                      </button>
                    </div>
                    {showTech && (
                      <div className="muted small" style={{ padding: 8, borderRadius: 6, background: 'var(--bg-muted, rgba(128,128,128,0.08))' }}>
                        <div>Call ID: <code>{ev.call_sid || 'none'}</code></div>
                        <div>Booking Type: <code>{ev.booking_type}</code></div>
                        <div>ZIP: <code>{ev.zip || 'none'}</code></div>
                      </div>
                    )}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
