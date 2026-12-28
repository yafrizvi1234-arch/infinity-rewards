import crypto from 'node:crypto';
import https from 'node:https';
import { HttpsProxyAgent } from 'https-proxy-agent';
import { SocksProxyAgent } from 'socks-proxy-agent';
import {
  isCountryMatch,
  SUPPORTED_PROXY_COUNTRIES,
  type SupportedCountryMeta,
  type SupportedProxyCountryCode,
} from './countries.ts';

export type ProxyProviderId = 'mock' | 'rainproxy' | 'dataimpulse' | 'iproyal' | 'custom';
export type ProxyExecutionMode = 'mock' | 'live';
export type ProxyProtocol = 'http' | 'https' | 'socks5';

export interface ProxyBudgetConfig {
  testingModeSetting: 'auto' | 'mock' | 'live';
  defaultProvider: ProxyProviderId;
  maxTestsPerUserDay: number;
  maxMbPerUserMonth: number;
  globalMonthlyMbCap: number;
}

export interface ProviderPublicInfo {
  id: ProxyProviderId;
  name: string;
  description: string;
  mode: ProxyExecutionMode;
  configured: boolean;
  protocols: ProxyProtocol[];
  supportsCountryTargeting: boolean;
  supportedCountries: SupportedProxyCountryCode[];
}

export interface ProxyConnectivityCheckInput {
  uid: string;
  sessionToken: string;
  country: SupportedCountryMeta;
  protocol?: ProxyProtocol;
}

export interface ProxyConnectivityCheckOutput {
  providerId: ProxyProviderId;
  mode: ProxyExecutionMode;
  requestedCountry: SupportedProxyCountryCode;
  verifiedCountryCode: string | null;
  verifiedCountryName: string | null;
  city: string | null;
  exitIp: string | null;
  isp: string | null;
  asn: string | null;
  countryMatched: boolean;
  status: 'connected' | 'country_mismatch' | 'failed';
  latencyMs: number;
  bytesUsed: number;
  errorMessage: string | null;
  complianceNote: string;
}

export interface ProxyProviderAdapter {
  readonly id: ProxyProviderId;
  readonly name: string;
  readonly description: string;
  readonly protocols: ProxyProtocol[];
  isConfigured(): boolean;
  describe(): ProviderPublicInfo;
  runConnectivityCheck(input: ProxyConnectivityCheckInput): Promise<ProxyConnectivityCheckOutput>;
}

const FIXED_GEO_CHECK_ENDPOINTS = [
  'https://ipwho.is/',
  'https://ipapi.co/json/',
] as const;

export const COMPLIANCE_ATTESTATION =
  'Authorized connectivity and IP-geolocation verification only; ad interactions and Adsterra attribution are strictly blocked.';

const SUPPORTED_CODES = SUPPORTED_PROXY_COUNTRIES.map((c) => c.code);

export function logProxyEvent(
  level: 'info' | 'warn' | 'error',
  event: string,
  details: Record<string, unknown>
): void {
  const safeDetails: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(details)) {
    const lower = key.toLowerCase();
    if (
      lower.includes('password') ||
      lower.includes('secret') ||
      lower.includes('token') && lower !== 'sessiontoken' ||
      lower.includes('authorization') ||
      lower.includes('proxyurl') ||
      lower.includes('username')
    ) {
      safeDetails[key] = '[REDACTED]';
    } else {
      safeDetails[key] = value;
    }
  }
  const payload = JSON.stringify({
    ts: new Date().toISOString(),
    module: 'proxy-geo-testing',
    level,
    event,
    ...safeDetails,
  });
  if (level === 'error') {
    console.error(payload);
  } else if (level === 'warn') {
    console.warn(payload);
  } else {
    console.log(payload);
  }
}

function sanitizeNetworkErrorMessage(err: unknown): string {
  const raw = err instanceof Error ? err.message : String(err || 'Proxy connection failed.');
  return raw
    .replace(/https?:\/\/[^@\s]+@/gi, 'http://[REDACTED]@')
    .replace(/socks5?:\/\/[^@\s]+@/gi, 'socks5://[REDACTED]@')
    .slice(0, 220);
}

function parsePositiveIntEnv(name: string, fallback: number, min: number, max: number): number {
  const raw = Number(process.env[name]);
  if (!Number.isFinite(raw) || raw <= 0) return fallback;
  return Math.min(max, Math.max(min, Math.floor(raw)));
}

export function getProxyBudgetConfig(): ProxyBudgetConfig {
  const rawMode = (process.env.PROXY_TESTING_MODE || 'auto').trim().toLowerCase();
  const testingModeSetting: 'auto' | 'mock' | 'live' =
    rawMode === 'mock' || rawMode === 'live' ? rawMode : 'auto';

  const rawDefault = (process.env.PROXY_DEFAULT_PROVIDER || 'mock').trim().toLowerCase();
  const defaultProvider: ProxyProviderId =
    rawDefault === 'rainproxy' ||
    rawDefault === 'dataimpulse' ||
    rawDefault === 'iproyal' ||
    rawDefault === 'custom'
      ? rawDefault
      : 'mock';

  return {
    testingModeSetting,
    defaultProvider,
    maxTestsPerUserDay: parsePositiveIntEnv('PROXY_MAX_TESTS_PER_USER_DAY', 10, 1, 500),
    maxMbPerUserMonth: parsePositiveIntEnv('PROXY_MAX_MB_PER_USER_MONTH', 25, 1, 5000),
    globalMonthlyMbCap: parsePositiveIntEnv('PROXY_GLOBAL_MONTHLY_MB_CAP', 1500, 10, 100000),
  };
}

interface ParsedGeoLookup {
  ip: string | null;
  countryCode: string | null;
  countryName: string | null;
  city: string | null;
  isp: string | null;
  asn: string | null;
}

function parseGeoPayload(json: Record<string, unknown>): ParsedGeoLookup {
  const ip = typeof json.ip === 'string' ? json.ip.trim().slice(0, 64) : null;
  const countryCode =
    typeof json.country_code === 'string'
      ? json.country_code.trim().toUpperCase().slice(0, 8)
      : typeof json.country === 'string' && json.country.length <= 3
        ? json.country.trim().toUpperCase()
        : null;
  const countryName =
    typeof json.country_name === 'string'
      ? json.country_name.trim().slice(0, 80)
      : typeof json.country === 'string'
        ? json.country.trim().slice(0, 80)
        : null;
  const city = typeof json.city === 'string' ? json.city.trim().slice(0, 80) : null;

  const connectionObj =
    json.connection && typeof json.connection === 'object'
      ? (json.connection as Record<string, unknown>)
      : null;

  const ispRaw =
    (connectionObj && typeof connectionObj.isp === 'string' ? connectionObj.isp : null) ||
    (typeof json.org === 'string' ? json.org : null) ||
    (typeof json.isp === 'string' ? json.isp : null);

  const asnRaw =
    connectionObj && connectionObj.asn !== undefined
      ? `AS${String(connectionObj.asn).replace(/^AS/i, '')}`
      : typeof json.asn === 'string'
        ? json.asn
        : null;

  return {
    ip,
    countryCode,
    countryName,
    city,
    isp: ispRaw ? ispRaw.trim().slice(0, 100) : null,
    asn: asnRaw ? asnRaw.trim().slice(0, 32) : null,
  };
}

async function fetchJsonViaProxyAgent(
  targetUrl: string,
  proxyUrl: string,
  protocol: ProxyProtocol
): Promise<{ statusCode: number; bodyText: string; bytesUsed: number; latencyMs: number }> {
  const agent =
    protocol === 'socks5' ? new SocksProxyAgent(proxyUrl) : new HttpsProxyAgent(proxyUrl);

  const startedAt = Date.now();
  return new Promise((resolve, reject) => {
    const req = https.request(
      targetUrl,
      {
        method: 'GET',
        agent,
        timeout: 10_000,
        headers: {
          Accept: 'application/json',
          'User-Agent': 'InfinityRewards-GeoTest/1.0',
        },
      },
      (res) => {
        const chunks: Buffer[] = [];
        let receivedBytes = 0;

        res.on('data', (chunk: Buffer) => {
          receivedBytes += chunk.length;
          if (receivedBytes <= 65_536) {
            chunks.push(chunk);
          }
        });

        res.on('end', () => {
          const latencyMs = Math.max(1, Date.now() - startedAt);
          const bodyText = Buffer.concat(chunks).toString('utf8');
          const headerBytes = Buffer.byteLength(JSON.stringify(res.headers || {}));
          resolve({
            statusCode: res.statusCode ?? 0,
            bodyText,
            bytesUsed: receivedBytes + headerBytes + 256,
            latencyMs,
          });
        });
      }
    );

    req.on('timeout', () => {
      req.destroy(new Error('Residential proxy connection timed out after 10 seconds.'));
    });

    req.on('error', (err) => {
      reject(err);
    });

    req.end();
  });
}

async function runLiveGeoLookupThroughProxy(params: {
  providerId: ProxyProviderId;
  proxyUrl: string;
  protocol: ProxyProtocol;
  country: SupportedCountryMeta;
}): Promise<ProxyConnectivityCheckOutput> {
  let lastError: string | null = null;
  let totalBytes = 0;
  let lastLatency = 0;

  for (const endpoint of FIXED_GEO_CHECK_ENDPOINTS) {
    try {
      const response = await fetchJsonViaProxyAgent(endpoint, params.proxyUrl, params.protocol);
      totalBytes += response.bytesUsed;
      lastLatency = response.latencyMs;

      if (response.statusCode < 200 || response.statusCode >= 300) {
        lastError = `Geo lookup returned HTTP ${response.statusCode}`;
        continue;
      }

      const parsed = JSON.parse(response.bodyText) as Record<string, unknown>;
      if (parsed.success === false) {
        lastError = typeof parsed.message === 'string' ? parsed.message : 'Geo lookup unsuccessful';
        continue;
      }

      const geo = parseGeoPayload(parsed);
      if (!geo.ip) {
        lastError = 'Geo verification response did not include an exit IP.';
        continue;
      }

      const matched = isCountryMatch(params.country.code, geo.countryCode);
      return {
        providerId: params.providerId,
        mode: 'live',
        requestedCountry: params.country.code,
        verifiedCountryCode: geo.countryCode,
        verifiedCountryName: geo.countryName,
        city: geo.city,
        exitIp: geo.ip,
        isp: geo.isp,
        asn: geo.asn,
        countryMatched: matched,
        status: matched ? 'connected' : 'country_mismatch',
        latencyMs: lastLatency,
        bytesUsed: totalBytes,
        errorMessage: matched
          ? null
          : `Expected ${params.country.code} exit IP, received ${geo.countryCode || 'UNKNOWN'}.`,
        complianceNote: COMPLIANCE_ATTESTATION,
      };
    } catch (err) {
      lastError = sanitizeNetworkErrorMessage(err);
    }
  }

  return {
    providerId: params.providerId,
    mode: 'live',
    requestedCountry: params.country.code,
    verifiedCountryCode: null,
    verifiedCountryName: null,
    city: null,
    exitIp: null,
    isp: null,
    asn: null,
    countryMatched: false,
    status: 'failed',
    latencyMs: lastLatency,
    bytesUsed: totalBytes,
    errorMessage: lastError || 'Failed to verify residential proxy connectivity.',
    complianceNote: COMPLIANCE_ATTESTATION,
  };
}

class MockResidentialAdapter implements ProxyProviderAdapter {
  readonly id: ProxyProviderId = 'mock';
  readonly name = 'Mock Testing Simulator';
  readonly description =
    'Zero-cost residential geo-testing simulator for verifying sessions, quotas, latency, and logs before activating paid credentials.';
  readonly protocols: ProxyProtocol[] = ['http', 'https', 'socks5'];

  isConfigured(): boolean {
    return true;
  }

  describe(): ProviderPublicInfo {
    return {
      id: this.id,
      name: this.name,
      description: this.description,
      mode: 'mock',
      configured: true,
      protocols: this.protocols,
      supportsCountryTargeting: true,
      supportedCountries: SUPPORTED_CODES,
    };
  }

  async runConnectivityCheck(
    input: ProxyConnectivityCheckInput
  ): Promise<ProxyConnectivityCheckOutput> {
    const hash = crypto
      .createHash('sha256')
      .update(`${input.uid}:${input.sessionToken}:${input.country.code}:${Date.now()}`)
      .digest();

    const octet3 = (hash[0] % 220) + 12;
    const octet4 = (hash[1] % 240) + 10;
    const jitter = (hash[2] % 65) - 20;
    const simulatedLatency = Math.max(45, input.country.baseLatencyMs + jitter);
    const simulatedBytes = 1420 + (hash[3] % 780);

    return {
      providerId: 'mock',
      mode: 'mock',
      requestedCountry: input.country.code,
      verifiedCountryCode: input.country.code,
      verifiedCountryName: input.country.name,
      city: input.country.sampleCity,
      exitIp: `${input.country.ipPrefix}.${octet3}.${octet4}`,
      isp: input.country.sampleIsp,
      asn: input.country.sampleAsn,
      countryMatched: true,
      status: 'connected',
      latencyMs: simulatedLatency,
      bytesUsed: simulatedBytes,
      errorMessage: null,
      complianceNote: `${COMPLIANCE_ATTESTATION} [Mock Testing Mode — $0.00 cost]`,
    };
  }
}

class DataImpulseAdapter implements ProxyProviderAdapter {
  readonly id: ProxyProviderId = 'dataimpulse';
  readonly name = 'DataImpulse Residential';
  readonly description =
    'Budget pay-as-you-go residential proxy adapter using DataImpulse geo-targeted gateway credentials from Render env vars.';
  readonly protocols: ProxyProtocol[] = ['http', 'socks5'];

  private getCredentials() {
    const host = (process.env.PROXY_DATAIMPULSE_HOST || '').trim();
    const port = (process.env.PROXY_DATAIMPULSE_PORT || '').trim();
    const username = (process.env.PROXY_DATAIMPULSE_USERNAME || '').trim();
    const password = (process.env.PROXY_DATAIMPULSE_PASSWORD || '').trim();
    return { host, port, username, password };
  }

  isConfigured(): boolean {
    const { host, port, username, password } = this.getCredentials();
    return Boolean(host && port && username && password);
  }

  describe(): ProviderPublicInfo {
    return {
      id: this.id,
      name: this.name,
      description: this.description,
      mode: 'live',
      configured: this.isConfigured(),
      protocols: this.protocols,
      supportsCountryTargeting: true,
      supportedCountries: SUPPORTED_CODES,
    };
  }

  async runConnectivityCheck(
    input: ProxyConnectivityCheckInput
  ): Promise<ProxyConnectivityCheckOutput> {
    const { host, port, username, password } = this.getCredentials();
    if (!host || !port || !username || !password) {
      throw new Error('DataImpulse residential proxy credentials are not configured on server.');
    }

    const protocol: ProxyProtocol = input.protocol === 'socks5' ? 'socks5' : 'http';
    const countryParam = input.country.code.toLowerCase();
    const targetedUser = username.includes('__cr.')
      ? username
      : `${username}__cr.${countryParam}`;
    const scheme = protocol === 'socks5' ? 'socks5' : 'http';
    const proxyUrl = `${scheme}://${encodeURIComponent(targetedUser)}:${encodeURIComponent(
      password
    )}@${host}:${port}`;

    return runLiveGeoLookupThroughProxy({
      providerId: this.id,
      proxyUrl,
      protocol,
      country: input.country,
    });
  }
}

class IPRoyalAdapter implements ProxyProviderAdapter {
  readonly id: ProxyProviderId = 'iproyal';
  readonly name = 'IPRoyal Residential';
  readonly description =
    'Pay-as-you-go non-expiring residential proxy adapter using IPRoyal geo-targeted gateway credentials.';
  readonly protocols: ProxyProtocol[] = ['http', 'socks5'];

  private getCredentials() {
    const host = (process.env.PROXY_IPROYAL_HOST || '').trim();
    const port = (process.env.PROXY_IPROYAL_PORT || '').trim();
    const username = (process.env.PROXY_IPROYAL_USERNAME || '').trim();
    const password = (process.env.PROXY_IPROYAL_PASSWORD || '').trim();
    return { host, port, username, password };
  }

  isConfigured(): boolean {
    const { host, port, username, password } = this.getCredentials();
    return Boolean(host && port && username && password);
  }

  describe(): ProviderPublicInfo {
    return {
      id: this.id,
      name: this.name,
      description: this.description,
      mode: 'live',
      configured: this.isConfigured(),
      protocols: this.protocols,
      supportsCountryTargeting: true,
      supportedCountries: SUPPORTED_CODES,
    };
  }

  async runConnectivityCheck(
    input: ProxyConnectivityCheckInput
  ): Promise<ProxyConnectivityCheckOutput> {
    const { host, port, username, password } = this.getCredentials();
    if (!host || !port || !username || !password) {
      throw new Error('IPRoyal residential proxy credentials are not configured on server.');
    }

    const protocol: ProxyProtocol = input.protocol === 'socks5' ? 'socks5' : 'http';
    const countryParam = input.country.code.toLowerCase();
    const targetedPassword = password.includes('_country-')
      ? password
      : `${password}_country-${countryParam}`;
    const scheme = protocol === 'socks5' ? 'socks5' : 'http';
    const proxyUrl = `${scheme}://${encodeURIComponent(username)}:${encodeURIComponent(
      targetedPassword
    )}@${host}:${port}`;

    return runLiveGeoLookupThroughProxy({
      providerId: this.id,
      proxyUrl,
      protocol,
      country: input.country,
    });
  }
}

class CustomResidentialAdapter implements ProxyProviderAdapter {
  readonly id: ProxyProviderId = 'custom';
  readonly name = 'Custom Residential Gateway';
  readonly description =
    'Generic HTTP/HTTPS/SOCKS5 residential proxy adapter configured via PROXY_CUSTOM_* environment variables.';
  readonly protocols: ProxyProtocol[] = ['http', 'https', 'socks5'];

  private getCredentials() {
    const rawProto = (process.env.PROXY_CUSTOM_PROTOCOL || 'http').trim().toLowerCase();
    const protocol: ProxyProtocol =
      rawProto === 'socks5' || rawProto === 'https' ? rawProto : 'http';
    const host = (process.env.PROXY_CUSTOM_HOST || '').trim();
    const port = (process.env.PROXY_CUSTOM_PORT || '').trim();
    const username = (process.env.PROXY_CUSTOM_USERNAME || '').trim();
    const password = (process.env.PROXY_CUSTOM_PASSWORD || '').trim();
    return { protocol, host, port, username, password };
  }

  isConfigured(): boolean {
    const { host, port } = this.getCredentials();
    return Boolean(host && port);
  }

  describe(): ProviderPublicInfo {
    return {
      id: this.id,
      name: this.name,
      description: this.description,
      mode: 'live',
      configured: this.isConfigured(),
      protocols: this.protocols,
      supportsCountryTargeting: true,
      supportedCountries: SUPPORTED_CODES,
    };
  }

  async runConnectivityCheck(
    input: ProxyConnectivityCheckInput
  ): Promise<ProxyConnectivityCheckOutput> {
    const { protocol, host, port, username, password } = this.getCredentials();
    if (!host || !port) {
      throw new Error('Custom residential proxy host/port are not configured on server.');
    }

    const effectiveProtocol = input.protocol || protocol;
    const countryLower = input.country.code.toLowerCase();
    const resolvedUser = username.replace(/\{country\}/gi, countryLower);
    const resolvedPass = password.replace(/\{country\}/gi, countryLower);
    const authSegment =
      resolvedUser || resolvedPass
        ? `${encodeURIComponent(resolvedUser)}:${encodeURIComponent(resolvedPass)}@`
        : '';

    const proxyUrl = `${effectiveProtocol}://${authSegment}${host}:${port}`;

    return runLiveGeoLookupThroughProxy({
      providerId: this.id,
      proxyUrl,
      protocol: effectiveProtocol,
      country: input.country,
    });
  }
}

class RainproxyAdapter implements ProxyProviderAdapter {
  readonly id: ProxyProviderId = 'rainproxy';
  readonly name = 'Rainproxy Residential Smart';
  readonly description =
    'Rainproxy Residential Smart adapter using -country-<code> username geo-targeting from server environment variables.';
  readonly protocols: ProxyProtocol[] = ['http', 'socks5'];

  private getCredentials() {
    const host = (
      process.env.PROXY_RAINPROXY_HOST ||
      process.env.PROXY_HOST ||
      ''
    ).trim();
    const port = (
      process.env.PROXY_RAINPROXY_PORT ||
      process.env.PROXY_PORT ||
      ''
    ).trim();
    const username = (
      process.env.PROXY_RAINPROXY_USERNAME ||
      process.env.PROXY_USERNAME ||
      ''
    ).trim();
    const password = (
      process.env.PROXY_RAINPROXY_PASSWORD ||
      process.env.PROXY_PASSWORD ||
      ''
    ).trim();
    return { host, port, username, password };
  }

  isConfigured(): boolean {
    const { host, port, username, password } = this.getCredentials();
    return Boolean(host && port && username && password);
  }

  describe(): ProviderPublicInfo {
    return {
      id: this.id,
      name: this.name,
      description: this.description,
      mode: 'live',
      configured: this.isConfigured(),
      protocols: this.protocols,
      supportsCountryTargeting: true,
      supportedCountries: SUPPORTED_CODES,
    };
  }

  async runConnectivityCheck(
    input: ProxyConnectivityCheckInput
  ): Promise<ProxyConnectivityCheckOutput> {
    const { host, port, username, password } = this.getCredentials();
    if (!host || !port || !username || !password) {
      throw new Error('Rainproxy residential credentials are not configured on server.');
    }

    const protocol: ProxyProtocol = input.protocol === 'socks5' ? 'socks5' : 'http';
    const rawCountry = input.country.code.trim().toUpperCase();
    const countryParam = rawCountry === 'BD' ? 'us' : rawCountry === 'UK' ? 'gb' : rawCountry === 'UAE' ? 'ae' : rawCountry.toLowerCase();
    const sessionId = `chk${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
    const baseUser = username.replace(/-session-[^-\s]*/gi, '').trim();
    let targetedUser = /-country-/i.test(baseUser)
      ? baseUser.replace(/-country-[^-\s]*/i, `-country-${countryParam}`)
      : `${baseUser}-country-${countryParam}`;
    targetedUser = `${targetedUser}-session-${sessionId}`;
    const scheme = protocol === 'socks5' ? 'socks5' : 'http';
    const proxyUrl = `${scheme}://${encodeURIComponent(targetedUser)}:${encodeURIComponent(
      password
    )}@${host}:${port}`;

    return runLiveGeoLookupThroughProxy({
      providerId: this.id,
      proxyUrl,
      protocol,
      country: input.country,
    });
  }
}

const ADAPTERS: Record<ProxyProviderId, ProxyProviderAdapter> = {
  mock: new MockResidentialAdapter(),
  rainproxy: new RainproxyAdapter(),
  dataimpulse: new DataImpulseAdapter(),
  iproyal: new IPRoyalAdapter(),
  custom: new CustomResidentialAdapter(),
};

export function listProxyProviders(): ProviderPublicInfo[] {
  return [
    ADAPTERS.mock.describe(),
    ADAPTERS.rainproxy.describe(),
    ADAPTERS.dataimpulse.describe(),
    ADAPTERS.iproyal.describe(),
    ADAPTERS.custom.describe(),
  ];
}

export function resolveAdapterForRequest(requestedProvider?: unknown): {
  adapter: ProxyProviderAdapter;
  effectiveMode: ProxyExecutionMode;
  reason?: string;
} {
  const cfg = getProxyBudgetConfig();

  if (cfg.testingModeSetting === 'mock') {
    return { adapter: ADAPTERS.mock, effectiveMode: 'mock' };
  }

  const normalizedRequested =
    typeof requestedProvider === 'string'
      ? (requestedProvider.trim().toLowerCase() as ProxyProviderId)
      : undefined;

  if (normalizedRequested && normalizedRequested in ADAPTERS) {
    const chosen = ADAPTERS[normalizedRequested];
    if (chosen.id === 'mock') {
      return { adapter: chosen, effectiveMode: 'mock' };
    }
    if (chosen.isConfigured()) {
      return { adapter: chosen, effectiveMode: 'live' };
    }
    if (cfg.testingModeSetting === 'live') {
      throw new Error(
        `Provider "${chosen.id}" credentials are missing in server environment variables.`
      );
    }
    return {
      adapter: ADAPTERS.mock,
      effectiveMode: 'mock',
      reason: `Provider "${chosen.id}" has no live credentials configured; executed in Mock Testing Mode.`,
    };
  }

  const preferred = ADAPTERS[cfg.defaultProvider];
  if (preferred && preferred.id !== 'mock' && preferred.isConfigured()) {
    return { adapter: preferred, effectiveMode: 'live' };
  }

  const firstLive = [
    ADAPTERS.rainproxy,
    ADAPTERS.dataimpulse,
    ADAPTERS.iproyal,
    ADAPTERS.custom,
  ].find((a) => a.isConfigured());
  if (firstLive && (cfg.testingModeSetting === 'live' || cfg.testingModeSetting === 'auto')) {
    return { adapter: firstLive, effectiveMode: 'live' };
  }

  return { adapter: ADAPTERS.mock, effectiveMode: 'mock' };
}

export function getActiveProxySystemSummary() {
  const cfg = getProxyBudgetConfig();
  const providers = listProxyProviders();
  const liveConfiguredCount = providers.filter((p) => p.mode === 'live' && p.configured).length;
  const resolved = resolveAdapterForRequest(undefined);

  return {
    mode: resolved.effectiveMode,
    testingModeSetting: cfg.testingModeSetting,
    activeProviderId: resolved.adapter.id,
    activeProviderName: resolved.adapter.name,
    liveConfiguredCount,
    mockFallbackReady: true,
    limits: {
      maxTestsPerUserDay: cfg.maxTestsPerUserDay,
      maxMbPerUserMonth: cfg.maxMbPerUserMonth,
      globalMonthlyMbCap: cfg.globalMonthlyMbCap,
    },
  };
}
