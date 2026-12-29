/**
 * Idempotent local seed script for Rocket HVACR Inc. (Miami Gardens, FL) + Harris (Fish.ai).
 * Populates realistic South Florida data across all 7 Simple HVAC View screens.
 *
 * Usage:
 *   npx tsx scripts/seed-hvac-demo.ts --data-dir ./hvac-demo-data
 *   npm run hvac:seed -- --data-dir ./hvac-demo-data
 */
import { resolve } from 'node:path';
import { createApp } from '../server/core/app.js';
import { loadConfig } from '../server/config.js';
import type { Ctx, User } from '../server/core/http.js';
import { hashPassword, id, now } from '../server/core/util.js';
import { addDaysYmd, ymdInTz, zonedToUtc } from '../server/core/time.js';
import { createLocation } from '../server/modules/core.js';
import { MODULES } from '../server/modules/index.js';
import { upsertContact } from '../server/services/contacts.js';
import { receiveMessage, sendToContact } from '../server/services/messaging.js';
import { installOutboundGuard, uninstallOutboundGuard } from '../server/services/outbound-guard.js';
import { callRoute } from '../server/services/route-call.js';

const DEMO_EMAIL = 'demo@example.com';
const DEMO_PASS = 'demo1234';
const FISH_SECRET = 'rocket-hvac-fish-demo-secret-2026';

const args = process.argv.slice(2);
const flag = (name: string) => args.includes(`--${name}`);
const argVal = (name: string) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 ? args[i + 1] : undefined;
};

if (flag('help') || flag('h')) {
  console.log('Usage: npx tsx scripts/seed-hvac-demo.ts [--data-dir <folder>]');
  process.exit(0);
}

const dataDirArg = argVal('data-dir');
const env = {
  ...process.env,
  PGHL_DEMO_MODE: '0',
  ...(dataDirArg ? { PGHL_DATA_DIR: resolve(dataDirArg) } : {}),
};
const config = { ...loadConfig(env), tickMs: 0, demoMode: false };
const instance = createApp(config, MODULES);
const { app } = instance;

function makeCtx(user: User, locationId: string, headers: Record<string, string> = {}): Ctx {
  return {
    req: { headers: { 'user-agent': 'hvac-demo-seed', ...headers }, socket: { remoteAddress: '127.0.0.1' } } as any,
    res: {} as any,
    method: 'POST',
    url: new URL('http://local/'),
    path: '/',
    params: {},
    query: new URLSearchParams(),
    body: {},
    rawBody: '',
    user,
    locationId,
    viaApiKey: false,
    via: 'session',
    ip: '127.0.0.1',
    cookies: {},
    setCookie() {},
  };
}

interface DemoCaller {
  call_sid: string;
  customer_name: string;
  customer_phone: string;
  customer_address: string;
  city: string;
  zip: string;
  email: string;
  company?: string;
  service_type: string;
  call_type: string;
  language: 'en' | 'es';
  hoursAgo: number;
  ack?: boolean;
  summary: string;
  transcript_url: string;
}

const CALLERS: DemoCaller[] = [
  // 2 unacknowledged emergencies
  {
    call_sid: 'hvac-demo-call-01',
    customer_name: 'Robert Alvarez',
    customer_phone: '+1 (305) 555-0101',
    customer_address: '18420 NW 27th Ave, Miami Gardens, FL 33169',
    city: 'Miami Gardens',
    zip: '33169',
    email: 'robert.alvarez@example.com',
    service_type: 'Strong gas smell near air handler closet',
    call_type: 'inbound',
    language: 'en',
    hoursAgo: 0.2,
    summary: 'Caller smells gas near utility closet and shut off thermostat. Needs immediate emergency dispatch.',
    transcript_url: 'https://fish.ai/calls/hvac-demo-call-01',
  },
  {
    call_sid: 'hvac-demo-call-02',
    customer_name: 'Elena Morales',
    customer_phone: '+1 (305) 555-0102',
    customer_address: '901 Brickell Bay Dr, Miami, FL 33131',
    city: 'Miami',
    zip: '33131',
    email: 'elena@bistrobrickell.example',
    company: 'Brickell Bay Bistro',
    service_type: 'Cuarto frío / walk-in cooler down in restaurant kitchen',
    call_type: 'inbound',
    language: 'es',
    hoursAgo: 0.8,
    summary: 'Emergencia comercial: el walk-in cooler subió a 54°F. Pide técnico urgente antes del servicio de cena.',
    transcript_url: 'https://fish.ai/calls/hvac-demo-call-02',
  },
  // 2 free AC install estimates
  {
    call_sid: 'hvac-demo-call-03',
    customer_name: 'David Thompson',
    customer_phone: '+1 (954) 555-0103',
    customer_address: '1420 E Las Olas Blvd, Fort Lauderdale, FL 33301',
    city: 'Fort Lauderdale',
    zip: '33301',
    email: 'david.thompson@example.com',
    service_type: 'new_ac_install',
    call_type: 'inbound',
    language: 'en',
    hoursAgo: 2.0,
    summary: '14-year-old 4-ton central AC unit failing. Wants a free estimate for high-efficiency 16+ SEER2 replacement.',
    transcript_url: 'https://fish.ai/calls/hvac-demo-call-03',
  },
  {
    call_sid: 'hvac-demo-call-04',
    customer_name: 'Sofia Castillo',
    customer_phone: '+1 (954) 555-0104',
    customer_address: '8920 Pines Blvd, Pembroke Pines, FL 33024',
    city: 'Pembroke Pines',
    zip: '33024',
    email: 'sofia.castillo@example.com',
    service_type: 'new_ac_install',
    call_type: 'inbound',
    language: 'es',
    hoursAgo: 3.5,
    summary: 'Quiere estimado gratis para instalar unidad nueva de 3.5 toneladas con termostato inteligente.',
    transcript_url: 'https://fish.ai/calls/hvac-demo-call-04',
  },
  // 3 paid service calls
  {
    call_sid: 'hvac-demo-call-05',
    customer_name: 'Marcus Jenkins',
    customer_phone: '+1 (305) 555-0105',
    customer_address: '11200 S Dixie Hwy, Pinecrest, FL 33156',
    city: 'Pinecrest',
    zip: '33156',
    email: 'marcus.jenkins@example.com',
    service_type: 'ac_repair',
    call_type: 'inbound',
    language: 'en',
    hoursAgo: 4.5,
    summary: 'Thermostat set to 72°F but house is at 81°F; outside condenser fan is not spinning.',
    transcript_url: 'https://fish.ai/calls/hvac-demo-call-05',
  },
  {
    call_sid: 'hvac-demo-call-06',
    customer_name: 'Patricia Bennett',
    customer_phone: '+1 (561) 555-0106',
    customer_address: '410 Clematis St, West Palm Beach, FL 33401',
    city: 'West Palm Beach',
    zip: '33401',
    email: 'patricia.bennett@example.com',
    service_type: 'maintenance',
    call_type: 'inbound',
    language: 'en',
    hoursAgo: 6.0,
    summary: 'Annual AC tune-up and drain line flush for 2-story home before summer peak.',
    transcript_url: 'https://fish.ai/calls/hvac-demo-call-06',
  },
  {
    call_sid: 'hvac-demo-call-07',
    customer_name: 'Luis Fernandez',
    customer_phone: '+1 (954) 555-0107',
    customer_address: '2340 N Federal Hwy, Pompano Beach, FL 33064',
    city: 'Pompano Beach',
    zip: '33064',
    email: 'luis@carniceriapompano.example',
    company: 'Carniceria Pompano Market',
    service_type: 'commercial_refrigeration',
    call_type: 'inbound',
    language: 'es',
    hoursAgo: 8.0,
    summary: 'Compresor de vitrina refrigerada hace ruido fuerte y está ciclando cada 3 minutos. Revisión técnica.',
    transcript_url: 'https://fish.ai/calls/hvac-demo-call-07',
  },
  // 1 out-of-area caller
  {
    call_sid: 'hvac-demo-call-08',
    customer_name: 'Gregory Miller',
    customer_phone: '+1 (305) 555-0108',
    customer_address: '518 Whitehead St, Key West, FL 33040',
    city: 'Key West',
    zip: '33040',
    email: 'gregory.miller@example.com',
    service_type: 'ac_repair',
    call_type: 'inbound',
    language: 'en',
    hoursAgo: 10.5,
    summary: 'Requested AC repair in Key West (Monroe County) — outside Miami-Dade/Broward/Palm Beach service territory.',
    transcript_url: 'https://fish.ai/calls/hvac-demo-call-08',
  },
  // 2 already-acknowledged/completed calls
  {
    call_sid: 'hvac-demo-call-09',
    customer_name: 'Camila Navarro',
    customer_phone: '+1 (561) 555-0109',
    customer_address: '300 S Ocean Blvd, Boca Raton, FL 33432',
    city: 'Boca Raton',
    zip: '33432',
    email: 'camila.navarro@example.com',
    service_type: 'new_ac_install',
    call_type: 'inbound',
    language: 'es',
    hoursAgo: 14.0,
    ack: true,
    summary: 'Estimado gratis confirmado para reemplazo completo de sistema split de 3 toneladas.',
    transcript_url: 'https://fish.ai/calls/hvac-demo-call-09',
  },
  {
    call_sid: 'hvac-demo-call-10',
    customer_name: 'Angela Brooks',
    customer_phone: '+1 (305) 555-0110',
    customer_address: '19100 NW 2nd Ave, Miami Gardens, FL 33169',
    city: 'Miami Gardens',
    zip: '33169',
    email: 'angela.brooks@example.com',
    service_type: 'ac_repair',
    call_type: 'inbound',
    language: 'en',
    hoursAgo: 17.5,
    ack: true,
    summary: 'Replaced blown capacitor and cleared condensate drain line; cooling restored.',
    transcript_url: 'https://fish.ai/calls/hvac-demo-call-10',
  },
];

installOutboundGuard();
try {
  // 1. Admin user (demo@example.com / demo1234)
  let userRow = app.db.get('SELECT * FROM users WHERE email = ?', DEMO_EMAIL);
  if (!userRow) {
    const uid = id();
    app.db.insert('users', {
      id: uid,
      email: DEMO_EMAIL,
      name: 'Rocket Owner',
      password_hash: hashPassword(DEMO_PASS),
      role: 'admin',
      lang: 'en',
      locations: [],
      created_at: now(),
    });
    userRow = app.db.get('SELECT * FROM users WHERE id = ?', uid);
  } else if (userRow.lang !== 'en') {
    app.db.run('UPDATE users SET lang = ? WHERE id = ?', 'en', userRow.id);
    userRow = app.db.get('SELECT * FROM users WHERE id = ?', userRow.id);
  }
  app.db.run(
    'INSERT INTO user_prefs (user_id, data, updated_at) VALUES (?, ?, ?) ON CONFLICT(user_id) DO UPDATE SET data = excluded.data, updated_at = excluded.updated_at',
    userRow!.id,
    JSON.stringify({ asked: true }),
    now(),
  );
  const adminUser: User = {
    id: userRow!.id,
    email: userRow!.email,
    name: userRow!.name,
    role: 'admin',
    locations: [],
    permissions: null,
  };

  // 2. Rocket HVACR Inc. sub-account
  let loc = app.db.get<{ id: string }>('SELECT id FROM locations WHERE name = ?', 'Rocket HVACR Inc.');
  if (!loc) {
    loc = createLocation(app.db, 'Rocket HVACR Inc.', 'America/New_York', {
      phone: '+1 (305) 555-0100',
      email: 'dispatch@rockethvacr.example',
      address: '17850 NW 27th Ave, Miami Gardens, FL 33169',
    });
  }
  const locId = loc.id;
  const curLoc = app.location(locId)!;
  const nextSettings = { ...curLoc.settings, hvacFishSecret: FISH_SECRET };
  app.db.run(
    'UPDATE locations SET name = ?, timezone = ?, phone = ?, email = ?, address = ?, settings = ? WHERE id = ?',
    'Rocket HVACR Inc.',
    'America/New_York',
    '+1 (305) 555-0100',
    'dispatch@rockethvacr.example',
    '17850 NW 27th Ave, Miami Gardens, FL 33169',
    JSON.stringify(nextSettings),
    locId,
  );
  app.location(locId); // seals hvacFishSecret

  const baseCtx = makeCtx(adminUser, locId);
  const fishCtx = makeCtx(adminUser, locId, { authorization: `Bearer ${FISH_SECRET}` });

  // 3. Seed 10 calls via real POST /hooks/fish/:locationId + enrich contact details
  const contactBySid = new Map<string, string>();
  const baseMs = Date.now();
  for (const c of CALLERS) {
    const res = await callRoute(app, fishCtx, 'POST', `/hooks/fish/${locId}`, {
      call_sid: c.call_sid,
      customer_name: c.customer_name,
      customer_phone: c.customer_phone,
      customer_address: c.customer_address,
      zip: c.zip,
      service_type: c.service_type,
      call_type: c.call_type,
      language: c.language,
      summary: c.summary,
      transcript_url: c.transcript_url,
    });
    const ev = res.event;
    if (!res.duplicate && ev?.id) {
      const ts = new Date(baseMs - Math.round(c.hoursAgo * 3600_000)).toISOString();
      app.db.run('UPDATE hvac_triage_events SET created_at = ? WHERE id = ?', ts, ev.id);
      if (c.ack) {
        await callRoute(app, baseCtx, 'PATCH', `/api/hvac/events/${ev.id}/ack`, {});
      }
    }
    if (ev?.contact_id) {
      contactBySid.set(c.call_sid, ev.contact_id);
      upsertContact(
        app,
        locId,
        {
          id: ev.contact_id,
          email: c.email,
          city: c.city,
          postal_code: c.zip,
          ...(c.company ? { company: c.company } : {}),
        },
        { quiet: true },
      );
      const ts = new Date(baseMs - Math.round(c.hoursAgo * 3600_000)).toISOString();
      app.db.run('UPDATE contacts SET last_activity_at = ? WHERE id = ? AND (last_activity_at IS NULL OR last_activity_at > ?)', ts, ev.contact_id, ts);
    }
  }

  // 4. Seed 5 active bilingual SMS threads (idempotent per contact)
  const smsThreads: { sid: string; msgs: { dir: 'in' | 'out'; body: string }[] }[] = [
    {
      sid: 'hvac-demo-call-04',
      msgs: [
        { dir: 'in', body: 'Hola, ¿cuánto cuesta el diagnóstico o el estimado para aire nuevo?' },
        { dir: 'out', body: 'Hola Sofía! El estimado para instalación de aire nuevo es 100% gratis. ¿Te queda bien mañana a las 10 AM?' },
        { dir: 'in', body: 'Sí perfecto, mañana a las 10am está bien.' },
      ],
    },
    {
      sid: 'hvac-demo-call-03',
      msgs: [
        { dir: 'out', body: 'Hi David, this is Rocket HVACR confirming your free AC install estimate.' },
        { dir: 'in', body: 'Yes, tomorrow at 10am works for the free estimate. See you then!' },
      ],
    },
    {
      sid: 'hvac-demo-call-05',
      msgs: [
        { dir: 'in', body: 'Any ETA on the technician for Pinecrest? House is getting warm.' },
        { dir: 'out', body: 'Tech is 15 min away — Carlos will call when pulling up.' },
      ],
    },
    {
      sid: 'hvac-demo-call-02',
      msgs: [
        { dir: 'in', body: 'El walk-in cooler sigue en 54 grados, por favor avisen cuando salga el técnico.' },
        { dir: 'out', body: 'Entendido Elena, nuestro técnico de refrigeración comercial va en camino con prioridad de emergencia.' },
      ],
    },
    {
      sid: 'hvac-demo-call-06',
      msgs: [
        { dir: 'in', body: 'Hi! Do you service West Palm Beach for yearly AC maintenance?' },
        { dir: 'out', body: 'Yes Patricia! We cover all of Palm Beach County. We have openings this Thursday afternoon.' },
      ],
    },
  ];
  for (const th of smsThreads) {
    const cid = contactBySid.get(th.sid);
    const caller = CALLERS.find((c) => c.call_sid === th.sid);
    if (!cid || !caller) continue;
    const existingCount = Number(app.db.get<{ n: number }>('SELECT COUNT(*) n FROM messages WHERE location_id = ? AND contact_id = ?', locId, cid)?.n ?? 0);
    if (existingCount > 0) continue;
    for (const m of th.msgs) {
      if (m.dir === 'in') {
        receiveMessage(app, locId, { channel: 'sms', from: caller.customer_phone, name: caller.customer_name, body: m.body });
      } else {
        await sendToContact(app, locId, { contactId: cid, channel: 'sms', body: m.body, source: 'manual' });
      }
    }
  }

  // 5. Seed 2 booking calendars + 5 appointments (Today & This Week)
  const existingCals = app.db.all<any>('SELECT * FROM calendars WHERE location_id = ? ORDER BY created_at', locId);
  const avail = {
    mon: [['08:00', '18:00']],
    tue: [['08:00', '18:00']],
    wed: [['08:00', '18:00']],
    thu: [['08:00', '18:00']],
    fri: [['08:00', '18:00']],
    sat: [['09:00', '14:00']],
  };
  let calEst = existingCals.find((c) => c.name === 'Free AC Install Estimate');
  let calSvc = existingCals.find((c) => c.name === 'Paid Service Call / Diagnostic');

  if (!calEst && existingCals.length === 1 && existingCals[0].name === 'Erstgespräch') {
    await callRoute(app, baseCtx, 'PATCH', `/api/calendars/${existingCals[0].id}`, {
      name: 'Free AC Install Estimate',
      duration: 60,
      interval: 60,
      color: '#16a34a',
      availability: avail,
    });
    calEst = app.db.get('SELECT * FROM calendars WHERE id = ?', existingCals[0].id);
  }
  if (!calEst) {
    calEst = await callRoute(app, baseCtx, 'POST', '/api/calendars', {
      name: 'Free AC Install Estimate',
      duration: 60,
      interval: 60,
      buffer: 15,
      min_notice: 2,
      max_days: 30,
      color: '#16a34a',
      availability: avail,
    });
  }
  if (!calSvc) {
    calSvc = await callRoute(app, baseCtx, 'POST', '/api/calendars', {
      name: 'Paid Service Call / Diagnostic',
      duration: 60,
      interval: 60,
      buffer: 15,
      min_notice: 1,
      max_days: 14,
      color: '#2563eb',
      availability: avail,
    });
  }

  const todayNy = ymdInTz(new Date(), 'America/New_York');
  const slotAt = (daysFromToday: number, hm: string) => {
    const start = zonedToUtc(addDaysYmd(todayNy, daysFromToday), hm, 'America/New_York');
    const end = new Date(start.getTime() + 60 * 60_000);
    return { start_at: start.toISOString(), end_at: end.toISOString() };
  };

  const appts: { sid: string; calId: string; title: string; dayOffset: number; hm: string; notes: string }[] = [
    { sid: 'hvac-demo-call-05', calId: calSvc.id, title: 'AC Repair Diagnostic — Marcus Jenkins', dayOffset: 0, hm: '11:00', notes: 'Outside condenser fan not spinning (Pinecrest 33156)' },
    { sid: 'hvac-demo-call-02', calId: calSvc.id, title: 'Emergency Walk-In Cooler — Brickell Bay Bistro', dayOffset: 0, hm: '15:00', notes: 'Commercial refrigeration urgent service (Brickell 33131)' },
    { sid: 'hvac-demo-call-03', calId: calEst.id, title: 'Free AC Install Estimate — David Thompson', dayOffset: 1, hm: '10:00', notes: '4-ton 16+ SEER2 replacement quote (Fort Lauderdale 33301)' },
    { sid: 'hvac-demo-call-04', calId: calEst.id, title: 'Free AC Install Estimate — Sofia Castillo', dayOffset: 1, hm: '13:00', notes: '3.5-ton system estimate (ES) (Pembroke Pines 33024)' },
    { sid: 'hvac-demo-call-06', calId: calSvc.id, title: 'Annual AC Tune-Up — Patricia Bennett', dayOffset: 2, hm: '14:00', notes: 'Preventive maintenance + drain line flush (West Palm Beach 33401)' },
  ];
  for (const a of appts) {
    const exists = app.db.get('SELECT id FROM appointments WHERE location_id = ? AND (title = ? OR notes = ?)', locId, a.title, a.notes);
    if (exists) continue;
    const { start_at, end_at } = slotAt(a.dayOffset, a.hm);
    const booked = await callRoute(app, baseCtx, 'POST', '/api/appointments', {
      calendar_id: a.calId,
      contact_id: contactBySid.get(a.sid),
      start_at,
      end_at,
      notes: a.notes,
      force: true,
    });
    if (booked?.id) {
      await callRoute(app, baseCtx, 'PATCH', `/api/appointments/${booked.id}`, { title: a.title });
    }
  }

  // 6. Seed 1 clean 4-stage pipeline + 8 jobs (2 per stage)
  let pipe = app.db.get<any>('SELECT * FROM pipelines WHERE location_id = ? ORDER BY created_at LIMIT 1', locId);
  const desiredStages = [
    { name: 'New Call', color: '#2563eb' },
    { name: 'Scheduled', color: '#d97706' },
    { name: 'Estimate Sent', color: '#7c3aed' },
    { name: 'Paid / Done', color: '#16a34a' },
  ];
  if (!pipe) {
    pipe = await callRoute(app, baseCtx, 'POST', '/api/pipelines', { name: 'Rocket HVACR Jobs', stages: desiredStages });
  } else {
    const curStages = JSON.parse(pipe.stages || '[]');
    if (pipe.name !== 'Rocket HVACR Jobs' || curStages.length !== 4 || curStages[0]?.name !== 'New Call') {
      pipe = await callRoute(app, baseCtx, 'PATCH', `/api/pipelines/${pipe.id}`, { name: 'Rocket HVACR Jobs', stages: desiredStages });
    }
  }
  const stages: { id: string; name: string }[] = typeof pipe.stages === 'string' ? JSON.parse(pipe.stages) : pipe.stages;

  const jobs: { name: string; sid: string; stageIdx: number; value: number; status: 'open' | 'won' }[] = [
    { name: 'Gas Smell Emergency Dispatch — Alvarez', sid: 'hvac-demo-call-01', stageIdx: 0, value: 129, status: 'open' },
    { name: 'Commercial Vitrine Compressor — Carniceria Pompano', sid: 'hvac-demo-call-07', stageIdx: 0, value: 1250, status: 'open' },
    { name: 'Brickell Bistro Walk-In Cooler Repair', sid: 'hvac-demo-call-02', stageIdx: 1, value: 1250, status: 'open' },
    { name: 'Condenser Fan & Diagnostic — Marcus Jenkins', sid: 'hvac-demo-call-05', stageIdx: 1, value: 480, status: 'open' },
    { name: '4-Ton 16 SEER2 New AC Install — Thompson', sid: 'hvac-demo-call-03', stageIdx: 2, value: 9400, status: 'open' },
    { name: '3.5-Ton New AC Install — Sofia Castillo', sid: 'hvac-demo-call-04', stageIdx: 2, value: 7850, status: 'open' },
    { name: '3-Ton Split System Replacement — Navarro', sid: 'hvac-demo-call-09', stageIdx: 3, value: 6800, status: 'won' },
    { name: 'Capacitor & Drain Line Repair — Angela Brooks', sid: 'hvac-demo-call-10', stageIdx: 3, value: 480, status: 'won' },
  ];
  for (const j of jobs) {
    const exists = app.db.get('SELECT id FROM opportunities WHERE location_id = ? AND name = ?', locId, j.name);
    if (exists) continue;
    const created = await callRoute(app, baseCtx, 'POST', '/api/opportunities', {
      pipeline_id: pipe.id,
      stage_id: stages[j.stageIdx].id,
      contact_id: contactBySid.get(j.sid),
      name: j.name,
      value: j.value,
      currency: 'USD',
    });
    if (j.status === 'won' && created?.id) {
      await callRoute(app, baseCtx, 'PATCH', `/api/opportunities/${created.id}`, { status: 'won' });
    }
  }

  // 7. Seed 6 invoices (2 Paid, 2 Sent, 2 Draft)
  const invoiceSpecs: { title: string; sid: string; item: string; cents: number; state: 'paid' | 'sent' | 'draft' }[] = [
    { title: 'Capacitor & Drain Line Repair', sid: 'hvac-demo-call-10', item: 'Capacitor Replacement + Condensate Flush', cents: 48000, state: 'paid' },
    { title: '3-Ton Split AC Replacement', sid: 'hvac-demo-call-09', item: '3-Ton 16 SEER2 Complete AC Installation', cents: 680000, state: 'paid' },
    { title: 'Pinecrest AC Diagnostic & Fan Repair', sid: 'hvac-demo-call-05', item: 'Diagnostic Fee + Condenser Fan Service', cents: 48000, state: 'sent' },
    { title: 'Walk-In Cooler Emergency Dispatch', sid: 'hvac-demo-call-02', item: 'Commercial Refrigeration Emergency Repair', cents: 125000, state: 'sent' },
    { title: '4-Ton New AC Install Proposal', sid: 'hvac-demo-call-03', item: '4-Ton 16 SEER2 AC System + Smart Thermostat', cents: 940000, state: 'draft' },
    { title: 'Annual AC Tune-Up & Coil Wash', sid: 'hvac-demo-call-06', item: 'Preventive Maintenance & Diagnostic Check', cents: 12900, state: 'draft' },
  ];
  for (const inv of invoiceSpecs) {
    const exists = app.db.get('SELECT id FROM invoices WHERE location_id = ? AND title = ?', locId, inv.title);
    if (exists) continue;
    const created = await callRoute(app, baseCtx, 'POST', '/api/invoices', {
      kind: 'invoice',
      contact_id: contactBySid.get(inv.sid),
      title: inv.title,
      currency: 'USD',
      tax_mode: 'exempt',
      items: [{ name: inv.item, qty: 1, price_cents: inv.cents, tax_rate: 0 }],
    });
    if ((inv.state === 'sent' || inv.state === 'paid') && created?.id) {
      await callRoute(app, baseCtx, 'POST', `/api/invoices/${created.id}/send`, {});
    }
    if (inv.state === 'paid' && created?.id) {
      await callRoute(app, baseCtx, 'POST', `/api/invoices/${created.id}/payments`, { method: 'Card' });
    }
  }

  const countForLoc = (table: string) => Number(app.db.get<{ n: number }>(`SELECT COUNT(*) n FROM ${table} WHERE location_id = ?`, locId)?.n ?? 0);

  console.log(`\nRocket HVACR Inc. demo seeded in: ${config.dataDir}`);
  console.log(`  Login:           ${DEMO_EMAIL} / ${DEMO_PASS}`);
  console.log(`  Location ID:     ${locId}`);
  console.log(`  Fish.ai Webhook: http://127.0.0.1:${config.port}/hooks/fish/${locId}`);
  console.log(`  Fish.ai Secret:  ${FISH_SECRET}`);
  console.log(
    `  Totals:          ${countForLoc('contacts')} contacts, ${countForLoc('hvac_triage_events')} calls, ${countForLoc('conversations')} threads, ${countForLoc('calendars')} calendars, ${countForLoc('appointments')} appointments, ${countForLoc('opportunities')} jobs, ${countForLoc('invoices')} invoices`,
  );
  console.log(`\nStart app: PGHL_DATA_DIR=${config.dataDir} npm run dev\n`);
} finally {
  uninstallOutboundGuard();
  await instance.close();
}
