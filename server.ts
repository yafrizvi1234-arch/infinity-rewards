import 'dotenv/config';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import express, { type NextFunction, type Request, type Response } from 'express';
import { sql } from 'drizzle-orm';
import * as repo from './src/db/repository.ts';
import { db } from './src/db/index.ts';
import { validateAndNormalizeUrl } from './src/utils/urlValidator.ts';
import {
  ADMIN_EMAIL,
  type AuthRequest,
  invalidateAdminEmailsCache,
  isAdminEmailServer,
  isSuperAdminEmail,
  requireAdmin,
  requireAuth,
  requireSuperAdmin,
} from './src/middleware/auth.ts';
import {
  createProxyRouter,
  handleAdminProxyStatsRequest,
} from './src/routes/proxyRoutes.ts';
// Real Headless Chrome (@sparticuz/chromium) + Obscura ad-unblocked fallback browser visit
import {
  type DeviceProfileOption,
  isObscuraProxyConfigured,
  visitWithFreshIdentity,
  warmChromiumRuntime,
} from './src/services/proxy/browserPool.ts';
import { enqueueWorkerVisitInBackground } from './src/services/proxy/workerQueue.ts';

interface PlacementPreviewItem {
  id: string;
  domainId: string;
  title: string;
  type?: string;
  status?: string;
  directUrl?: string;
}

interface StatsSummary {
  startDate: string;
  finishDate: string;
  impressions: number;
  clicks: number;
  revenue: number;
  cpm?: number;
  ctr?: number;
}

type AdsterraDatePreset = 'today' | 'yesterday' | '7d' | '30d' | 'custom';

interface AdsterraMetricTotals {
  impressions: number;
  clicks: number;
  ctr: number;
  cpm: number;
  revenue: number;
  rpc: number;
}

interface AdsterraStatRow extends AdsterraMetricTotals {
  key: string;
  label: string;
  sublabel?: string;
}

interface AdsterraDetailedStats {
  startDate: string;
  finishDate: string;
  preset: AdsterraDatePreset;
  totals: AdsterraMetricTotals;
  periods: {
    today: AdsterraMetricTotals;
    yesterday: AdsterraMetricTotals;
    last7d: AdsterraMetricTotals;
    last30d: AdsterraMetricTotals;
  };
  byDate: AdsterraStatRow[];
  byPlacement: AdsterraStatRow[];
  byDomain: AdsterraStatRow[];
  byCountry: AdsterraStatRow[];
  fetchedAtMs: number;
}

interface VaultSafeInput {
  keyHint: string;
  apiVerified: boolean;
  verifiedDomainsCount: number;
  verifiedPlacementsCount: number;
  domainsPreview: Array<{ id: string; title: string }>;
  placementsPreview: PlacementPreviewItem[];
  statsSummary?: Record<string, unknown> | null;
  detailedStats?: Record<string, unknown> | null;
  lastSyncedAtMs: number | null;
}

const ROOT_DIR = process.cwd();
const PORT = Number(process.env.PORT || 3000);
const DATA_DIR = path.join(ROOT_DIR, '.data');
const MASTER_KEY_FILE = path.join(DATA_DIR, '.master.key');
const ADSTERRA_API_BASE = 'https://api3.adsterratools.com/publisher';

const WORKER_COUNTRIES = [
  'US', 'AE', 'GB', 'CA', 'AU', 'DE', 'NL', 'SE', 'NZ', 'BE',
  'AT', 'IE', 'BG', 'BR', 'CL', 'DJ', 'HK', 'JP', 'SG', 'MM',
] as const;

// Priority fallback: Bulgaria (BG boosted) + Adsterra Tier-1 countries
const TIER1_FALLBACK_COUNTRIES = [
  'BG', 'BG', 'US', 'GB', 'AE', 'CA', 'AU', 'DE', 'NL', 'SE', 'NZ', 'BE', 'AT', 'IE',
] as const;

// 🆕 Visit engine selector: 'chromium' (default: Real Chrome TLS + Obscura unblocked fallback) | 'obscura' | 'hybrid' | 'python'
type VisitEngine = 'python' | 'obscura' | 'hybrid' | 'chromium';
const VISIT_ENGINE: VisitEngine = (() => {
  const raw = (process.env.VISIT_ENGINE || 'chromium').toLowerCase().trim();
  if (raw === 'python' || raw === 'hybrid' || raw === 'obscura') return raw;
  return 'chromium';
})();

let fallbackEphemeralKey: Buffer | null = null;

function ensureDataDir(): void {
  if (!fs.existsSync(DATA_DIR)) {
    fs.mkdirSync(DATA_DIR, { recursive: true, mode: 0o700 });
  }
}

function getEncryptionKey(): Buffer {
  const envMaster = process.env.ADSTERRA_SECRET_MASTER_KEY?.trim();
  if (envMaster && envMaster.length >= 16) {
    return crypto.createHash('sha256').update(envMaster).digest();
  }
  try {
    ensureDataDir();
    if (fs.existsSync(MASTER_KEY_FILE)) {
      const existingHex = fs.readFileSync(MASTER_KEY_FILE, 'utf8').trim();
      if (/^[a-f0-9]{64}$/i.test(existingHex)) {
        return Buffer.from(existingHex, 'hex');
      }
    }
    const generated = crypto.randomBytes(32);
    fs.writeFileSync(MASTER_KEY_FILE, generated.toString('hex'), { mode: 0o600 });
    return generated;
  } catch {
    if (!fallbackEphemeralKey) {
      fallbackEphemeralKey = crypto.randomBytes(32);
    }
    return fallbackEphemeralKey;
  }
}

function encryptSecret(plaintext: string): { iv: string; authTag: string; ciphertext: string } {
  const key = getEncryptionKey();
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  const encrypted = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
  const authTag = cipher.getAuthTag();
  return {
    iv: iv.toString('base64'),
    authTag: authTag.toString('base64'),
    ciphertext: encrypted.toString('base64'),
  };
}

function decryptSecret(record: { iv: string; authTag: string; ciphertext: string }): string {
  const key = getEncryptionKey();
  const decipher = crypto.createDecipheriv(
    'aes-256-gcm',
    key,
    Buffer.from(record.iv, 'base64')
  );
  decipher.setAuthTag(Buffer.from(record.authTag, 'base64'));
  const decrypted = Buffer.concat([
    decipher.update(Buffer.from(record.ciphertext, 'base64')),
    decipher.final(),
  ]);
  return decrypted.toString('utf8');
}

function maskKeyHint(apiKey: string): string {
  const trimmed = apiKey.trim();
  const tail = trimmed.slice(-4);
  return `••••${tail}`;
}

function toSafeStatusPayload(record: VaultSafeInput | null | undefined) {
  if (!record) {
    return {
      backendReachable: true,
      hasApiKey: false,
      apiKeyHint: '',
      apiVerified: false,
      verifiedDomainsCount: 0,
      verifiedPlacementsCount: 0,
      domainsPreview: [] as Array<{ id: string; title: string }>,
      placementsPreview: [] as PlacementPreviewItem[],
      statsSummary: null as StatsSummary | null,
      detailedStats: null as AdsterraDetailedStats | null,
      lastSyncedAtMs: null as number | null,
    };
  }
  const cappedPlacements = Array.isArray(record.placementsPreview)
    ? record.placementsPreview.slice(0, repo.MAX_LINKS_PER_USER)
    : [];
  return {
    backendReachable: true,
    hasApiKey: true,
    apiKeyHint: record.keyHint,
    apiVerified: record.apiVerified,
    verifiedDomainsCount: record.verifiedDomainsCount,
    verifiedPlacementsCount: Math.min(record.verifiedPlacementsCount, repo.MAX_LINKS_PER_USER),
    domainsPreview: record.domainsPreview,
    placementsPreview: cappedPlacements,
    statsSummary: (record.statsSummary as StatsSummary | null) ?? null,
    detailedStats: (record.detailedStats as AdsterraDetailedStats | null) ?? null,
    lastSyncedAtMs: record.lastSyncedAtMs ?? null,
  };
}

function handleRouteError(res: Response, error: unknown, fallbackMessage: string): void {
  if (error instanceof repo.DomainError) {
    res.status(error.statusCode).json({ error: error.message });
    return;
  }
  console.error(fallbackMessage, error);
  res.status(500).json({
    error: error instanceof Error ? error.message : fallbackMessage,
  });
}

function formatUtcYmd(offsetDays = 0): string {
  const d = new Date(Date.now() + offsetDays * 24 * 60 * 60 * 1000);
  return d.toISOString().slice(0, 10);
}

function isValidYmd(value: unknown): value is string {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) {
    return false;
  }
  const [y, m, d] = value.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  return (
    dt.getUTCFullYear() === y &&
    dt.getUTCMonth() === m - 1 &&
    dt.getUTCDate() === d
  );
}

function extractApiItemsArray(json: unknown): Array<Record<string, unknown>> {
  if (Array.isArray(json)) return json as Array<Record<string, unknown>>;
  if (json && typeof json === 'object') {
    const obj = json as Record<string, unknown>;
    if (Array.isArray(obj.items)) return obj.items as Array<Record<string, unknown>>;
    if (Array.isArray(obj.result)) return obj.result as Array<Record<string, unknown>>;
    if (Array.isArray(obj.data)) return obj.data as Array<Record<string, unknown>>;
  }
  return [];
}

function normalizeRowMetrics(row: Record<string, unknown>): AdsterraMetricTotals {
  const impressions = Math.max(
    0,
    Number(row.impressions ?? row.impression ?? row.views ?? 0) || 0
  );
  const clicks = Math.max(0, Number(row.clicks ?? row.click ?? 0) || 0);
  const revenue = Math.max(
    0,
    Number(row.revenue ?? row.earning ?? row.earnings ?? row.payout ?? 0) || 0
  );
  const apiCpm = Number(row.cpm ?? row.ecpm ?? NaN);
  const apiCtr = Number(row.ctr ?? NaN);

  const cpm =
    impressions > 0
      ? Number(((revenue / impressions) * 1000).toFixed(4))
      : Number.isFinite(apiCpm)
        ? Number(apiCpm.toFixed(4))
        : 0;
  const ctr =
    impressions > 0
      ? Number(((clicks / impressions) * 100).toFixed(3))
      : Number.isFinite(apiCtr)
        ? Number(apiCtr.toFixed(3))
        : 0;
  const rpc = clicks > 0 ? Number((revenue / clicks).toFixed(5)) : 0;

  return {
    impressions,
    clicks,
    ctr,
    cpm,
    revenue: Number(revenue.toFixed(5)),
    rpc,
  };
}

function aggregateStatTotals(rows: AdsterraMetricTotals[]): AdsterraMetricTotals {
  let impressions = 0;
  let clicks = 0;
  let revenue = 0;
  for (const r of rows) {
    impressions += r.impressions;
    clicks += r.clicks;
    revenue += r.revenue;
  }
  const cpm = impressions > 0 ? Number(((revenue / impressions) * 1000).toFixed(4)) : 0;
  const ctr = impressions > 0 ? Number(((clicks / impressions) * 100).toFixed(3)) : 0;
  const rpc = clicks > 0 ? Number((revenue / clicks).toFixed(5)) : 0;

  return {
    impressions,
    clicks,
    ctr,
    cpm,
    revenue: Number(revenue.toFixed(5)),
    rpc,
  };
}

function normalizeAdsterraGeoCode(raw?: string): string {
  const clean = (raw || '').trim().toUpperCase();
  if (!clean) return '';
  if (clean === 'UK') return 'GB';
  if (clean === 'UAE') return 'AE';
  if (clean === 'USA') return 'US';
  if (clean === 'AUS') return 'AU';
  if (clean === 'CAN') return 'CA';
  return /^[A-Z]{2}$/.test(clean) ? clean : '';
}

async function fetchAdsterraStatsGroup(params: {
  apiKey: string;
  startDate: string;
  finishDate: string;
  groupBy: 'date' | 'placement' | 'domain' | 'country';
  domainId?: string;
  placementId?: string;
  country?: string;
}): Promise<Array<Record<string, unknown>>> {
  const qs = new URLSearchParams({
    start_date: params.startDate,
    finish_date: params.finishDate,
    group_by: params.groupBy,
  });
  if (params.domainId && /^\d+$/.test(params.domainId.trim())) {
    qs.set('domain', params.domainId.trim());
  }
  if (params.placementId && /^\d+$/.test(params.placementId.trim())) {
    qs.set('placement', params.placementId.trim());
  }
  const normalizedCountry = normalizeAdsterraGeoCode(params.country);
  if (normalizedCountry) {
    qs.set('country', normalizedCountry);
  }

  const res = await fetch(`${ADSTERRA_API_BASE}/stats.json?${qs.toString()}`, {
    method: 'GET',
    headers: {
      Accept: 'application/json',
      'X-API-Key': params.apiKey,
    },
    signal: AbortSignal.timeout(9000),
  });

  if (res.status === 401 || res.status === 403) {
    throw new Error('Adsterra Publisher API rejected your API Key while fetching statistics.');
  }
  if (!res.ok) {
    return [];
  }
  const json = await res.json().catch(() => null);
  return extractApiItemsArray(json);
}

async function fetchAdsterraDetailedStats(params: {
  apiKey: string;
  preset: AdsterraDatePreset;
  startDate: string;
  finishDate: string;
  domainId?: string;
  placementId?: string;
  country?: string;
  domainsPreview: Array<{ id: string; title: string }>;
  placementsPreview: PlacementPreviewItem[];
  cachedPeriods?: AdsterraDetailedStats['periods'] | null;
  cachedFetchedAtMs?: number | null;
}): Promise<AdsterraDetailedStats> {
  const domainMap = new Map(params.domainsPreview.map((d) => [d.id, d.title]));
  const placementMap = new Map(params.placementsPreview.map((p) => [p.id, p]));

  const todayYmd = formatUtcYmd(0);
  const yesterdayYmd = formatUtcYmd(-1);
  const last7StartYmd = formatUtcYmd(-6);
  const last30StartYmd = formatUtcYmd(-29);
  const cachedDayYmd = params.cachedFetchedAtMs
    ? new Date(params.cachedFetchedAtMs).toISOString().slice(0, 10)
    : null;
  const hasEntityFilters = Boolean(params.domainId || params.placementId || params.country);

  const shouldRefreshPeriodRollup =
    !hasEntityFilters &&
    (!params.cachedPeriods ||
      cachedDayYmd !== todayYmd ||
      params.preset !== 'custom' ||
      (params.startDate <= last30StartYmd && params.finishDate >= todayYmd));

  const mainCoversLast30Unfiltered =
    !hasEntityFilters &&
    params.startDate <= last30StartYmd &&
    params.finishDate >= todayYmd;

  const [dateRaw, placementRaw, domainRaw, countryRaw, periodDateRaw] = await Promise.all([
    fetchAdsterraStatsGroup({
      apiKey: params.apiKey,
      startDate: params.startDate,
      finishDate: params.finishDate,
      groupBy: 'date',
      domainId: params.domainId,
      placementId: params.placementId,
      country: params.country,
    }),
    fetchAdsterraStatsGroup({
      apiKey: params.apiKey,
      startDate: params.startDate,
      finishDate: params.finishDate,
      groupBy: 'placement',
      domainId: params.domainId,
      placementId: params.placementId,
      country: params.country,
    }),
    fetchAdsterraStatsGroup({
      apiKey: params.apiKey,
      startDate: params.startDate,
      finishDate: params.finishDate,
      groupBy: 'domain',
      domainId: params.domainId,
      placementId: params.placementId,
      country: params.country,
    }),
    fetchAdsterraStatsGroup({
      apiKey: params.apiKey,
      startDate: params.startDate,
      finishDate: params.finishDate,
      groupBy: 'country',
      domainId: params.domainId,
      placementId: params.placementId,
      country: params.country,
    }),
    shouldRefreshPeriodRollup && !mainCoversLast30Unfiltered
      ? fetchAdsterraStatsGroup({
          apiKey: params.apiKey,
          startDate: last30StartYmd,
          finishDate: todayYmd,
          groupBy: 'date',
        })
      : Promise.resolve(null),
  ]);

  const byDate: AdsterraStatRow[] = dateRaw
    .map((row, idx) => {
      const dateStr = String(row.dbDateTime ?? row.date ?? row.day ?? `Day ${idx + 1}`).slice(
        0,
        10
      );
      return {
        key: dateStr,
        label: dateStr,
        ...normalizeRowMetrics(row),
      };
    })
    .sort((a, b) => b.key.localeCompare(a.key));

  const byPlacement: AdsterraStatRow[] = placementRaw
    .map((row, idx) => {
      const pid = String(row.placement_id ?? row.placementId ?? row.placement ?? row.id ?? '').trim();
      const matched = pid ? placementMap.get(pid) : undefined;
      const rawTitle = String(
        row.placement_title ??
          row.title ??
          matched?.title ??
          (pid ? `Placement #${pid}` : `Placement #${idx + 1}`)
      ).slice(0, 80);
      const dTitle = matched?.domainId ? domainMap.get(matched.domainId) : undefined;
      return {
        key: pid || `pl_${idx}`,
        label: rawTitle,
        sublabel: [pid ? `ID #${pid}` : null, matched?.type || null, dTitle || null]
          .filter(Boolean)
          .join(' · '),
        ...normalizeRowMetrics(row),
      };
    })
    .sort((a, b) => b.revenue - a.revenue || b.impressions - a.impressions);

  const byDomain: AdsterraStatRow[] = domainRaw
    .map((row, idx) => {
      const did = String(row.domain_id ?? row.domainId ?? row.domain ?? row.id ?? '').trim();
      const matchedTitle = did ? domainMap.get(did) : undefined;
      const rawTitle = String(
        row.domain_title ?? row.title ?? matchedTitle ?? (did ? `Domain #${did}` : `Domain #${idx + 1}`)
      ).slice(0, 80);
      return {
        key: did || `dom_${idx}`,
        label: rawTitle,
        sublabel: did ? `Domain ID #${did}` : undefined,
        ...normalizeRowMetrics(row),
      };
    })
    .sort((a, b) => b.revenue - a.revenue || b.impressions - a.impressions);

  const byCountry: AdsterraStatRow[] = countryRaw
    .map((row, idx) => {
      const code = String(row.country ?? row.country_code ?? row.geo ?? 'XX')
        .trim()
        .toUpperCase()
        .slice(0, 8);
      return {
        key: code || `geo_${idx}`,
        label: code || 'Unknown',
        ...normalizeRowMetrics(row),
      };
    })
    .sort((a, b) => b.revenue - a.revenue || b.impressions - a.impressions);

  const totals = aggregateStatTotals(
    byDate.length > 0 ? byDate : byPlacement.length > 0 ? byPlacement : byDomain
  );

  let periods: AdsterraDetailedStats['periods'];
  const rollupRowsSource: AdsterraStatRow[] | null =
    periodDateRaw !== null
      ? periodDateRaw.map((row, idx) => {
          const dateStr = String(row.dbDateTime ?? row.date ?? row.day ?? `Day ${idx + 1}`).slice(
            0,
            10
          );
          return { key: dateStr, label: dateStr, ...normalizeRowMetrics(row) };
        })
      : mainCoversLast30Unfiltered
        ? byDate
        : null;

  if (rollupRowsSource) {
    const todayRows = rollupRowsSource.filter((r) => r.key === todayYmd);
    const yesterdayRows = rollupRowsSource.filter((r) => r.key === yesterdayYmd);
    const last7Rows = rollupRowsSource.filter((r) => r.key >= last7StartYmd && r.key <= todayYmd);
    const last30Rows = rollupRowsSource.filter(
      (r) => r.key >= last30StartYmd && r.key <= todayYmd
    );
    periods = {
      today: aggregateStatTotals(todayRows),
      yesterday: aggregateStatTotals(yesterdayRows),
      last7d: aggregateStatTotals(last7Rows),
      last30d: aggregateStatTotals(last30Rows),
    };
  } else if (params.cachedPeriods) {
    periods = params.cachedPeriods;
  } else {
    const emptyTotals: AdsterraMetricTotals = {
      impressions: 0,
      clicks: 0,
      ctr: 0,
      cpm: 0,
      revenue: 0,
      rpc: 0,
    };
    periods = {
      today: emptyTotals,
      yesterday: emptyTotals,
      last7d: emptyTotals,
      last30d: emptyTotals,
    };
  }

  return {
    startDate: params.startDate,
    finishDate: params.finishDate,
    preset: params.preset,
    totals,
    periods,
    byDate,
    byPlacement,
    byDomain,
    byCountry,
    fetchedAtMs: Date.now(),
  };
}

async function fetchAdsterraOfficialSnapshot(apiKey: string): Promise<{
  domainsCount: number;
  placementsCount: number;
  domainsPreview: Array<{ id: string; title: string }>;
  placementsPreview: PlacementPreviewItem[];
  statsSummary: StatsSummary | null;
  detailedStats: AdsterraDetailedStats | null;
}> {
  const headers = {
    Accept: 'application/json',
    'X-API-Key': apiKey,
  };

  const domainsRes = await fetch(`${ADSTERRA_API_BASE}/domains.json`, {
    method: 'GET',
    headers,
    signal: AbortSignal.timeout(8000),
  });

  if (domainsRes.status === 401 || domainsRes.status === 403) {
    throw new Error(
      'Adsterra Publisher API rejected your API Key (401/403). Verify your token under Adsterra → Settings → API.'
    );
  }
  if (!domainsRes.ok) {
    throw new Error(`Adsterra domains endpoint returned HTTP ${domainsRes.status}.`);
  }

  const domainsJson = await domainsRes.json();
  const domainItems = extractApiItemsArray(domainsJson);

  let placementItems: Array<Record<string, unknown>> = [];
  try {
    const placementsRes = await fetch(`${ADSTERRA_API_BASE}/placements.json`, {
      method: 'GET',
      headers,
      signal: AbortSignal.timeout(8000),
    });
    if (placementsRes.ok) {
      const placementsJson = await placementsRes.json();
      placementItems = extractApiItemsArray(placementsJson);
    }
  } catch {
    placementItems = [];
  }

  if (placementItems.length === 0 && domainItems.length > 0) {
    for (const domainItem of domainItems.slice(0, 5)) {
      const domainId = String(domainItem.id ?? '').trim();
      if (!domainId) continue;
      try {
        const domPlacementsRes = await fetch(
          `${ADSTERRA_API_BASE}/domain/${encodeURIComponent(domainId)}/placements.json`,
          {
            method: 'GET',
            headers,
            signal: AbortSignal.timeout(6000),
          }
        );
        if (domPlacementsRes.ok) {
          const domPlacementsJson = await domPlacementsRes.json();
          const items = extractApiItemsArray(domPlacementsJson);
          if (items.length > 0) {
            placementItems.push(...items);
          }
        }
      } catch {
        // Ignore single-domain fallback fetch errors
      }
    }
  }

  const domainsPreview = domainItems.slice(0, 50).map((d) => ({
    id: String(d.id ?? ''),
    title: String(d.title ?? 'Domain').slice(0, 80),
  }));

  const placementsPreview: PlacementPreviewItem[] = placementItems
    .slice(0, repo.MAX_LINKS_PER_USER)
    .map((p) => {
    const rawCandidate = [
      p.url,
      p.direct_url,
      p.directUrl,
      p.direct_link,
      p.direct_link_url,
      p.directLinkUrl,
      p.smartlink_url,
      p.smartlinkUrl,
      p.smartlink,
      p.smart_link,
      p.link,
      p.link_url,
      p.linkUrl,
      p.target_url,
      p.ad_url,
      p.adUrl,
      p.redirect_url,
      p.redirectUrl,
      p.alias,
    ].find(
      (v) => typeof v === 'string' && /^(https?:)?\/\/[^\s"'<>]+$/i.test(v.trim())
    ) as string | undefined;

    let candidateUrl = rawCandidate
      ? rawCandidate.trim().startsWith('//')
        ? `https:${rawCandidate.trim()}`
        : rawCandidate.trim()
      : undefined;

    if (!candidateUrl) {
      const rawHtml = [p.code, p.snippet, p.html].find((v) => typeof v === 'string') as
        | string
        | undefined;
      if (rawHtml) {
        const hrefMatch = rawHtml.match(/href\s*=\s*["']((?:https?:)?\/\/[^"'\s<>]+)["']/i);
        if (hrefMatch?.[1]) {
          candidateUrl = hrefMatch[1].startsWith('//')
            ? `https:${hrefMatch[1]}`
            : hrefMatch[1];
        }
      }
    }

    return {
      id: String(p.id ?? ''),
      domainId: String(p.domain_id ?? ''),
      title: String(p.title ?? p.alias ?? 'Placement').slice(0, 80),
      ...(typeof p.type === 'string' ? { type: p.type.slice(0, 32) } : {}),
      ...(typeof p.status === 'string' ? { status: p.status.slice(0, 32) } : {}),
      ...(candidateUrl ? { directUrl: candidateUrl.slice(0, 500) } : {}),
    };
  });

  let detailedStats: AdsterraDetailedStats | null = null;
  let statsSummary: StatsSummary | null = null;

  try {
    const finishDate = formatUtcYmd(0);
    const startDate = formatUtcYmd(-29);
    detailedStats = await fetchAdsterraDetailedStats({
      apiKey,
      preset: '30d',
      startDate,
      finishDate,
      domainsPreview,
      placementsPreview,
    });
    const last7 = detailedStats.periods.last7d;
    statsSummary = {
      startDate: formatUtcYmd(-6),
      finishDate,
      impressions: last7.impressions,
      clicks: last7.clicks,
      revenue: Number(last7.revenue.toFixed(4)),
      cpm: last7.cpm,
      ctr: last7.ctr,
    };
  } catch {
    detailedStats = null;
    statsSummary = null;
  }

  return {
    domainsCount: domainItems.length,
    placementsCount: Math.min(placementItems.length, repo.MAX_LINKS_PER_USER),
    domainsPreview,
    placementsPreview,
    statsSummary,
    detailedStats,
  };
}

function validatePersonalNumber(raw: unknown, channelLabel: string): string {
  const cleaned = String(raw || '')
    .trim()
    .replace(/\s+/g, ' ');
  if (cleaned.length < 6 || cleaned.length > 24 || !/^[0-9+\-\s]{6,24}$/.test(cleaned)) {
    throw new repo.DomainError(
      `${channelLabel} number must be 6 to 24 characters using only digits, spaces, + or -.`
    );
  }
  const digitsOnly = cleaned.replace(/\D/g, '');
  if (digitsOnly.length < 11) {
    throw new repo.DomainError(
      `${channelLabel} number must contain at least 11 digits (e.g. 01XXXXXXXXX).`
    );
  }
  return cleaned;
}

function normalizeAndValidateTxId(raw: unknown): string {
  const normalized = String(raw || '')
    .trim()
    .toUpperCase();
  if (normalized.length < 6 || normalized.length > 40) {
    throw new repo.DomainError('Transaction ID must be between 6 and 40 characters.');
  }
  if (!/^[A-Z0-9_-]+$/.test(normalized)) {
    throw new repo.DomainError(
      'Transaction ID can only contain letters, numbers, hyphens (-), and underscores (_).'
    );
  }
  return normalized;
}

// ============================================================================
// 🆕 Visit Engine Dispatch — Python Worker / Obscura Browser / Hybrid
// ============================================================================

function pickVisitCountry(requestedCountry?: unknown): string {
  if (typeof requestedCountry === 'string') {
    const normalized = normalizeAdsterraGeoCode(requestedCountry);
    if (
      normalized &&
      normalized !== 'BD' &&
      (WORKER_COUNTRIES as readonly string[]).includes(normalized)
    ) {
      return normalized;
    }
  }
  return TIER1_FALLBACK_COUNTRIES[Math.floor(Math.random() * TIER1_FALLBACK_COUNTRIES.length)];
}

async function triggerPythonWorkerVisit(
  targetUrl: string,
  requestedCountry?: unknown
): Promise<Record<string, unknown>> {
  const workerUrl = process.env.PYTHON_WORKER_URL?.replace(/\/$/, '');
  const workerApiKey = process.env.WORKER_API_KEY?.trim();

  if (!workerUrl || !workerApiKey) {
    return {
      ok: false,
      skipped: true,
      error: 'Python Worker config missing (PYTHON_WORKER_URL / WORKER_API_KEY).',
    };
  }

  if (!/^https?:\/\//i.test(targetUrl)) {
    return {
      ok: false,
      skipped: true,
      error: 'Target URL must be a valid http(s) URL.',
    };
  }

  const countryCode = pickVisitCountry(requestedCountry);

  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const workerRes = await fetch(`${workerUrl}/visit`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-api-key': workerApiKey,
        },
        body: JSON.stringify({
          targetUrl,
          countryCode,
        }),
        signal: AbortSignal.timeout(60_000),
      });

      const workerData = await workerRes.json().catch(() => null);

      if (
        attempt === 0 &&
        (workerRes.status === 502 || workerRes.status === 503 || workerRes.status === 504)
      ) {
        await fetch(`${workerUrl}/health`, { signal: AbortSignal.timeout(10_000) }).catch(() => null);
        continue;
      }

      return {
        ok: workerRes.ok && workerData?.status !== 'failed',
        mode: 'python-worker',
        httpStatus: workerRes.status,
        countryRequested: countryCode,
        workerResponse: workerData,
      };
    } catch (err) {
      if (attempt === 0) {
        await fetch(`${workerUrl}/health`, { signal: AbortSignal.timeout(10_000) }).catch(() => null);
        continue;
      }
      return {
        ok: false,
        mode: 'python-worker',
        countryRequested: countryCode,
        error: err instanceof Error ? err.message : 'Python worker request failed.',
      };
    }
  }

  return {
    ok: false,
    mode: 'python-worker',
    countryRequested: countryCode,
    error: 'Python worker request failed.',
  };
}

/**
 * 🆕 Real Headless Chrome (@sparticuz/chromium) + Obscura (ad-unblocked) fallback visit.
 * Runs real JavaScript with genuine Chrome BoringSSL TLS, zero ad-blocking, and residential proxy.
 */
async function triggerObscuraBrowserVisit(
  targetUrl: string,
  requestedCountry?: unknown,
  deviceProfile: DeviceProfileOption = 'mixed',
  ownerUid?: string | null
): Promise<Record<string, unknown>> {
  if (!/^https?:\/\//i.test(targetUrl)) {
    return {
      ok: false,
      skipped: true,
      error: 'Target URL must be a valid http(s) URL.',
    };
  }

  const countryCode = pickVisitCountry(requestedCountry);

  try {
    const result = await visitWithFreshIdentity(targetUrl, countryCode, deviceProfile);
    const rawBytes =
      typeof result.bytesUsed === 'number' && result.bytesUsed > 0 ? result.bytesUsed : 0;
    // Apply 25% TLS/header/geo-lookup safety buffer so billed MB aligns with Rainproxy usage
    const billedBytes =
      result.status === 'success'
        ? Math.max(512 * 1024, Math.round(rawBytes * 1.25))
        : rawBytes > 0
          ? Math.round(rawBytes * 1.25)
          : 0;
    let remainingBytesAfter: number | null = null;
    if (ownerUid && billedBytes > 0) {
      const deducted = await repo.deductProxyBytesForOwner(ownerUid, billedBytes);
      if (deducted) {
        remainingBytesAfter = Number(deducted.remainingBytes ?? 0);
      }
    }

    let finalHost = '';
    if (result.finalUrl) {
      try {
        finalHost = new URL(result.finalUrl).hostname;
      } catch {
        finalHost = '';
      }
    }
    console.log(
      `[visit] status=${result.status} engine=${result.engineUsed} req=${countryCode} exit=${result.exitCountry || 'UNKNOWN'} ip=${result.exitIp || 'none'} http=${result.httpStatus} ms=${result.latencyMs} mb=${(billedBytes / (1024 * 1024)).toFixed(2)}${remainingBytesAfter !== null ? ` remMb=${(remainingBytesAfter / (1024 * 1024)).toFixed(1)}` : ''}${finalHost ? ` host=${finalHost}` : ''}${result.error ? ` err=${result.error.slice(0, 120)}` : ''}`
    );
    return {
      ok: result.status === 'success',
      mode: result.engineUsed === 'chromium' ? 'chromium-browser' : 'obscura-browser',
      engineUsed: result.engineUsed,
      httpStatus: result.httpStatus,
      countryRequested: countryCode,
      latencyMs: result.latencyMs,
      bytesUsed: billedBytes,
      exitIp: result.exitIp,
      exitCountry: result.exitCountry,
      exitCity: result.exitCity,
      deviceLabel: result.deviceLabel,
      finalUrl: result.finalUrl,
      error: result.error,
    };
  } catch (err) {
    console.error(
      `[visit] status=error req=${countryCode} err=${err instanceof Error ? err.message : String(err)}`
    );
    return {
      ok: false,
      mode: 'chromium-browser',
      countryRequested: countryCode,
      error: err instanceof Error ? err.message : 'Browser proxy visit failed.',
    };
  }
}

/**
 * 🆕 Unified dispatcher — obeys VISIT_ENGINE env var.
 *  - 'obscura' (default): Obscura-node headless browser (real JS + fingerprint + proxy)
 *  - 'hybrid'  : Try Obscura first; fall back to Python Worker on failure
 *  - 'python'  : Python Worker (curl_cffi) only
 */
async function triggerVisit(
  targetUrl: string,
  requestedCountry?: unknown,
  deviceProfile: DeviceProfileOption = 'mixed',
  ownerUid?: string | null
): Promise<Record<string, unknown>> {
  if (VISIT_ENGINE === 'python') {
    return triggerPythonWorkerVisit(targetUrl, requestedCountry);
  }
  if (VISIT_ENGINE === 'hybrid') {
    const browserResult = await triggerObscuraBrowserVisit(
      targetUrl,
      requestedCountry,
      deviceProfile,
      ownerUid
    );
    if (browserResult.ok) return browserResult;
    const pyResult = await triggerPythonWorkerVisit(targetUrl, requestedCountry);
    return { ...pyResult, fallbackFrom: 'obscura' };
  }
  return triggerObscuraBrowserVisit(targetUrl, requestedCountry, deviceProfile, ownerUid);
}

async function dispatchReleasedPendingImpressions(ownerUid: string): Promise<{
  releasedCount: number;
  remainingCredits: number;
  releasedDirectUrls: string[];
}> {
  const { claimed, remainingCredits } = await repo.claimPendingImpressionsForOwner(ownerUid);
  if (claimed.length > 0) {
    const ownerProxyUnlocked = await repo.isUserProxyUnlocked(ownerUid);
    if (!ownerProxyUnlocked) {
      const releasedDirectUrls = claimed
        .map((c) => (typeof c?.targetUrl === 'string' ? c.targetUrl.trim() : ''))
        .filter((u) => /^https?:\/\//i.test(u))
        .slice(0, 5);
      console.log(
        `[visit] Released ${claimed.length} BD direct impression(s) to browser — owner=${ownerUid.slice(0, 8)} has 0 MB Proxy Data.`
      );
      return { releasedCount: claimed.length, remainingCredits, releasedDirectUrls };
    }
    // Strictly sequential (concurrency = 1) with a 1s post-visit cooldown via shared queue
    for (const current of claimed) {
      if (current?.targetUrl && /^https?:\/\//i.test(current.targetUrl)) {
        const effectiveCountry = pickVisitCountry(current.country);
        enqueueWorkerVisitInBackground(
          `released:${effectiveCountry}`,
          () => triggerVisit(current.targetUrl, effectiveCountry, 'mixed', ownerUid)
        );
      }
    }
  }
  return { releasedCount: claimed.length, remainingCredits, releasedDirectUrls: [] };
}

export function createApp() {
  const app = express();
  app.disable('x-powered-by');
  const extraAllowedOrigins = new Set(
    (process.env.ALLOWED_CORS_ORIGINS || '')
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean)
  );
  app.use('/api', (req, res, next) => {
    const origin = req.headers.origin;
    const hostHeader = typeof req.headers.host === 'string' ? req.headers.host : '';
    const isAllowedOrigin =
      Boolean(origin) &&
      (origin === 'https://yafrizvi1234-arch.github.io' ||
        origin === 'https://infinity-rewards-fihc.onrender.com' ||
        origin === 'https://infinity-rewards.onrender.com' ||
        (hostHeader &&
          (origin === `https://${hostHeader}` || origin === `http://${hostHeader}`)) ||
        extraAllowedOrigins.has(origin!) ||
        origin!.startsWith('http://localhost:') ||
        origin!.startsWith('http://127.0.0.1:'));

    if (origin && isAllowedOrigin) {
      res.setHeader('Access-Control-Allow-Origin', origin);
      res.setHeader('Vary', 'Origin');
      res.setHeader('Access-Control-Allow-Methods', 'GET,POST,PUT,DELETE,OPTIONS');
      res.setHeader('Access-Control-Allow-Headers', 'Authorization,Content-Type,Accept');
      if (req.method === 'OPTIONS') {
        res.status(204).end();
        return;
      }
    }
    next();
  });
  app.use(express.json({ limit: '1mb' }));

  app.get('/api/health', (_req, res) => {
    res.json({
      ok: true,
      visitEngine: VISIT_ENGINE,
      chromiumConfigured: isObscuraProxyConfigured(),
      obscuraConfigured: isObscuraProxyConfigured(),
      adBlockingDisabled: true,
    });
  });

  app.get('/api/geo', (req, res) => {
    const rawCountry =
      (req.headers['cf-ipcountry'] as string | undefined) ||
      (req.headers['x-vercel-ip-country'] as string | undefined) ||
      (req.headers['x-country-code'] as string | undefined) ||
      (req.headers['x-country'] as string | undefined) ||
      (req.headers['x-appengine-country'] as string | undefined) ||
      '';
    const normalized = normalizeAdsterraGeoCode(rawCountry);
    const countryCode = normalized && normalized !== 'XX' ? normalized : 'XX';
    const tier1Set = new Set(['US', 'GB', 'AE', 'AU', 'CA', 'UA', 'DE']);
    res.json({
      countryCode,
      isTier1: tier1Set.has(countryCode),
    });
  });

  // ===========================================================================
  // WORKSPACE, PROFILES, FOLLOWS, ACTIVITIES
  // ===========================================================================

  app.post('/api/workspace/bootstrap', requireAuth, async (req: AuthRequest, res) => {
    try {
      const user = req.verifiedUser!;
      const displayName =
        typeof req.body?.displayName === 'string'
          ? req.body.displayName
          : (req.user?.name as string | undefined) ?? null;
      const photoURL =
        typeof req.body?.photoURL === 'string'
          ? req.body.photoURL
          : (req.user?.picture as string | undefined) ?? null;

      const referralCode =
        typeof req.body?.referralCode === 'string' ? req.body.referralCode : null;

      const { referralAwardedToUid, ...workspace } = await repo.bootstrapWorkspace({
        uid: user.uid,
        email: user.email,
        displayName,
        photoURL,
        referralCode,
      });

      if (referralAwardedToUid) {
        await dispatchReleasedPendingImpressions(referralAwardedToUid);
      }

      res.json(workspace);
    } catch (error) {
      handleRouteError(res, error, 'Unable to load workspace.');
    }
  });

  app.get('/api/workspace/referrals', requireAuth, async (req: AuthRequest, res) => {
    try {
      const summary = await repo.getMyReferralSummary(req.verifiedUser!.uid);
      res.json(summary);
    } catch (error) {
      handleRouteError(res, error, 'Failed to load referral stats.');
    }
  });

  app.post('/api/workspace/referral/claim', requireAuth, async (req: AuthRequest, res) => {
    try {
      const code = typeof req.body?.code === 'string' ? req.body.code : '';
      const result = await repo.claimReferralCode({
        uid: req.verifiedUser!.uid,
        code,
      });
      await dispatchReleasedPendingImpressions(result.referrerUid);
      res.json({ ok: true, ...result });
    } catch (error) {
      handleRouteError(res, error, 'Failed to apply referral code.');
    }
  });

  app.get('/api/workspace/profiles', requireAuth, async (req: AuthRequest, res) => {
    try {
      const profiles = await repo.getPublicProfiles(req.verifiedUser!.uid);
      res.json({ profiles });
    } catch (error) {
      handleRouteError(res, error, 'Failed to load public profiles.');
    }
  });

  app.post('/api/presence/ping', requireAuth, async (req: AuthRequest, res) => {
    try {
      const working = Boolean(req.body?.working);
      const summary = await repo.pingUserPresence({
        uid: req.verifiedUser!.uid,
        working,
      });
      res.json(summary);
    } catch (error) {
      handleRouteError(res, error, 'Failed to update presence.');
    }
  });

  app.get('/api/presence/summary', requireAuth, async (_req: AuthRequest, res) => {
    try {
      const summary = await repo.getLivePresenceSummary();
      res.json(summary);
    } catch (error) {
      handleRouteError(res, error, 'Failed to load active users count.');
    }
  });

  app.post('/api/presence/offline', requireAuth, async (req: AuthRequest, res) => {
    try {
      await repo.markUserOffline(req.verifiedUser!.uid);
      res.json({ ok: true });
    } catch (error) {
      handleRouteError(res, error, 'Failed to mark user offline.');
    }
  });

  app.put('/api/workspace/settings', requireAuth, async (req: AuthRequest, res) => {
    try {
      const settings = await repo.updateUserSettings(req.verifiedUser!.uid, req.body?.settings ?? req.body);
      res.json({ settings });
    } catch (error) {
      handleRouteError(res, error, 'Failed to save user settings.');
    }
  });

  app.get('/api/settings/system', requireAuth, async (_req: AuthRequest, res) => {
    try {
      const settings = await repo.getSystemSettings();
      res.json({ settings });
    } catch (error) {
      handleRouteError(res, error, 'Failed to load platform settings.');
    }
  });

  app.get('/api/auth/admin-status', requireAuth, async (req: AuthRequest, res) => {
    try {
      const email = req.verifiedUser!.email;
      const superAdmin = isSuperAdminEmail(email);
      const admin = superAdmin || (await isAdminEmailServer(email));
      res.json({ isAdmin: admin, isSuperAdmin: superAdmin });
    } catch (error) {
      handleRouteError(res, error, 'Failed to verify admin status.');
    }
  });

  app.get('/api/admin/admins', requireAuth, requireAdmin, async (req: AuthRequest, res) => {
    try {
      const team = await repo.getAdminTeamList();
      res.json({
        ...team,
        isSuperAdmin: isSuperAdminEmail(req.verifiedUser!.email),
      });
    } catch (error) {
      handleRouteError(res, error, 'Failed to load admin access list.');
    }
  });

  app.post(
    '/api/admin/admins',
    requireAuth,
    requireSuperAdmin,
    async (req: AuthRequest, res) => {
      try {
        const result = await repo.addSecondaryAdminEmail({
          email: String(req.body?.email || ''),
          actorUid: req.verifiedUser!.uid,
          actorEmail: req.verifiedUser!.email,
        });
        invalidateAdminEmailsCache();
        res.status(201).json({ ...result, isSuperAdmin: true });
      } catch (error) {
        handleRouteError(res, error, 'Failed to add admin email.');
      }
    }
  );

  app.delete(
    '/api/admin/admins',
    requireAuth,
    requireSuperAdmin,
    async (req: AuthRequest, res) => {
      try {
        const rawEmail =
          typeof req.body?.email === 'string'
            ? req.body.email
            : typeof req.query.email === 'string'
              ? req.query.email
              : '';
        const result = await repo.removeSecondaryAdminEmail({
          email: rawEmail,
          actorUid: req.verifiedUser!.uid,
          actorEmail: req.verifiedUser!.email,
        });
        invalidateAdminEmailsCache();
        res.json({ ...result, isSuperAdmin: true });
      } catch (error) {
        handleRouteError(res, error, 'Failed to remove admin email.');
      }
    }
  );

  app.put(
    '/api/admin/settings/system',
    requireAuth,
    requireAdmin,
    async (req: AuthRequest, res) => {
      try {
        // Note: Paid plans/credits NEVER auto-approve and have zero settings here.
        const settings = await repo.updateSystemSettings({
          settings: (req.body?.settings ?? req.body) || {},
          adminUid: req.verifiedUser!.uid,
          adminEmail: req.verifiedUser!.email,
        });
        res.json({ settings });
      } catch (error) {
        handleRouteError(res, error, 'Failed to update platform settings.');
      }
    }
  );

  app.get('/api/workspace/username-check', requireAuth, async (req: AuthRequest, res) => {
    try {
      const rawUsername = typeof req.query.username === 'string' ? req.query.username : '';
      const result = await repo.checkUsernameAvailability(rawUsername, req.verifiedUser!.uid);
      res.json(result);
    } catch (error) {
      handleRouteError(res, error, 'Failed to check username.');
    }
  });

  app.put('/api/workspace/profile', requireAuth, async (req: AuthRequest, res) => {
    try {
      const user = req.verifiedUser!;
      const updated = await repo.updateUserProfile({
        uid: user.uid,
        email: user.email,
        displayName: String(req.body?.displayName || ''),
        username: String(req.body?.username || ''),
        bio: String(req.body?.bio || ''),
        photoURL: String(req.body?.photoURL || ''),
        activeAccent: req.body?.activeAccent,
      });
      res.json(updated);
    } catch (error) {
      handleRouteError(res, error, 'Failed to update profile.');
    }
  });

  app.post('/api/workspace/visit', requireAuth, async (req: AuthRequest, res) => {
    try {
      const result = await repo.recordVerifiedVisit({
        uid: req.verifiedUser!.uid,
        linkId: String(req.body?.linkId || ''),
        title: String(req.body?.title || 'Smartlink'),
        type: String(req.body?.type || 'smartlink'),
        ownerName: String(req.body?.ownerName || 'Member'),
        category: String(req.body?.category || 'Other'),
        points: Number(req.body?.points ?? 10),
      });
      const released = await dispatchReleasedPendingImpressions(req.verifiedUser!.uid);
      res.json({
        ...result,
        visitCredits: released.remainingCredits,
        releasedImpressionsCount: released.releasedCount,
        releasedDirectUrls: released.releasedDirectUrls,
        proxyVisit: null,
      });
    } catch (error) {
      handleRouteError(res, error, 'Failed to record visit.');
    }
  });

  app.post('/api/workspace/shop', requireAuth, async (req: AuthRequest, res) => {
    try {
      await repo.unlockShopPerk({
        uid: req.verifiedUser!.uid,
        nextUnlockedIds: req.body?.nextUnlockedIds,
        activeAccent: req.body?.activeAccent,
      });
      res.json({ ok: true });
    } catch (error) {
      handleRouteError(res, error, 'Failed to unlock shop perk.');
    }
  });

  app.post('/api/workspace/follow', requireAuth, async (req: AuthRequest, res) => {
    try {
      await repo.toggleFollow({
        followerUid: req.verifiedUser!.uid,
        followerName: String(req.body?.followerName || 'Member'),
        followerUsername: String(req.body?.followerUsername || '@member'),
        followerAvatar: String(req.body?.followerAvatar || ''),
        targetId: String(req.body?.targetId || ''),
        targetName: String(req.body?.targetName || 'Member'),
        targetUsername: String(req.body?.targetUsername || '@member'),
        targetAvatar: String(req.body?.targetAvatar || ''),
        targetIsRealUser: Boolean(req.body?.targetIsRealUser),
        currentlyFollowing: Boolean(req.body?.currentlyFollowing),
      });
      res.json({ ok: true });
    } catch (error) {
      handleRouteError(res, error, 'Failed to update follow relationship.');
    }
  });

  app.get('/api/workspace/follows', requireAuth, async (req: AuthRequest, res) => {
    try {
      const data = await repo.getUserFollows(req.verifiedUser!.uid);
      res.json(data);
    } catch (error) {
      handleRouteError(res, error, 'Failed to load follow relationships.');
    }
  });

  app.get('/api/workspace/activities', requireAuth, async (req: AuthRequest, res) => {
    try {
      const items = await repo.getUserActivities(req.verifiedUser!.uid);
      res.json({ activities: items });
    } catch (error) {
      handleRouteError(res, error, 'Failed to load activities.');
    }
  });

  // ===========================================================================
  // COMMUNITY LINKS, VISITS & REPORTS
  // ===========================================================================

  app.get('/api/links/approved', requireAuth, async (_req: AuthRequest, res) => {
    try {
      const items = await repo.getApprovedLinks();
      res.json({ links: items });
    } catch (error) {
      handleRouteError(res, error, 'Failed to load community links.');
    }
  });

  app.get('/api/links/mine', requireAuth, async (req: AuthRequest, res) => {
    try {
      const items = await repo.getMyLinks(req.verifiedUser!.uid);
      res.json({ links: items });
    } catch (error) {
      handleRouteError(res, error, 'Failed to load your submitted links.');
    }
  });

  app.get('/api/links/visits', requireAuth, async (req: AuthRequest, res) => {
    try {
      const visits = await repo.getMyLinkVisits(req.verifiedUser!.uid);
      res.json({ visits });
    } catch (error) {
      handleRouteError(res, error, 'Failed to load visit history.');
    }
  });

  const FRAME_CHECK_TTL_MS = 30 * 60 * 1000;
  const FRAME_CHECK_MAX_CACHE = 500;
  const frameCheckCache = new Map<
    string,
    { embeddable: boolean; reason: string; expiresAt: number }
  >();
  const KNOWN_FRAME_BLOCKED_HOST_RE =
    /(effectivegatecpm|profitableratecpm|highperformanceformat|topcreativeformat|effectivecpm|highrevenuegate|profitabledisplaynetwork|cpmrevenue|adsterra)\./i;

  function evaluateFrameHeaders(headers: Headers): { blocked: boolean; reason: string } {
    const xfo = (headers.get('x-frame-options') || '').toLowerCase().trim();
    if (xfo.includes('deny') || xfo.includes('sameorigin')) {
      return { blocked: true, reason: `x-frame-options: ${xfo.slice(0, 32)}` };
    }
    const csp = headers.get('content-security-policy') || '';
    if (csp) {
      const match = csp.match(/frame-ancestors\s+([^;]+)/i);
      if (match && match[1]) {
        const val = match[1].toLowerCase().trim();
        // Only treat wildcard * as universally embeddable
        const tokens = val.split(/\s+/);
        if (!tokens.includes('*')) {
          return { blocked: true, reason: `csp frame-ancestors: ${val.slice(0, 40)}` };
        }
      }
    }
    return { blocked: false, reason: 'headers-allow-frame' };
  }

  app.get('/api/links/frame-check', requireAuth, async (req: AuthRequest, res) => {
    try {
      const rawUrl = typeof req.query.url === 'string' ? req.query.url.trim() : '';
      const initialCheck = validateAndNormalizeUrl(rawUrl);
      if (!initialCheck.valid || !initialCheck.url || !initialCheck.normalizedUrl) {
        res.json({ ok: true, embeddable: false, reason: 'invalid-url' });
        return;
      }

      const cacheKey = initialCheck.normalizedUrl;
      const now = Date.now();
      const cached = frameCheckCache.get(cacheKey);
      if (cached && cached.expiresAt > now) {
        res.json({ ok: true, embeddable: cached.embeddable, reason: cached.reason });
        return;
      }

      let currentUrl = initialCheck.url;
      let embeddable = true;
      let reason = 'embeddable';

      if (KNOWN_FRAME_BLOCKED_HOST_RE.test(initialCheck.domain || '')) {
        embeddable = false;
        reason = 'ad-network-direct-link';
      } else {
        for (let hop = 0; hop < 3; hop++) {
          const hopCheck = validateAndNormalizeUrl(currentUrl);
          if (!hopCheck.valid || !hopCheck.url) {
            embeddable = false;
            reason = 'blocked-redirect';
            break;
          }
          if (KNOWN_FRAME_BLOCKED_HOST_RE.test(hopCheck.domain || '')) {
            embeddable = false;
            reason = 'ad-network-redirect';
            break;
          }

          const controller = new AbortController();
          const timer = setTimeout(() => controller.abort(), 3500);
          try {
            let resp = await fetch(hopCheck.url, {
              method: 'HEAD',
              redirect: 'manual',
              signal: controller.signal,
              headers: {
                'User-Agent':
                  'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/134.0.0.0 Mobile Safari/537.36',
              },
            });
            if (resp.status === 405 || resp.status === 501 || resp.status === 403) {
              resp = await fetch(hopCheck.url, {
                method: 'GET',
                redirect: 'manual',
                signal: controller.signal,
                headers: {
                  'User-Agent':
                    'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/134.0.0.0 Mobile Safari/537.36',
                },
              });
              // Cancel body immediately to avoid downloading payload
              void resp.body?.cancel().catch(() => {});
            }

            const headerVerdict = evaluateFrameHeaders(resp.headers);
            if (headerVerdict.blocked) {
              embeddable = false;
              reason = headerVerdict.reason;
              break;
            }

            if (resp.status >= 300 && resp.status < 400) {
              const loc = resp.headers.get('location');
              if (!loc) break;
              try {
                currentUrl = new URL(loc, hopCheck.url).toString();
                continue;
              } catch {
                break;
              }
            }
            break;
          } catch {
            // Network/timeout error probing target -> recommend real BD tab for reliability
            embeddable = false;
            reason = 'probe-unreachable';
            break;
          } finally {
            clearTimeout(timer);
          }
        }
      }

      if (frameCheckCache.size >= FRAME_CHECK_MAX_CACHE) {
        const oldestKey = frameCheckCache.keys().next().value;
        if (oldestKey) frameCheckCache.delete(oldestKey);
      }
      frameCheckCache.set(cacheKey, {
        embeddable,
        reason,
        expiresAt: now + FRAME_CHECK_TTL_MS,
      });

      res.json({ ok: true, embeddable, reason });
    } catch (error) {
      handleRouteError(res, error, 'Failed to check frame embeddability.');
    }
  });

  app.get('/api/links/check-duplicate', requireAuth, async (req: AuthRequest, res) => {
    try {
      const urlKey = typeof req.query.urlKey === 'string' ? req.query.urlKey.trim() : '';
      if (!urlKey) {
        res.status(400).json({ error: 'urlKey is required.' });
        return;
      }
      const result = await repo.checkDuplicateUrlKey(urlKey);
      res.json(result);
    } catch (error) {
      handleRouteError(res, error, 'Failed to check duplicate link.');
    }
  });

  app.post('/api/links', requireAuth, async (req: AuthRequest, res) => {
    try {
      const result = await repo.submitLink({
        uid: req.verifiedUser!.uid,
        ownerName: String(req.body?.ownerName || 'Member'),
        ownerUsername: String(req.body?.ownerUsername || '@member'),
        ownerAvatar: String(req.body?.ownerAvatar || ''),
        type: req.body?.type === 'website' ? 'website' : 'smartlink',
        title: String(req.body?.title || ''),
        description: String(req.body?.description || ''),
        rawUrl: String(req.body?.rawUrl || ''),
        category: String(req.body?.category || 'Other'),
        cooldownSec:
          typeof req.body?.cooldownSec === 'number' ? req.body.cooldownSec : undefined,
        targetGeos: Array.isArray(req.body?.targetGeos) ? req.body.targetGeos : undefined,
      });
      res.status(201).json(result);
    } catch (error) {
      handleRouteError(res, error, 'Failed to submit link.');
    }
  });

  app.put('/api/links/:id', requireAuth, async (req: AuthRequest, res) => {
    try {
      await repo.updateOwnLink({
        uid: req.verifiedUser!.uid,
        linkId: String(req.params.id || ''),
        type: req.body?.type === 'website' ? 'website' : 'smartlink',
        title: String(req.body?.title || ''),
        description: String(req.body?.description || ''),
        rawUrl: String(req.body?.rawUrl || ''),
        category: String(req.body?.category || 'Other'),
        targetGeos: Array.isArray(req.body?.targetGeos) ? req.body.targetGeos : undefined,
      });
      res.json({ ok: true });
    } catch (error) {
      handleRouteError(res, error, 'Failed to update link.');
    }
  });

  app.delete('/api/links/:id', requireAuth, async (req: AuthRequest, res) => {
    try {
      const user = req.verifiedUser!;
      const wantsAdmin = req.query.asAdmin === 'true' || req.body?.asAdmin === true;
      if (wantsAdmin && !(await isAdminEmailServer(user.email))) {
        res.status(403).json({ error: 'Unauthorized: Verified admin email required.' });
        return;
      }
      await repo.deleteLink({
        linkId: String(req.params.id || ''),
        actorUid: user.uid,
        actorEmail: user.email,
        asAdmin: wantsAdmin,
        reason: typeof req.body?.reason === 'string' ? req.body.reason : undefined,
      });
      res.json({ ok: true });
    } catch (error) {
      handleRouteError(res, error, 'Failed to delete link.');
    }
  });

  // 🆕 Uses unified triggerVisit (respects VISIT_ENGINE env)
  app.post('/api/links/visit-open', requireAuth, async (req: AuthRequest, res) => {
    try {
      const targetUrl = String(req.body?.url || '').trim();
      const effectiveCountry = pickVisitCountry(req.body?.country);
      const rawDevice =
        typeof req.body?.deviceProfile === 'string'
          ? req.body.deviceProfile.toLowerCase().trim()
          : 'mixed';
      const deviceProfile: DeviceProfileOption =
        rawDevice === 'mobile' || rawDevice === 'desktop' ? rawDevice : 'mixed';

      const result = await repo.recordExternalLinkOpen({
        uid: req.verifiedUser!.uid,
        linkId: String(req.body?.linkId || ''),
        linkTitle: String(req.body?.linkTitle || 'Smartlink'),
        linkType: String(req.body?.linkType || 'smartlink'),
        category: String(req.body?.category || 'Other'),
        domain: String(req.body?.domain || 'example.com'),
        url: targetUrl,
        country: effectiveCountry,
        durationSec:
          typeof req.body?.durationSec === 'number' ? req.body.durationSec : undefined,
        cooldownSec:
          typeof req.body?.cooldownSec === 'number' ? req.body.cooldownSec : undefined,
      });

      let proxyVisit: Record<string, unknown> | null = null;
      const safeTargetUrl =
        result.targetUrl && /^https?:\/\//i.test(result.targetUrl)
          ? result.targetUrl
          : targetUrl;

      if (result.impressionStatus === 'delivered' && safeTargetUrl && /^https?:\/\//i.test(safeTargetUrl)) {
        if (result.ownerProxyUnlocked) {
          // Link owner HAS paid Proxy Unlock -> route via foreign residential proxy
          // even when the visitor themselves has NOT unlocked Proxy.
          const queuedInfo = enqueueWorkerVisitInBackground(
            `visit-open:${effectiveCountry}`,
            () => triggerVisit(safeTargetUrl, effectiveCountry, deviceProfile, result.ownerUid)
          );
          proxyVisit = {
            ok: queuedInfo.queued,
            queued: queuedInfo.queued,
            routedVia: 'proxy',
            queuePosition: queuedInfo.queuePosition,
            cooldownMs: queuedInfo.cooldownMs,
            mode: VISIT_ENGINE,
            ...(queuedInfo.queued ? {} : { error: 'Visit queue is currently full.' }),
          };
        } else {
          // Link owner has NOT unlocked Proxy -> NEVER burn Rainproxy!
          // Return directVisitUrl so the visitor's own browser (BD IP) loads the link.
          console.log(
            `[visit] direct_bd route — owner=${String(result.ownerUid || '').slice(0, 8)} has no active Proxy Unlock`
          );
          proxyVisit = {
            ok: true,
            queued: false,
            routedVia: 'direct_bd',
            directVisitUrl: safeTargetUrl,
            mode: 'direct_bd',
            reason: 'Owner has not unlocked Proxy; open directly from visitor device (BD IP).',
          };
        }
      } else if (result.impressionStatus === 'pending') {
        proxyVisit = {
          ok: true,
          skipped: true,
          pendingCredit: true,
          reason: 'Owner has 0 credits; impression queued until owner has credits.',
        };
      }

      res.json({
        id: result.id,
        impressionStatus: result.impressionStatus,
        ownerUid: result.ownerUid,
        ownerProxyUnlocked: result.ownerProxyUnlocked,
        proxyVisit,
      });
    } catch (error) {
      handleRouteError(res, error, 'Failed to record link visit.');
    }
  });

  app.post('/api/links/report', requireAuth, async (req: AuthRequest, res) => {
    try {
      await repo.reportLink({
        linkId: String(req.body?.linkId || ''),
        reporterUid: req.verifiedUser!.uid,
        reporterUsername: String(req.body?.reporterUsername || '@member'),
        reason: String(req.body?.reason || ''),
      });
      res.json({ ok: true });
    } catch (error) {
      handleRouteError(res, error, 'Failed to report link.');
    }
  });

  // ===========================================================================
  // ADMIN MODERATION & MULTI (5) PAYMENTS
  // ===========================================================================

  app.get('/api/admin/overview', requireAuth, requireAdmin, async (_req: AuthRequest, res) => {
    try {
      const overview = await repo.getAdminOverview();
      res.json(overview);
    } catch (error) {
      handleRouteError(res, error, 'Failed to load admin overview.');
    }
  });

  app.post(
    '/api/admin/links/:id/moderate',
    requireAuth,
    requireAdmin,
    async (req: AuthRequest, res) => {
      try {
        const decision = req.body?.decision === 'rejected' ? 'rejected' : 'approved';
        await repo.moderateLink({
          linkId: String(req.params.id || ''),
          decision,
          note: String(req.body?.note || ''),
          adminUid: req.verifiedUser!.uid,
          adminEmail: req.verifiedUser!.email,
        });
        res.json({ ok: true });
      } catch (error) {
        handleRouteError(res, error, 'Failed to moderate link.');
      }
    }
  );

  app.post(
    '/api/admin/reports/:id/resolve',
    requireAuth,
    requireAdmin,
    async (req: AuthRequest, res) => {
      try {
        const action =
          req.body?.action === 'resolve_and_remove' ? 'resolve_and_remove' : 'dismiss';
        await repo.resolveReport({
          reportId: String(req.params.id || ''),
          action,
          adminNote: String(req.body?.adminNote || ''),
          adminUid: req.verifiedUser!.uid,
          adminEmail: req.verifiedUser!.email,
        });
        res.json({ ok: true });
      } catch (error) {
        handleRouteError(res, error, 'Failed to resolve report.');
      }
    }
  );

  app.get('/api/payments/config', requireAuth, async (_req: AuthRequest, res) => {
    try {
      const config = await repo.getPaymentConfig({
        bkashNumber: process.env.VITE_BKASH_PERSONAL_NUMBER?.trim() || '01768735122',
        nagadNumber: process.env.VITE_NAGAD_PERSONAL_NUMBER?.trim() || '01768735122',
      });
      res.json({ config });
    } catch (error) {
      handleRouteError(res, error, 'Failed to load payment numbers.');
    }
  });

  app.get('/api/payments/me', requireAuth, async (req: AuthRequest, res) => {
    try {
      const data = await repo.getMyPaymentsAndEntitlement(req.verifiedUser!.uid);
      res.json(data);
    } catch (error) {
      handleRouteError(res, error, 'Failed to load your payment status.');
    }
  });

  app.post('/api/payments/multi5/trial', requireAuth, async (req: AuthRequest, res) => {
    try {
      const result = await repo.claimMulti5FreeTrial(req.verifiedUser!.uid);
      res.status(201).json(result);
    } catch (error) {
      handleRouteError(res, error, 'Failed to activate 5-day Multi (5) free trial.');
    }
  });

  app.get('/api/payments/tx-check', requireAuth, async (req: AuthRequest, res) => {
    try {
      const rawTx = typeof req.query.txKey === 'string' ? req.query.txKey : '';
      const txKey = normalizeAndValidateTxId(rawTx);
      const used = await repo.isTransactionIdUsed(txKey);
      res.json({ used, txKey });
    } catch (error) {
      handleRouteError(res, error, 'Failed to verify Transaction ID.');
    }
  });

  app.post('/api/payments/request', requireAuth, async (req: AuthRequest, res) => {
    try {
      const txKey = normalizeAndValidateTxId(req.body?.transactionId);
      const paymentMethod = req.body?.paymentMethod === 'nagad' ? 'nagad' : 'bkash';
      const receiverNumber = validatePersonalNumber(
        req.body?.paymentNumber,
        paymentMethod === 'nagad' ? 'Nagad (Personal)' : 'bKash (Personal)'
      );
      const cleanSender = String(req.body?.senderNumber || '').trim().slice(0, 24);
      if (cleanSender && !/^[0-9+\-\s]{6,24}$/.test(cleanSender)) {
        throw new repo.DomainError(
          'Please enter a valid sender mobile number (or leave it blank).'
        );
      }
      const screenshotUrl = String(req.body?.screenshotUrl || '').trim();
      if (!screenshotUrl) {
        throw new repo.DomainError('Payment screenshot is required.');
      }

      const result = await repo.createPaymentRequest({
        uid: req.verifiedUser!.uid,
        userName: String(req.body?.userName || 'Member'),
        userUsername: String(req.body?.userUsername || '@member'),
        planId: req.body?.planId,
        paymentMethod,
        paymentNumber: receiverNumber,
        senderNumber: cleanSender || undefined,
        transactionId: txKey,
        screenshotUrl,
      });
      res.status(201).json(result);
    } catch (error) {
      handleRouteError(res, error, 'Failed to submit payment request.');
    }
  });

  app.put(
    '/api/admin/payments/config',
    requireAuth,
    requireAdmin,
    async (req: AuthRequest, res) => {
      try {
        const bkashNumber = validatePersonalNumber(
          req.body?.bkashNumber,
          'bKash (Personal)'
        );
        const nagadNumber = validatePersonalNumber(
          req.body?.nagadNumber,
          'Nagad (Personal)'
        );
        const updated = await repo.updatePaymentConfig({
          bkashNumber,
          nagadNumber,
          adminUid: req.verifiedUser!.uid,
          adminEmail: req.verifiedUser!.email,
        });
        res.json({ config: updated });
      } catch (error) {
        handleRouteError(res, error, 'Failed to update payment configuration.');
      }
    }
  );

  app.post(
    '/api/admin/payments/:id/review',
    requireAuth,
    requireAdmin,
    async (req: AuthRequest, res) => {
      try {
        const decision = req.body?.decision === 'rejected' ? 'rejected' : 'approved';
        const reviewResult = await repo.reviewPaymentRequest({
          requestId: String(req.params.id || ''),
          decision,
          adminNote: typeof req.body?.adminNote === 'string' ? req.body.adminNote : undefined,
          verifiedProof: Boolean(req.body?.verifiedProof),
          adminUid: req.verifiedUser!.uid,
          adminEmail: req.verifiedUser!.email,
        });
        let releasedImpressionsCount = 0;
        if (decision === 'approved' && reviewResult && reviewResult.creditsAdded > 0) {
          const released = await dispatchReleasedPendingImpressions(reviewResult.uid);
          releasedImpressionsCount = released.releasedCount;
        }
        res.json({ ok: true, releasedImpressionsCount });
      } catch (error) {
        handleRouteError(res, error, 'Failed to review payment request.');
      }
    }
  );

  app.post(
    '/api/admin/payments/:id/revoke',
    requireAuth,
    requireAdmin,
    async (req: AuthRequest, res) => {
      try {
        await repo.revokePaymentAccess({
          requestId: String(req.params.id || ''),
          adminNote: typeof req.body?.adminNote === 'string' ? req.body.adminNote : undefined,
          adminUid: req.verifiedUser!.uid,
          adminEmail: req.verifiedUser!.email,
        });
        res.json({ ok: true });
      } catch (error) {
        handleRouteError(res, error, 'Failed to revoke subscription access.');
      }
    }
  );

  // ===========================================================================
  // ADSTERRA INTEGRATIONS, PERSONAL SMARTLINKS & ENCRYPTED API VAULT (POSTGRES)
  // ===========================================================================

  app.get('/api/adsterra/integration', requireAuth, async (req: AuthRequest, res) => {
    try {
      const integration = await repo.getAdsterraIntegration(req.verifiedUser!.uid);
      res.json({ integration });
    } catch (error) {
      handleRouteError(res, error, 'Failed to load Adsterra integration.');
    }
  });

  app.put('/api/adsterra/integration', requireAuth, async (req: AuthRequest, res) => {
    try {
      await repo.upsertAdsterraIntegration({
        uid: req.verifiedUser!.uid,
        publisherId: String(req.body?.publisherId || ''),
        publisherLabel: String(req.body?.publisherLabel || ''),
        smartlinkTitle: String(req.body?.smartlinkTitle || ''),
        smartlinkUrl: String(req.body?.smartlinkUrl || ''),
        connectionMode:
          req.body?.connectionMode === 'official_api_key'
            ? 'official_api_key'
            : 'manual_smartlink',
        hasApiKey: Boolean(req.body?.hasApiKey),
        apiKeyHint: String(req.body?.apiKeyHint || ''),
        apiVerified: Boolean(req.body?.apiVerified),
        verifiedDomainsCount: Number(req.body?.verifiedDomainsCount ?? 0),
        verifiedPlacementsCount: Number(req.body?.verifiedPlacementsCount ?? 0),
        lastSyncedAtMs:
          typeof req.body?.lastSyncedAtMs === 'number' ? req.body.lastSyncedAtMs : null,
      });
      res.json({ ok: true });
    } catch (error) {
      handleRouteError(res, error, 'Failed to save Adsterra integration.');
    }
  });

  app.delete('/api/adsterra/integration', requireAuth, async (req: AuthRequest, res) => {
    try {
      const uid = req.verifiedUser!.uid;
      await Promise.all([
        repo.deleteAdsterraVaultRecord(uid),
        repo.disconnectAdsterraIntegration(uid),
      ]);
      res.json(toSafeStatusPayload(null));
    } catch (error) {
      handleRouteError(res, error, 'Failed to disconnect Adsterra integration.');
    }
  });

  app.get('/api/adsterra/smartlinks', requireAuth, async (req: AuthRequest, res) => {
    try {
      const smartlinks = await repo.getUserSmartlinks(req.verifiedUser!.uid);
      res.json({ smartlinks });
    } catch (error) {
      handleRouteError(res, error, 'Failed to load personal Smartlinks.');
    }
  });

  app.post('/api/adsterra/smartlinks', requireAuth, async (req: AuthRequest, res) => {
    try {
      const result = await repo.createUserSmartlink({
        uid: req.verifiedUser!.uid,
        title: String(req.body?.title || ''),
        rawUrl: String(req.body?.rawUrl || ''),
        category: String(req.body?.category || 'Other'),
      });
      res.status(201).json(result);
    } catch (error) {
      handleRouteError(res, error, 'Failed to create personal Smartlink.');
    }
  });

  app.put('/api/adsterra/smartlinks/:id', requireAuth, async (req: AuthRequest, res) => {
    try {
      await repo.updateUserSmartlink({
        uid: req.verifiedUser!.uid,
        id: String(req.params.id || ''),
        title: String(req.body?.title || ''),
        rawUrl: String(req.body?.rawUrl || ''),
        category: String(req.body?.category || 'Other'),
      });
      res.json({ ok: true });
    } catch (error) {
      handleRouteError(res, error, 'Failed to update personal Smartlink.');
    }
  });

  app.delete('/api/adsterra/smartlinks/:id', requireAuth, async (req: AuthRequest, res) => {
    try {
      await repo.deleteUserSmartlink({
        uid: req.verifiedUser!.uid,
        id: String(req.params.id || ''),
      });
      res.json({ ok: true });
    } catch (error) {
      handleRouteError(res, error, 'Failed to delete personal Smartlink.');
    }
  });

  app.get('/api/adsterra/status', requireAuth, async (req: AuthRequest, res) => {
    try {
      const record = await repo.getAdsterraVaultRecord(req.verifiedUser!.uid);
      res.json(toSafeStatusPayload(record));
    } catch (error) {
      handleRouteError(res, error, 'Failed to check Adsterra status.');
    }
  });

  app.post('/api/adsterra/connect', requireAuth, async (req: AuthRequest, res) => {
    try {
      const uid = req.verifiedUser!.uid;
      const rawKey = typeof req.body?.apiKey === 'string' ? req.body.apiKey.trim() : '';
      const verifyWithAdsterra = req.body?.verifyWithAdsterra !== false;

      if (rawKey.length < 12 || rawKey.length > 200 || /\s/.test(rawKey)) {
        res.status(400).json({
          error: 'Adsterra API Key must be 12 to 200 non-whitespace characters.',
        });
        return;
      }

      let apiVerified = false;
      let domainsCount = 0;
      let placementsCount = 0;
      let domainsPreview: Array<{ id: string; title: string }> = [];
      let placementsPreview: PlacementPreviewItem[] = [];
      let statsSummary: StatsSummary | null = null;
      let detailedStats: AdsterraDetailedStats | null = null;
      let lastSyncedAtMs: number | null = null;

      if (verifyWithAdsterra) {
        try {
          const snapshot = await fetchAdsterraOfficialSnapshot(rawKey);
          apiVerified = true;
          domainsCount = snapshot.domainsCount;
          placementsCount = snapshot.placementsCount;
          domainsPreview = snapshot.domainsPreview;
          placementsPreview = snapshot.placementsPreview;
          statsSummary = snapshot.statsSummary;
          detailedStats = snapshot.detailedStats;
          lastSyncedAtMs = Date.now();
        } catch (err) {
          res.status(400).json({
            error:
              err instanceof Error
                ? err.message
                : 'Failed to verify API Key with Adsterra Publisher API.',
          });
          return;
        }
      }

      const encrypted = encryptSecret(rawKey);
      const saved = await repo.upsertAdsterraVaultRecord(uid, {
        ...encrypted,
        keyHint: maskKeyHint(rawKey),
        apiVerified,
        verifiedDomainsCount: domainsCount,
        verifiedPlacementsCount: placementsCount,
        domainsPreview,
        placementsPreview,
        statsSummary: statsSummary as unknown as Record<string, unknown> | null,
        detailedStats: detailedStats as unknown as Record<string, unknown> | null,
        lastSyncedAtMs,
        updatedAtMs: Date.now(),
      });

      res.json(toSafeStatusPayload(saved));
    } catch (error) {
      handleRouteError(res, error, 'Failed to connect Adsterra API Key.');
    }
  });

  app.post('/api/adsterra/sync', requireAuth, async (req: AuthRequest, res) => {
    try {
      const uid = req.verifiedUser!.uid;
      const record = await repo.getAdsterraVaultRecord(uid);
      if (!record) {
        res.status(404).json({
          error: 'No Adsterra API Key is saved for your account.',
        });
        return;
      }

      let apiKey = '';
      try {
        apiKey = decryptSecret(record);
      } catch {
        res.status(500).json({ error: 'Stored API credential could not be decrypted.' });
        return;
      }

      try {
        const snapshot = await fetchAdsterraOfficialSnapshot(apiKey);
        const latestRecord = await repo.getAdsterraVaultRecord(uid);
        if (!latestRecord) {
          res.status(404).json({
            error: 'Adsterra API Key was disconnected during sync.',
          });
          return;
        }
        const saved = await repo.upsertAdsterraVaultRecord(uid, {
          iv: latestRecord.iv,
          authTag: latestRecord.authTag,
          ciphertext: latestRecord.ciphertext,
          keyHint: latestRecord.keyHint,
          apiVerified: true,
          verifiedDomainsCount: snapshot.domainsCount,
          verifiedPlacementsCount: snapshot.placementsCount,
          domainsPreview: snapshot.domainsPreview,
          placementsPreview: snapshot.placementsPreview,
          statsSummary: snapshot.statsSummary as unknown as Record<string, unknown> | null,
          detailedStats: snapshot.detailedStats as unknown as Record<string, unknown> | null,
          lastSyncedAtMs: Date.now(),
          updatedAtMs: Date.now(),
        });
        res.json(toSafeStatusPayload(saved));
      } catch (err) {
        res.status(502).json({
          error:
            err instanceof Error
              ? err.message
              : 'Adsterra Publisher API sync request failed.',
        });
      }
    } catch (error) {
      handleRouteError(res, error, 'Failed to sync Adsterra stats.');
    }
  });

  app.post('/api/adsterra/stats', requireAuth, async (req: AuthRequest, res) => {
    try {
      const uid = req.verifiedUser!.uid;
      const record = await repo.getAdsterraVaultRecord(uid);
      if (!record) {
        res.status(404).json({
          error: 'No Adsterra API Key is saved for your account.',
        });
        return;
      }

      let apiKey = '';
      try {
        apiKey = decryptSecret(record);
      } catch {
        res.status(500).json({ error: 'Stored API credential could not be decrypted.' });
        return;
      }

      const rawPreset = String(req.body?.preset || '30d');
      const preset: AdsterraDatePreset =
        rawPreset === 'today' ||
        rawPreset === 'yesterday' ||
        rawPreset === '7d' ||
        rawPreset === '30d' ||
        rawPreset === 'custom'
          ? rawPreset
          : '30d';

      const todayYmd = formatUtcYmd(0);
      let startDate = formatUtcYmd(-29);
      let finishDate = todayYmd;

      if (preset === 'today') {
        startDate = todayYmd;
        finishDate = todayYmd;
      } else if (preset === 'yesterday') {
        const y = formatUtcYmd(-1);
        startDate = y;
        finishDate = y;
      } else if (preset === '7d') {
        startDate = formatUtcYmd(-6);
        finishDate = todayYmd;
      } else if (preset === '30d') {
        startDate = formatUtcYmd(-29);
        finishDate = todayYmd;
      } else {
        if (!isValidYmd(req.body?.startDate) || !isValidYmd(req.body?.finishDate)) {
          res.status(400).json({ error: 'Custom range requires valid YYYY-MM-DD start and end dates.' });
          return;
        }
        if (req.body.startDate > req.body.finishDate) {
          res.status(400).json({ error: 'Start date cannot be after finish date.' });
          return;
        }
        startDate = req.body.startDate;
        finishDate = req.body.finishDate;
      }

      const domainId = typeof req.body?.domainId === 'string' ? req.body.domainId.trim() : undefined;
      const placementId =
        typeof req.body?.placementId === 'string' ? req.body.placementId.trim() : undefined;
      const country = typeof req.body?.country === 'string' ? req.body.country.trim() : undefined;

      try {
        const prevDetailed = record.detailedStats as AdsterraDetailedStats | null;
        const detailedStats = await fetchAdsterraDetailedStats({
          apiKey,
          preset,
          startDate,
          finishDate,
          domainId,
          placementId,
          country,
          domainsPreview: record.domainsPreview,
          placementsPreview: record.placementsPreview,
          cachedPeriods: prevDetailed?.periods ?? null,
          cachedFetchedAtMs: prevDetailed?.fetchedAtMs ?? null,
        });

        const nextSummary: StatsSummary = {
          startDate: formatUtcYmd(-6),
          finishDate: todayYmd,
          impressions: detailedStats.periods.last7d.impressions,
          clicks: detailedStats.periods.last7d.clicks,
          revenue: Number(detailedStats.periods.last7d.revenue.toFixed(4)),
          cpm: detailedStats.periods.last7d.cpm,
          ctr: detailedStats.periods.last7d.ctr,
        };

        const latestRecord = await repo.getAdsterraVaultRecord(uid);
        if (!latestRecord) {
          res.status(404).json({
            error: 'Adsterra API Key was disconnected while fetching stats.',
          });
          return;
        }

        const saved = await repo.upsertAdsterraVaultRecord(uid, {
          iv: latestRecord.iv,
          authTag: latestRecord.authTag,
          ciphertext: latestRecord.ciphertext,
          keyHint: latestRecord.keyHint,
          apiVerified: latestRecord.apiVerified,
          verifiedDomainsCount: latestRecord.verifiedDomainsCount,
          verifiedPlacementsCount: latestRecord.verifiedPlacementsCount,
          domainsPreview: latestRecord.domainsPreview,
          placementsPreview: latestRecord.placementsPreview,
          statsSummary: nextSummary as unknown as Record<string, unknown>,
          detailedStats: detailedStats as unknown as Record<string, unknown>,
          lastSyncedAtMs: Date.now(),
          updatedAtMs: Date.now(),
        });
        res.json(toSafeStatusPayload(saved));
      } catch (err) {
        res.status(502).json({
          error:
            err instanceof Error
              ? err.message
              : 'Failed to fetch detailed statistics from Adsterra API.',
        });
      }
    } catch (error) {
      handleRouteError(res, error, 'Failed to fetch detailed statistics.');
    }
  });

  app.delete('/api/adsterra/disconnect', requireAuth, async (req: AuthRequest, res) => {
    try {
      await repo.deleteAdsterraVaultRecord(req.verifiedUser!.uid);
      res.json(toSafeStatusPayload(null));
    } catch (error) {
      handleRouteError(res, error, 'Failed to disconnect Adsterra API Key.');
    }
  });

  // ===========================================================================
  // RESIDENTIAL PROXY GEO-TESTING & CONNECTIVITY VERIFICATION
  // ===========================================================================
  app.use('/api/proxy', createProxyRouter());
  app.get('/api/admin/proxy/stats', requireAuth, requireAdmin, handleAdminProxyStatsRequest);

  app.use('/api', (_req, res) => {
    res.status(404).json({ error: 'API endpoint not found.' });
  });

  app.use('/api', (err: unknown, _req: Request, res: Response, next: NextFunction) => {
    if (res.headersSent) {
      next(err);
      return;
    }
    const errObj = err as { type?: string; status?: number; message?: string } | null;
    if (errObj?.type === 'entity.parse.failed' || err instanceof SyntaxError) {
      res.status(400).json({ error: 'Malformed JSON request body.' });
      return;
    }
    if (errObj?.type === 'entity.too.large') {
      res.status(413).json({ error: 'Request payload exceeds the 1MB limit.' });
      return;
    }
    res.status(typeof errObj?.status === 'number' ? errObj.status : 500).json({
      error: errObj?.message || 'Internal server error.',
    });
  });

  return app;
}

// ===========================================================================
// STARTUP MIGRATIONS
// ===========================================================================

async function ensureMultiEntitlementsSchema(): Promise<void> {
  try {
    await db.execute(sql`
      ALTER TABLE multi_entitlements
      ADD COLUMN IF NOT EXISTS expires_at TIMESTAMPTZ NOT NULL
      DEFAULT (NOW() + INTERVAL '30 days')
    `);
    await db.execute(sql`
      UPDATE multi_entitlements
      SET expires_at = activated_at + INTERVAL '30 days'
      WHERE activated_at < NOW() - INTERVAL '1 day'
        AND expires_at > activated_at + INTERVAL '29 days'
    `);
    await db.execute(sql`
      ALTER TABLE multi_entitlements
      ADD COLUMN IF NOT EXISTS is_trial BOOLEAN NOT NULL DEFAULT FALSE
    `);
    await db.execute(sql`
      ALTER TABLE multi_entitlements
      ADD COLUMN IF NOT EXISTS trial_used BOOLEAN NOT NULL DEFAULT FALSE
    `);
    console.log('[schema] multi_entitlements.expires_at, is_trial & trial_used migration completed.');
  } catch (err) {
    console.error('[schema] Failed to ensure multi_entitlements.expires_at:', err);
  }
}

async function ensureProxyEntitlementsSchema(): Promise<void> {
  try {
    await db.execute(sql`
      CREATE TABLE IF NOT EXISTS proxy_entitlements (
        uid TEXT PRIMARY KEY,
        plan_id TEXT NOT NULL DEFAULT 'proxy_200mb',
        active BOOLEAN NOT NULL DEFAULT TRUE,
        amount_bdt INTEGER NOT NULL DEFAULT 50,
        total_points_purchased INTEGER NOT NULL DEFAULT 0,
        total_points_used INTEGER NOT NULL DEFAULT 0,
        remaining_points INTEGER NOT NULL DEFAULT 0,
        total_bytes_purchased BIGINT NOT NULL DEFAULT 0,
        total_bytes_used BIGINT NOT NULL DEFAULT 0,
        remaining_bytes BIGINT NOT NULL DEFAULT 0,
        source_request_id TEXT NOT NULL,
        transaction_id TEXT NOT NULL,
        approved_by TEXT NOT NULL,
        approved_by_email TEXT NOT NULL,
        activated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        expires_at TIMESTAMPTZ NOT NULL DEFAULT (NOW() + INTERVAL '365 days'),
        updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      )
    `);
    await db.execute(sql`
      ALTER TABLE proxy_entitlements
      ADD COLUMN IF NOT EXISTS total_bytes_purchased BIGINT NOT NULL DEFAULT 0
    `);
    await db.execute(sql`
      ALTER TABLE proxy_entitlements
      ADD COLUMN IF NOT EXISTS total_bytes_used BIGINT NOT NULL DEFAULT 0
    `);
    await db.execute(sql`
      ALTER TABLE proxy_entitlements
      ADD COLUMN IF NOT EXISTS remaining_bytes BIGINT NOT NULL DEFAULT 0
    `);
    await db.execute(sql`
      ALTER TABLE proxy_entitlements
      ALTER COLUMN plan_id SET DEFAULT 'proxy_200mb'
    `);
    console.log('[schema] proxy_entitlements MB balance migration completed.');
  } catch (err) {
    console.error('[schema] Failed to ensure proxy_entitlements schema:', err);
  }
}

async function ensureCreditSystemSchema(): Promise<void> {
  try {
    await db.execute(sql`
      ALTER TABLE users
      ADD COLUMN IF NOT EXISTS visit_credits INTEGER NOT NULL DEFAULT 0
    `);
    await db.execute(sql`
      ALTER TABLE users
      ADD COLUMN IF NOT EXISTS referral_code TEXT UNIQUE
    `);
    await db.execute(sql`
      ALTER TABLE users
      ADD COLUMN IF NOT EXISTS referred_by_uid TEXT
    `);
    await db.execute(sql`
      ALTER TABLE users
      ADD COLUMN IF NOT EXISTS referral_count INTEGER NOT NULL DEFAULT 0
    `);
    await db.execute(sql`
      ALTER TABLE users
      ADD COLUMN IF NOT EXISTS referral_credits_earned INTEGER NOT NULL DEFAULT 0
    `);
    await db.execute(sql`
      CREATE TABLE IF NOT EXISTS referrals (
        id TEXT PRIMARY KEY,
        referrer_uid TEXT NOT NULL,
        referred_uid TEXT NOT NULL UNIQUE,
        referred_name TEXT NOT NULL,
        referred_username TEXT NOT NULL,
        referral_code TEXT NOT NULL,
        credits_awarded INTEGER NOT NULL DEFAULT 50,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      )
    `);
    await db.execute(sql`
      ALTER TABLE links
      ADD COLUMN IF NOT EXISTS impressions_delivered INTEGER NOT NULL DEFAULT 0
    `);
    await db.execute(sql`
      ALTER TABLE links
      ADD COLUMN IF NOT EXISTS pending_impressions INTEGER NOT NULL DEFAULT 0
    `);
    await db.execute(sql`
      CREATE TABLE IF NOT EXISTS link_impressions (
        id TEXT PRIMARY KEY,
        link_id TEXT NOT NULL,
        owner_uid TEXT NOT NULL,
        visitor_uid TEXT NOT NULL,
        target_url TEXT NOT NULL,
        country TEXT,
        status TEXT NOT NULL DEFAULT 'pending',
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        delivered_at TIMESTAMPTZ
      )
    `);
    console.log('[schema] visit_credits, referrals & link_impressions migration completed.');
  } catch (err) {
    console.error('[schema] Failed to ensure credit system schema:', err);
  }
}

async function ensureSettingsSchema(): Promise<void> {
  try {
    await db.execute(sql`
      ALTER TABLE users
      ADD COLUMN IF NOT EXISTS settings JSONB NOT NULL DEFAULT '{}'::jsonb
    `);
    await db.execute(sql`
      CREATE TABLE IF NOT EXISTS system_settings (
        id TEXT PRIMARY KEY,
        website_moderation_required BOOLEAN NOT NULL DEFAULT TRUE,
        referral_bonus_credits INTEGER NOT NULL DEFAULT 50,
        points_per_visit INTEGER NOT NULL DEFAULT 10,
        blocked_domains JSONB NOT NULL DEFAULT '[]'::jsonb,
        admin_emails JSONB NOT NULL DEFAULT '[]'::jsonb,
        maintenance_mode BOOLEAN NOT NULL DEFAULT FALSE,
        maintenance_message TEXT NOT NULL DEFAULT '',
        updated_by TEXT,
        updated_by_email TEXT,
        updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      )
    `);
    await db.execute(sql`
      ALTER TABLE system_settings
      ADD COLUMN IF NOT EXISTS admin_emails JSONB NOT NULL DEFAULT '[]'::jsonb
    `);
    await db.execute(sql`
      ALTER TABLE users
      ADD COLUMN IF NOT EXISTS last_active_at TIMESTAMPTZ
    `);
    await db.execute(sql`
      ALTER TABLE users
      ADD COLUMN IF NOT EXISTS last_working_at TIMESTAMPTZ
    `);
    console.log('[schema] user settings, system_settings & presence migration completed.');
  } catch (err) {
    console.error('[schema] Failed to ensure settings schema:', err);
  }
}

async function ensurePaymentConfigSchema(): Promise<void> {
  const defaultBkash = process.env.VITE_BKASH_PERSONAL_NUMBER?.trim() || '01768735122';
  const defaultNagad = process.env.VITE_NAGAD_PERSONAL_NUMBER?.trim() || '01768735122';
  try {
    await db.execute(sql`
      CREATE TABLE IF NOT EXISTS payment_config (
        id TEXT PRIMARY KEY,
        bkash_number TEXT NOT NULL,
        nagad_number TEXT NOT NULL,
        updated_by TEXT,
        updated_by_email TEXT,
        updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      )
    `);
    await db.execute(sql`
      INSERT INTO payment_config (id, bkash_number, nagad_number, updated_at)
      VALUES ('multi_5', ${defaultBkash}, ${defaultNagad}, NOW())
      ON CONFLICT (id) DO NOTHING
    `);
    await db.execute(sql`
      UPDATE payment_config
      SET bkash_number = ${defaultBkash}, updated_at = NOW()
      WHERE id = 'multi_5'
        AND (BTRIM(bkash_number) = '' OR bkash_number = '01700-000000')
    `);
    await db.execute(sql`
      UPDATE payment_config
      SET nagad_number = ${defaultNagad}, updated_at = NOW()
      WHERE id = 'multi_5'
        AND (BTRIM(nagad_number) = '' OR nagad_number = '01800-000000')
    `);
    console.log('[schema] payment_config default number migration completed.');
  } catch (err) {
    console.error('[schema] Failed to ensure payment_config schema:', err);
  }
}

async function startServer() {
  const app = createApp();
  const httpServer = http.createServer(app);

  await ensureMultiEntitlementsSchema();
  await ensureProxyEntitlementsSchema();
  await ensureCreditSystemSchema();
  await ensureSettingsSchema();
  await ensurePaymentConfigSchema();

  const isProd = process.env.NODE_ENV === 'production';

  if (!isProd) {
    if (process.env.DISABLE_HMR === undefined) {
      process.env.DISABLE_HMR = 'true';
    }
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: {
        middlewareMode: true,
        hmr: false,
        ws: { server: httpServer },
        allowedHosts: true,
      },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.join(ROOT_DIR, 'dist');
    app.use(
      express.static(distDir, {
        setHeaders(res, filePath) {
          const base = path.basename(filePath);
          if (
            base === 'index.html' ||
            base === 'sw.js' ||
            base === 'registerSW.js' ||
            base === 'manifest.webmanifest'
          ) {
            res.setHeader('Cache-Control', 'no-cache, no-store, must-revalidate');
          }
        },
      })
    );
    app.use((req, res, next) => {
      if (
        req.method !== 'GET' ||
        req.path.startsWith('/api/') ||
        path.extname(req.path) !== ''
      ) {
        next();
        return;
      }
      res.setHeader('Cache-Control', 'no-cache, no-store, must-revalidate');
      res.sendFile(path.join(distDir, 'index.html'));
    });
  }

  httpServer.listen(PORT, '0.0.0.0', () => {
    console.log(`INFINITY REWARDS server listening on http://0.0.0.0:${PORT}`);
    console.log(`[visit] engine=${VISIT_ENGINE} (set VISIT_ENGINE=chromium|obscura|hybrid|python)`);
    if (VISIT_ENGINE === 'chromium' || VISIT_ENGINE === 'obscura' || VISIT_ENGINE === 'hybrid') {
      void warmChromiumRuntime();
    }
  });
}

const isDirectEntry =
  typeof process !== 'undefined' &&
  Array.isArray(process.argv) &&
  process.argv[1] &&
  path.resolve(process.argv[1]) === path.resolve(ROOT_DIR, 'server.ts');

if (isDirectEntry) {
  startServer().catch((err) => {
    console.error('Failed to start server:', err);
    process.exit(1);
  });
}
