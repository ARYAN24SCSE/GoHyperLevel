import { createHmac } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  detectEmergency,
  evaluateEstimateEligibility,
  normalizeFishIntake,
  verifySouthFloridaServiceArea,
} from '../server/services/hvac-service-area.js';
import { startTestApp } from './helpers.js';

type T = Awaited<ReturnType<typeof startTestApp>>;
let t: T;
let locA = '';
let locB = '';
let locAKey = '';

const FISH_SECRET = 'fish-secret-rocket-hvacr-2026';

function signBody(secret: string, body: string): string {
  return 'sha256=' + createHmac('sha256', secret).update(body, 'utf8').digest('hex');
}

async function mcpCall(key: string, name: string, args: Record<string, unknown>) {
  const r = await fetch(`${t.base}/mcp`, {
    method: 'POST',
    headers: {
      authorization: `Bearer ${key}`,
      'content-type': 'application/json',
    },
    body: JSON.stringify({
      jsonrpc: '2.0',
      id: Date.now(),
      method: 'tools/call',
      params: { name, arguments: args },
    }),
  });
  const json = (await r.json()) as any;
  const text = json?.result?.content?.[0]?.text;
  return { status: r.status, json, parsed: text ? JSON.parse(text) : null };
}

beforeAll(async () => {
  t = await startTestApp();
  const me = await t.setup();
  locA = me.locations[0].id;
  locB = (await t.api.post('/api/locations', { name: 'Other HVAC Branch' })).data.id;

  // Store sealed Fish.ai webhook secret on Location A
  t.api.setLocation(locA);
  t.app.db.run(
    'UPDATE locations SET settings = ? WHERE id = ?',
    JSON.stringify({ hvacFishSecret: FISH_SECRET }),
    locA,
  );
  // Trigger app.location(locA) once so settings seal cleanly
  t.app.location(locA);

  locAKey = (await t.api.post('/api/api-keys', { name: 'Harris MCP Key' })).data.key;
});

afterAll(async () => {
  await t.close();
});

describe('HVAC pure service-area, estimate & emergency helpers', () => {
  it('validates Miami-Dade, Broward, Palm Beach, and out-of-area ZIPs (including address extraction)', () => {
    expect(verifySouthFloridaServiceArea({ zip: '33056' })).toMatchObject({
      inServiceArea: true,
      county: 'Miami-Dade',
      zip: '33056',
    });
    expect(verifySouthFloridaServiceArea({ address: '12345 NW 27th Ave, Miami Gardens, FL 33056' })).toMatchObject({
      inServiceArea: true,
      county: 'Miami-Dade',
      zip: '33056',
    });
    expect(verifySouthFloridaServiceArea({ zip: '33301' })).toMatchObject({
      inServiceArea: true,
      county: 'Broward',
      zip: '33301',
    });
    expect(verifySouthFloridaServiceArea({ address: '700 Clematis St, West Palm Beach, FL 33401' })).toMatchObject({
      inServiceArea: true,
      county: 'Palm Beach',
      zip: '33401',
    });
    // Out of area: Orlando (32801) and Florida Keys / Monroe (33040)
    expect(verifySouthFloridaServiceArea({ zip: '32801' })).toMatchObject({
      inServiceArea: false,
      county: null,
      zip: '32801',
    });
    expect(verifySouthFloridaServiceArea({ zip: '33040' })).toMatchObject({
      inServiceArea: false,
      county: null,
      zip: '33040',
    });
  });

  it('enforces free estimate only for new AC installation projects', () => {
    expect(evaluateEstimateEligibility('new_ac_install')).toMatchObject({
      estimateEligible: true,
      bookingType: 'free_estimate',
    });
    expect(evaluateEstimateEligibility('AC Replacement')).toMatchObject({
      estimateEligible: true,
      bookingType: 'free_estimate',
    });
    expect(evaluateEstimateEligibility('Instalación de aire nuevo')).toMatchObject({
      estimateEligible: true,
      bookingType: 'free_estimate',
    });

    for (const s of ['ac_repair', 'maintenance', 'commercial_refrigeration', 'unknown', '']) {
      expect(evaluateEstimateEligibility(s)).toMatchObject({
        estimateEligible: false,
        bookingType: 'paid_diagnostic',
      });
    }
  });

  it('detects life-safety and urgent commercial refrigeration emergencies in EN and ES', () => {
    expect(detectEmergency('Caller reports strong gas smell near furnace')).toMatchObject({
      isEmergency: true,
      matchedTriggers: expect.arrayContaining(['gas_leak']),
    });
    expect(detectEmergency('Alarma de monóxido de carbono sonando')).toMatchObject({
      isEmergency: true,
      matchedTriggers: expect.arrayContaining(['carbon_monoxide']),
    });
    expect(detectEmergency('Commercial walk-in freezer down at restaurant')).toMatchObject({
      isEmergency: true,
      matchedTriggers: expect.arrayContaining(['commercial_refrigeration']),
    });
    expect(detectEmergency('Routine seasonal AC tune-up')).toMatchObject({
      isEmergency: false,
      matchedTriggers: [],
    });
  });

  it('normalizes missing Fish.ai intake fields to unknown / inbound', () => {
    const n = normalizeFishIntake({});
    expect(n).toMatchObject({
      customer_name: 'unknown',
      customer_phone: 'unknown',
      customer_address: 'unknown',
      service_type: 'unknown',
      call_type: 'inbound',
      language: 'en',
    });
  });
});

describe('Fish.ai webhook (/hooks/fish/:locationId), deduplication & tenant isolation', () => {
  it('rejects missing or invalid signature with 401', async () => {
    const body = JSON.stringify({ customer_name: 'Test', customer_phone: '+13055550100' });
    const rMissing = await t.api.raw(`/hooks/fish/${locA}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body,
    });
    expect(rMissing.status).toBe(401);

    const rBad = await t.api.raw(`/hooks/fish/${locA}`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-signature-256': signBody('wrong-secret', body),
      },
      body,
    });
    expect(rBad.status).toBe(401);
  });

  it('ingests valid Fish.ai webhook, defaults missing fields, deduplicates by phone & call_sid', async () => {
    const payload1 = {
      call_sid: 'fish-call-001',
      customer_name: 'Carlos Mendez',
      customer_phone: '(305) 555-0199',
      customer_address: '4500 NW 183rd St, Miami Gardens, FL 33055',
      service_type: 'new_ac_install',
      language: 'es',
      transcript_url: 'https://fish.ai/transcripts/fish-call-001',
      summary: 'Cliente quiere estimado gratis para unidad nueva',
    };
    const raw1 = JSON.stringify(payload1);
    const r1 = await t.api.raw(`/hooks/fish/${locA}`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-signature-256': signBody(FISH_SECRET, raw1),
      },
      body: raw1,
    });
    expect(r1.status).toBe(200);
    const d1 = (await r1.json()) as any;
    expect(d1.ok).toBe(true);
    expect(d1.duplicate).toBe(false);
    expect(d1.area).toMatchObject({ inServiceArea: true, county: 'Miami-Dade', zip: '33055' });
    expect(d1.estimate).toMatchObject({ estimateEligible: true, bookingType: 'free_estimate' });
    expect(d1.event.call_type).toBe('inbound');
    expect(d1.event.language).toBe('es');

    const contactId1 = d1.event.contact_id;
    expect(contactId1).toBeTruthy();

    // Duplicate delivery with same call_sid is ignored
    const rDupSid = await t.api.raw(`/hooks/fish/${locA}`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        authorization: `Bearer ${FISH_SECRET}`,
      },
      body: raw1,
    });
    expect(rDupSid.status).toBe(200);
    expect(((await rDupSid.json()) as any).duplicate).toBe(true);

    // Repeat caller with same normalized phone merges into same contact, and missing fields default cleanly
    const payload2 = {
      call_sid: 'fish-call-002',
      customer_phone: '+13055550199',
      service_type: 'gas smell in utility closet',
    };
    const raw2 = JSON.stringify(payload2);
    const r2 = await t.api.raw(`/hooks/fish/${locA}`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-pghl-hmac': signBody(FISH_SECRET, raw2),
      },
      body: raw2,
    });
    expect(r2.status).toBe(200);
    const d2 = (await r2.json()) as any;
    expect(d2.event.contact_id).toBe(contactId1);
    expect(d2.event.customer_name).toBe('unknown');
    expect(d2.event.customer_address).toBe('unknown');
    expect(d2.event.call_type).toBe('inbound');
    expect(d2.event.is_emergency).toBe(true);
    expect(d2.event.status).toBe('dispatched');
  });

  it('enforces strict locationId tenant isolation on list and ack', async () => {
    t.api.setLocation(locA);
    const listA = await t.api.get('/api/hvac/events?emergency=1');
    expect(listA.status).toBe(200);
    expect(listA.data.length).toBeGreaterThanOrEqual(1);
    const emergencyId = listA.data[0].id;

    // Location B cannot see or acknowledge Location A's event
    t.api.setLocation(locB);
    const listB = await t.api.get('/api/hvac/events');
    expect(listB.status).toBe(200);
    expect(listB.data.some((e: any) => e.id === emergencyId)).toBe(false);

    const ackB = await t.api.patch(`/api/hvac/events/${emergencyId}/ack`, {});
    expect(ackB.status).toBe(404);

    // Location A can acknowledge its own event
    t.api.setLocation(locA);
    const ackA = await t.api.patch(`/api/hvac/events/${emergencyId}/ack`, {});
    expect(ackA.status).toBe(200);
    expect(ackA.data.status).toBe('acknowledged');
  });

  it('allows owner to view webhook URL and generate/rotate Fish.ai secret via settings UI endpoint', async () => {
    t.api.setLocation(locA);
    const getRes = await t.api.get('/api/hvac/settings');
    expect(getRes.status).toBe(200);
    expect(getRes.data.webhookUrl).toContain(`/hooks/fish/${locA}`);
    expect(getRes.data.secretSet).toBe(true);
    expect(getRes.data.secret).toBeUndefined();

    const rotRes = await t.api.put('/api/hvac/settings', { generate: true });
    expect(rotRes.status).toBe(200);
    expect(rotRes.data.secretSet).toBe(true);
    expect(rotRes.data.secret).toMatch(/^fish_/);
  });
});

describe('HVAC MCP tools via /mcp', () => {
  it('executes ghl_hvac_verify_area, ghl_hvac_triage_intake, and ghl_hvac_escalate_emergency', async () => {
    const areaRes = await mcpCall(locAKey, 'ghl_hvac_verify_area', {
      address: '100 Las Olas Blvd, Fort Lauderdale, FL 33301',
    });
    expect(areaRes.status).toBe(200);
    expect(areaRes.parsed).toMatchObject({ inServiceArea: true, county: 'Broward', zip: '33301' });

    const triageRes = await mcpCall(locAKey, 'ghl_hvac_triage_intake', {
      customer_name: 'Maria Lopez',
      customer_phone: '+19545550111',
      customer_address: '200 Ocean Blvd, Boca Raton, FL 33432',
      service_type: 'ac_repair',
      language: 'es',
    });
    expect(triageRes.status).toBe(200);
    expect(triageRes.parsed.area).toMatchObject({ inServiceArea: true, county: 'Palm Beach', zip: '33432' });
    expect(triageRes.parsed.estimate).toMatchObject({ estimateEligible: false, bookingType: 'paid_diagnostic' });

    const escRes = await mcpCall(locAKey, 'ghl_hvac_escalate_emergency', {
      customer_name: 'John Smith',
      customer_phone: '+13055550144',
      customer_address: '500 Brickell Ave, Miami, FL 33131',
      service_type: 'sparking electrical panel on AC',
      summary: 'Breaker sparking when unit turns on',
      call_sid: 'mcp-esc-001',
    });
    expect(escRes.status).toBe(200);
    expect(escRes.parsed.event.is_emergency).toBe(true);
    expect(escRes.parsed.event.status).toBe('dispatched');
  });
});

describe('HVAC walkthrough bugfixes (phone search, conversation language, EN/ES reminders)', () => {
  it('finds contacts by formatted or partial phone digits', async () => {
    t.api.setLocation(locA);
    for (const q of ['555-0199', '(305) 555-0199', '3055550199']) {
      const res = await t.api.get(`/api/contacts?q=${encodeURIComponent(q)}`);
      expect(res.status).toBe(200);
      expect(res.data.total).toBeGreaterThanOrEqual(1);
      expect(res.data.contacts.some((c: any) => c.phone === '+13055550199')).toBe(true);
    }
  });

  it('includes tags and custom language in GET /api/conversations', async () => {
    t.api.setLocation(locA);
    const created = await t.api.post('/api/contacts', {
      first_name: 'Elena',
      last_name: 'Morales',
      email: 'elena@example.com',
      phone: '+13055550188',
      address: '100 Flagler St, Miami, FL 33131',
      tags: ['lang:es'],
      custom: { preferred_language: 'es', service_type: 'ac_repair' },
    });
    expect(created.status).toBe(200);
    const esContactId = created.data.id;

    await t.api.post('/api/messages', {
      contact_id: esContactId,
      channel: 'sms',
      body: 'Hola, necesito ayuda con mi aire acondicionado.',
    });

    const convs = await t.api.get('/api/conversations');
    expect(convs.status).toBe(200);
    const thread = convs.data.find((c: any) => c.contact_id === esContactId);
    expect(thread).toBeTruthy();
    expect(thread.tags).toContain('lang:es');
    expect(thread.custom?.preferred_language).toBe('es');
  });

  it('emits English or Spanish booking confirmations without German defaults for South Florida calendars', async () => {
    t.api.setLocation(locA);
    const contacts = await t.api.get('/api/contacts?q=555-0188');
    const esContact = contacts.data.contacts.find((c: any) => c.phone === '+13055550188');
    expect(esContact).toBeTruthy();

    const cal = await t.api.post('/api/calendars', {
      name: 'Free AC Install Estimate',
      duration: 60,
      interval: 60,
    });
    expect(cal.status).toBe(200);

    const start = new Date(Date.now() + 24 * 3600_000).toISOString();
    const end = new Date(Date.now() + 25 * 3600_000).toISOString();
    const appt = await t.api.post('/api/appointments', {
      calendar_id: cal.data.id,
      contact_id: esContact.id,
      start_at: start,
      end_at: end,
      force: true,
    });
    expect(appt.status).toBe(200);

    const convs = await t.api.get('/api/conversations');
    const thread = convs.data.find((c: any) => c.contact_id === esContact.id);
    expect(thread).toBeTruthy();
    const msgs = await t.api.get(`/api/conversations/${thread.id}/messages`);
    expect(msgs.status).toBe(200);
    const list: any[] = msgs.data.messages ?? [];
    const lastConfirm = list.find((m: any) => typeof m.body === 'string' && m.body.includes('está confirmada'));
    expect(lastConfirm).toBeTruthy();
    expect(lastConfirm.subject).toContain('Cita confirmada');
    expect(list.some((m: any) => typeof m.body === 'string' && m.body.includes('Hallo'))).toBe(false);
  });
});
