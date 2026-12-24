import { createRequire } from 'node:module';
import puppeteer, { type Browser, type Page } from 'puppeteer-core';

/**
 * Obscura-node has no bundled TypeScript types yet, so we load it with
 * createRequire and cast the small surface we use.
 */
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

// Strictly cap to 1 concurrent Obscura browser by default so 512MB Render free plan never OOMs.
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
  width: number;
  height: number;
  deviceScaleFactor: number;
  isMobile: boolean;
  hasTouch: boolean;
  maxTouchPoints: number;
}

const DESKTOP_FINGERPRINTS: readonly FingerprintPreset[] = [
  {
    kind: 'desktop',
    label: 'Windows Chrome 126',
    userAgent:
      'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36',
    platform: 'Win32',
    width: 1366,
    height: 768,
    deviceScaleFactor: 1,
    isMobile: false,
    hasTouch: false,
    maxTouchPoints: 0,
  },
  {
    kind: 'desktop',
    label: 'Windows Chrome 128',
    userAgent:
      'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/128.0.0.0 Safari/537.36',
    platform: 'Win32',
    width: 1536,
    height: 864,
    deviceScaleFactor: 1,
    isMobile: false,
    hasTouch: false,
    maxTouchPoints: 0,
  },
  {
    kind: 'desktop',
    label: 'macOS Chrome 125',
    userAgent:
      'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/125.0.0.0 Safari/537.36',
    platform: 'MacIntel',
    width: 1440,
    height: 900,
    deviceScaleFactor: 2,
    isMobile: false,
    hasTouch: false,
    maxTouchPoints: 0,
  },
  {
    kind: 'desktop',
    label: 'Windows Edge 126',
    userAgent:
      'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36 Edg/126.0.0.0',
    platform: 'Win32',
    width: 1920,
    height: 1080,
    deviceScaleFactor: 1,
    isMobile: false,
    hasTouch: false,
    maxTouchPoints: 0,
  },
];

const MOBILE_FINGERPRINTS: readonly FingerprintPreset[] = [
  {
    kind: 'mobile',
    label: 'Android Pixel 8 Chrome',
    userAgent:
      'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.6478.122 Mobile Safari/537.36',
    platform: 'Linux armv8l',
    width: 412,
    height: 915,
    deviceScaleFactor: 2,
    isMobile: true,
    hasTouch: true,
    maxTouchPoints: 5,
  },
  {
    kind: 'mobile',
    label: 'Samsung Galaxy S24 Chrome',
    userAgent:
      'Mozilla/5.0 (Linux; Android 14; SM-S921B) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/125.0.6422.165 Mobile Safari/537.36',
    platform: 'Linux armv8l',
    width: 384,
    height: 854,
    deviceScaleFactor: 3,
    isMobile: true,
    hasTouch: true,
    maxTouchPoints: 5,
  },
  {
    kind: 'mobile',
    label: 'iPhone 15 Safari',
    userAgent:
      'Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Mobile/15E148 Safari/604.1',
    platform: 'iPhone',
    width: 393,
    height: 852,
    deviceScaleFactor: 3,
    isMobile: true,
    hasTouch: true,
    maxTouchPoints: 5,
  },
  {
    kind: 'mobile',
    label: 'Redmi Note 13 Chrome',
    userAgent:
      'Mozilla/5.0 (Linux; Android 13; 2312DRAABG) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.6367.179 Mobile Safari/537.36',
    platform: 'Linux armv8l',
    width: 393,
    height: 873,
    deviceScaleFactor: 2,
    isMobile: true,
    hasTouch: true,
    maxTouchPoints: 5,
  },
];

function pickFingerprint(profile: DeviceProfileOption = 'mixed'): FingerprintPreset {
  const pool =
    profile === 'mobile'
      ? MOBILE_FINGERPRINTS
      : profile === 'desktop'
        ? DESKTOP_FINGERPRINTS
        : Math.random() < 0.5
          ? MOBILE_FINGERPRINTS
          : DESKTOP_FINGERPRINTS;
  const chosen = pool[Math.floor(Math.random() * pool.length)];
  const jitterW = Math.floor(Math.random() * 12) - 6;
  const jitterH = Math.floor(Math.random() * 16) - 8;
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
  if (iso === 'JP') return ['ja-JP', 'ja', 'en-US'];
  if (iso === 'BR') return ['pt-BR', 'pt', 'en-US'];
  return ['en-US', 'en'];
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

function normalizeCountryForProxy(raw: string): string {
  const upper = raw.trim().toUpperCase();
  if (upper === 'UK') return 'gb';
  if (upper === 'UAE') return 'ae';
  if (/^[A-Z]{2}$/.test(upper)) return upper.toLowerCase();
  return 'us';
}

function buildProxyUrlForCountry(countryCode: string): string {
  const { host, port, username, password } = getProxyCredentials();
  if (!host || !port) {
    throw new Error('PROXY_HOST and PROXY_PORT are required for Obscura browser visits.');
  }
  const iso = normalizeCountryForProxy(countryCode);
  let effectiveUsername = username;
  if (effectiveUsername) {
    if (/-country-[^-]+/i.test(effectiveUsername)) {
      effectiveUsername = effectiveUsername.replace(/-country-[^-]+/i, `-country-${iso}`);
    } else if (/rainproxy|country/i.test(`${host} ${effectiveUsername}`)) {
      effectiveUsername = `${effectiveUsername}-country-${iso}`;
    }
  }
  const auth =
    effectiveUsername || password
      ? `${encodeURIComponent(effectiveUsername)}:${encodeURIComponent(password)}@`
      : '';
  return `http://${auth}${host}:${port}`;
}

export interface BrowserVisitResult {
  status: 'success' | 'failed';
  httpStatus: number;
  latencyMs: number;
  exitIp: string | null;
  exitCountry: string | null;
  exitCity: string | null;
  exitIsp: string | null;
  finalUrl: string;
  deviceLabel: string;
  userAgent: string;
  error?: string;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * Visit a target URL through the Obscura headless browser with:
 *  - residential proxy dynamically routed to requested countryCode
 *  - built-in Obscura stealth (TLS + browser fingerprint randomization)
 *  - synchronized Desktop / Mobile device & viewport fingerprint
 *  - real JS execution + human-like scrolling & dwell
 *
 * Strictly serialized (MAX_CONCURRENT = 1 by default) for Render 512MB stability.
 */
export async function visitWithFreshIdentity(
  targetUrl: string,
  countryCode: string = 'US',
  deviceProfile: DeviceProfileOption = 'mixed'
): Promise<BrowserVisitResult> {
  const fp = pickFingerprint(deviceProfile);
  return withLimit(async () => {
    const started = Date.now();
    let proxyUrl: string;

    try {
      proxyUrl = buildProxyUrlForCountry(countryCode);
    } catch (err) {
      return {
        status: 'failed',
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

    let obscura: ObscuraServer | null = null;
    let browser: Browser | null = null;
    const languages = getLanguagesForCountry(countryCode);

    try {
      obscura = await loadObscura({
        stealth: true,
        proxy: proxyUrl,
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

      try {
        await page.evaluateOnNewDocument(
          (meta: {
            platform: string;
            maxTouchPoints: number;
            languages: string[];
            width: number;
            height: number;
            dpr: number;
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
              // Ignore non-configurable property hosts safely
            }
          },
          {
            platform: fp.platform,
            maxTouchPoints: fp.maxTouchPoints,
            languages,
            width: fp.width,
            height: fp.height,
            dpr: fp.deviceScaleFactor,
          }
        );
      } catch {
        // Non-fatal if target page restricts early hook
      }

      // Obscura supports 'load' and 'domcontentloaded' reliably ('networkidle2' can hang).
      let response = null;
      try {
        response = await page.goto(targetUrl, {
          waitUntil: 'load',
          timeout: 28_000,
        });
      } catch {
        response = await page.goto(targetUrl, {
          waitUntil: 'domcontentloaded',
          timeout: 15_000,
        });
      }

      // Real JS execution settle + human-like scrolling dwell (3.5s - 6s)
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

      // Best-effort exit IP & GEO verification in the same proxy session.
      let exitIp: string | null = null;
      let exitCountry: string | null = null;
      let exitCity: string | null = null;
      let exitIsp: string | null = null;
      try {
        await page.goto('https://ipwho.is/', {
          waitUntil: 'load',
          timeout: 12_000,
        });
        const bodyText = await page.evaluate(() => document.body.innerText);
        const parsed = JSON.parse(bodyText) as {
          ip?: string;
          country_code?: string;
          city?: string;
          connection?: { isp?: string };
        };
        exitIp = parsed.ip ?? null;
        exitCountry = parsed.country_code ?? null;
        exitCity = parsed.city ?? null;
        exitIsp = parsed.connection?.isp ?? null;
      } catch {
        exitIp = null;
      }

      return {
        status: httpStatus >= 200 && httpStatus < 400 ? 'success' : 'failed',
        httpStatus,
        latencyMs: Date.now() - started,
        exitIp,
        exitCountry,
        exitCity,
        exitIsp,
        finalUrl,
        deviceLabel: fp.label,
        userAgent: fp.userAgent,
      };
    } catch (err) {
      return {
        status: 'failed',
        httpStatus: 0,
        latencyMs: Date.now() - started,
        exitIp: null,
        exitCountry: null,
        exitCity: null,
        exitIsp: null,
        finalUrl: targetUrl,
        deviceLabel: fp.label,
        userAgent: fp.userAgent,
        error: err instanceof Error ? err.message : 'Obscura browser visit failed.',
      };
    } finally {
      try {
        if (browser) await browser.disconnect();
      } catch {
        // ignore disconnect errors
      }
      try {
        if (obscura) await obscura.close();
      } catch {
        // ignore close errors
      }
    }
  });
}
