import fs from 'node:fs';
import { createRequire } from 'node:module';
import chromium from '@sparticuz/chromium';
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

function normalizeCountryForProxy(raw: string): string {
  const upper = raw.trim().toUpperCase();
  if (upper === 'UK') return 'gb';
  if (upper === 'UAE') return 'ae';
  if (/^[A-Z]{2}$/.test(upper)) return upper.toLowerCase();
  return 'us';
}

interface ResolvedProxyConfig {
  proxyServerArg: string;
  fullProxyUrl: string;
  username: string;
  password: string;
}

function buildProxyConfigForCountry(countryCode: string): ResolvedProxyConfig {
  const { host, port, username, password } = getProxyCredentials();
  if (!host || !port) {
    throw new Error('PROXY_HOST and PROXY_PORT are required for proxy browser visits.');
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
  return {
    proxyServerArg: `http://${host}:${port}`,
    fullProxyUrl: `http://${auth}${host}:${port}`,
    username: effectiveUsername,
    password,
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
  error?: string;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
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
  proxyCfg: ResolvedProxyConfig
): Promise<BrowserVisitResult> {
  const started = Date.now();
  const languages = getLanguagesForCountry(countryCode);
  const timezone = getTimezoneForCountry(countryCode);
  let browser: Browser | null = null;

  const exePath = await resolveChromiumExecutablePath();
  const baseArgs = chromium.args.filter((a) => a !== '--disable-web-security');

  try {
    browser = await puppeteer.launch({
      executablePath: exePath,
      headless: 'shell',
      args: [
        ...baseArgs,
        `--proxy-server=${proxyCfg.proxyServerArg}`,
        '--disable-blink-features=AutomationControlled',
        '--renderer-process-limit=1',
        '--disable-dev-shm-usage',
        '--no-first-run',
        '--js-flags=--max-old-space-size=96',
      ],
    });

    // Ensure ad popunders/popups authenticate cleanly & don't accumulate extra tabs beyond 1 popup.
    const onTargetCreated = async (target: Target) => {
      if (target.type() !== 'page') return;
      try {
        const popupPage = await target.page();
        if (!popupPage) return;
        if (proxyCfg.username || proxyCfg.password) {
          await popupPage
            .authenticate({ username: proxyCfg.username, password: proxyCfg.password })
            .catch(() => {});
        }
        const pages = await browser!.pages().catch(() => []);
        if (pages.length > 3) {
          await popupPage.close().catch(() => {});
        }
      } catch {
        // ignore popup lifecycle noise
      }
    };
    browser.on('targetcreated', onTargetCreated);

    const page = await browser.newPage();
    await applyPageFingerprint(page, fp, languages, timezone, proxyCfg);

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
        timeout: 35_000,
      });
    } catch (navErr) {
      const msg = navErr instanceof Error ? navErr.message : String(navErr);
      const currentUrl = page.url();
      const loadedIntoPage =
        hasMainNavigated || (Boolean(currentUrl) && !currentUrl.startsWith('about:blank'));
      if (loadedIntoPage && /timeout/i.test(msg)) {
        // Page already navigated; avoid re-navigating from scratch for 15s and let open page finish.
        loadTimedOut = true;
      } else {
        throw navErr;
      }
    } finally {
      page.off('response', onResponse);
    }

    // Real JS execution settle + natural scrolling dwell so ad pixels/redirects complete.
    // When full `load` timed out on a trailing heavy asset, grant extra settle time on the open page.
    await sleep((loadTimedOut ? 5500 : 2000) + Math.floor(Math.random() * 1400));
    const scrollCount = 2 + Math.floor(Math.random() * 3);
    for (let i = 0; i < scrollCount; i += 1) {
      await page
        .evaluate(() => window.scrollBy(0, 180 + Math.random() * 360))
        .catch(() => {});
      await sleep(550 + Math.floor(Math.random() * 750));
    }

    const finalUrl = page.url();
    const httpStatus = response?.status() ?? lastMainStatus;

    // Best-effort exit IP & GEO verification in the same proxy session
    let exitIp: string | null = null;
    let exitCountry: string | null = null;
    let exitCity: string | null = null;
    let exitIsp: string | null = null;
    try {
      await page.goto('https://ipwho.is/', {
        waitUntil: 'domcontentloaded',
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
      engineUsed: 'chromium',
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
  } finally {
    if (browser) {
      await Promise.race([
        browser.close().catch(() => {}),
        sleep(4000),
      ]);
    }
  }
}

async function runObscuraFallbackVisit(
  targetUrl: string,
  countryCode: string,
  fp: FingerprintPreset,
  proxyCfg: ResolvedProxyConfig
): Promise<BrowserVisitResult> {
  const started = Date.now();
  const languages = getLanguagesForCountry(countryCode);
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
      });
    } catch {
      response = await page.goto(targetUrl, {
        waitUntil: 'domcontentloaded',
        timeout: 15_000,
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
      engineUsed: 'obscura-unblocked',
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
    let proxyCfg: ResolvedProxyConfig;
    try {
      proxyCfg = buildProxyConfigForCountry(countryCode);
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

    try {
      const chromeRes = await runChromiumVisit(targetUrl, countryCode, fp, proxyCfg);
      if (chromeRes.status === 'success') {
        return chromeRes;
      }
      // If Chromium loaded HTTP >= 400 or status 0, still surface Chrome result unless launch crashed;
      // only fall back when HTTP status is 0 (network/browser abort) to avoid double-billing bandwidth.
      if (chromeRes.httpStatus > 0) {
        return chromeRes;
      }
      console.warn('[visit] Chromium returned httpStatus=0; falling back to unblocked Obscura...');
    } catch (err) {
      console.warn(
        '[visit] Chromium execution failed, falling back to unblocked Obscura:',
        err instanceof Error ? err.message : err
      );
    }

    return runObscuraFallbackVisit(targetUrl, countryCode, fp, proxyCfg);
  });
}
