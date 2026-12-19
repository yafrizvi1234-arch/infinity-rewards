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

const MAX_CONCURRENT = Number(process.env.PROXY_MAX_CONCURRENT ?? '3');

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

const PROXY_HOST = process.env.PROXY_HOST ?? '';
const PROXY_PORT = process.env.PROXY_PORT ?? '';
const PROXY_USER = process.env.PROXY_USERNAME ?? '';
const PROXY_PASS = process.env.PROXY_PASSWORD ?? '';

function buildProxyUrl(): string {
  if (!PROXY_HOST || !PROXY_PORT) {
    throw new Error('PROXY_HOST and PROXY_PORT are required for browserPool.');
  }
  const auth =
    PROXY_USER || PROXY_PASS
      ? `${encodeURIComponent(PROXY_USER)}:${encodeURIComponent(PROXY_PASS)}@`
      : '';
  return `http://${auth}${PROXY_HOST}:${PROXY_PORT}`;
}

export interface BrowserVisitResult {
  status: 'success' | 'failed';
  httpStatus: number;
  latencyMs: number;
  exitIp: string | null;
  finalUrl: string;
}

/**
 * Visit a target URL through the Obscura headless browser with:
 *  - residential proxy (rotating on every call)
 *  - built-in stealth (fingerprint randomization + tracker blocking)
 *  - human-like dwell (scrolls + pauses)
 *
 * The function is safe to call concurrently; a queue caps the number of
 * simultaneous Obscura instances to MAX_CONCURRENT.
 */
export async function visitWithFreshIdentity(
  targetUrl: string,
  _countryCode: string
): Promise<BrowserVisitResult> {
  return withLimit(async () => {
    const started = Date.now();
    let proxyUrl: string;

    try {
      proxyUrl = buildProxyUrl();
    } catch {
      return {
        status: 'failed',
        httpStatus: 0,
        latencyMs: 0,
        exitIp: null,
        finalUrl: targetUrl,
      };
    }

    let obscura: ObscuraServer | null = null;
    let browser: Browser | null = null;

    try {
      obscura = await loadObscura({
        stealth: true,
        proxy: proxyUrl,
        startupTimeoutMs: 15_000,
      });

      browser = await puppeteer.connect({
        browserWSEndpoint: obscura.wsEndpoint,
      });

      const page: Page = await browser.newPage();

      // Randomize the viewport so the browser does not look like a fixed headless profile.
      await page.setViewport({
        width: 1280 + Math.floor(Math.random() * 200),
        height: 720 + Math.floor(Math.random() * 200),
      });

      const response = await page.goto(targetUrl, {
        waitUntil: 'networkidle2',
        timeout: 45_000,
      });

      // Human-like dwell: a few scrolls with short pauses.
      const scrollCount = 2 + Math.floor(Math.random() * 4);
      for (let i = 0; i < scrollCount; i += 1) {
        await page.evaluate(() => window.scrollBy(0, 200 + Math.random() * 400));
        await new Promise((resolve) => setTimeout(resolve, 300 + Math.random() * 800));
      }

      // Best-effort exit IP check. A failure here must not fail the visit.
      let exitIp: string | null = null;
      try {
        await page.goto('https://ipwho.is/', {
          waitUntil: 'domcontentloaded',
          timeout: 15_000,
        });
        const bodyText = await page.evaluate(() => document.body.innerText);
        const parsed = JSON.parse(bodyText) as { ip?: string };
        exitIp = parsed.ip ?? null;
      } catch {
        exitIp = null;
      }

      return {
        status: response?.ok() ? 'success' : 'failed',
        httpStatus: response?.status() ?? 0,
        latencyMs: Date.now() - started,
        exitIp,
        finalUrl: page.url(),
      };
    } catch {
      return {
        status: 'failed',
        httpStatus: 0,
        latencyMs: Date.now() - started,
        exitIp: null,
        finalUrl: targetUrl,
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
