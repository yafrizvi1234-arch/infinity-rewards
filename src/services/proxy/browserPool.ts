import fs from 'node:fs';
import https from 'node:https';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import chromium from '@sparticuz/chromium';
import { HttpsProxyAgent } from 'https-proxy-agent';
import puppeteer, {
  type Browser,
  type HTTPResponse,
  type Page,
  type Target,
} from 'puppeteer-core';

const require = createRequire(import.meta.url);

interface ObscuraOptions {
  host?: string;
  port?: number;
  stealth?: boolean;
  proxy?: string;
  workers?: number;
  startupTimeoutMs?: number;
  extraArgs?: string[];
}

interface ObscuraServer {
  endpoint: string;
  wsEndpoint: string;
  close: () => Promise<void>;
}

const { loadObscura } = require('obscura-node') as {
  loadObscura: (opts?: ObscuraOptions) => Promise<ObscuraServer>;
};

export type DeviceProfileOption = 'mixed' | 'mobile' | 'desktop';

// Strictly cap to 1 concurrent browser by default so 512MB Render free plan never OOMs.
const MAX_CONCURRENT = Math.max(1, Number(process.env.PROXY_MAX_CONCURRENT ?? '1') || 1);

let active = 0;
const queue: Array<() => void> = [];

async function withLimit<T>(fn: () => Promise<T>): Promise<T> {
  if (active >= MAX_CONCURRENT) {
    await new Promise<void>((resolve) => queue.push(resolve));
  }
  active += 1;
  try {
    return await fn();
  } finally {
    active -= 1;
    const next = queue.shift();
    if (next) next();
  }
}

interface FingerprintPreset {
  kind: 'desktop' | 'mobile';
  label: string;
  userAgent: string;
  platform: string;
  chPlatform: string;
  chPlatformVersion: string;
  chModel: string;
  chromeMajor: string;
  chromeFull: string;
  glVendor: string;
  glRenderer: string;
  width: number;
  height: number;
  deviceScaleFactor: number;
  isMobile: boolean;
  hasTouch: boolean;
  maxTouchPoints: number;
  hardwareConcurrency: number;
  deviceMemory: number;
}

const DESKTOP_FINGERPRINTS: readonly FingerprintPreset[] = [
  {
    kind: 'desktop',
    label: 'Windows Chrome 134',
    userAgent:
      'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/134.0.0.0 Safari/537.36',
    platform: 'Win32',
    chPlatform: 'Windows',
    chPlatformVersion: '15.0.0',
    chModel: '',
    chromeMajor: '134',
    chromeFull: '134.0.6998.165',
    glVendor: 'Google Inc. (Intel)',
    glRenderer: 'ANGLE (Intel, Intel(R) Iris(R) Xe Graphics (0x000046A6) Direct3D11 vs_5_0 ps_5_0, D3D11)',
    width: 1366,
    height: 768,
    deviceScaleFactor: 1,
    isMobile: false,
    hasTouch: false,
    maxTouchPoints: 0,
    hardwareConcurrency: 8,
    deviceMemory: 8,
  },
  {
    kind: 'desktop',
    label: 'Windows Chrome 135',
    userAgent:
      'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/135.0.0.0 Safari/537.36',
    platform: 'Win32',
    chPlatform: 'Windows',
    chPlatformVersion: '15.0.0',
    chModel: '',
    chromeMajor: '135',
    chromeFull: '135.0.7049.84',
    glVendor: 'Google Inc. (NVIDIA)',
    glRenderer: 'ANGLE (NVIDIA, NVIDIA GeForce RTX 3050 Direct3D11 vs_5_0 ps_5_0, D3D11)',
    width: 1536,
    height: 864,
    deviceScaleFactor: 1,
    isMobile: false,
    hasTouch: false,
    maxTouchPoints: 0,
    hardwareConcurrency: 8,
    deviceMemory: 8,
  },
  {
    kind: 'desktop',
    label: 'macOS Chrome 134',
    userAgent:
      'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/134.0.0.0 Safari/537.36',
    platform: 'MacIntel',
    chPlatform: 'macOS',
    chPlatformVersion: '14.6.0',
    chModel: '',
    chromeMajor: '134',
    chromeFull: '134.0.6998.165',
    glVendor: 'Google Inc. (Apple)',
    glRenderer: 'ANGLE (Apple, ANGLE Metal Renderer: Apple M2, Unspecified Version)',
    width: 1440,
    height: 900,
    deviceScaleFactor: 2,
    isMobile: false,
    hasTouch: false,
    maxTouchPoints: 0,
    hardwareConcurrency: 8,
    deviceMemory: 8,
  },
  {
    kind: 'desktop',
    label: 'Windows Chrome 133 HD',
    userAgent:
      'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/133.0.0.0 Safari/537.36',
    platform: 'Win32',
    chPlatform: 'Windows',
    chPlatformVersion: '15.0.0',
    chModel: '',
    chromeMajor: '133',
    chromeFull: '133.0.6943.142',
    glVendor: 'Google Inc. (AMD)',
    glRenderer: 'ANGLE (AMD, AMD Radeon(TM) Graphics Direct3D11 vs_5_0 ps_5_0, D3D11)',
    width: 1920,
    height: 1080,
    deviceScaleFactor: 1,
    isMobile: false,
    hasTouch: false,
    maxTouchPoints: 0,
    hardwareConcurrency: 12,
    deviceMemory: 8,
  },
];

const MOBILE_FINGERPRINTS: readonly FingerprintPreset[] = [
  {
    kind: 'mobile',
    label: 'Android Pixel 8 Chrome',
    userAgent:
      'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/134.0.6998.135 Mobile Safari/537.36',
    platform: 'Linux armv8l',
    chPlatform: 'Android',
    chPlatformVersion: '14.0.0',
    chModel: 'Pixel 8',
    chromeMajor: '134',
    chromeFull: '134.0.6998.135',
    glVendor: 'Google Inc. (ARM)',
    glRenderer: 'ANGLE (ARM, Mali-G715, OpenGL ES 3.2)',
    width: 412,
    height: 915,
    deviceScaleFactor: 2,
    isMobile: true,
    hasTouch: true,
    maxTouchPoints: 5,
    hardwareConcurrency: 8,
    deviceMemory: 8,
  },
  {
    kind: 'mobile',
    label: 'Samsung Galaxy S24 Chrome',
    userAgent:
      'Mozilla/5.0 (Linux; Android 14; SM-S921B) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/135.0.7049.79 Mobile Safari/537.36',
    platform: 'Linux armv8l',
    chPlatform: 'Android',
    chPlatformVersion: '14.0.0',
    chModel: 'SM-S921B',
    chromeMajor: '135',
    chromeFull: '135.0.7049.79',
    glVendor: 'Google Inc. (Qualcomm)',
    glRenderer: 'ANGLE (Qualcomm, Adreno (TM) 750, OpenGL ES 3.2)',
    width: 384,
    height: 854,
    deviceScaleFactor: 3,
    isMobile: true,
    hasTouch: true,
    maxTouchPoints: 5,
    hardwareConcurrency: 8,
    deviceMemory: 8,
  },
  {
    kind: 'mobile',
    label: 'Redmi Note 13 Chrome',
    userAgent:
      'Mozilla/5.0 (Linux; Android 14; 2312DRAABG) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/134.0.6998.135 Mobile Safari/537.36',
    platform: 'Linux armv8l',
    chPlatform: 'Android',
    chPlatformVersion: '14.0.0',
    chModel: '2312DRAABG',
    chromeMajor: '134',
    chromeFull: '134.0.6998.135',
    glVendor: 'Google Inc. (Qualcomm)',
    glRenderer: 'ANGLE (Qualcomm, Adreno (TM) 710, OpenGL ES 3.2)',
    width: 393,
    height: 873,
    deviceScaleFactor: 2,
    isMobile: true,
    hasTouch: true,
    maxTouchPoints: 5,
    hardwareConcurrency: 8,
    deviceMemory: 6,
  },
  {
    kind: 'mobile',
    label: 'Android Galaxy A54 Chrome',
    userAgent:
      'Mozilla/5.0 (Linux; Android 14; SM-A546B) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/133.0.6943.137 Mobile Safari/537.36',
    platform: 'Linux armv8l',
    chPlatform: 'Android',
    chPlatformVersion: '14.0.0',
    chModel: 'SM-A546B',
    chromeMajor: '133',
    chromeFull: '133.0.6943.137',
    glVendor: 'Google Inc. (ARM)',
    glRenderer: 'ANGLE (ARM, Mali-G68, OpenGL ES 3.2)',
    width: 390,
    height: 844,
    deviceScaleFactor: 3,
    isMobile: true,
    hasTouch: true,
    maxTouchPoints: 5,
    hardwareConcurrency: 8,
    deviceMemory: 6,
  },
];

function pickFingerprint(profile: DeviceProfileOption = 'mixed'): FingerprintPreset {
  const pool =
    profile === 'mobile'
      ? MOBILE_FINGERPRINTS
      : profile === 'desktop'
        ? DESKTOP_FINGERPRINTS
        : Math.random() < 0.55
          ? MOBILE_FINGERPRINTS
          : DESKTOP_FINGERPRINTS;
  const chosen = pool[Math.floor(Math.random() * pool.length)];
  const jitterW = Math.floor(Math.random() * 10) - 5;
  const jitterH = Math.floor(Math.random() * 14) - 7;
  return {
    ...chosen,
    width: Math.max(360, chosen.width + jitterW),
    height: Math.max(640, chosen.height + jitterH),
  };
}

function getLanguagesForCountry(countryCode: string): string[] {
  const iso = countryCode.trim().toUpperCase();
  if (iso === 'GB' || iso === 'UK') return ['en-GB', 'en'];
  if (iso === 'AU') return ['en-AU', 'en'];
  if (iso === 'CA') return ['en-CA', 'en', 'fr-CA'];
  if (iso === 'DE' || iso === 'AT') return ['de-DE', 'de', 'en-US'];
  if (iso === 'NL' || iso === 'BE') return ['nl-NL', 'nl', 'en-US'];
  if (iso === 'SE') return ['sv-SE', 'sv', 'en-US'];
  if (iso === 'JP') return ['ja-JP', 'ja', 'en-US'];
  if (iso === 'BR') return ['pt-BR', 'pt', 'en-US'];
  if (iso === 'CL') return ['es-CL', 'es', 'en-US'];
  if (iso === 'HK') return ['zh-HK', 'zh', 'en-US'];
  if (iso === 'SG') return ['en-SG', 'en'];
  return ['en-US', 'en'];
}

function getTimezoneForCountry(countryCode: string): string {
  const iso = countryCode.trim().toUpperCase();
  const map: Record<string, string> = {
    US: 'America/New_York',
    CA: 'America/Toronto',
    GB: 'Europe/London',
    UK: 'Europe/London',
    IE: 'Europe/Dublin',
    DE: 'Europe/Berlin',
    NL: 'Europe/Amsterdam',
    BE: 'Europe/Brussels',
    AT: 'Europe/Vienna',
    SE: 'Europe/Stockholm',
    BG: 'Europe/Sofia',
    AE: 'Asia/Dubai',
    UAE: 'Asia/Dubai',
    SG: 'Asia/Singapore',
    HK: 'Asia/Hong_Kong',
    JP: 'Asia/Tokyo',
    MM: 'Asia/Yangon',
    AU: 'Australia/Sydney',
    NZ: 'Pacific/Auckland',
    BR: 'America/Sao_Paulo',
    CL: 'America/Santiago',
    DJ: 'Africa/Djibouti',
  };
  return map[iso] || 'America/New_York';
}

function getProxyCredentials(): {
  host: string;
  port: string;
  username: string;
  password: string;
} {
  const host = (process.env.PROXY_HOST || process.env.PROXY_RAINPROXY_HOST || '').trim();
  const port = (process.env.PROXY_PORT || process.env.PROXY_RAINPROXY_PORT || '').trim();
  const username = (
    process.env.PROXY_USERNAME ||
    process.env.PROXY_RAINPROXY_USERNAME ||
    ''
  ).trim();
  const password = (
    process.env.PROXY_PASSWORD ||
    process.env.PROXY_RAINPROXY_PASSWORD ||
    ''
  ).trim();
  return { host, port, username, password };
}

export function isObscuraProxyConfigured(): boolean {
  const { host, port } = getProxyCredentials();
  return Boolean(host && port);
}

export const isBrowserProxyConfigured = isObscuraProxyConfigured;

const DEFAULT_ALLOWED_PROXY_COUNTRIES = [
  'US', 'AE', 'GB', 'CA', 'AU', 'DE', 'NL', 'SE', 'NZ', 'BE',
  'AT', 'IE', 'BG', 'BR', 'CL', 'DJ', 'HK', 'JP', 'SG', 'MM',
] as const;

// Priority fallback pool: Bulgaria (BG) + Adsterra Tier-1 countries
const TIER1_BG_FALLBACK_COUNTRIES = [
  'BG', 'US', 'GB', 'CA', 'AU', 'DE', 'AE', 'NL', 'SE', 'NZ', 'BE', 'AT', 'IE',
] as const;

function getAllowedProxyCountrySet(): Set<string> {
  const { username } = getProxyCredentials();
  const match = username.match(/-country-([^\s]+)/i);
  if (match && match[1]) {
    const cleanList = match[1]
      .replace(/-session-[^-\s]*/gi, '')
      .split(',')
      .map((s) => s.trim().toUpperCase())
      .map((s) => (s === 'UK' ? 'GB' : s === 'UAE' ? 'AE' : s))
      .filter((s) => /^[A-Z]{2}$/.test(s) && s !== 'BD');
    if (cleanList.length > 1) {
      return new Set(cleanList);
    }
  }
  return new Set<string>(DEFAULT_ALLOWED_PROXY_COUNTRIES);
}

function pickTier1BgFallbacks(excludeIso: string, count = 2): string[] {
  const pool = TIER1_BG_FALLBACK_COUNTRIES.filter((c) => c !== excludeIso);
  // Keep BG first half the time so retries also boost Bulgaria + Tier-1 reliably
  const shuffled = [...pool];
  for (let i = shuffled.length - 1; i > 0; i -= 1) {
    const j = Math.floor(Math.random() * (i + 1));
    [shuffled[i], shuffled[j]] = [shuffled[j], shuffled[i]];
  }
  if (excludeIso !== 'BG' && Math.random() < 0.35) {
    const idx = shuffled.indexOf('BG');
    if (idx > 0) {
      shuffled.splice(idx, 1);
      shuffled.unshift('BG');
    }
  }
  return shuffled.slice(0, count);
}

function normalizeCountryForProxy(raw: string): string {
  const upper = raw.trim().toUpperCase();
  if (upper === 'BD') return 'us'; // Hard block Bangladesh exits
  if (upper === 'UK') return 'gb';
  if (upper === 'UAE') return 'ae';
  if (/^[A-Z]{2}$/.test(upper)) return upper.toLowerCase();
  return 'us';
}

function generateStickySessionId(): string {
  return `ir${Date.now().toString(36)}${Math.random().toString(36).slice(2, 7)}`;
}

interface ResolvedProxyConfig {
  proxyHost: string;
  proxyServerArg: string;
  fullProxyUrl: string;
  username: string;
  password: string;
  requestedIso: string;
  sessionId: string;
}

function buildProxyConfigForCountry(
  countryCode: string,
  sessionId: string = generateStickySessionId()
): ResolvedProxyConfig {
  const { host, port, username, password } = getProxyCredentials();
  if (!host || !port) {
    throw new Error('PROXY_HOST and PROXY_PORT are required for proxy browser visits.');
  }
  const iso = normalizeCountryForProxy(countryCode);
  let effectiveUsername = username
    .replace(/-session-[^-\s]*/gi, '')
    .trim();
  if (effectiveUsername) {
    if (/-country-[^-\s]*/i.test(effectiveUsername)) {
      effectiveUsername = effectiveUsername.replace(/-country-[^-\s]*/i, `-country-${iso}`);
    } else if (/rainproxy|country/i.test(`${host} ${effectiveUsername}`)) {
      effectiveUsername = `${effectiveUsername}-country-${iso}`;
    }
    if (/-country-/i.test(effectiveUsername) || /rainproxy/i.test(`${host} ${effectiveUsername}`)) {
      effectiveUsername = `${effectiveUsername}-session-${sessionId}`;
    }
  }
  const auth =
    effectiveUsername || password
      ? `${encodeURIComponent(effectiveUsername)}:${encodeURIComponent(password)}@`
      : '';
  return {
    proxyHost: host,
    proxyServerArg: `http://${host}:${port}`,
    fullProxyUrl: `http://${auth}${host}:${port}`,
    username: effectiveUsername,
    password,
    requestedIso: iso.toUpperCase(),
    sessionId,
  };
}

interface VerifiedProxyExit {
  ok: boolean;
  exitIp: string | null;
  exitCountry: string | null;
  exitCity: string | null;
  exitIsp: string | null;
  error?: string;
}

const PREFLIGHT_GEO_ENDPOINTS = [
  'https://ipwho.is/',
  'https://api.country.is/',
  'https://ipapi.co/json/',
] as const;

function fetchJsonOverProxy(targetUrl: string, proxyUrl: string, timeoutMs = 6500): Promise<Record<string, unknown>> {
  const agent = new HttpsProxyAgent(proxyUrl);
  return new Promise((resolve, reject) => {
    const req = https.request(
      targetUrl,
      {
        method: 'GET',
        agent,
        timeout: timeoutMs,
        headers: {
          Accept: 'application/json',
          'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/134.0.0.0 Safari/537.36',
        },
      },
      (res) => {
        const chunks: Buffer[] = [];
        let bytes = 0;
        res.on('data', (chunk: Buffer) => {
          bytes += chunk.length;
          if (bytes <= 65_536) chunks.push(chunk);
        });
        res.on('end', () => {
          if ((res.statusCode ?? 0) < 200 || (res.statusCode ?? 0) >= 300) {
            reject(new Error(`Geo preflight HTTP ${res.statusCode ?? 0}`));
            return;
          }
          try {
            const parsed = JSON.parse(Buffer.concat(chunks).toString('utf8')) as Record<string, unknown>;
            resolve(parsed);
          } catch {
            reject(new Error('Invalid JSON from geo preflight'));
          }
        });
      }
    );
    req.on('timeout', () => req.destroy(new Error('Proxy geo preflight timed out')));
    req.on('error', reject);
    req.end();
  });
}

async function verifyStickyProxyExit(proxyCfg: ResolvedProxyConfig): Promise<VerifiedProxyExit> {
  let lastErr = 'Geo preflight failed';
  for (const endpoint of PREFLIGHT_GEO_ENDPOINTS) {
    try {
      const json = await fetchJsonOverProxy(endpoint, proxyCfg.fullProxyUrl, 6500);
      if (json.success === false) {
        lastErr = typeof json.message === 'string' ? json.message : 'Geo lookup unsuccessful';
        continue;
      }
      const exitIp = typeof json.ip === 'string' ? json.ip.trim().slice(0, 64) : null;
      const rawCountry =
        typeof json.country_code === 'string'
          ? json.country_code
          : typeof json.country === 'string' && json.country.length <= 3
            ? json.country
            : null;
      const exitCountry = rawCountry ? rawCountry.trim().toUpperCase().slice(0, 8) : null;
      const exitCity = typeof json.city === 'string' ? json.city.trim().slice(0, 80) : null;
      const conn =
        json.connection && typeof json.connection === 'object'
          ? (json.connection as Record<string, unknown>)
          : null;
      const exitIspRaw =
        (conn && typeof conn.isp === 'string' ? conn.isp : null) ||
        (typeof json.org === 'string' ? json.org : null) ||
        (typeof json.isp === 'string' ? json.isp : null);
      const exitIsp = exitIspRaw ? exitIspRaw.trim().slice(0, 100) : null;

      if (!exitIp || !exitCountry) {
        lastErr = 'Missing exit IP or country code in geo preflight';
        continue;
      }
      return {
        ok: true,
        exitIp,
        exitCountry,
        exitCity,
        exitIsp,
      };
    } catch (err) {
      lastErr = err instanceof Error ? err.message : String(err);
    }
  }
  return {
    ok: false,
    exitIp: null,
    exitCountry: null,
    exitCity: null,
    exitIsp: null,
    error: lastErr,
  };
}

/**
 * Mandatory IN-BROWSER exit IP & country gate run directly inside the browser engine
 * (both Chromium and Obscura) immediately BEFORE loading any target URL.
 * Guarantees zero Bangladesh (BD), zero direct-IP, and zero out-of-allowlist impressions
 * even if a sticky proxy session rotates between pre-flight and browser launch.
 */
async function verifyInBrowserExit(
  page: Page,
  allowedCountries: Set<string>,
  timeoutMs = 14_000
): Promise<{
  ok: boolean;
  exitIp: string | null;
  exitCountry: string | null;
  blockedGeo?: boolean;
  error?: string;
}> {
  const endpoints = [
    { url: 'https://api.country.is/', timeout: timeoutMs },
    { url: 'https://ipwho.is/', timeout: Math.min(timeoutMs, 10_000) },
  ] as const;
  let lastErr = 'In-browser exit IP check failed';

  for (const endpoint of endpoints) {
    try {
      await page.goto(endpoint.url, {
        waitUntil: 'domcontentloaded',
        timeout: endpoint.timeout,
      });
      const rawText = await page.evaluate(() => (document.body?.innerText || '').trim());
      if (!rawText) {
        lastErr = 'Empty response from in-browser geo check';
        continue;
      }
      const parsed = JSON.parse(rawText) as Record<string, unknown>;
      if (parsed.success === false) {
        lastErr = typeof parsed.message === 'string' ? parsed.message : 'Geo check unsuccessful';
        continue;
      }
      const exitIp = typeof parsed.ip === 'string' ? parsed.ip.trim().slice(0, 64) : null;
      const rawCountry =
        typeof parsed.country_code === 'string'
          ? parsed.country_code
          : typeof parsed.country === 'string' && parsed.country.length <= 3
            ? parsed.country
            : null;
      const exitCountry = rawCountry ? rawCountry.trim().toUpperCase().slice(0, 8) : null;

      if (!exitIp || !exitCountry) {
        lastErr = 'Missing IP or country code in in-browser geo check';
        continue;
      }
      if (exitCountry === 'BD' || exitCountry === 'BGD') {
        return {
          ok: false,
          exitIp,
          exitCountry,
          blockedGeo: true,
          error: `HARD_BLOCK_GEO: Detected disallowed exit country ${exitCountry} (${exitIp}) inside browser.`,
        };
      }
      if (exitCountry === 'XX' || !allowedCountries.has(exitCountry)) {
        return {
          ok: false,
          exitIp,
          exitCountry,
          blockedGeo: true,
          error: `HARD_BLOCK_GEO: Exit country ${exitCountry} (${exitIp}) is outside the allowed proxy pool.`,
        };
      }
      return { ok: true, exitIp, exitCountry };
    } catch (err) {
      lastErr = err instanceof Error ? err.message : String(err);
      // Do not keep trying if proxy connection itself is broken
      if (/ERR_PROXY_CONNECTION_FAILED|ERR_TUNNEL_CONNECTION_FAILED/i.test(lastErr)) {
        return { ok: false, exitIp: null, exitCountry: null, error: lastErr };
      }
    }
  }

  return {
    ok: false,
    exitIp: null,
    exitCountry: null,
    error: `GEO_CHECK_TIMEOUT: ${lastErr}`,
  };
}

export interface BrowserVisitResult {
  status: 'success' | 'failed';
  engineUsed: 'chromium' | 'obscura-unblocked';
  httpStatus: number;
  latencyMs: number;
  exitIp: string | null;
  exitCountry: string | null;
  exitCity: string | null;
  exitIsp: string | null;
  finalUrl: string;
  deviceLabel: string;
  userAgent: string;
  bytesUsed?: number;
  error?: string;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function readContainerMemoryMb(): number | null {
  try {
    if (fs.existsSync('/sys/fs/cgroup/memory.current')) {
      const bytes = Number(fs.readFileSync('/sys/fs/cgroup/memory.current', 'utf8').trim());
      if (Number.isFinite(bytes) && bytes > 0) return Math.round(bytes / (1024 * 1024));
    }
    if (fs.existsSync('/sys/fs/cgroup/memory/memory.usage_in_bytes')) {
      const bytes = Number(
        fs.readFileSync('/sys/fs/cgroup/memory/memory.usage_in_bytes', 'utf8').trim()
      );
      if (Number.isFinite(bytes) && bytes > 0) return Math.round(bytes / (1024 * 1024));
    }
  } catch {
    // Ignore non-cgroup hosts
  }
  return null;
}

async function closeBrowserSafely(browser: Browser | null): Promise<void> {
  if (!browser) return;
  const proc = browser.process();
  try {
    await Promise.race([browser.close().catch(() => {}), sleep(2500)]);
  } catch {
    // Ignore close errors
  }
  if (proc && proc.exitCode === null && !proc.killed) {
    try {
      proc.kill('SIGKILL');
      await sleep(300);
    } catch {
      // Ignore already exited child
    }
  }
}

let cachedChromiumPathPromise: Promise<string> | null = null;

async function resolveChromiumExecutablePath(): Promise<string> {
  const customEnv = process.env.CHROME_EXECUTABLE_PATH?.trim();
  if (customEnv && fs.existsSync(customEnv)) {
    return customEnv;
  }
  if (!cachedChromiumPathPromise) {
    cachedChromiumPathPromise = chromium.executablePath().catch((err) => {
      cachedChromiumPathPromise = null;
      throw err;
    });
  }
  return cachedChromiumPathPromise;
}

export async function warmChromiumRuntime(): Promise<void> {
  try {
    const exe = await resolveChromiumExecutablePath();
    console.log(`[visit] Real Headless Chrome ready at ${exe}`);
  } catch (err) {
    console.warn(
      '[visit] Chromium warmup failed (Obscura ad-unblocked fallback active):',
      err instanceof Error ? err.message : err
    );
  }
}

async function applyPageFingerprint(
  page: Page,
  fp: FingerprintPreset,
  languages: string[],
  timezone: string,
  proxyCfg: ResolvedProxyConfig
): Promise<void> {
  if (proxyCfg.username || proxyCfg.password) {
    await page.authenticate({
      username: proxyCfg.username,
      password: proxyCfg.password,
    });
  }

  await page.emulateTimezone(timezone).catch(() => {});

  await page.setViewport({
    width: fp.width,
    height: fp.height,
    deviceScaleFactor: fp.deviceScaleFactor,
    isMobile: fp.isMobile,
    hasTouch: fp.hasTouch,
  });

  const acceptLanguage = `${languages[0] || 'en-US'},${languages[1] || 'en'};q=0.9`;
  try {
    const cdp = await page.createCDPSession();
    await cdp.send('Emulation.setUserAgentOverride', {
      userAgent: fp.userAgent,
      acceptLanguage,
      platform: fp.platform,
      userAgentMetadata: {
        brands: [
          { brand: 'Chromium', version: fp.chromeMajor },
          { brand: 'Google Chrome', version: fp.chromeMajor },
          { brand: 'Not:A-Brand', version: '24' },
        ],
        fullVersionList: [
          { brand: 'Chromium', version: fp.chromeFull },
          { brand: 'Google Chrome', version: fp.chromeFull },
          { brand: 'Not:A-Brand', version: '24.0.0.0' },
        ],
        platform: fp.chPlatform,
        platformVersion: fp.chPlatformVersion,
        architecture: fp.isMobile ? '' : 'x86',
        model: fp.chModel,
        mobile: fp.isMobile,
        bitness: '64',
        wow64: false,
      },
    });
  } catch {
    await page.setUserAgent(fp.userAgent).catch(() => {});
  }

  try {
    await page.evaluateOnNewDocument(
      (meta: {
        platform: string;
        maxTouchPoints: number;
        languages: string[];
        width: number;
        height: number;
        dpr: number;
        hc: number;
        dm: number;
        isMobile: boolean;
        glVendor: string;
        glRenderer: string;
      }) => {
        try {
          Object.defineProperty(Navigator.prototype, 'webdriver', {
            get: () => false,
            configurable: true,
          });
          Object.defineProperty(navigator, 'platform', {
            get: () => meta.platform,
            configurable: true,
          });
          Object.defineProperty(navigator, 'maxTouchPoints', {
            get: () => meta.maxTouchPoints,
            configurable: true,
          });
          Object.defineProperty(navigator, 'languages', {
            get: () => meta.languages,
            configurable: true,
          });
          Object.defineProperty(navigator, 'language', {
            get: () => meta.languages[0] || 'en-US',
            configurable: true,
          });
          Object.defineProperty(navigator, 'hardwareConcurrency', {
            get: () => meta.hc,
            configurable: true,
          });
          Object.defineProperty(navigator, 'deviceMemory', {
            get: () => meta.dm,
            configurable: true,
          });
          Object.defineProperty(screen, 'width', {
            get: () => meta.width,
            configurable: true,
          });
          Object.defineProperty(screen, 'height', {
            get: () => meta.height,
            configurable: true,
          });
          Object.defineProperty(screen, 'availWidth', {
            get: () => meta.width,
            configurable: true,
          });
          Object.defineProperty(screen, 'availHeight', {
            get: () => meta.height,
            configurable: true,
          });
          Object.defineProperty(window, 'devicePixelRatio', {
            get: () => meta.dpr,
            configurable: true,
          });

          // Provide realistic window.chrome object absent in chrome-headless-shell
          const winAny = window as unknown as Record<string, unknown>;
          if (!winAny.chrome) {
            winAny.chrome = {
              app: { isInstalled: false },
              runtime: {},
              csi: () => ({}),
              loadTimes: () => ({}),
            };
          }

          // Realistic Chrome Desktop PDF plugins (Mobile Chrome naturally has 0 plugins)
          if (!meta.isMobile && navigator.plugins.length === 0) {
            const pdfNames = [
              'PDF Viewer',
              'Chrome PDF Viewer',
              'Chromium PDF Viewer',
              'Microsoft Edge PDF Viewer',
              'WebKit built-in PDF',
            ];
            const fakePlugins = pdfNames.map((name) => ({
              name,
              filename: 'internal-pdf-viewer',
              description: 'Portable Document Format',
              length: 2,
            }));
            Object.defineProperty(fakePlugins, 'item', {
              value: (idx: number) => fakePlugins[idx] ?? null,
            });
            Object.defineProperty(fakePlugins, 'namedItem', {
              value: (name: string) => fakePlugins.find((p) => p.name === name) ?? null,
            });
            Object.defineProperty(navigator, 'plugins', {
              get: () => fakePlugins,
              configurable: true,
            });
            const fakeMimes = [
              { type: 'application/pdf', suffixes: 'pdf', description: 'Portable Document Format' },
              { type: 'text/pdf', suffixes: 'pdf', description: 'Portable Document Format' },
            ];
            Object.defineProperty(navigator, 'mimeTypes', {
              get: () => fakeMimes,
              configurable: true,
            });
          }

          // Override SwiftShader headless WebGL strings with realistic GPU matched to device preset
          const patchWebGL = (proto: Record<string, unknown> | undefined) => {
            if (!proto || typeof proto.getParameter !== 'function') return;
            const origGetParam = proto.getParameter as (pname: number) => unknown;
            proto.getParameter = function (pname: number) {
              if (pname === 37445) return meta.glVendor;
              if (pname === 37446) return meta.glRenderer;
              return origGetParam.call(this, pname);
            };
          };
          if (typeof WebGLRenderingContext !== 'undefined') {
            patchWebGL(WebGLRenderingContext.prototype as unknown as Record<string, unknown>);
          }
          if (typeof WebGL2RenderingContext !== 'undefined') {
            patchWebGL(WebGL2RenderingContext.prototype as unknown as Record<string, unknown>);
          }

          // Clean navigator.connection hint
          if (!(navigator as unknown as Record<string, unknown>).connection) {
            Object.defineProperty(navigator, 'connection', {
              get: () => ({
                effectiveType: '4g',
                rtt: 50,
                downlink: 10,
                saveData: false,
              }),
              configurable: true,
            });
          }
        } catch {
          // Ignore non-configurable hosts safely
        }
      },
      {
        platform: fp.platform,
        maxTouchPoints: fp.maxTouchPoints,
        languages,
        width: fp.width,
        height: fp.height,
        dpr: fp.deviceScaleFactor,
        hc: fp.hardwareConcurrency,
        dm: fp.deviceMemory,
        isMobile: fp.isMobile,
        glVendor: fp.glVendor,
        glRenderer: fp.glRenderer,
      }
    );
  } catch {
    // Non-fatal if target page restricts early hook
  }
}

async function runChromiumVisit(
  targetUrl: string,
  countryCode: string,
  fp: FingerprintPreset,
  proxyCfg: ResolvedProxyConfig,
  verifiedExit: VerifiedProxyExit,
  allowedCountries: Set<string>
): Promise<BrowserVisitResult> {
  const started = Date.now();
  const languages = getLanguagesForCountry(countryCode);
  const timezone = getTimezoneForCountry(countryCode);
  let browser: Browser | null = null;

  const exePath = await resolveChromiumExecutablePath();
  const baseArgs = chromium.args.filter((a) => a !== '--disable-web-security');
  const userDataDir = path.join(
    os.tmpdir(),
    `ir-chrome-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`
  );
  let onTargetCreated: ((target: Target) => Promise<void>) | null = null;

  let watchdogTimer: NodeJS.Timeout | null = null;
  try {
    browser = await puppeteer.launch({
      executablePath: exePath,
      headless: 'shell',
      userDataDir,
      protocolTimeout: 45_000,
      args: [
        ...baseArgs,
        `--proxy-server=${proxyCfg.proxyServerArg}`,
        // Exclude BOTH localhost AND proxyHost so Chromium connects to the proxy without DNS leaks
        `--host-resolver-rules=MAP * ~NOTFOUND , EXCLUDE 127.0.0.1 , EXCLUDE ${proxyCfg.proxyHost}`,
        '--webrtc-ip-handling-policy=disable_non_proxied_udp',
        '--force-webrtc-ip-handling-policy',
        '--disable-blink-features=AutomationControlled',
        '--renderer-process-limit=1',
        '--disable-dev-shm-usage',
        '--disable-background-networking',
        '--disable-default-apps',
        '--disable-sync',
        '--disable-translate',
        '--metrics-recording-only',
        '--mute-audio',
        '--disk-cache-size=8388608',
        '--media-cache-size=4194304',
        '--no-first-run',
        '--js-flags=--max-old-space-size=72',
      ],
    });

    // Hard 55s watchdog prevents a stalled residential peer from hanging Chrome for minutes
    const watchdogPromise = new Promise<never>((_, reject) => {
      watchdogTimer = setTimeout(() => {
        void closeBrowserSafely(browser);
        reject(new Error('CHROME_WATCHDOG_TIMEOUT: Chromium visit exceeded 55s limit.'));
      }, 55_000);
    });

    const executeVisit = async (): Promise<BrowserVisitResult> => {
      let totalEncodedBytes = 0;
      const attachByteTracker = async (p: Page) => {
        try {
          const client = await p.createCDPSession();
          await client.send('Network.enable');
          client.on('Network.loadingFinished', (evt: { encodedDataLength?: number }) => {
            if (typeof evt.encodedDataLength === 'number' && evt.encodedDataLength > 0) {
              totalEncodedBytes += evt.encodedDataLength;
            }
          });
        } catch {
          // ignore CDP session errors on short-lived/closed tabs
        }
      };

      // Ensure ad popunders/popups authenticate cleanly, match timezone, & don't accumulate extra tabs beyond 1 popup.
      onTargetCreated = async (target: Target) => {
        if (target.type() !== 'page') return;
        try {
          const popupPage = await target.page();
          if (!popupPage) return;
          const pages = await browser!.pages().catch(() => []);
          if (pages.length > 2) {
            await popupPage.close().catch(() => {});
            return;
          }
          if (proxyCfg.username || proxyCfg.password) {
            await popupPage
              .authenticate({ username: proxyCfg.username, password: proxyCfg.password })
              .catch(() => {});
          }
          await popupPage.emulateTimezone(timezone).catch(() => {});
          await attachByteTracker(popupPage);
        } catch {
          // ignore popup lifecycle noise
        }
      };
      browser!.on('targetcreated', onTargetCreated);

      const page = await browser!.newPage();
      await applyPageFingerprint(page, fp, languages, timezone, proxyCfg);
      await attachByteTracker(page);

      // Mandatory in-browser non-BD exit verification BEFORE touching targetUrl
      const inBrowserExit = await verifyInBrowserExit(page, allowedCountries, 14_000);
      if (!inBrowserExit.ok || !inBrowserExit.exitIp || !inBrowserExit.exitCountry) {
        throw new Error(
          inBrowserExit.error || 'GEO_CHECK_TIMEOUT: In-browser Chromium exit verification failed.'
        );
      }

      const actualExitIp = inBrowserExit.exitIp;
      const actualExitCountry = inBrowserExit.exitCountry;
      if (actualExitCountry !== countryCode) {
        await page.emulateTimezone(getTimezoneForCountry(actualExitCountry)).catch(() => {});
      }

      // Track main-frame HTTP status in case full `load` waits on a heavy trailing ad asset.
      let lastMainStatus = 0;
      let hasMainNavigated = false;
      const onResponse = (res: HTTPResponse) => {
        try {
          if (res.frame() === page.mainFrame()) {
            const st = res.status();
            if (st > 0) {
              lastMainStatus = st;
              hasMainNavigated = true;
            }
          }
        } catch {
          // ignore detached frame access
        }
      };
      page.on('response', onResponse);

      let response = null;
      let loadTimedOut = false;
      try {
        response = await page.goto(targetUrl, {
          waitUntil: 'load',
          timeout: 28_000,
          referer: '',
        });
      } catch (navErr) {
        const msg = navErr instanceof Error ? navErr.message : String(navErr);
        const currentUrl = page.url();
        const loadedIntoPage =
          hasMainNavigated || (Boolean(currentUrl) && !currentUrl.startsWith('about:blank') && !currentUrl.includes('api.country.is') && !currentUrl.includes('ipwho.is'));
        if (loadedIntoPage && /timeout/i.test(msg)) {
          // Page already navigated; avoid re-navigating from scratch for 15s and let open page finish.
          loadTimedOut = true;
        } else {
          throw navErr;
        }
      } finally {
        page.off('response', onResponse);
      }

      // Real JS execution settle + redirect-chain wait + natural scrolling dwell
      // so Adsterra Smartlink redirects and impression beacons finish firing.
      const urlAfterLoad = page.url();
      await sleep((loadTimedOut ? 4500 : 3200) + Math.floor(Math.random() * 1400));
      try {
        const urlAfterWait = page.url();
        if (urlAfterWait && urlAfterWait !== urlAfterLoad) {
          // Smartlink redirected to an advertiser landing page; let its ad pixel finish loading.
          await sleep(2200 + Math.floor(Math.random() * 1000));
        }
      } catch {
        // ignore detached page url check
      }
      const scrollCount = 2 + Math.floor(Math.random() * 2);
      for (let i = 0; i < scrollCount; i += 1) {
        await page
          .evaluate(() => window.scrollBy(0, 180 + Math.random() * 360))
          .catch(() => {});
        await sleep(650 + Math.floor(Math.random() * 750));
      }

      const finalUrl = page.url();
      const httpStatus = response?.status() ?? lastMainStatus;

      return {
        status: httpStatus >= 200 && httpStatus < 400 ? 'success' : 'failed',
        engineUsed: 'chromium',
        httpStatus,
        latencyMs: Date.now() - started,
        exitIp: actualExitIp,
        exitCountry: actualExitCountry,
        exitCity: actualExitIp === verifiedExit.exitIp ? verifiedExit.exitCity : null,
        exitIsp: actualExitIp === verifiedExit.exitIp ? verifiedExit.exitIsp : null,
        finalUrl,
        deviceLabel: fp.label,
        userAgent: fp.userAgent,
        bytesUsed: Math.round(totalEncodedBytes),
      };
    };

    return await Promise.race([executeVisit(), watchdogPromise]);
  } finally {
    if (watchdogTimer) {
      clearTimeout(watchdogTimer);
      watchdogTimer = null;
    }
    if (browser && onTargetCreated) {
      browser.off('targetcreated', onTargetCreated);
    }
    await closeBrowserSafely(browser);
    await fs.promises.rm(userDataDir, { recursive: true, force: true }).catch(() => {});
  }
}

async function runObscuraFallbackVisit(
  targetUrl: string,
  countryCode: string,
  fp: FingerprintPreset,
  proxyCfg: ResolvedProxyConfig,
  verifiedExit: VerifiedProxyExit,
  allowedCountries: Set<string>
): Promise<BrowserVisitResult> {
  const started = Date.now();
  let languages = getLanguagesForCountry(countryCode);
  let obscura: ObscuraServer | null = null;
  let browser: Browser | null = null;

  try {
    // IMPORTANT: stealth: false disables Obscura's built-in blocklist.rs so NO ad/tracker script is blocked,
    // while preserving webdriver: false, real JS execution, proxy routing, and custom device fingerprint.
    obscura = await loadObscura({
      stealth: false,
      proxy: proxyCfg.fullProxyUrl,
      workers: 1,
      startupTimeoutMs: 20_000,
      extraArgs: ['--user-agent', fp.userAgent, '--max-connections', '2', '--quiet'],
    });

    browser = await puppeteer.connect({
      browserWSEndpoint: obscura.wsEndpoint,
    });

    const page: Page = await browser.newPage();
    await page.setViewport({
      width: fp.width,
      height: fp.height,
      deviceScaleFactor: fp.deviceScaleFactor,
      isMobile: fp.isMobile,
      hasTouch: fp.hasTouch,
    });

    // Mandatory in-browser non-BD exit verification INSIDE Obscura BEFORE touching targetUrl
    const inBrowserExit = await verifyInBrowserExit(page, allowedCountries, 14_000);
    if (!inBrowserExit.ok || !inBrowserExit.exitIp || !inBrowserExit.exitCountry) {
      console.warn(
        `[visit] Obscura blocked visit: ${inBrowserExit.error || 'in-browser geo check failed'}`
      );
      return {
        status: 'failed',
        engineUsed: 'obscura-unblocked',
        httpStatus: 0,
        latencyMs: Date.now() - started,
        exitIp: inBrowserExit.exitIp,
        exitCountry: inBrowserExit.exitCountry,
        exitCity: null,
        exitIsp: null,
        finalUrl: targetUrl,
        deviceLabel: fp.label,
        userAgent: fp.userAgent,
        error: inBrowserExit.error || 'HARD_BLOCK_GEO: Obscura exit check failed.',
      };
    }

    const actualExitIp = inBrowserExit.exitIp;
    const actualExitCountry = inBrowserExit.exitCountry;
    languages = getLanguagesForCountry(actualExitCountry);
    const acceptLanguage = `${languages[0] || 'en-US'},${languages[1] || 'en'};q=0.9`;
    await page.setExtraHTTPHeaders({ 'Accept-Language': acceptLanguage }).catch(() => {});

    try {
      await page.evaluateOnNewDocument(
        (meta: {
          platform: string;
          maxTouchPoints: number;
          languages: string[];
          width: number;
          height: number;
          dpr: number;
          hc: number;
          dm: number;
        }) => {
          try {
            Object.defineProperty(navigator, 'platform', {
              get: () => meta.platform,
              configurable: true,
            });
            Object.defineProperty(navigator, 'maxTouchPoints', {
              get: () => meta.maxTouchPoints,
              configurable: true,
            });
            Object.defineProperty(navigator, 'languages', {
              get: () => meta.languages,
              configurable: true,
            });
            Object.defineProperty(navigator, 'language', {
              get: () => meta.languages[0] || 'en-US',
              configurable: true,
            });
            Object.defineProperty(navigator, 'hardwareConcurrency', {
              get: () => meta.hc,
              configurable: true,
            });
            Object.defineProperty(navigator, 'deviceMemory', {
              get: () => meta.dm,
              configurable: true,
            });
            Object.defineProperty(screen, 'width', {
              get: () => meta.width,
              configurable: true,
            });
            Object.defineProperty(screen, 'height', {
              get: () => meta.height,
              configurable: true,
            });
            Object.defineProperty(screen, 'availWidth', {
              get: () => meta.width,
              configurable: true,
            });
            Object.defineProperty(screen, 'availHeight', {
              get: () => meta.height,
              configurable: true,
            });
            Object.defineProperty(window, 'devicePixelRatio', {
              get: () => meta.dpr,
              configurable: true,
            });
          } catch {
            // Ignore non-configurable hosts safely
          }
        },
        {
          platform: fp.platform,
          maxTouchPoints: fp.maxTouchPoints,
          languages,
          width: fp.width,
          height: fp.height,
          dpr: fp.deviceScaleFactor,
          hc: fp.hardwareConcurrency,
          dm: fp.deviceMemory,
        }
      );
    } catch {
      // Non-fatal
    }

    let response = null;
    try {
      response = await page.goto(targetUrl, {
        waitUntil: 'load',
        timeout: 28_000,
        referer: '',
      });
    } catch {
      response = await page.goto(targetUrl, {
        waitUntil: 'domcontentloaded',
        timeout: 15_000,
        referer: '',
      });
    }

    await sleep(1800 + Math.floor(Math.random() * 1200));
    const scrollCount = 2 + Math.floor(Math.random() * 3);
    for (let i = 0; i < scrollCount; i += 1) {
      await page
        .evaluate(() => window.scrollBy(0, 180 + Math.random() * 360))
        .catch(() => {});
      await sleep(550 + Math.floor(Math.random() * 750));
    }

    const finalUrl = page.url();
    const httpStatus = response?.status() ?? 0;

    return {
      status: httpStatus >= 200 && httpStatus < 400 ? 'success' : 'failed',
      engineUsed: 'obscura-unblocked',
      httpStatus,
      latencyMs: Date.now() - started,
      exitIp: actualExitIp,
      exitCountry: actualExitCountry,
      exitCity: actualExitIp === verifiedExit.exitIp ? verifiedExit.exitCity : null,
      exitIsp: actualExitIp === verifiedExit.exitIp ? verifiedExit.exitIsp : null,
      finalUrl,
      deviceLabel: fp.label,
      userAgent: fp.userAgent,
    };
  } catch (err) {
    return {
      status: 'failed',
      engineUsed: 'obscura-unblocked',
      httpStatus: 0,
      latencyMs: Date.now() - started,
      exitIp: null,
      exitCountry: null,
      exitCity: null,
      exitIsp: null,
      finalUrl: targetUrl,
      deviceLabel: fp.label,
      userAgent: fp.userAgent,
      error: err instanceof Error ? err.message : 'Obscura fallback visit failed.',
    };
  } finally {
    try {
      if (browser) await Promise.race([browser.disconnect().catch(() => {}), sleep(1500)]);
    } catch {
      // ignore disconnect errors
    }
    try {
      if (obscura) await Promise.race([obscura.close().catch(() => {}), sleep(2500)]);
    } catch {
      // ignore close errors
    }
  }
}

/**
 * Visit a target URL through Real Headless Chrome (@sparticuz/chromium) with:
 *  - Genuine Chrome BoringSSL TLS (JA3/JA4 + HTTP/2 Akamai fingerprint)
 *  - ZERO ad blocking (no blocklist.rs) so all ad scripts/redirects/pixels load
 *  - Residential proxy dynamically routed to requested countryCode
 *  - Synchronized Desktop / Mobile fingerprint + Client Hints + Timezone
 *  - Automatic Obscura (stealth: false, ad-unblocked) fallback if Chromium fails to start
 *
 * Strictly serialized (MAX_CONCURRENT = 1 by default) for Render 512MB RAM stability.
 */
export async function visitWithFreshIdentity(
  targetUrl: string,
  countryCode: string = 'US',
  deviceProfile: DeviceProfileOption = 'mixed'
): Promise<BrowserVisitResult> {
  const fp = pickFingerprint(deviceProfile);
  return withLimit(async () => {
    const allowedCountries = getAllowedProxyCountrySet();
    let initialCountry = normalizeCountryForProxy(countryCode).toUpperCase();
    if (!allowedCountries.has(initialCountry) || initialCountry === 'BD') {
      initialCountry = pickTier1BgFallbacks('', 1)[0] || 'US';
    }
    const candidateCountries: string[] = [
      initialCountry,
      ...pickTier1BgFallbacks(initialCountry, 2),
    ];

    let proxyCfg: ResolvedProxyConfig | null = null;
    let verifiedExit: VerifiedProxyExit | null = null;
    let effectiveCountry = initialCountry;

    for (const candidate of candidateCountries) {
      let attemptCfg: ResolvedProxyConfig;
      try {
        attemptCfg = buildProxyConfigForCountry(candidate);
      } catch (err) {
        return {
          status: 'failed',
          engineUsed: 'chromium',
          httpStatus: 0,
          latencyMs: 0,
          exitIp: null,
          exitCountry: null,
          exitCity: null,
          exitIsp: null,
          finalUrl: targetUrl,
          deviceLabel: fp.label,
          userAgent: fp.userAgent,
          error: err instanceof Error ? err.message : 'Proxy config missing.',
        };
      }

      const check = await verifyStickyProxyExit(attemptCfg);
      const exitIso = (check.exitCountry || '').toUpperCase();

      if (
        !check.ok ||
        !check.exitIp ||
        !exitIso ||
        exitIso === 'BD' ||
        exitIso === 'XX' ||
        !allowedCountries.has(exitIso)
      ) {
        console.warn(
          `[visit] Pre-flight rejected candidate=${candidate} exit=${exitIso || 'NONE'} ip=${check.exitIp || 'none'} reason=${check.error || 'disallowed_geo'}`
        );
        continue;
      }

      // Enforce exact requested country match (prevents small pools like MM/DJ falling back to random countries)
      if (exitIso !== candidate) {
        console.warn(
          `[visit] Pre-flight mismatch req=${candidate} got=${exitIso}; retrying Bulgaria/Tier-1 pool...`
        );
        continue;
      }

      proxyCfg = attemptCfg;
      verifiedExit = check;
      effectiveCountry = exitIso;
      break;
    }

    if (!proxyCfg || !verifiedExit) {
      return {
        status: 'failed',
        engineUsed: 'chromium',
        httpStatus: 0,
        latencyMs: 0,
        exitIp: null,
        exitCountry: null,
        exitCity: null,
        exitIsp: null,
        finalUrl: targetUrl,
        deviceLabel: fp.label,
        userAgent: fp.userAgent,
        error: 'Blocked visit: failed strict proxy-country exit verification.',
      };
    }

    let fallbackTriggerError = '';
    const attemptTargets: Array<{ cfg: ResolvedProxyConfig; exit: VerifiedProxyExit; iso: string }> = [
      { cfg: proxyCfg, exit: verifiedExit, iso: effectiveCountry },
    ];

    for (let attemptIdx = 0; attemptIdx < 2; attemptIdx += 1) {
      const current = attemptTargets[attemptIdx];
      if (!current) {
        // Build a fresh fast Bulgaria / Tier-1 sticky session for Chrome retry
        const retryPool = pickTier1BgFallbacks(effectiveCountry, 2);
        let foundRetry = false;
        for (const retryIso of retryPool) {
          const retryCfg = buildProxyConfigForCountry(retryIso);
          const retryCheck = await verifyStickyProxyExit(retryCfg);
          const rIso = (retryCheck.exitCountry || '').toUpperCase();
          if (
            retryCheck.ok &&
            retryCheck.exitIp &&
            rIso &&
            rIso !== 'BD' &&
            rIso !== 'XX' &&
            allowedCountries.has(rIso)
          ) {
            attemptTargets.push({ cfg: retryCfg, exit: retryCheck, iso: rIso });
            proxyCfg = retryCfg;
            verifiedExit = retryCheck;
            effectiveCountry = rIso;
            foundRetry = true;
            break;
          }
        }
        if (!foundRetry) break;
      }

      const activeAttempt = attemptTargets[attemptIdx];
      try {
        const chromeRes = await runChromiumVisit(
          targetUrl,
          activeAttempt.iso,
          fp,
          activeAttempt.cfg,
          activeAttempt.exit,
          allowedCountries
        );
        if (chromeRes.status === 'success') {
          return chromeRes;
        }
        if (chromeRes.httpStatus > 0) {
          return chromeRes;
        }
        fallbackTriggerError = 'Chromium returned httpStatus=0';
        if (attemptIdx === 0) {
          console.warn(
            `[visit] Chromium attempt 1 returned httpStatus=0 (req=${activeAttempt.iso}); retrying Chrome on fresh BG/Tier-1 peer...`
          );
          await sleep(400);
          continue;
        }
        console.warn('[visit] Chromium returned httpStatus=0 after retry; falling back to unblocked Obscura...');
      } catch (err) {
        const errMsg = err instanceof Error ? err.message : String(err);
        fallbackTriggerError = errMsg;
        if (errMsg.includes('HARD_BLOCK_GEO')) {
          console.warn(`[visit] Blocked visit before target load (no retry/fallback): ${errMsg}`);
          return {
            status: 'failed',
            engineUsed: 'chromium',
            httpStatus: 0,
            latencyMs: 0,
            exitIp: null,
            exitCountry: null,
            exitCity: null,
            exitIsp: null,
            finalUrl: targetUrl,
            deviceLabel: fp.label,
            userAgent: fp.userAgent,
            error: errMsg,
          };
        }
        if (attemptIdx === 0) {
          console.warn(
            `[visit] Chromium attempt 1 failed (${errMsg.slice(0, 110)}); retrying Chrome on fresh BG/Tier-1 peer...`
          );
          await sleep(400);
          continue;
        }
        console.warn(
          '[visit] Chromium execution failed after retry, falling back to unblocked Obscura:',
          errMsg
        );
      }
    }

    await sleep(500);
    let memMb = readContainerMemoryMb();
    if (memMb !== null && memMb > 395) {
      await sleep(1500);
      memMb = readContainerMemoryMb();
      if (memMb !== null && memMb > 420) {
        console.warn(
          `[visit] Skipping Obscura fallback under high memory (${memMb} MiB) to prevent OOM.`
        );
        return {
          status: 'failed',
          engineUsed: 'chromium',
          httpStatus: 0,
          latencyMs: 0,
          exitIp: verifiedExit.exitIp,
          exitCountry: verifiedExit.exitCountry,
          exitCity: verifiedExit.exitCity,
          exitIsp: verifiedExit.exitIsp,
          finalUrl: targetUrl,
          deviceLabel: fp.label,
          userAgent: fp.userAgent,
          error: `Skipped fallback under high container RAM (${memMb} MiB).`,
        };
      }
    }

    // If Chromium timed out or lost the proxy peer, rotate to a fresh sticky session
    // instead of reusing a dead peer (in-browser non-BD verification still runs inside Obscura).
    const fallbackProxyCfg =
      /ERR_TIMED_OUT|ERR_PROXY_CONNECTION_FAILED|ERR_TUNNEL_CONNECTION_FAILED|timeout/i.test(
        fallbackTriggerError
      )
        ? buildProxyConfigForCountry(effectiveCountry)
        : proxyCfg;

    return runObscuraFallbackVisit(
      targetUrl,
      effectiveCountry,
      fp,
      fallbackProxyCfg,
      verifiedExit,
      allowedCountries
    );
  });
}
