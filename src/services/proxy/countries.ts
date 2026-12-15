export type SupportedProxyCountryCode =
  | 'US'
  | 'AE'
  | 'GB'
  | 'CA'
  | 'AU'
  | 'DE'
  | 'NL'
  | 'SE'
  | 'NZ'
  | 'BE'
  | 'AT'
  | 'IE'
  | 'BG'
  | 'BR'
  | 'CL'
  | 'DJ'
  | 'HK'
  | 'JP'
  | 'SG'
  | 'MM';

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
    code: 'AE',
    name: 'United Arab Emirates',
    regionLabel: 'UAE',
    sampleCity: 'Dubai',
    sampleIsp: 'Emirates Telecommunications (Etisalat)',
    sampleAsn: 'AS5384',
    ipPrefix: '94.200',
    baseLatencyMs: 185,
    aliases: ['AE', 'UAE', 'UNITED ARAB EMIRATES', 'EMIRATES'],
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
    code: 'NL',
    name: 'Netherlands',
    regionLabel: 'Netherlands',
    sampleCity: 'Amsterdam',
    sampleIsp: 'KPN B.V.',
    sampleAsn: 'AS1136',
    ipPrefix: '84.104',
    baseLatencyMs: 180,
    aliases: ['NL', 'NLD', 'NETHERLANDS', 'HOLLAND'],
  },
  {
    code: 'SE',
    name: 'Sweden',
    regionLabel: 'Sweden',
    sampleCity: 'Stockholm',
    sampleIsp: 'Telia Company AB',
    sampleAsn: 'AS3301',
    ipPrefix: '90.224',
    baseLatencyMs: 185,
    aliases: ['SE', 'SWE', 'SWEDEN'],
  },
  {
    code: 'NZ',
    name: 'New Zealand',
    regionLabel: 'New Zealand',
    sampleCity: 'Auckland',
    sampleIsp: 'Spark New Zealand Trading',
    sampleAsn: 'AS4771',
    ipPrefix: '122.56',
    baseLatencyMs: 230,
    aliases: ['NZ', 'NZL', 'NEW ZEALAND'],
  },
  {
    code: 'BE',
    name: 'Belgium',
    regionLabel: 'Belgium',
    sampleCity: 'Brussels',
    sampleIsp: 'Proximus PLC',
    sampleAsn: 'AS5432',
    ipPrefix: '81.164',
    baseLatencyMs: 185,
    aliases: ['BE', 'BEL', 'BELGIUM'],
  },
  {
    code: 'AT',
    name: 'Austria',
    regionLabel: 'Austria',
    sampleCity: 'Vienna',
    sampleIsp: 'A1 Telekom Austria AG',
    sampleAsn: 'AS8447',
    ipPrefix: '84.112',
    baseLatencyMs: 190,
    aliases: ['AT', 'AUT', 'AUSTRIA'],
  },
  {
    code: 'IE',
    name: 'Ireland',
    regionLabel: 'Ireland',
    sampleCity: 'Dublin',
    sampleIsp: 'Eircom Limited',
    sampleAsn: 'AS5466',
    ipPrefix: '87.32',
    baseLatencyMs: 180,
    aliases: ['IE', 'IRL', 'IRELAND'],
  },
  {
    code: 'BG',
    name: 'Bulgaria',
    regionLabel: 'Bulgaria',
    sampleCity: 'Sofia',
    sampleIsp: 'Vivacom Bulgaria EAD',
    sampleAsn: 'AS8866',
    ipPrefix: '78.90',
    baseLatencyMs: 200,
    aliases: ['BG', 'BGR', 'BULGARIA'],
  },
  {
    code: 'BR',
    name: 'Brazil',
    regionLabel: 'Brazil',
    sampleCity: 'São Paulo',
    sampleIsp: 'Telefônica Brasil (Vivo Fibra)',
    sampleAsn: 'AS27699',
    ipPrefix: '177.20',
    baseLatencyMs: 210,
    aliases: ['BR', 'BRA', 'BRAZIL', 'BRASIL'],
  },
  {
    code: 'CL',
    name: 'Chile',
    regionLabel: 'Chile',
    sampleCity: 'Santiago',
    sampleIsp: 'Telefónica Chile (Movistar)',
    sampleAsn: 'AS7418',
    ipPrefix: '190.160',
    baseLatencyMs: 215,
    aliases: ['CL', 'CHL', 'CHILE'],
  },
  {
    code: 'DJ',
    name: 'Djibouti',
    regionLabel: 'Djibouti',
    sampleCity: 'Djibouti City',
    sampleIsp: 'Djibouti Telecom S.A.',
    sampleAsn: 'AS30990',
    ipPrefix: '41.190',
    baseLatencyMs: 240,
    aliases: ['DJ', 'DJI', 'DJIBOUTI'],
  },
  {
    code: 'HK',
    name: 'Hong Kong',
    regionLabel: 'Hong Kong',
    sampleCity: 'Hong Kong',
    sampleIsp: 'HKT Limited',
    sampleAsn: 'AS4760',
    ipPrefix: '203.80',
    baseLatencyMs: 170,
    aliases: ['HK', 'HKG', 'HONG KONG', 'HONGKONG'],
  },
  {
    code: 'JP',
    name: 'Japan',
    regionLabel: 'Japan',
    sampleCity: 'Tokyo',
    sampleIsp: 'NTT Communications',
    sampleAsn: 'AS4713',
    ipPrefix: '126.0',
    baseLatencyMs: 160,
    aliases: ['JP', 'JPN', 'JAPAN'],
  },
  {
    code: 'SG',
    name: 'Singapore',
    regionLabel: 'Singapore',
    sampleCity: 'Singapore',
    sampleIsp: 'Singtel Fibre Broadband',
    sampleAsn: 'AS3758',
    ipPrefix: '118.200',
    baseLatencyMs: 165,
    aliases: ['SG', 'SGP', 'SINGAPORE'],
  },
  {
    code: 'MM',
    name: 'Myanmar',
    regionLabel: 'Myanmar',
    sampleCity: 'Yangon',
    sampleIsp: 'Myanma Posts and Telecommunications',
    sampleAsn: 'AS9988',
    ipPrefix: '103.100',
    baseLatencyMs: 220,
    aliases: ['MM', 'MMR', 'MYANMAR', 'BURMA'],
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
  if (requestedCode === 'AE' && (norm === 'AE' || norm === 'UAE')) return true;
  return norm === requestedCode;
}
