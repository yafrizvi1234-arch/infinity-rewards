export type SupportedProxyCountryCode = 'US' | 'GB' | 'CA' | 'DE' | 'FR' | 'AU' | 'BO';

export interface SupportedCountryMeta {
  code: SupportedProxyCountryCode;
  name: string;
  regionLabel: string;
  sampleCity: string;
  sampleIsp: string;
  sampleAsn: string;
  ipPrefix: string;
  baseLatencyMs: number;
  aliases: string[];
}

export const SUPPORTED_PROXY_COUNTRIES: readonly SupportedCountryMeta[] = [
  {
    code: 'US',
    name: 'United States',
    regionLabel: 'USA',
    sampleCity: 'Ashburn, VA',
    sampleIsp: 'Comcast Cable Communications',
    sampleAsn: 'AS7922',
    ipPrefix: '73.142',
    baseLatencyMs: 145,
    aliases: ['US', 'USA', 'UNITED STATES', 'UNITED STATES OF AMERICA'],
  },
  {
    code: 'GB',
    name: 'United Kingdom',
    regionLabel: 'UK',
    sampleCity: 'London',
    sampleIsp: 'BT Group Consumer Broadband',
    sampleAsn: 'AS2856',
    ipPrefix: '86.154',
    baseLatencyMs: 175,
    aliases: ['GB', 'UK', 'UNITED KINGDOM', 'GREAT BRITAIN', 'ENGLAND'],
  },
  {
    code: 'CA',
    name: 'Canada',
    regionLabel: 'Canada',
    sampleCity: 'Toronto, ON',
    sampleIsp: 'Rogers Communications Canada',
    sampleAsn: 'AS812',
    ipPrefix: '99.234',
    baseLatencyMs: 165,
    aliases: ['CA', 'CAN', 'CANADA'],
  },
  {
    code: 'DE',
    name: 'Germany',
    regionLabel: 'Germany',
    sampleCity: 'Frankfurt',
    sampleIsp: 'Deutsche Telekom AG',
    sampleAsn: 'AS3320',
    ipPrefix: '87.148',
    baseLatencyMs: 190,
    aliases: ['DE', 'DEU', 'GERMANY', 'DEUTSCHLAND'],
  },
  {
    code: 'FR',
    name: 'France',
    regionLabel: 'France',
    sampleCity: 'Paris',
    sampleIsp: 'Orange S.A. Residential',
    sampleAsn: 'AS3215',
    ipPrefix: '90.63',
    baseLatencyMs: 195,
    aliases: ['FR', 'FRA', 'FRANCE'],
  },
  {
    code: 'AU',
    name: 'Australia',
    regionLabel: 'Australia',
    sampleCity: 'Sydney, NSW',
    sampleIsp: 'Telstra Internet Residential',
    sampleAsn: 'AS1221',
    ipPrefix: '120.148',
    baseLatencyMs: 225,
    aliases: ['AU', 'AUS', 'AUSTRALIA'],
  },
  {
    code: 'BO',
    name: 'Bolivia',
    regionLabel: 'Bolivia',
    sampleCity: 'La Paz',
    sampleIsp: 'Entel S.A. Bolivia Residential',
    sampleAsn: 'AS27882',
    ipPrefix: '181.115',
    baseLatencyMs: 265,
    aliases: ['BO', 'BOL', 'BOLIVIA'],
  },
] as const;

const COUNTRY_LOOKUP = new Map<string, SupportedCountryMeta>();
for (const entry of SUPPORTED_PROXY_COUNTRIES) {
  for (const alias of entry.aliases) {
    COUNTRY_LOOKUP.set(alias, entry);
  }
}

export function normalizeSupportedCountry(raw: unknown): SupportedCountryMeta | null {
  if (typeof raw !== 'string') return null;
  const cleaned = raw.trim().toUpperCase().replace(/\s+/g, ' ');
  if (!cleaned) return null;
  return COUNTRY_LOOKUP.get(cleaned) ?? null;
}

export function isCountryMatch(
  requestedCode: SupportedProxyCountryCode,
  detectedCode: string | null | undefined
): boolean {
  if (!detectedCode) return false;
  const norm = detectedCode.trim().toUpperCase();
  if (requestedCode === 'GB' && (norm === 'UK' || norm === 'GB')) return true;
  return norm === requestedCode;
}
