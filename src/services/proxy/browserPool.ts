// src/services/proxy/browserPool.ts
import puppeteer from 'puppeteer-extra';
import StealthPlugin from 'puppeteer-extra-plugin-stealth';
import AnonymizeUAPlugin from 'puppeteer-extra-plugin-anonymize-ua';
import { newInjectedPage } from 'fingerprint-injector';
import { randomUUID } from 'node:crypto';

puppeteer.use(StealthPlugin());
puppeteer.use(AnonymizeUAPlugin({ stripHeadless: true }));

const COUNTRY_MAP: Record<string, string> = {
  US: 'us', GB: 'gb', CA: 'ca', DE: 'de', FR: 'fr', AU: 'au', BO: 'bo',
};

const PROXY_HOST = process.env.PROXY_HOST ?? '';
const PROXY_PORT = process.env.PROXY_PORT ?? '';
const PROXY_USER_BASE = process.env.PROXY_USERNAME ?? '';
const PROXY_PASS = process.env.PROXY_PASSWORD ?? '';
const MAX_CONCURRENT = Number(process.env.PROXY_MAX_CONCURRENT ?? '3');

let active = 0;
const queue: Array<() => void> = [];

async function withLimit<T>(fn: () => Promise<T>): Promise<T> {
  if (active >= MAX_CONCURRENT) {
    await new Promise<void>((r) => queue.push(r));
  }
  active++;
  try {
    return await fn();
  } finally {
    active--;
    queue.shift()?.();
  }
}

function buildProxyAuth(countryCode: string) {
  const cc = COUNTRY_MAP[countryCode] ?? 'us';
  return {
    username: `${PROXY_USER_BASE}-country-${cc}-session-${randomUUID().slice(0, 8)}`,
    password: PROXY_PASS,
  };
}

export interface SmartlinkVisitResult {
  status: 'success' | 'failed';
  httpStatus: number;
  latencyMs: number;
  exitIp: string | null;
  finalUrl: string;
}

export async function visitWithFreshIdentity(
  targetUrl: string,
  countryCode: string
): Promise<SmartlinkVisitResult> {
  return withLimit(async () => {
    const auth = buildProxyAuth(countryCode);
    const browser = await puppeteer.launch({
      headless: 'new',
      args: [
        `--proxy-server=http://${PROXY_HOST}:${PROXY_PORT}`,
        '--no-sandbox',
        '--disable-setuid-sandbox',
        '--disable-blink-features=AutomationControlled',
      ],
    });

    try {
      const page = await newInjectedPage(browser, {
        fingerprintOptions: {
          devices: ['desktop'],
          operatingSystems: ['windows', 'macos'],
          locales: ['en-US'],
        },
      });
      await page.authenticate(auth);

      await page.setViewport({
        width: 1280 + Math.floor(Math.random() * 200),
        height: 720 + Math.floor(Math.random() * 200),
      });

      await page.evaluateOnNewDocument(() => {
        Object.defineProperty(navigator, 'webdriver', { get: () => undefined });
      });

      const started = Date.now();
      const res = await page.goto(targetUrl, {
        waitUntil: 'networkidle2',
        timeout: 45_000,
      });

      // human-like scroll + mouse
      const scrolls = 2 + Math.floor(Math.random() * 4);
      for (let i = 0; i < scrolls; i++) {
        await page.evaluate(() => window.scrollBy(0, 200 + Math.random() * 400));
        await new Promise((r) => setTimeout(r, 300 + Math.random() * 800));
      }
      await page.mouse.move(100 + Math.random() * 500, 100 + Math.random() * 400);

      const exitIp = await (async () => {
        try {
          await page.goto('https://ipwho.is/', { waitUntil: 'domcontentloaded' });
          const txt = await page.evaluate(() => document.body.innerText);
          return JSON.parse(txt).ip ?? null;
        } catch {
          return null;
        }
      })();

      return {
        status: res?.ok() ? 'success' : 'failed',
        httpStatus: res?.status() ?? 0,
        latencyMs: Date.now() - started,
        exitIp,
        finalUrl: page.url(),
      };
    } finally {
      await browser.close();
    }
  });
}
