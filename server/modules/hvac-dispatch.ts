import type { App, Module } from '../core/app.js';
import { HttpError, bad, clampLimit, notFound, str, type Ctx } from '../core/http.js';
import { id, now, safeEqual, token } from '../core/util.js';
import { deliveryIdOf, firstSeen } from '../services/channel-kit.js';
import { addTags, logActivity, upsertContact } from '../services/contacts.js';
import {
  detectEmergency,
  evaluateEstimateEligibility,
  normalizeFishIntake,
  verifySouthFloridaServiceArea,
} from '../services/hvac-service-area.js';
import { SIGNATURE_HEADERS, verifyHmac } from '../services/inbound-webhooks.js';
import type { Tool } from './mcp.js';

export const HVAC_TRIGGERS = [
  'hvac.call_received',
  'hvac.emergency_triggered',
  'hvac.out_of_area',
  'hvac.estimate_requested',
] as const;

const VALID_STATUSES = ['new', 'dispatched', 'acknowledged', 'closed'] as const;

const LOC = { location_id: { type: 'string', description: 'Sub-Account/Location ID (optional with location key)' } };
const obj = (props: Record<string, unknown>, required: string[] = []) => ({
  type: 'object',
  properties: props,
  required,
  additionalProperties: false,
});
const RO = { readOnlyHint: true, openWorldHint: false };
const W = { readOnlyHint: false, destructiveHint: false, openWorldHint: false };

function verifyFishAuth(ctx: Ctx, expectedSecret: string): boolean {
  if (!expectedSecret) return false;
  const auth = String(ctx.req.headers.authorization ?? '');
  const bearerMatch = /^Bearer\s+(.+)$/i.exec(auth);
  if (bearerMatch && safeEqual(bearerMatch[1].trim(), expectedSecret)) return true;

  const sigHeader = SIGNATURE_HEADERS.map((h) => ctx.req.headers[h]).find((v) => typeof v === 'string') as string | undefined;
  if (sigHeader && verifyHmac(expectedSecret, ctx.rawBody, sigHeader)) return true;

  return false;
}

function buildContactInput(intake: ReturnType<typeof normalizeFishIntake>, zip: string | null) {
  const input: Record<string, any> = {};
  if (intake.customer_name !== 'unknown') input.name = intake.customer_name;
  if (intake.customer_phone !== 'unknown') input.phone = intake.customer_phone;
  if (intake.customer_address !== 'unknown') input.address = intake.customer_address;
  if (zip) input.postal_code = zip;
  input.custom = {
    service_type: intake.service_type,
    call_type: intake.call_type,
    preferred_language: intake.language,
  };
  return input;
}

function formatEventRow(row: any) {
  if (!row) return row;
  return {
    ...row,
    in_service_area: !!row.in_service_area,
    is_emergency: !!row.is_emergency,
    estimate_eligible: !!row.estimate_eligible,
  };
}

const HVAC_TOOLS: Tool[] = [
  {
    name: 'ghl_hvac_verify_area',
    title: 'Verify South Florida HVAC Service Area',
    description:
      'Checks whether a 5-digit ZIP code or street address is inside Rocket HVACR service territory (Miami-Dade, Broward, or Palm Beach County, FL). Read-only.',
    inputSchema: obj({
      ...LOC,
      zip: { type: 'string', description: '5-digit US ZIP code' },
      address: { type: 'string', description: 'Full street address (used to extract ZIP if zip is omitted)' },
    }),
    annotations: RO,
    run: (call, a) =>
      call.api('POST', '/api/hvac/verify-area', {
        location: a.location_id,
        body: { zip: a.zip, address: a.address },
      }),
  },
  {
    name: 'ghl_hvac_triage_intake',
    title: 'Evaluate HVAC Intake (Area, Estimate Eligibility & Emergency)',
    description:
      'Evaluates a caller intake payload for South Florida service-area coverage, free-estimate eligibility (new AC installation only vs. paid diagnostic), and life-safety emergency keywords. Read-only.',
    inputSchema: obj({
      ...LOC,
      customer_name: { type: 'string' },
      customer_phone: { type: 'string' },
      customer_address: { type: 'string' },
      zip: { type: 'string' },
      service_type: { type: 'string' },
      call_type: { type: 'string' },
      language: { type: 'string', enum: ['en', 'es'] },
      summary: { type: 'string' },
    }),
    annotations: RO,
    run: (call, a) => {
      const { location_id, ...body } = a;
      return call.api('POST', '/api/hvac/triage', { location: location_id, body });
    },
  },
  {
    name: 'ghl_hvac_escalate_emergency',
    title: 'Escalate HVAC Life-Safety Emergency',
    description:
      'Logs an urgent HVAC/refrigeration emergency triage event, tags the contact with hvac:emergency, and emits hvac.emergency_triggered for immediate dispatch routing.',
    inputSchema: obj(
      {
        ...LOC,
        customer_name: { type: 'string' },
        customer_phone: { type: 'string' },
        customer_address: { type: 'string' },
        zip: { type: 'string' },
        service_type: { type: 'string' },
        summary: { type: 'string' },
        language: { type: 'string', enum: ['en', 'es'] },
        call_sid: { type: 'string' },
      },
      ['service_type'],
    ),
    annotations: W,
    run: (call, a) => {
      const { location_id, ...body } = a;
      return call.api('POST', '/api/hvac/escalate', { location: location_id, body });
    },
  },
];

export const hvacDispatchModule: Module = {
  name: 'hvac-dispatch',
  migrations: [
    [
      '001-init',
      `
      CREATE TABLE hvac_triage_events (
        id TEXT PRIMARY KEY,
        location_id TEXT NOT NULL REFERENCES locations(id) ON DELETE CASCADE,
        contact_id TEXT REFERENCES contacts(id) ON DELETE SET NULL,
        opportunity_id TEXT,
        call_sid TEXT NOT NULL DEFAULT '',
        customer_name TEXT NOT NULL DEFAULT 'unknown',
        customer_phone TEXT NOT NULL DEFAULT 'unknown',
        customer_address TEXT NOT NULL DEFAULT 'unknown',
        service_type TEXT NOT NULL DEFAULT 'unknown',
        call_type TEXT NOT NULL DEFAULT 'inbound',
        zip TEXT NOT NULL DEFAULT '',
        county TEXT,
        in_service_area INTEGER NOT NULL DEFAULT 0,
        is_emergency INTEGER NOT NULL DEFAULT 0,
        estimate_eligible INTEGER NOT NULL DEFAULT 0,
        booking_type TEXT NOT NULL DEFAULT 'paid_diagnostic',
        language TEXT NOT NULL DEFAULT 'en',
        transcript_url TEXT NOT NULL DEFAULT '',
        summary TEXT NOT NULL DEFAULT '',
        status TEXT NOT NULL DEFAULT 'new',
        payload_json TEXT NOT NULL DEFAULT '{}',
        created_at TEXT NOT NULL
      );
      CREATE INDEX hvac_triage_loc_created ON hvac_triage_events(location_id, created_at);
      CREATE INDEX hvac_triage_loc_sid ON hvac_triage_events(location_id, call_sid);
      `,
    ],
  ],
  register(app: App) {
    const { db, router } = app;

    app.services.workflowTriggers = [...(app.services.workflowTriggers ?? []), ...HVAC_TRIGGERS];
    app.services.mcpTools = [...(app.services.mcpTools ?? []), ...HVAC_TOOLS];

    function recordTriage(
      locId: string,
      rawPayload: Record<string, unknown>,
      opts: { forceEmergency?: boolean; source?: string } = {},
    ) {
      const intake = normalizeFishIntake(rawPayload);
      const area = verifySouthFloridaServiceArea({ zip: intake.zip, address: intake.customer_address });
      const estimate = evaluateEstimateEligibility(intake.service_type);
      const emergency = detectEmergency(`${intake.service_type} ${intake.summary}`);
      const isEmergency = opts.forceEmergency ? true : emergency.isEmergency;

      const tags = [
        `lang:${intake.language}`,
        estimate.estimateEligible ? 'hvac:free-estimate' : 'hvac:paid-diagnostic',
        ...(isEmergency ? ['hvac:emergency'] : []),
        ...(!area.inServiceArea ? ['hvac:out-of-area'] : []),
      ];

      let contactId: string | null = null;
      if (intake.customer_phone !== 'unknown' || intake.customer_name !== 'unknown') {
        const contactInput = buildContactInput(intake, area.zip);
        // Merge repeat callers cleanly by normalized phone (never pass publicInput: true)
        const { contact } = upsertContact(app, locId, contactInput, {
          source: opts.source ?? 'Fish.ai (Harris)',
          tags,
        });
        contactId = contact.id;
        // Ensure tags are also applied if contact already existed
        addTags(app, locId, contact.id, tags);

        const summaryParts = [
          `HVAC ${intake.call_type} (${intake.language.toUpperCase()})`,
          `Service: ${intake.service_type}`,
          `Area: ${area.inServiceArea ? `${area.county} (${area.zip})` : `Out of area (${area.zip || 'no ZIP'})`}`,
          `Booking: ${estimate.bookingType}`,
          ...(isEmergency ? ['EMERGENCY ESCALATION'] : []),
          ...(intake.summary ? [`Notes: ${intake.summary}`] : []),
          ...(intake.transcript_url ? [`Transcript: ${intake.transcript_url}`] : []),
        ];
        logActivity(app, locId, contact.id, 'hvac.call_intake', summaryParts.join(' | '), {
          call_sid: intake.call_sid,
          transcript_url: intake.transcript_url,
          county: area.county,
          zip: area.zip,
          is_emergency: isEmergency,
          booking_type: estimate.bookingType,
        });

        if (intake.summary && typeof app.services.attachCallSummary === 'function') {
          try {
            app.services.attachCallSummary(locId, {
              contactId: contact.id,
              summary: intake.summary,
              transcriptUrl: intake.transcript_url || undefined,
              source: opts.source ?? 'Fish.ai (Harris)',
            });
          } catch {
            /* optional hook */
          }
        }
      }

      const row = {
        id: id(),
        location_id: locId,
        contact_id: contactId,
        opportunity_id: null,
        call_sid: intake.call_sid,
        customer_name: intake.customer_name,
        customer_phone: intake.customer_phone,
        customer_address: intake.customer_address,
        service_type: intake.service_type,
        call_type: intake.call_type,
        zip: area.zip ?? '',
        county: area.county,
        in_service_area: area.inServiceArea ? 1 : 0,
        is_emergency: isEmergency ? 1 : 0,
        estimate_eligible: estimate.estimateEligible ? 1 : 0,
        booking_type: estimate.bookingType,
        language: intake.language,
        transcript_url: intake.transcript_url,
        summary: intake.summary,
        status: isEmergency ? 'dispatched' : 'new',
        payload_json: JSON.stringify(rawPayload),
        created_at: now(),
      };
      db.insert('hvac_triage_events', row);

      const eventPayload = {
        contactId: contactId ?? undefined,
        eventId: row.id,
        call_sid: intake.call_sid,
        county: area.county,
        zip: area.zip,
        in_service_area: area.inServiceArea,
        is_emergency: isEmergency,
        estimate_eligible: estimate.estimateEligible,
        booking_type: estimate.bookingType,
        language: intake.language,
        service_type: intake.service_type,
      };

      app.events.emit(locId, 'hvac.call_received', eventPayload);
      if (isEmergency) app.events.emit(locId, 'hvac.emergency_triggered', eventPayload);
      if (!area.inServiceArea) app.events.emit(locId, 'hvac.out_of_area', eventPayload);
      if (estimate.estimateEligible) app.events.emit(locId, 'hvac.estimate_requested', eventPayload);

      return {
        event: formatEventRow(row),
        area,
        estimate,
        emergency: { isEmergency, matchedTriggers: emergency.matchedTriggers },
      };
    }

    // --- Public Fish.ai / Harris Webhook ---------------------------------------------------------
    router.post('/hooks/fish/:locationId', 'public', (ctx) => {
      const locId = str(ctx.params.locationId, 'locationId', { required: true });
      const loc = app.location(locId);
      if (!loc) throw notFound('Sub-Account nicht gefunden');

      const secret = String(loc.settings?.hvacFishSecret ?? '');
      if (!verifyFishAuth(ctx, secret)) {
        throw new HttpError(401, 'Signatur oder Token ungültig');
      }

      const payload = ctx.body;
      if (!payload || typeof payload !== 'object' || Array.isArray(payload) || (Object.keys(payload).length === 1 && 'raw' in payload)) {
        throw bad('JSON-Body erwartet');
      }

      const intake = normalizeFishIntake(payload);

      // Idempotency: deduplicate by call_sid or delivery header
      if (intake.call_sid) {
        const existing = db.get(
          'SELECT * FROM hvac_triage_events WHERE location_id = ? AND call_sid = ?',
          locId,
          intake.call_sid,
        );
        if (existing) {
          return { ok: true, duplicate: true, event: formatEventRow(existing) };
        }
      }
      const deliveryId = deliveryIdOf(ctx.req.headers);
      if (deliveryId && !firstSeen(app, locId, 'hvac-fish', deliveryId)) {
        return { ok: true, duplicate: true };
      }

      const result = recordTriage(locId, payload);
      return { ok: true, duplicate: false, ...result };
    });

    // --- Location-Scoped API Endpoints -----------------------------------------------------------
    router.post('/api/hvac/verify-area', 'location', (ctx) => {
      const b = ctx.body ?? {};
      return verifySouthFloridaServiceArea({
        zip: b.zip !== undefined ? String(b.zip) : undefined,
        address: b.address !== undefined ? String(b.address) : undefined,
      });
    });

    router.post('/api/hvac/triage', 'location', (ctx) => {
      const b = ctx.body && typeof ctx.body === 'object' ? ctx.body : {};
      const intake = normalizeFishIntake(b);
      const area = verifySouthFloridaServiceArea({ zip: intake.zip, address: intake.customer_address });
      const estimate = evaluateEstimateEligibility(intake.service_type);
      const emergency = detectEmergency(`${intake.service_type} ${intake.summary}`);
      return { intake, area, estimate, emergency };
    });

    router.post('/api/hvac/escalate', 'location', (ctx) => {
      const b = ctx.body && typeof ctx.body === 'object' ? ctx.body : {};
      return recordTriage(ctx.locationId, b, { forceEmergency: true, source: 'HVAC Emergency Escalation' });
    });

    router.get('/api/hvac/events', 'location', (ctx) => {
      const where = ['location_id = ?'];
      const params: any[] = [ctx.locationId];

      const em = ctx.query.get('emergency');
      if (em === '1' || em === 'true') {
        where.push('is_emergency = 1');
      } else if (em === '0' || em === 'false') {
        where.push('is_emergency = 0');
      }

      const status = ctx.query.get('status');
      if (status) {
        if (!(VALID_STATUSES as readonly string[]).includes(status)) {
          throw bad(`Ungültiger Status: ${status}`);
        }
        where.push('status = ?');
        params.push(status);
      }

      const limit = clampLimit(ctx.query.get('limit'), 50, 200);
      const rows = db.all(
        `SELECT * FROM hvac_triage_events WHERE ${where.join(' AND ')} ORDER BY created_at DESC, rowid DESC LIMIT ?`,
        ...params,
        limit,
      );
      return rows.map(formatEventRow);
    });

    router.patch('/api/hvac/events/:id/ack', 'location', (ctx) => {
      const eventId = str(ctx.params.id, 'id', { required: true });
      const existing = db.get('SELECT * FROM hvac_triage_events WHERE id = ? AND location_id = ?', eventId, ctx.locationId);
      if (!existing) throw notFound('HVAC-Ereignis nicht gefunden');
      db.run('UPDATE hvac_triage_events SET status = ? WHERE id = ? AND location_id = ?', 'acknowledged', eventId, ctx.locationId);
      const updated = db.get('SELECT * FROM hvac_triage_events WHERE id = ? AND location_id = ?', eventId, ctx.locationId);
      return formatEventRow(updated);
    });

    router.get('/api/hvac/settings', 'location', (ctx) => {
      const loc = app.location(ctx.locationId);
      const secret = String(loc?.settings?.hvacFishSecret ?? '');
      return {
        webhookUrl: `${app.baseUrl()}/hooks/fish/${ctx.locationId}`,
        secretSet: !!secret,
        secretHint: secret ? `…${secret.slice(-4)}` : '',
      };
    });

    router.put('/api/hvac/settings', 'location', (ctx) => {
      const loc = app.location(ctx.locationId);
      if (!loc) throw notFound('Sub-Account nicht gefunden');
      const b = ctx.body ?? {};
      let nextSecret = String(loc.settings?.hvacFishSecret ?? '');
      let generatedSecret: string | undefined;

      if (b.generate === true) {
        generatedSecret = `fish_${token(24)}`;
        nextSecret = generatedSecret;
      } else if (b.secret !== undefined) {
        const s = str(b.secret, 'Secret', { max: 200 });
        if (s && s !== '••••••') nextSecret = s;
      }

      const nextSettings = { ...loc.settings, hvacFishSecret: nextSecret };
      db.run('UPDATE locations SET settings = ? WHERE id = ?', JSON.stringify(nextSettings), ctx.locationId);
      app.location(ctx.locationId);

      return {
        webhookUrl: `${app.baseUrl()}/hooks/fish/${ctx.locationId}`,
        secretSet: !!nextSecret,
        secretHint: nextSecret ? `…${nextSecret.slice(-4)}` : '',
        ...(generatedSecret ? { secret: generatedSecret } : {}),
      };
    });
  },
};
