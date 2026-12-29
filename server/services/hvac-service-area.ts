/**
 * Pure, deterministic HVAC domain helpers for Rocket HVACR Inc. (Miami Gardens, FL)
 * and its bilingual (EN/ES) voice receptionist "Harris" (Fish.ai).
 *
 * Zero database or HTTP dependencies.
 */

export type SouthFloridaCounty = 'Miami-Dade' | 'Broward' | 'Palm Beach';

export interface ServiceAreaResult {
  inServiceArea: boolean;
  county: SouthFloridaCounty | null;
  zip: string | null;
  reason: string;
}

export interface EstimateEligibilityResult {
  estimateEligible: boolean;
  bookingType: 'free_estimate' | 'paid_diagnostic';
  reason: string;
}

export interface EmergencyDetectionResult {
  isEmergency: boolean;
  matchedTriggers: string[];
}

export interface NormalizedFishIntake {
  customer_name: string;
  customer_phone: string;
  customer_address: string;
  service_type: string;
  call_type: string;
  language: 'en' | 'es';
  zip: string;
  call_sid: string;
  transcript_url: string;
  summary: string;
}

/**
 * Extracts a 5-digit US ZIP code from an explicit `zip` string or a street address.
 * When parsing a full address (e.g. "12345 NW 27th Ave, Miami Gardens, FL 33056"),
 * the last 5-digit token is selected so 5-digit house numbers are not mistaken for ZIPs.
 */
export function extractZip(input: { zip?: string; address?: string }): string | null {
  const explicit = String(input.zip ?? '').trim();
  const explicitMatch = /\b(\d{5})(?:-\d{4})?\b/.exec(explicit);
  if (explicitMatch) return explicitMatch[1];

  const address = String(input.address ?? '').trim();
  if (!address) return null;
  const matches = [...address.matchAll(/\b(\d{5})(?:-\d{4})?\b/g)];
  if (!matches.length) return null;
  return matches[matches.length - 1][1];
}

function inRanges(n: number, ranges: readonly [number, number][]): boolean {
  for (const [lo, hi] of ranges) {
    if (n >= lo && n <= hi) return true;
  }
  return false;
}

const MIAMI_DADE_RANGES: readonly [number, number][] = [
  [33010, 33018],
  [33030, 33035],
  [33039, 33039],
  [33054, 33056],
  [33090, 33090],
  [33092, 33092],
  [33101, 33199],
  [33206, 33299],
];

const BROWARD_RANGES: readonly [number, number][] = [
  [33004, 33004],
  [33008, 33009],
  [33019, 33029],
  [33060, 33069],
  [33071, 33077], // 33070 is Monroe County (Tavernier)
  [33081, 33084],
  [33093, 33093],
  [33097, 33097],
  [33301, 33394],
];

const PALM_BEACH_RANGES: readonly [number, number][] = [
  [33401, 33439],
  [33441, 33454], // 33440 is Hendry County (Clewiston)
  [33456, 33474], // 33455 is Martin County (Hobe Sound)
  [33476, 33499], // 33475 is Martin County (Indiantown)
];

/**
 * Verifies whether a ZIP code or street address falls within Rocket HVACR's
 * South Florida service territory (Miami-Dade, Broward, or Palm Beach County).
 */
export function verifySouthFloridaServiceArea(input: { zip?: string; address?: string }): ServiceAreaResult {
  const zip = extractZip(input);
  if (!zip) {
    return {
      inServiceArea: false,
      county: null,
      zip: null,
      reason: 'No 5-digit ZIP code found in zip or address',
    };
  }
  const n = Number(zip);
  if (inRanges(n, MIAMI_DADE_RANGES)) {
    return { inServiceArea: true, county: 'Miami-Dade', zip, reason: `ZIP ${zip} is in Miami-Dade County, FL` };
  }
  if (inRanges(n, BROWARD_RANGES)) {
    return { inServiceArea: true, county: 'Broward', zip, reason: `ZIP ${zip} is in Broward County, FL` };
  }
  if (inRanges(n, PALM_BEACH_RANGES)) {
    return { inServiceArea: true, county: 'Palm Beach', zip, reason: `ZIP ${zip} is in Palm Beach County, FL` };
  }
  return {
    inServiceArea: false,
    county: null,
    zip,
    reason: `ZIP ${zip} is outside Miami-Dade, Broward, and Palm Beach Counties`,
  };
}

const INSTALL_PATTERNS = [
  /\bnew[_\s-]*ac[_\s-]*install(?:ation)?\b/i,
  /\bac[_\s-]*install(?:ation)?\b/i,
  /\bnew[_\s-]*(?:unit|system|hvac)[_\s-]*install(?:ation)?\b/i,
  /\bhvac[_\s-]*install(?:ation)?\b/i,
  /\bac[_\s-]*replacement\b/i,
  /\breplace[_\s-]*(?:ac|unit|system)\b/i,
  /\bnew[_\s-]*ac\b/i,
  /\binstalaci[oó]n\b/i,
  /\baire[_\s-]*nuevo\b/i,
  /\breemplazo\b/i,
];

const NON_INSTALL_PATTERNS = [
  /\brepair\b/i,
  /\bdiagnostic\b/i,
  /\bmaintenance\b/i,
  /\btune[\s-]*up\b/i,
  /\brefrigeration\b/i,
  /\breparaci[oó]n\b/i,
  /\bmantenimiento\b/i,
];

/**
 * Rocket HVACR business rule:
 * Free estimates apply ONLY to new AC installation projects.
 * All other service calls (repair, troubleshooting, maintenance, refrigeration, unknown)
 * require a paid diagnostic/service dispatch.
 */
export function evaluateEstimateEligibility(serviceType: string): EstimateEligibilityResult {
  const s = String(serviceType ?? '').trim();
  if (!s || s.toLowerCase() === 'unknown') {
    return {
      estimateEligible: false,
      bookingType: 'paid_diagnostic',
      reason: 'Service type is unknown; paid diagnostic dispatch required',
    };
  }
  const hasInstall = INSTALL_PATTERNS.some((re) => re.test(s));
  const hasNonInstall = NON_INSTALL_PATTERNS.some((re) => re.test(s));
  if (hasInstall && !hasNonInstall) {
    return {
      estimateEligible: true,
      bookingType: 'free_estimate',
      reason: 'Eligible for a free estimate (new AC installation project)',
    };
  }
  return {
    estimateEligible: false,
    bookingType: 'paid_diagnostic',
    reason: 'Paid diagnostic/service dispatch required (free estimates apply to new AC installations only)',
  };
}

const EMERGENCY_RULES: readonly [label: string, pattern: RegExp][] = [
  ['gas_leak', /\b(gas\s*smell|smell\s*(of\s*)?gas|gas\s*leak|olor\s*a\s*gas|fuga\s*de\s*gas)\b/i],
  ['carbon_monoxide', /\b(carbon\s*monoxide|co\s*alarm|co\s*detector|mon[oó]xido\s*de\s*carbono|alarma\s*de\s*co)\b/i],
  ['fire_smoke_electrical', /\b(smoke|electrical\s*fire|fire|burning\s*smell|sparking|sparks|humo|fuego|chispas|olor\s*a\s*quemado)\b/i],
  ['commercial_refrigeration', /\b(walk[\s-]*in\s*(cooler|freezer)?|refrigeration\s*outage|cooler\s*down|freezer\s*down|cuarto\s*fr[ií]o|congelador\s*comercial)\b/i],
  ['medical_vulnerable_heat', /\b(medical\s*emergency|elderly|infant|extreme\s*heat|emergencia\s*m[eé]dica|anciano)\b/i],
  ['explicit_emergency', /\b(emergency|life[\s-]*safety|emergencia)\b/i],
];

/**
 * Deterministic keyword check for life-safety & urgent commercial HVACR emergencies (EN + ES).
 */
export function detectEmergency(textOrServiceType: string): EmergencyDetectionResult {
  const s = String(textOrServiceType ?? '').trim();
  if (!s) return { isEmergency: false, matchedTriggers: [] };
  const matchedTriggers: string[] = [];
  for (const [label, re] of EMERGENCY_RULES) {
    if (re.test(s)) matchedTriggers.push(label);
  }
  return {
    isEmergency: matchedTriggers.length > 0,
    matchedTriggers,
  };
}

const cleanField = (v: unknown, fallback: string) => {
  if (v === undefined || v === null) return fallback;
  const s = String(v).trim();
  return s || fallback;
};

/**
 * Normalizes 10-digit US numbers (e.g. "(305) 555-0199") and 11-digit "1..." numbers
 * to "+1XXXXXXXXXX" so core's normalizePhone (which defaults to +49) deduplicates US callers cleanly.
 */
function normalizeUsPhone(raw: string): string {
  if (!raw || raw === 'unknown') return 'unknown';
  const digits = raw.replace(/\D/g, '');
  if (digits.length === 10) return `+1${digits}`;
  if (digits.length === 11 && digits.startsWith('1')) return `+${digits}`;
  return raw;
}

/**
 * Normalizes incoming Fish.ai / Harris webhook payloads to canonical intake fields.
 */
export function normalizeFishIntake(payload: Record<string, unknown>): NormalizedFishIntake {
  const p = payload && typeof payload === 'object' ? payload : {};
  const customer_name = cleanField(p.customer_name ?? p.name, 'unknown');
  const customer_phone = normalizeUsPhone(cleanField(p.customer_phone ?? p.phone, 'unknown'));
  const customer_address = cleanField(p.customer_address ?? p.address, 'unknown');
  const service_type = cleanField(p.service_type, 'unknown');
  const call_type = cleanField(p.call_type, 'inbound');

  const rawLang = String(p.language ?? p.lang ?? 'en').trim().toLowerCase();
  const language: 'en' | 'es' = rawLang.startsWith('es') || rawLang === 'spanish' || rawLang === 'español' ? 'es' : 'en';

  const zip = cleanField(p.zip ?? p.postal_code, '');
  const call_sid = cleanField(p.call_sid ?? p.callId ?? p.call_id ?? p.id, '');
  const transcript_url = cleanField(p.transcript_url ?? p.recording_url, '');
  const summary = cleanField(p.summary ?? p.transcript ?? p.notes, '');

  return {
    customer_name,
    customer_phone,
    customer_address,
    service_type,
    call_type,
    language,
    zip,
    call_sid,
    transcript_url,
    summary,
  };
}
