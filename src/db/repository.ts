import crypto from 'node:crypto';
import { and, asc, desc, eq, gt, inArray, isNull, ne, or, sql } from 'drizzle-orm';
import { computeUrlKey, validateAndNormalizeUrl } from '../utils/urlValidator.ts';
import { db } from './index.ts';
import {
  activities,
  adsterraIntegrations,
  adsterraVault,
  follows,
  linkImpressions,
  linkReports,
  links,
  linkVisits,
  moderationLogs,
  multiEntitlements,
  paymentConfig,
  paymentRequests,
  proxyEntitlements,
  referrals,
  systemSettings,
  users,
  userSmartlinks,
} from './schema.ts';
import {
  type AdminSystemSettings,
  DEFAULT_ADMIN_SYSTEM_SETTINGS,
  DEFAULT_USER_SETTINGS,
  type LivePresenceSummary,
  type UserSettings,
} from '../types.ts';

export class DomainError extends Error {
  statusCode: number;
  constructor(message: string, statusCode = 400) {
    super(message);
    this.statusCode = statusCode;
  }
}

export const MIN_COOLDOWN_SEC = 12 * 3600;
export const MAX_COOLDOWN_SEC = 24 * 3600;
export const DEFAULT_COOLDOWN_SEC = 18 * 3600;
export const MULTI5_PLAN_ID = 'multi_5';
export const MULTI5_PRICE_BDT = 50;
export const MULTI5_CONCURRENT_LINKS = 5;
export const MAX_LINKS_PER_USER = 20;
export const BYTES_PER_MB = 1024 * 1024;
export const PROXY_UNLOCK_PLAN_ID = 'proxy_unlock';
export const PROXY_100PTS_PLAN_ID = 'proxy_100pts';
export const PROXY_250PTS_PLAN_ID = 'proxy_250pts';
export const PROXY_400PTS_PLAN_ID = 'proxy_400pts';
export const PROXY_200MB_PLAN_ID = 'proxy_200mb';
export const PROXY_500MB_PLAN_ID = 'proxy_500mb';
export const PROXY_800MB_PLAN_ID = 'proxy_800mb';
export const PROXY_UNLOCK_PRICE_BDT = 50;
export const PROXY_UNLOCK_SUBSCRIPTION_DAYS = 365;
export const PROXY_UNLOCK_SUBSCRIPTION_MS = PROXY_UNLOCK_SUBSCRIPTION_DAYS * 24 * 60 * 60 * 1000;
export const CREDITS_100_PLAN_ID = 'credits_100';
export const CREDITS_100_PRICE_BDT = 50;
export const CREDITS_100_AMOUNT = 100;
export const CREDITS_200_PLAN_ID = 'credits_200';
export const CREDITS_200_PRICE_BDT = 100;
export const CREDITS_200_AMOUNT = 200;
export const REFERRAL_BONUS_CREDITS = 50;

export type SupportedPaymentPlanId =
  | 'multi_5'
  | 'proxy_unlock'
  | 'proxy_100pts'
  | 'proxy_250pts'
  | 'proxy_400pts'
  | 'proxy_200mb'
  | 'proxy_500mb'
  | 'proxy_800mb'
  | 'credits_100'
  | 'credits_200';

export function isProxyPlanId(planId?: unknown): boolean {
  return (
    planId === PROXY_100PTS_PLAN_ID ||
    planId === PROXY_250PTS_PLAN_ID ||
    planId === PROXY_400PTS_PLAN_ID ||
    planId === PROXY_200MB_PLAN_ID ||
    planId === PROXY_500MB_PLAN_ID ||
    planId === PROXY_800MB_PLAN_ID ||
    planId === PROXY_UNLOCK_PLAN_ID
  );
}

export function resolvePaymentPlan(rawPlanId?: unknown): {
  planId: SupportedPaymentPlanId;
  amountBdt: number;
  creditsAmount: number;
  proxyPointsAmount: number;
  proxyMbAmount: number;
  label: string;
} {
  if (rawPlanId === PROXY_100PTS_PLAN_ID) {
    return {
      planId: 'proxy_100pts',
      amountBdt: 50,
      creditsAmount: 0,
      proxyPointsAmount: 100,
      proxyMbAmount: 320,
      label: 'Proxy Data · 320 MB',
    };
  }
  if (rawPlanId === PROXY_250PTS_PLAN_ID) {
    return {
      planId: 'proxy_250pts',
      amountBdt: 100,
      creditsAmount: 0,
      proxyPointsAmount: 250,
      proxyMbAmount: 650,
      label: 'Proxy Data · 650 MB',
    };
  }
  if (rawPlanId === PROXY_400PTS_PLAN_ID) {
    return {
      planId: 'proxy_400pts',
      amountBdt: 150,
      creditsAmount: 0,
      proxyPointsAmount: 400,
      proxyMbAmount: 1000,
      label: 'Proxy Data · 1000 MB (1 GB)',
    };
  }
  if (rawPlanId === PROXY_200MB_PLAN_ID) {
    return {
      planId: 'proxy_200mb',
      amountBdt: 50,
      creditsAmount: 0,
      proxyPointsAmount: 0,
      proxyMbAmount: 320,
      label: 'Proxy Data · 320 MB',
    };
  }
  if (rawPlanId === PROXY_500MB_PLAN_ID) {
    return {
      planId: 'proxy_500mb',
      amountBdt: 100,
      creditsAmount: 0,
      proxyPointsAmount: 0,
      proxyMbAmount: 650,
      label: 'Proxy Data · 650 MB',
    };
  }
  if (rawPlanId === PROXY_800MB_PLAN_ID) {
    return {
      planId: 'proxy_800mb',
      amountBdt: 150,
      creditsAmount: 0,
      proxyPointsAmount: 0,
      proxyMbAmount: 1000,
      label: 'Proxy Data · 1000 MB (1 GB)',
    };
  }
  if (rawPlanId === PROXY_UNLOCK_PLAN_ID) {
    return {
      planId: 'proxy_unlock',
      amountBdt: 90,
      creditsAmount: 0,
      proxyPointsAmount: 0,
      proxyMbAmount: 650,
      label: 'Proxy Data · 650 MB (Legacy)',
    };
  }
  if (rawPlanId === CREDITS_100_PLAN_ID) {
    return {
      planId: 'credits_100',
      amountBdt: CREDITS_100_PRICE_BDT,
      creditsAmount: CREDITS_100_AMOUNT,
      proxyPointsAmount: 0,
      proxyMbAmount: 0,
      label: '100 Visit Credits',
    };
  }
  if (rawPlanId === CREDITS_200_PLAN_ID) {
    return {
      planId: 'credits_200',
      amountBdt: CREDITS_200_PRICE_BDT,
      creditsAmount: CREDITS_200_AMOUNT,
      proxyPointsAmount: 0,
      proxyMbAmount: 0,
      label: '200 Visit Credits',
    };
  }
  if (rawPlanId === undefined || rawPlanId === null || rawPlanId === '' || rawPlanId === MULTI5_PLAN_ID) {
    return {
      planId: 'multi_5',
      amountBdt: MULTI5_PRICE_BDT,
      creditsAmount: 0,
      proxyPointsAmount: 0,
      proxyMbAmount: 0,
      label: 'Multi (5)',
    };
  }
  throw new DomainError('Invalid payment plan selected.');
}

// Multi 5 free trial & monthly subscription constants
export const MULTI5_TRIAL_DAYS = 5;
export const MULTI5_TRIAL_MS = MULTI5_TRIAL_DAYS * 24 * 60 * 60 * 1000;
export const MULTI5_SUBSCRIPTION_DAYS = 30;
export const MULTI5_SUBSCRIPTION_MS = MULTI5_SUBSCRIPTION_DAYS * 24 * 60 * 60 * 1000;

const DEFAULT_FALLBACK_AVATAR =
  'https://api.dicebear.com/9.x/shapes/svg?seed=infinity-member';

export function getRandomCooldownSec(): number {
  return (
    Math.floor(Math.random() * (MAX_COOLDOWN_SEC - MIN_COOLDOWN_SEC + 1)) +
    MIN_COOLDOWN_SEC
  );
}

export function clampSafeCooldownSec(rawSec?: unknown): number {
  if (
    typeof rawSec === 'number' &&
    Number.isFinite(rawSec) &&
    rawSec >= MIN_COOLDOWN_SEC &&
    rawSec <= MAX_COOLDOWN_SEC
  ) {
    return Math.floor(rawSec);
  }
  return getRandomCooldownSec();
}

export function sanitizeTargetGeos(rawGeos?: unknown): string[] {
  const fallback = ['US', 'UK', 'UAE', 'AU'];
  if (!Array.isArray(rawGeos)) return fallback;
  const cleaned: string[] = [];
  const seen = new Set<string>();
  for (const item of rawGeos) {
    if (typeof item !== 'string') continue;
    const norm = item.trim().toUpperCase().slice(0, 10);
    if (norm.length < 2 || seen.has(norm)) continue;
    seen.add(norm);
    cleaned.push(norm);
    if (cleaned.length >= 8) break;
  }
  return cleaned.length > 0 ? cleaned : fallback;
}

export function normalizeUsername(raw: string): string {
  return raw
    .trim()
    .toLowerCase()
    .replace(/^@+/, '')
    .replace(/[^a-z0-9_]/g, '');
}

export function validateUsernameFormat(username: string): string | null {
  if (username.length < 3) return 'Username must be at least 3 characters.';
  if (username.length > 24) return 'Username cannot exceed 24 characters.';
  if (!/^[a-z0-9_]+$/.test(username)) {
    return 'Use only lowercase letters, numbers, and underscores.';
  }
  return null;
}

function buildFallbackUsername(displayName: string, uid: string): string {
  const base = normalizeUsername(displayName).slice(0, 14) || 'explorer';
  const suffix = uid.replace(/[^a-zA-Z0-9]/g, '').toLowerCase().slice(0, 5) || '001';
  const combined = `${base}_${suffix}`.slice(0, 24);
  return combined.length >= 3 ? combined : `user_${suffix}`;
}

function sanitizeDisplayName(name: string | null | undefined, email: string): string {
  const raw = (name || email.split('@')[0] || 'Infinity Explorer').trim();
  return raw.slice(0, 50) || 'Infinity Explorer';
}

function sanitizeAccent(raw: unknown): 'cyan' | 'purple' | 'blue' {
  return raw === 'purple' || raw === 'blue' || raw === 'cyan' ? raw : 'cyan';
}

function wrapDbError(error: unknown, fallbackMessage: string): never {
  if (error instanceof DomainError) {
    throw error;
  }
  console.error('Database query failed:', error);
  throw new Error(fallbackMessage, { cause: error });
}

function buildReferralCodeCandidate(): string {
  const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  let suffix = '';
  for (let i = 0; i < 6; i += 1) {
    suffix += alphabet[crypto.randomInt(0, alphabet.length)];
  }
  return `INF${suffix}`;
}

async function ensureUserReferralCode(
  row: typeof users.$inferSelect
): Promise<string> {
  if (row.referralCode && row.referralCode.trim().length >= 4) {
    return row.referralCode.trim().toUpperCase();
  }
  for (let attempt = 0; attempt < 5; attempt += 1) {
    const candidate = buildReferralCodeCandidate();
    try {
      const updated = await db
        .update(users)
        .set({ referralCode: candidate })
        .where(and(eq(users.uid, row.uid), isNull(users.referralCode)))
        .returning({ referralCode: users.referralCode });
      if (updated[0]?.referralCode) {
        return updated[0].referralCode;
      }
      const refetched = await db
        .select({ referralCode: users.referralCode })
        .from(users)
        .where(eq(users.uid, row.uid))
        .limit(1);
      if (refetched[0]?.referralCode) {
        return refetched[0].referralCode;
      }
    } catch {
      // Retry with new code on unique collision
    }
  }
  return buildReferralCodeCandidate();
}

function sanitizeBlockedDomains(raw: unknown): string[] {
  const arr = Array.isArray(raw)
    ? raw
    : typeof raw === 'string'
      ? raw.split(/[\n,]+/)
      : [];
  const cleaned: string[] = [];
  const seen = new Set<string>();
  for (const item of arr) {
    if (typeof item !== 'string') continue;
    const host = item
      .trim()
      .toLowerCase()
      .replace(/^https?:\/\//, '')
      .replace(/^www\./, '')
      .split('/')[0]
      .replace(/[^a-z0-9.-]/g, '')
      .slice(0, 120);
    if (!host || !host.includes('.') || seen.has(host)) continue;
    seen.add(host);
    cleaned.push(host);
    if (cleaned.length >= 50) break;
  }
  return cleaned;
}

const VALID_GEO_SET = new Set([
  'US', 'AE', 'GB', 'CA', 'AU', 'DE', 'NL', 'SE', 'NZ', 'BE',
  'AT', 'IE', 'BG', 'BR', 'CL', 'DJ', 'HK', 'JP', 'SG', 'MM',
]);

export function sanitizeUserSettings(raw: unknown): UserSettings {
  const obj = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {};
  const proxyGeoMode =
    obj.proxyGeoMode === 'global' || obj.proxyGeoMode === 'custom' || obj.proxyGeoMode === 'tier1'
      ? obj.proxyGeoMode
      : DEFAULT_USER_SETTINGS.proxyGeoMode;

  const rawGeos = Array.isArray(obj.preferredGeos) ? obj.preferredGeos : DEFAULT_USER_SETTINGS.preferredGeos;
  const preferredGeos: string[] = [];
  const seenGeos = new Set<string>();
  for (const g of rawGeos) {
    if (typeof g !== 'string') continue;
    let code = g.trim().toUpperCase();
    if (code === 'UK') code = 'GB';
    if (code === 'UAE') code = 'AE';
    if (!VALID_GEO_SET.has(code) || seenGeos.has(code)) continue;
    seenGeos.add(code);
    preferredGeos.push(code);
    if (preferredGeos.length >= 20) break;
  }

  const deviceProfile =
    obj.deviceProfile === 'mobile' || obj.deviceProfile === 'desktop' || obj.deviceProfile === 'mixed'
      ? obj.deviceProfile
      : DEFAULT_USER_SETTINGS.deviceProfile;

  const visitPacing =
    obj.visitPacing === 'safe' || obj.visitPacing === 'normal'
      ? obj.visitPacing
      : DEFAULT_USER_SETTINGS.visitPacing;

  const minCreditsRaw = Number(obj.minCreditsToKeepLive);
  const minCreditsToKeepLive = Number.isFinite(minCreditsRaw)
    ? Math.max(0, Math.min(1000, Math.floor(minCreditsRaw)))
    : DEFAULT_USER_SETTINGS.minCreditsToKeepLive;

  const dailyGoalRaw = Number(obj.dailyGoalUsd);
  const dailyGoalUsd = Number.isFinite(dailyGoalRaw)
    ? Number(Math.max(0.1, Math.min(10000, dailyGoalRaw)).toFixed(2))
    : DEFAULT_USER_SETTINGS.dailyGoalUsd;

  const lowCpmRaw = Number(obj.lowCpmWarningUsd);
  const lowCpmWarningUsd = Number.isFinite(lowCpmRaw)
    ? Number(Math.max(0.01, Math.min(500, lowCpmRaw)).toFixed(2))
    : DEFAULT_USER_SETTINGS.lowCpmWarningUsd;

  return {
    proxyGeoMode,
    preferredGeos: preferredGeos.length > 0 ? preferredGeos : DEFAULT_USER_SETTINGS.preferredGeos,
    deviceProfile,
    visitPacing,
    pauseLinksWhenLowCredits:
      typeof obj.pauseLinksWhenLowCredits === 'boolean'
        ? obj.pauseLinksWhenLowCredits
        : DEFAULT_USER_SETTINGS.pauseLinksWhenLowCredits,
    minCreditsToKeepLive,
    autoSkipSlowLinks:
      typeof obj.autoSkipSlowLinks === 'boolean'
        ? obj.autoSkipSlowLinks
        : DEFAULT_USER_SETTINGS.autoSkipSlowLinks,
    autoPublishSmartlinks:
      typeof obj.autoPublishSmartlinks === 'boolean'
        ? obj.autoPublishSmartlinks
        : DEFAULT_USER_SETTINGS.autoPublishSmartlinks,
    anonymousLeaderboard:
      typeof obj.anonymousLeaderboard === 'boolean'
        ? obj.anonymousLeaderboard
        : DEFAULT_USER_SETTINGS.anonymousLeaderboard,
    dailyGoalUsd,
    lowCpmWarningUsd,
    alertLowCredits:
      typeof obj.alertLowCredits === 'boolean'
        ? obj.alertLowCredits
        : DEFAULT_USER_SETTINGS.alertLowCredits,
    alertMulti5Expiry:
      typeof obj.alertMulti5Expiry === 'boolean'
        ? obj.alertMulti5Expiry
        : DEFAULT_USER_SETTINGS.alertMulti5Expiry,
    alertPaymentUpdates:
      typeof obj.alertPaymentUpdates === 'boolean'
        ? obj.alertPaymentUpdates
        : DEFAULT_USER_SETTINGS.alertPaymentUpdates,
  };
}

export async function getSystemSettings(): Promise<AdminSystemSettings> {
  try {
    const rows = await db
      .select()
      .from(systemSettings)
      .where(eq(systemSettings.id, 'default'))
      .limit(1);

    if (rows.length === 0) {
      return DEFAULT_ADMIN_SYSTEM_SETTINGS;
    }
    const row = rows[0];
    return {
      id: 'default',
      websiteModerationRequired: row.websiteModerationRequired,
      referralBonusCredits: Math.max(1, Math.min(500, row.referralBonusCredits ?? 50)),
      pointsPerVisit: Math.max(1, Math.min(35, row.pointsPerVisit ?? 10)),
      blockedDomains: Array.isArray(row.blockedDomains) ? row.blockedDomains : [],
      maintenanceMode: Boolean(row.maintenanceMode),
      maintenanceMessage: row.maintenanceMessage || '',
      updatedBy: row.updatedBy ?? undefined,
      updatedByEmail: row.updatedByEmail ?? undefined,
      updatedAtMs: row.updatedAt ? row.updatedAt.getTime() : undefined,
    };
  } catch {
    return DEFAULT_ADMIN_SYSTEM_SETTINGS;
  }
}

export async function updateSystemSettings(params: {
  settings: Partial<AdminSystemSettings>;
  adminUid: string;
  adminEmail: string;
}): Promise<AdminSystemSettings> {
  try {
    const referralBonusRaw = Number(params.settings.referralBonusCredits);
    const referralBonusCredits = Number.isFinite(referralBonusRaw)
      ? Math.max(1, Math.min(500, Math.floor(referralBonusRaw)))
      : DEFAULT_ADMIN_SYSTEM_SETTINGS.referralBonusCredits;

    const pointsPerVisitRaw = Number(params.settings.pointsPerVisit);
    const pointsPerVisit = Number.isFinite(pointsPerVisitRaw)
      ? Math.max(1, Math.min(35, Math.floor(pointsPerVisitRaw)))
      : DEFAULT_ADMIN_SYSTEM_SETTINGS.pointsPerVisit;

    const websiteModerationRequired =
      typeof params.settings.websiteModerationRequired === 'boolean'
        ? params.settings.websiteModerationRequired
        : DEFAULT_ADMIN_SYSTEM_SETTINGS.websiteModerationRequired;

    const blockedDomains = sanitizeBlockedDomains(params.settings.blockedDomains);
    const maintenanceMode = Boolean(params.settings.maintenanceMode);
    const maintenanceMessage = String(params.settings.maintenanceMessage || '')
      .trim()
      .slice(0, 240);
    const now = new Date();

    await db
      .insert(systemSettings)
      .values({
        id: 'default',
        websiteModerationRequired,
        referralBonusCredits,
        pointsPerVisit,
        blockedDomains,
        maintenanceMode,
        maintenanceMessage,
        updatedBy: params.adminUid,
        updatedByEmail: params.adminEmail.slice(0, 120),
        updatedAt: now,
      })
      .onConflictDoUpdate({
        target: systemSettings.id,
        set: {
          websiteModerationRequired,
          referralBonusCredits,
          pointsPerVisit,
          blockedDomains,
          maintenanceMode,
          maintenanceMessage,
          updatedBy: params.adminUid,
          updatedByEmail: params.adminEmail.slice(0, 120),
          updatedAt: now,
        },
      });

    return {
      id: 'default',
      websiteModerationRequired,
      referralBonusCredits,
      pointsPerVisit,
      blockedDomains,
      maintenanceMode,
      maintenanceMessage,
      updatedBy: params.adminUid,
      updatedByEmail: params.adminEmail.slice(0, 120),
      updatedAtMs: now.getTime(),
    };
  } catch (error) {
    wrapDbError(error, 'Failed to update system settings.');
  }
}

export async function updateUserSettings(uid: string, rawSettings: unknown): Promise<UserSettings> {
  try {
    const clean = sanitizeUserSettings(rawSettings);
    const now = new Date();
    const updated = await db
      .update(users)
      .set({
        settings: clean,
        updatedAt: now,
      })
      .where(eq(users.uid, uid))
      .returning({ uid: users.uid });

    if (updated.length === 0) {
      throw new DomainError('User workspace not found.', 404);
    }
    return clean;
  } catch (error) {
    wrapDbError(error, 'Failed to save user settings.');
  }
}

function mapUserWorkspace(row: typeof users.$inferSelect) {
  return {
    uid: row.uid,
    username: row.username,
    displayName: row.displayName,
    bio: row.bio,
    photoURL: row.photoUrl || DEFAULT_FALLBACK_AVATAR,
    activeAccent: sanitizeAccent(row.activeAccent),
    totalPoints: row.totalPoints,
    totalVisits: row.totalVisits,
    successfulVisits: row.successfulVisits,
    visitedToday: row.visitedToday,
    visitCredits: row.visitCredits ?? 0,
    referralCode: row.referralCode ?? '',
    referredByUid: row.referredByUid ?? null,
    referralCount: row.referralCount ?? 0,
    referralCreditsEarned: row.referralCreditsEarned ?? 0,
    unlockedShopIds: Array.isArray(row.unlockedShopIds) ? row.unlockedShopIds : [],
    settings: sanitizeUserSettings(row.settings),
    createdAtMs: row.createdAt ? row.createdAt.getTime() : Date.now(),
  };
}

function mapLinkRow(row: typeof links.$inferSelect) {
  const status =
    row.status === 'approved' || row.status === 'rejected' || row.status === 'pending'
      ? row.status
      : 'pending';
  const type = row.type === 'website' ? 'website' : 'smartlink';
  return {
    id: row.id,
    ownerId: row.ownerId,
    ownerName: row.ownerName,
    ownerUsername: row.ownerUsername,
    ownerAvatar: row.ownerAvatar || DEFAULT_FALLBACK_AVATAR,
    type,
    title: row.title,
    description: row.description,
    url: row.url,
    normalizedUrl: row.normalizedUrl,
    urlKey: row.urlKey,
    domain: row.domain,
    isHttps: row.isHttps,
    category: row.category,
    status,
    cooldownSec: row.cooldownSec,
    targetGeos: Array.isArray(row.targetGeos) ? row.targetGeos : ['US', 'UK', 'UAE', 'AU'],
    impressionsDelivered: row.impressionsDelivered ?? 0,
    pendingImpressions: row.pendingImpressions ?? 0,
    reportCount: row.reportCount,
    moderationNote: row.moderationNote ?? undefined,
    moderatedBy: row.moderatedBy ?? undefined,
    moderatedAtMs: row.moderatedAt ? row.moderatedAt.getTime() : undefined,
    createdAtMs: row.createdAt.getTime(),
    updatedAtMs: row.updatedAt.getTime(),
  };
}

type DbTx = Parameters<Parameters<typeof db.transaction>[0]>[0];

async function applyReferralInTx(
  tx: DbTx,
  params: {
    referredUser: typeof users.$inferSelect;
    rawCode: string;
    now: Date;
  }
) {
  const cleaned = String(params.rawCode || '')
    .trim()
    .replace(/^@+/, '')
    .slice(0, 32);

  if (cleaned.length < 3) {
    throw new DomainError('Please enter a valid referral code.');
  }

  const upperCode = cleaned.toUpperCase();
  const lowerCode = cleaned.toLowerCase();

  let referrerRows = await tx
    .select()
    .from(users)
    .where(eq(users.referralCode, upperCode))
    .limit(1);

  if (referrerRows.length === 0) {
    referrerRows = await tx
      .select()
      .from(users)
      .where(eq(users.username, lowerCode))
      .limit(1);
  }

  if (referrerRows.length === 0) {
    throw new DomainError('Referral code was not found. Please check and try again.', 404);
  }

  const referrer = referrerRows[0];

  if (referrer.uid === params.referredUser.uid) {
    throw new DomainError('You cannot use your own referral code.');
  }
  if (
    referrer.email &&
    params.referredUser.email &&
    referrer.email.trim().toLowerCase() === params.referredUser.email.trim().toLowerCase()
  ) {
    throw new DomainError('You cannot refer your own email address.');
  }
  if (referrer.referredByUid === params.referredUser.uid) {
    throw new DomainError('Mutual referral loops are not permitted.');
  }

  const claimedRows = await tx
    .update(users)
    .set({
      referredByUid: referrer.uid,
      updatedAt: params.now,
    })
    .where(and(eq(users.uid, params.referredUser.uid), isNull(users.referredByUid)))
    .returning({ uid: users.uid });

  if (claimedRows.length === 0) {
    throw new DomainError('A referral has already been claimed on this account.', 409);
  }

  const usedCode = (referrer.referralCode || upperCode).slice(0, 32);

  const sysRows = await tx
    .select({ referralBonusCredits: systemSettings.referralBonusCredits })
    .from(systemSettings)
    .where(eq(systemSettings.id, 'default'))
    .limit(1);
  const bonusCredits = Math.max(
    1,
    Math.min(500, sysRows[0]?.referralBonusCredits ?? REFERRAL_BONUS_CREDITS)
  );

  await tx.insert(referrals).values({
    id: crypto.randomUUID(),
    referrerUid: referrer.uid,
    referredUid: params.referredUser.uid,
    referredName: params.referredUser.displayName.slice(0, 50) || 'Member',
    referredUsername: `@${params.referredUser.username}`.slice(0, 32),
    referralCode: usedCode,
    creditsAwarded: bonusCredits,
    createdAt: params.now,
  });

  await tx
    .update(users)
    .set({
      visitCredits: sql`LEAST(1000000, ${users.visitCredits} + ${bonusCredits})`,
      referralCount: sql`LEAST(1000000, ${users.referralCount} + 1)`,
      referralCreditsEarned: sql`LEAST(1000000, ${users.referralCreditsEarned} + ${bonusCredits})`,
      updatedAt: params.now,
    })
    .where(eq(users.uid, referrer.uid));

  await tx.insert(activities).values([
    {
      id: crypto.randomUUID(),
      uid: referrer.uid,
      type: 'points',
      title: `Referral Bonus (+${bonusCredits} Credits)`,
      description: `${params.referredUser.displayName} (@${params.referredUser.username}) joined using your referral (+${bonusCredits} Visit Credits)`.slice(0, 180),
      category: 'Referral',
      pointsDelta: 0,
      targetId: params.referredUser.uid,
      createdAt: params.now,
    },
    {
      id: crypto.randomUUID(),
      uid: params.referredUser.uid,
      type: 'points',
      title: 'Referral Applied',
      description: `Joined via @${referrer.username}'s referral (+${bonusCredits} credits awarded to referrer)`.slice(0, 180),
      category: 'Referral',
      pointsDelta: 0,
      targetId: referrer.uid,
      createdAt: params.now,
    },
  ]);

  return {
    referrerUid: referrer.uid,
    referrerUsername: referrer.username,
    bonusCredits,
  };
}

export async function bootstrapWorkspace(params: {
  uid: string;
  email: string;
  displayName?: string | null;
  photoURL?: string | null;
  referralCode?: string | null;
}) {
  try {
    const existing = await db
      .select()
      .from(users)
      .where(eq(users.uid, params.uid))
      .limit(1);

    if (existing.length > 0) {
      const row = existing[0];
      const ensuredCode = await ensureUserReferralCode(row);
      return {
        ...mapUserWorkspace({ ...row, referralCode: ensuredCode }),
        referralAwardedToUid: null as string | null,
      };
    }

    const displayName = sanitizeDisplayName(params.displayName, params.email);
    let candidateUsername = buildFallbackUsername(displayName, params.uid);

    const existingUsername = await db
      .select({ uid: users.uid })
      .from(users)
      .where(eq(users.username, candidateUsername))
      .limit(1);

    if (existingUsername.length > 0 && existingUsername[0].uid !== params.uid) {
      const rand = Math.floor(1000 + Math.random() * 9000);
      candidateUsername = `${candidateUsername.slice(0, 19)}_${rand}`;
    }

    const initialPhoto = (params.photoURL || '').trim().slice(0, 140000);
    const now = new Date();
    const initialReferralCode = buildReferralCodeCandidate();

    const inserted = await db
      .insert(users)
      .values({
        uid: params.uid,
        email: params.email,
        username: candidateUsername,
        displayName,
        bio: 'Exploring INFINITY REWARDS.',
        photoUrl: initialPhoto,
        specialty: 'Member',
        activeAccent: 'cyan',
        totalPoints: 0,
        totalVisits: 0,
        successfulVisits: 0,
        visitedToday: 0,
        visitCredits: 0,
        referralCode: initialReferralCode,
        referredByUid: null,
        referralCount: 0,
        referralCreditsEarned: 0,
        unlockedShopIds: [],
        followersCount: 0,
        followingCount: 0,
        isDiscoverable: true,
        createdAt: now,
        updatedAt: now,
      })
      .onConflictDoUpdate({
        target: users.uid,
        set: {
          email: params.email,
          updatedAt: now,
        },
      })
      .returning();

    let createdUser = inserted[0];
    const ensuredCode = await ensureUserReferralCode(createdUser);
    createdUser = { ...createdUser, referralCode: ensuredCode };

    let referralAwardedToUid: string | null = null;
    const rawRef = typeof params.referralCode === 'string' ? params.referralCode.trim() : '';
    if (rawRef && !createdUser.referredByUid) {
      try {
        const applied = await db.transaction(async (tx) => {
          return applyReferralInTx(tx, {
            referredUser: createdUser,
            rawCode: rawRef,
            now: new Date(),
          });
        });
        referralAwardedToUid = applied.referrerUid;
        createdUser = { ...createdUser, referredByUid: applied.referrerUid };
      } catch {
        // Ignore invalid/self referral codes silently during initial bootstrap
      }
    }

    return {
      ...mapUserWorkspace(createdUser),
      referralAwardedToUid,
    };
  } catch (error) {
    wrapDbError(error, 'Unable to load your workspace right now. Please try again.');
  }
}

export async function claimReferralCode(params: { uid: string; code: string }) {
  try {
    const now = new Date();
    return await db.transaction(async (tx) => {
      const userRows = await tx
        .select()
        .from(users)
        .where(eq(users.uid, params.uid))
        .for('update')
        .limit(1);

      if (userRows.length === 0) {
        throw new DomainError('User workspace not initialized.', 404);
      }

      const currentUser = userRows[0];
      if (currentUser.referredByUid) {
        throw new DomainError('A referral has already been claimed on this account.', 409);
      }

      return applyReferralInTx(tx, {
        referredUser: currentUser,
        rawCode: params.code,
        now,
      });
    });
  } catch (error) {
    if (
      typeof error === 'object' &&
      error !== null &&
      'code' in error &&
      (error as { code?: string }).code === '23505'
    ) {
      throw new DomainError('A referral has already been claimed on this account.', 409);
    }
    wrapDbError(error, 'Failed to apply referral code.');
  }
}

export async function getMyReferralSummary(uid: string) {
  try {
    const [userRows, refRows] = await Promise.all([
      db.select().from(users).where(eq(users.uid, uid)).limit(1),
      db
        .select()
        .from(referrals)
        .where(eq(referrals.referrerUid, uid))
        .orderBy(desc(referrals.createdAt))
        .limit(50),
    ]);

    if (userRows.length === 0) {
      return {
        referralCode: '',
        referredByUid: null as string | null,
        referralCount: 0,
        referralCreditsEarned: 0,
        visitCredits: 0,
        referrals: [] as Array<{
          id: string;
          referrerUid: string;
          referredUid: string;
          referredName: string;
          referredUsername: string;
          referralCode: string;
          creditsAwarded: number;
          createdAtMs: number;
        }>,
      };
    }

    const userRow = userRows[0];
    const referralCode = await ensureUserReferralCode(userRow);

    return {
      referralCode,
      referredByUid: userRow.referredByUid ?? null,
      referralCount: userRow.referralCount ?? refRows.length,
      referralCreditsEarned: userRow.referralCreditsEarned ?? refRows.length * REFERRAL_BONUS_CREDITS,
      visitCredits: userRow.visitCredits ?? 0,
      referrals: refRows.map((r) => ({
        id: r.id,
        referrerUid: r.referrerUid,
        referredUid: r.referredUid,
        referredName: r.referredName,
        referredUsername: r.referredUsername,
        referralCode: r.referralCode,
        creditsAwarded: r.creditsAwarded,
        createdAtMs: r.createdAt.getTime(),
      })),
    };
  } catch (error) {
    wrapDbError(error, 'Failed to load referral stats.');
  }
}

export async function checkUsernameAvailability(rawUsername: string, currentUid: string) {
  try {
    const normalized = normalizeUsername(rawUsername);
    const formatErr = validateUsernameFormat(normalized);
    if (formatErr) {
      return { available: false, normalized, error: formatErr };
    }

    const rows = await db
      .select({ uid: users.uid })
      .from(users)
      .where(eq(users.username, normalized))
      .limit(1);

    if (rows.length === 0 || rows[0].uid === currentUid) {
      return { available: true, normalized };
    }
    return {
      available: false,
      normalized,
      error: `@${normalized} is already claimed by another user.`,
    };
  } catch (error) {
    wrapDbError(error, 'Failed to check username availability.');
  }
}

export async function updateUserProfile(params: {
  uid: string;
  email: string;
  displayName: string;
  username: string;
  bio: string;
  photoURL: string;
  activeAccent: unknown;
}) {
  try {
    const cleanDisplayName = String(params.displayName || '').trim().slice(0, 50);
    if (cleanDisplayName.length < 1) {
      throw new DomainError('Display name cannot be empty.');
    }

    const normalizedNew = normalizeUsername(String(params.username || ''));
    const formatErr = validateUsernameFormat(normalizedNew);
    if (formatErr) {
      throw new DomainError(formatErr);
    }

    const cleanBio = String(params.bio || '').trim().slice(0, 160);
    const cleanPhoto = String(params.photoURL || '').slice(0, 140000);
    const accent = sanitizeAccent(params.activeAccent);
    const now = new Date();

    return await db.transaction(async (tx) => {
      const existingRows = await tx
        .select()
        .from(users)
        .where(eq(users.uid, params.uid))
        .limit(1);

      if (existingRows.length === 0) {
        throw new DomainError('User workspace not found.', 404);
      }

      const currentUsername = existingRows[0].username;
      const usernameChanged = normalizedNew !== currentUsername;

      if (usernameChanged) {
        const conflict = await tx
          .select({ uid: users.uid })
          .from(users)
          .where(and(eq(users.username, normalizedNew), ne(users.uid, params.uid)))
          .limit(1);
        if (conflict.length > 0) {
          throw new DomainError(`@${normalizedNew} is already claimed by another user.`, 409);
        }
      }

      await tx
        .update(users)
        .set({
          displayName: cleanDisplayName,
          username: normalizedNew,
          bio: cleanBio,
          photoUrl: cleanPhoto,
          activeAccent: accent,
          updatedAt: now,
        })
        .where(eq(users.uid, params.uid));

      await tx.insert(activities).values({
        id: crypto.randomUUID(),
        uid: params.uid,
        type: 'profile_update',
        title: 'Updated Profile Details',
        description: usernameChanged
          ? `Updated profile and claimed @${normalizedNew}`
          : 'Updated display name, bio, or profile picture',
        category: 'Profile',
        pointsDelta: 0,
        createdAt: now,
      });

      return {
        username: normalizedNew,
        displayName: cleanDisplayName,
        bio: cleanBio,
        photoURL: cleanPhoto,
      };
    });
  } catch (error) {
    wrapDbError(error, 'Failed to update profile details.');
  }
}

export async function recordVerifiedVisit(params: {
  uid: string;
  linkId: string;
  title: string;
  type: string;
  ownerName: string;
  category: string;
  points: number;
}) {
  try {
    const activityId = crypto.randomUUID();
    const boundedPoints = Math.min(35, Math.max(1, Math.floor(params.points || 10)));
    const now = new Date();

    const visitCredits = await db.transaction(async (tx) => {
      const userRows = await tx
        .select()
        .from(users)
        .where(eq(users.uid, params.uid))
        .limit(1);

      if (userRows.length === 0) {
        throw new DomainError('User workspace not initialized.', 404);
      }

      const linkRows = await tx
        .select({ ownerId: links.ownerId, type: links.type, title: links.title })
        .from(links)
        .where(eq(links.id, params.linkId))
        .limit(1);

      if (linkRows.length > 0 && linkRows[0].ownerId === params.uid) {
        throw new DomainError('Self-visits are not eligible for points.', 400);
      }

      const sysRows = await tx
        .select({ pointsPerVisit: systemSettings.pointsPerVisit })
        .from(systemSettings)
        .where(eq(systemSettings.id, 'default'))
        .limit(1);
      const effectivePoints = Math.min(
        35,
        Math.max(1, Math.floor(sysRows[0]?.pointsPerVisit ?? boundedPoints))
      );

      const u = userRows[0];
      const nextPoints = Math.min(1000000, u.totalPoints + effectivePoints);
      const nextVisits = Math.min(1000000, u.totalVisits + 1);
      const nextSuccessful = Math.min(1000000, u.successfulVisits + 1);
      const nextToday = Math.min(10000, u.visitedToday + 1);

      await tx.insert(activities).values({
        id: activityId,
        uid: params.uid,
        type: 'visit',
        title: (params.title || 'Smartlink').slice(0, 80) || 'Smartlink',
        description: `Visited ${params.type === 'smartlink' ? 'Smartlink' : 'Website'} by ${
          params.ownerName || 'Member'
        } (+1 Visit Credit)`.slice(0, 180),
        category: (params.category || 'Other').slice(0, 40) || 'Other',
        pointsDelta: nextPoints - u.totalPoints,
        targetId: String(params.linkId || '').slice(0, 128),
        createdAt: now,
      });

      const updatedRows = await tx
        .update(users)
        .set({
          totalPoints: nextPoints,
          totalVisits: nextVisits,
          successfulVisits: nextSuccessful,
          visitedToday: nextToday,
          visitCredits: sql`LEAST(1000000, ${users.visitCredits} + 1)`,
          lastActiveAt: now,
          lastWorkingAt: now,
          updatedAt: now,
        })
        .where(eq(users.uid, params.uid))
        .returning({ visitCredits: users.visitCredits });

      return updatedRows[0]?.visitCredits ?? u.visitCredits + 1;
    });

    return { activityId, visitCredits };
  } catch (error) {
    wrapDbError(error, 'Failed to record verified visit.');
  }
}

export async function unlockShopPerk(params: {
  uid: string;
  nextUnlockedIds: unknown;
  activeAccent: unknown;
}) {
  try {
    const cleanIds = Array.isArray(params.nextUnlockedIds)
      ? params.nextUnlockedIds.slice(0, 20).map((v) => String(v).slice(0, 40))
      : [];
    const accent = sanitizeAccent(params.activeAccent);
    await db
      .update(users)
      .set({
        unlockedShopIds: cleanIds,
        activeAccent: accent,
        updatedAt: new Date(),
      })
      .where(eq(users.uid, params.uid));
  } catch (error) {
    wrapDbError(error, 'Failed to unlock shop perk.');
  }
}

export async function toggleFollow(params: {
  followerUid: string;
  followerName: string;
  followerUsername: string;
  followerAvatar: string;
  targetId: string;
  targetName: string;
  targetUsername: string;
  targetAvatar: string;
  targetIsRealUser: boolean;
  currentlyFollowing: boolean;
}) {
  try {
    if (params.followerUid === params.targetId) {
      throw new DomainError('You cannot follow your own account.');
    }

    const followId = `${params.followerUid}_${params.targetId}`;
    const now = new Date();

    await db.transaction(async (tx) => {
      const existing = await tx
        .select({ id: follows.id })
        .from(follows)
        .where(eq(follows.id, followId))
        .limit(1);

      const alreadyExists = existing.length > 0;
      if (!params.currentlyFollowing && alreadyExists) return;
      if (params.currentlyFollowing && !alreadyExists) return;

      const followerRows = await tx
        .select({ followingCount: users.followingCount })
        .from(users)
        .where(eq(users.uid, params.followerUid))
        .limit(1);
      const targetRows = params.targetIsRealUser
        ? await tx
            .select({ followersCount: users.followersCount })
            .from(users)
            .where(eq(users.uid, params.targetId))
            .limit(1)
        : [];

      if (!params.currentlyFollowing) {
        await tx.insert(follows).values({
          id: followId,
          followerId: params.followerUid,
          followerName: params.followerName.slice(0, 50),
          followerUsername: params.followerUsername.slice(0, 32),
          followerAvatar: params.followerAvatar.slice(0, 140000),
          targetId: params.targetId,
          targetName: params.targetName.slice(0, 50),
          targetUsername: params.targetUsername.slice(0, 32),
          targetAvatar: params.targetAvatar.slice(0, 140000),
          isRealTarget: Boolean(params.targetIsRealUser),
          createdAt: now,
        });

        await tx.insert(activities).values({
          id: crypto.randomUUID(),
          uid: params.followerUid,
          type: 'follow',
          title: `Followed ${params.targetName}`.slice(0, 80),
          description: `Started following ${params.targetUsername}`,
          category: 'Social',
          pointsDelta: 0,
          targetId: params.targetId.slice(0, 128),
          createdAt: now,
        });

        if (followerRows.length > 0) {
          await tx
            .update(users)
            .set({
              followingCount: Math.min(1000000, followerRows[0].followingCount + 1),
              updatedAt: now,
            })
            .where(eq(users.uid, params.followerUid));
        }

        if (targetRows.length > 0) {
          await tx
            .update(users)
            .set({
              followersCount: Math.min(1000000, targetRows[0].followersCount + 1),
              updatedAt: now,
            })
            .where(eq(users.uid, params.targetId));
        }
      } else {
        await tx.delete(follows).where(eq(follows.id, followId));

        await tx.insert(activities).values({
          id: crypto.randomUUID(),
          uid: params.followerUid,
          type: 'unfollow',
          title: `Unfollowed ${params.targetName}`.slice(0, 80),
          description: `Stopped following ${params.targetUsername}`,
          category: 'Social',
          pointsDelta: 0,
          targetId: params.targetId.slice(0, 128),
          createdAt: now,
        });

        if (followerRows.length > 0) {
          await tx
            .update(users)
            .set({
              followingCount: Math.max(0, followerRows[0].followingCount - 1),
              updatedAt: now,
            })
            .where(eq(users.uid, params.followerUid));
        }

        if (targetRows.length > 0) {
          await tx
            .update(users)
            .set({
              followersCount: Math.max(0, targetRows[0].followersCount - 1),
              updatedAt: now,
            })
            .where(eq(users.uid, params.targetId));
        }
      }
    });
  } catch (error) {
    wrapDbError(error, 'Failed to update follow status.');
  }
}

export async function getPublicProfiles(viewerUid?: string) {
  try {
    const rows = await db
      .select()
      .from(users)
      .where(eq(users.isDiscoverable, true))
      .orderBy(desc(users.totalPoints))
      .limit(100);

    return rows.map((row) => {
      const userSettings = sanitizeUserSettings(row.settings);
      const shouldMask = userSettings.anonymousLeaderboard && row.uid !== viewerUid;
      const anonTag = row.uid.replace(/[^a-zA-Z0-9]/g, '').toLowerCase().slice(0, 5) || 'member';
      return {
        uid: row.uid,
        username: shouldMask ? `anon_${anonTag}` : row.username,
        displayName: shouldMask ? 'Anonymous Member' : row.displayName,
        bio: shouldMask ? 'Privacy mode active' : row.bio,
        photoURL: shouldMask ? DEFAULT_FALLBACK_AVATAR : row.photoUrl || DEFAULT_FALLBACK_AVATAR,
        specialty: row.specialty,
        activeAccent: sanitizeAccent(row.activeAccent),
        totalPoints: row.totalPoints,
        totalVisits: row.totalVisits,
        followersCount: row.followersCount,
        followingCount: row.followingCount,
      };
    });
  } catch (error) {
    wrapDbError(error, 'Failed to load public profiles.');
  }
}

export async function getUserFollows(uid: string) {
  try {
    const [followingRows, followerRows] = await Promise.all([
      db
        .select()
        .from(follows)
        .where(eq(follows.followerId, uid))
        .orderBy(desc(follows.createdAt))
        .limit(100),
      db
        .select()
        .from(follows)
        .where(eq(follows.targetId, uid))
        .orderBy(desc(follows.createdAt))
        .limit(100),
    ]);

    const mapEdge = (row: typeof follows.$inferSelect) => ({
      id: row.id,
      followerId: row.followerId,
      followerName: row.followerName,
      followerUsername: row.followerUsername,
      followerAvatar: row.followerAvatar || DEFAULT_FALLBACK_AVATAR,
      targetId: row.targetId,
      targetName: row.targetName,
      targetUsername: row.targetUsername,
      targetAvatar: row.targetAvatar || DEFAULT_FALLBACK_AVATAR,
      isRealTarget: row.isRealTarget,
      createdAtMs: row.createdAt.getTime(),
    });

    return {
      following: followingRows.map(mapEdge),
      followers: followerRows.map(mapEdge),
    };
  } catch (error) {
    wrapDbError(error, 'Failed to load follow relationships.');
  }
}

export async function getUserActivities(uid: string) {
  try {
    const rows = await db
      .select()
      .from(activities)
      .where(eq(activities.uid, uid))
      .orderBy(desc(activities.createdAt))
      .limit(50);

    return rows.map((row) => ({
      id: row.id,
      uid: row.uid,
      type:
        row.type === 'visit' ||
        row.type === 'points' ||
        row.type === 'follow' ||
        row.type === 'unfollow' ||
        row.type === 'profile_update'
          ? row.type
          : 'visit',
      title: row.title,
      description: row.description,
      category: row.category,
      pointsDelta: row.pointsDelta,
      targetId: row.targetId ?? undefined,
      createdAtMs: row.createdAt.getTime(),
    }));
  } catch (error) {
    wrapDbError(error, 'Failed to load activity history.');
  }
}

export async function getApprovedLinks() {
  try {
    const rows = await db
      .select()
      .from(links)
      .where(
        and(
          ne(links.status, 'rejected'),
          or(eq(links.status, 'approved'), eq(links.type, 'smartlink'))
        )
      )
      .orderBy(desc(links.isHttps), desc(links.updatedAt))
      .limit(500);

    const ownerIds = Array.from(new Set(rows.map((r) => r.ownerId)));
    const pausedOwners = new Set<string>();
    const ownerCredits = new Map<string, number>();
    const proxyUnlockedOwners = new Set<string>();
    if (ownerIds.length > 0) {
      const [ownerRows, proxyRows] = await Promise.all([
        db
          .select({
            uid: users.uid,
            visitCredits: users.visitCredits,
            settings: users.settings,
          })
          .from(users)
          .where(inArray(users.uid, ownerIds)),
        db
          .select({
            uid: proxyEntitlements.uid,
            active: proxyEntitlements.active,
            remainingBytes: proxyEntitlements.remainingBytes,
          })
          .from(proxyEntitlements)
          .where(inArray(proxyEntitlements.uid, ownerIds)),
      ]);

      for (const pe of proxyRows) {
        if (pe.active && (pe.remainingBytes ?? 0) > 0) {
          proxyUnlockedOwners.add(pe.uid);
        }
      }

      for (const owner of ownerRows) {
        const credits = Math.max(0, owner.visitCredits ?? 0);
        ownerCredits.set(owner.uid, credits);
        const cfg = sanitizeUserSettings(owner.settings);
        if (cfg.pauseLinksWhenLowCredits && credits <= cfg.minCreditsToKeepLive) {
          pausedOwners.add(owner.uid);
        }
      }
    }

    const activeRows = rows.filter((r) => !pausedOwners.has(r.ownerId));

    // Group active links by owner and sum delivered impressions per owner for fair rotation
    const byOwner = new Map<string, typeof activeRows>();
    const deliveredByOwner = new Map<string, number>();
    for (const row of activeRows) {
      let bucket = byOwner.get(row.ownerId);
      if (!bucket) {
        bucket = [];
        byOwner.set(row.ownerId, bucket);
      }
      bucket.push(row);
      deliveredByOwner.set(
        row.ownerId,
        (deliveredByOwner.get(row.ownerId) ?? 0) + (row.impressionsDelivered ?? 0)
      );
    }

    // Order each owner's links by HTTPS first, fewest delivered impressions, then newest update
    for (const bucket of byOwner.values()) {
      bucket.sort(
        (a, b) =>
          Number(b.isHttps) - Number(a.isHttps) ||
          (a.impressionsDelivered ?? 0) - (b.impressionsDelivered ?? 0) ||
          (b.updatedAt?.getTime() ?? 0) - (a.updatedAt?.getTime() ?? 0)
      );
    }

    // Funded owners (visitCredits > 0) always go first so real Chrome visits execute immediately
    // instead of stalling as pending on 0-credit owners. Within each tier, lowest-delivered owners go first.
    const interleaveOwners = (uids: string[]) => {
      const sortedUids = [...uids].sort(
        (a, b) =>
          (deliveredByOwner.get(a) ?? 0) - (deliveredByOwner.get(b) ?? 0) ||
          (ownerCredits.get(b) ?? 0) - (ownerCredits.get(a) ?? 0)
      );
      const out: typeof activeRows = [];
      let round = 0;
      let added = true;
      while (added) {
        added = false;
        for (const uid of sortedUids) {
          const bucket = byOwner.get(uid);
          if (bucket && round < bucket.length) {
            out.push(bucket[round]);
            added = true;
          }
        }
        round += 1;
      }
      return out;
    };

    const allOwners = Array.from(byOwner.keys());
    const fundedOwners = allOwners.filter((uid) => (ownerCredits.get(uid) ?? 0) > 0);
    const unfundedOwners = allOwners.filter((uid) => (ownerCredits.get(uid) ?? 0) <= 0);
    const orderedRows = [
      ...interleaveOwners(fundedOwners),
      ...interleaveOwners(unfundedOwners),
    ];

    return orderedRows.map((r) => ({
      ...mapLinkRow(r),
      status: 'approved' as const,
      ownerProxyUnlocked: proxyUnlockedOwners.has(r.ownerId),
    }));
  } catch (error) {
    wrapDbError(error, 'Failed to load community links.');
  }
}

export async function getMyLinks(uid: string) {
  try {
    const rows = await db
      .select()
      .from(links)
      .where(eq(links.ownerId, uid))
      .orderBy(desc(links.updatedAt))
      .limit(100);

    return rows.map(mapLinkRow);
  } catch (error) {
    wrapDbError(error, 'Failed to load your submitted links.');
  }
}

export async function getMyLinkVisits(uid: string) {
  try {
    const rows = await db
      .select()
      .from(linkVisits)
      .where(eq(linkVisits.uid, uid))
      .orderBy(desc(linkVisits.createdAt))
      .limit(100);

    return rows.map((row) => ({
      id: row.id,
      uid: row.uid,
      linkId: row.linkId,
      linkTitle: row.linkTitle,
      linkType: row.linkType === 'website' ? ('website' as const) : ('smartlink' as const),
      category: row.category,
      domain: row.domain,
      url: row.url,
      createdAtMs: row.createdAt.getTime(),
    }));
  } catch (error) {
    wrapDbError(error, 'Failed to load visit history.');
  }
}

export async function checkDuplicateUrlKey(urlKey: string) {
  try {
    const rows = await db
      .select({ id: links.id })
      .from(links)
      .where(eq(links.urlKey, urlKey))
      .limit(1);

    if (rows.length === 0) {
      return { isDuplicate: false };
    }
    return {
      isDuplicate: true,
      existingLinkId: rows[0].id,
    };
  } catch (error) {
    wrapDbError(error, 'Failed to check duplicate link.');
  }
}

export async function submitLink(params: {
  uid: string;
  ownerName: string;
  ownerUsername: string;
  ownerAvatar: string;
  type: 'smartlink' | 'website';
  title: string;
  description: string;
  rawUrl: string;
  category: string;
  cooldownSec?: number;
  targetGeos?: string[];
}) {
  try {
    const validation = validateAndNormalizeUrl(params.rawUrl || '');
    if (!validation.valid || !validation.url || !validation.normalizedUrl || !validation.domain) {
      throw new DomainError(validation.error || 'Invalid URL.');
    }

    const cleanTitle = (params.title || '').trim().slice(0, 80);
    if (cleanTitle.length < 3) {
      throw new DomainError('Link title must be at least 3 characters.');
    }

    const cleanDescription = (params.description || '').trim().slice(0, 300);
    if (cleanDescription.length < 10) {
      throw new DomainError('Description must be at least 10 characters.');
    }

    const cleanType = params.type === 'website' ? 'website' : 'smartlink';
    const cleanCategory = (params.category || '').trim().slice(0, 40) || 'Other';
    const safeTargetGeos = sanitizeTargetGeos(params.targetGeos);
    const urlKey = await computeUrlKey(validation.normalizedUrl);
    const cooldownSec = clampSafeCooldownSec(params.cooldownSec);
    const id = crypto.randomUUID();
    const now = new Date();

    const sysSettings = await getSystemSettings();
    const submittedHost = validation.domain.toLowerCase().replace(/^www\./, '');
    if (
      sysSettings.blockedDomains.some(
        (blocked) => submittedHost === blocked || submittedHost.endsWith(`.${blocked}`)
      )
    ) {
      throw new DomainError(`Domain "${validation.domain}" is blocked by platform policy.`, 403);
    }

    const existingOwned = await db
      .select({ count: sql<number>`count(*)::int` })
      .from(links)
      .where(eq(links.ownerId, params.uid));
    if ((existingOwned[0]?.count ?? 0) >= MAX_LINKS_PER_USER) {
      throw new DomainError(
        `Maximum ${MAX_LINKS_PER_USER} links allowed per account. Delete an existing link to add a new one.`,
        400
      );
    }

    const dup = await db
      .select({ id: links.id })
      .from(links)
      .where(eq(links.urlKey, urlKey))
      .limit(1);
    if (dup.length > 0) {
      throw new DomainError(
        'This URL has already been submitted. Duplicate links are not permitted.',
        409
      );
    }

    await db.insert(links).values({
      id,
      ownerId: params.uid,
      ownerName: (params.ownerName || 'Member').trim().slice(0, 50) || 'Member',
      ownerUsername: (params.ownerUsername || '@member').trim().slice(0, 32) || '@member',
      ownerAvatar: (params.ownerAvatar || '').slice(0, 140000),
      type: cleanType,
      title: cleanTitle,
      description: cleanDescription,
      url: validation.url,
      normalizedUrl: validation.normalizedUrl,
      urlKey,
      domain: validation.domain.slice(0, 120),
      isHttps: Boolean(validation.isHttps),
      category: cleanCategory,
      status:
        cleanType === 'smartlink' || !sysSettings.websiteModerationRequired
          ? 'approved'
          : 'pending',
      cooldownSec,
      targetGeos: safeTargetGeos,
      reportCount: 0,
      createdAt: now,
      updatedAt: now,
    });

    return { id };
  } catch (error) {
    if (
      typeof error === 'object' &&
      error !== null &&
      'code' in error &&
      (error as { code?: string }).code === '23505'
    ) {
      throw new DomainError(
        'This URL has already been submitted. Duplicate links are not permitted.',
        409
      );
    }
    wrapDbError(error, 'Failed to submit link.');
  }
}

export async function updateOwnLink(params: {
  uid: string;
  linkId: string;
  type: 'smartlink' | 'website';
  title: string;
  description: string;
  rawUrl: string;
  category: string;
  targetGeos?: string[];
}) {
  try {
    const validation = validateAndNormalizeUrl(params.rawUrl || '');
    if (!validation.valid || !validation.url || !validation.normalizedUrl || !validation.domain) {
      throw new DomainError(validation.error || 'Invalid URL.');
    }

    const cleanTitle = (params.title || '').trim().slice(0, 80);
    if (cleanTitle.length < 3) {
      throw new DomainError('Link title must be at least 3 characters.');
    }

    const cleanDescription = (params.description || '').trim().slice(0, 300);
    if (cleanDescription.length < 10) {
      throw new DomainError('Description must be at least 10 characters.');
    }

    const cleanType = params.type === 'website' ? 'website' : 'smartlink';
    const cleanCategory = (params.category || '').trim().slice(0, 40);
    const safeCategory = cleanCategory.length >= 2 ? cleanCategory : 'Other';
    const nextUrlKey = await computeUrlKey(validation.normalizedUrl);

    await db.transaction(async (tx) => {
      const existingRows = await tx
        .select()
        .from(links)
        .where(eq(links.id, params.linkId))
        .limit(1);

      if (existingRows.length === 0) {
        throw new DomainError('This link no longer exists.', 404);
      }

      const existing = existingRows[0];
      if (existing.ownerId !== params.uid) {
        throw new DomainError('You can only edit links you submitted.', 403);
      }

      const conflict = await tx
        .select({ id: links.id })
        .from(links)
        .where(and(eq(links.urlKey, nextUrlKey), ne(links.id, params.linkId)))
        .limit(1);
      if (conflict.length > 0) {
        throw new DomainError('Another link already uses this destination URL.', 409);
      }

      const sysSettings = await getSystemSettings();
      const submittedHost = validation.domain!.toLowerCase().replace(/^www\./, '');
      if (
        sysSettings.blockedDomains.some(
          (blocked) => submittedHost === blocked || submittedHost.endsWith(`.${blocked}`)
        )
      ) {
        throw new DomainError(`Domain "${validation.domain}" is blocked by platform policy.`, 403);
      }

      const safeTargetGeos = sanitizeTargetGeos(params.targetGeos ?? existing.targetGeos);
      const safeCooldown = clampSafeCooldownSec(existing.cooldownSec);

      await tx
        .update(links)
        .set({
          type: cleanType,
          title: cleanTitle,
          description: cleanDescription,
          url: validation.url!,
          normalizedUrl: validation.normalizedUrl!,
          urlKey: nextUrlKey,
          domain: validation.domain!.slice(0, 120),
          isHttps: Boolean(validation.isHttps),
          category: safeCategory,
          cooldownSec: safeCooldown,
          targetGeos: safeTargetGeos,
          status:
            cleanType === 'smartlink' || !sysSettings.websiteModerationRequired
              ? 'approved'
              : 'pending',
          updatedAt: new Date(),
        })
        .where(eq(links.id, params.linkId));
    });
  } catch (error) {
    wrapDbError(error, 'Failed to update link.');
  }
}

export async function deleteLink(params: {
  linkId: string;
  actorUid: string;
  actorEmail: string;
  asAdmin: boolean;
  reason?: string;
}) {
  try {
    await db.transaction(async (tx) => {
      const existingRows = await tx
        .select()
        .from(links)
        .where(eq(links.id, params.linkId))
        .limit(1);

      if (existingRows.length === 0) {
        throw new DomainError('This link no longer exists.', 404);
      }

      const existing = existingRows[0];
      if (!params.asAdmin && existing.ownerId !== params.actorUid) {
        throw new DomainError('You can only delete your own links.', 403);
      }

      await tx.delete(links).where(eq(links.id, params.linkId));

      if (params.asAdmin) {
        await tx.insert(moderationLogs).values({
          id: crypto.randomUUID(),
          linkId: existing.id,
          linkTitle: existing.title.slice(0, 80),
          targetOwnerId: existing.ownerId,
          action: 'remove',
          reason: (params.reason || 'Removed by administrator').trim().slice(0, 240),
          adminUid: params.actorUid,
          adminEmail: params.actorEmail.slice(0, 120),
          createdAt: new Date(),
        });
      }
    });
  } catch (error) {
    wrapDbError(error, 'Failed to delete link.');
  }
}

export async function recordExternalLinkOpen(params: {
  uid: string;
  linkId: string;
  linkTitle: string;
  linkType: string;
  category: string;
  domain: string;
  url: string;
  country?: string;
  durationSec?: number;
  cooldownSec?: number;
}) {
  try {
    const urlCheck = validateAndNormalizeUrl(params.url || '');
    const safeUrl =
      urlCheck.valid && urlCheck.url
        ? urlCheck.url
        : /^https?:\/\/\S{4,}$/.test((params.url || '').trim())
          ? params.url.trim().slice(0, 500)
          : 'https://example.com';
    const rawDomain = (urlCheck.domain || params.domain || '').trim();
    const safeDomain = rawDomain.length >= 3 ? rawDomain.slice(0, 120) : 'example.com';
    const safeTitle = (params.linkTitle || '').trim().slice(0, 80) || 'Smartlink';
    const safeCategory = (params.category || '').trim().slice(0, 40) || 'Other';
    const safeDuration =
      typeof params.durationSec === 'number' && Number.isFinite(params.durationSec)
        ? Math.max(20, Math.min(35, Math.round(params.durationSec)))
        : 25;
    const safeCooldown = clampSafeCooldownSec(params.cooldownSec);
    const safeCountry =
      typeof params.country === 'string' && params.country.trim()
        ? params.country.trim().toUpperCase().slice(0, 10)
        : null;
    const id = crypto.randomUUID();
    const now = new Date();

    return await db.transaction(async (tx) => {
      await tx.insert(linkVisits).values({
        id,
        uid: params.uid,
        linkId: params.linkId,
        linkTitle: safeTitle,
        linkType: params.linkType === 'website' ? 'website' : 'smartlink',
        category: safeCategory,
        domain: safeDomain,
        url: safeUrl,
        durationSec: safeDuration,
        cooldownSec: safeCooldown,
        createdAt: now,
      });

      const linkRows = await tx
        .select({ id: links.id, ownerId: links.ownerId, url: links.url })
        .from(links)
        .where(eq(links.id, params.linkId))
        .limit(1);

      if (linkRows.length === 0 || linkRows[0].ownerId === params.uid) {
        return {
          id,
          impressionStatus: 'skipped' as const,
          ownerUid: null as string | null,
          ownerProxyUnlocked: false,
          targetUrl: safeUrl,
        };
      }

      const targetLink = linkRows[0];
      const proxyEntRows = await tx
        .select({
          active: proxyEntitlements.active,
          remainingBytes: proxyEntitlements.remainingBytes,
        })
        .from(proxyEntitlements)
        .where(eq(proxyEntitlements.uid, targetLink.ownerId))
        .limit(1);
      const ownerProxyRow = proxyEntRows[0];
      const ownerProxyUnlocked = Boolean(
        ownerProxyRow &&
          ownerProxyRow.active &&
          (ownerProxyRow.remainingBytes ?? 0) > 0
      );
      const resolvedTargetUrl = targetLink.url || safeUrl;

      const deducted = await tx
        .update(users)
        .set({
          visitCredits: sql`${users.visitCredits} - 1`,
          updatedAt: now,
        })
        .where(and(eq(users.uid, targetLink.ownerId), gt(users.visitCredits, 0)))
        .returning({ visitCredits: users.visitCredits });

      if (deducted.length > 0) {
        await tx.insert(linkImpressions).values({
          id: crypto.randomUUID(),
          linkId: targetLink.id,
          ownerUid: targetLink.ownerId,
          visitorUid: params.uid,
          targetUrl: resolvedTargetUrl,
          country: safeCountry,
          status: 'delivered',
          createdAt: now,
          deliveredAt: now,
        });

        await tx
          .update(links)
          .set({
            impressionsDelivered: sql`${links.impressionsDelivered} + 1`,
            updatedAt: now,
          })
          .where(eq(links.id, targetLink.id));

        return {
          id,
          impressionStatus: 'delivered' as const,
          ownerUid: targetLink.ownerId,
          ownerProxyUnlocked,
          targetUrl: resolvedTargetUrl,
        };
      }

      await tx.insert(linkImpressions).values({
        id: crypto.randomUUID(),
        linkId: targetLink.id,
        ownerUid: targetLink.ownerId,
        visitorUid: params.uid,
        targetUrl: resolvedTargetUrl,
        country: safeCountry,
        status: 'pending',
        createdAt: now,
        deliveredAt: null,
      });

      await tx
        .update(links)
        .set({
          pendingImpressions: sql`${links.pendingImpressions} + 1`,
          updatedAt: now,
        })
        .where(eq(links.id, targetLink.id));

      return {
        id,
        impressionStatus: 'pending' as const,
        ownerUid: targetLink.ownerId,
        ownerProxyUnlocked,
        targetUrl: resolvedTargetUrl,
      };
    });
  } catch (error) {
    wrapDbError(error, 'Failed to record link visit.');
  }
}

export async function isUserProxyUnlocked(uid: string): Promise<boolean> {
  if (!uid) return false;
  try {
    const rows = await db
      .select({
        active: proxyEntitlements.active,
        remainingBytes: proxyEntitlements.remainingBytes,
      })
      .from(proxyEntitlements)
      .where(eq(proxyEntitlements.uid, uid))
      .limit(1);
    const row = rows[0];
    return Boolean(row && row.active && (row.remainingBytes ?? 0) > 0);
  } catch (error) {
    wrapDbError(error, 'Failed to verify Proxy Unlock status.');
  }
}

export async function deductProxyPointsForOwner(
  uid: string,
  pointsToDeduct: number = 1,
  bytesUsed: number = 0
): Promise<{ remainingPoints: number; active: boolean } | null> {
  const safePts = Math.max(0, Math.round(Number.isFinite(pointsToDeduct) ? pointsToDeduct : 0));
  const safeBytes = Math.max(0, Math.round(Number.isFinite(bytesUsed) ? bytesUsed : 0));
  if (!uid || (safePts <= 0 && safeBytes <= 0)) return null;
  try {
    const now = new Date();
    const updated = await db
      .update(proxyEntitlements)
      .set({
        remainingPoints: sql`GREATEST(0, ${proxyEntitlements.remainingPoints} - ${safePts})`,
        totalPointsUsed: sql`${proxyEntitlements.totalPointsUsed} + ${safePts}`,
        totalBytesUsed: sql`${proxyEntitlements.totalBytesUsed} + ${safeBytes}`,
        remainingBytes: sql`GREATEST(0, ${proxyEntitlements.remainingBytes} - ${safeBytes})`,
        active: sql`GREATEST(0, ${proxyEntitlements.remainingBytes} - ${safeBytes}) > 0`,
        updatedAt: now,
      })
      .where(eq(proxyEntitlements.uid, uid))
      .returning({
        remainingPoints: proxyEntitlements.remainingPoints,
        active: proxyEntitlements.active,
      });
    return updated[0] ?? null;
  } catch (error) {
    console.error('[proxy-points] Failed to deduct proxy points:', error);
    return null;
  }
}

export async function deductProxyBytesForOwner(
  uid: string,
  bytesToDeduct: number
): Promise<{ remainingBytes: number; active: boolean } | null> {
  const safeBytes = Math.max(0, Math.round(Number.isFinite(bytesToDeduct) ? bytesToDeduct : 0));
  if (!uid || safeBytes <= 0) return null;
  try {
    const now = new Date();
    const updated = await db
      .update(proxyEntitlements)
      .set({
        remainingBytes: sql`GREATEST(0, ${proxyEntitlements.remainingBytes} - ${safeBytes})`,
        totalBytesUsed: sql`${proxyEntitlements.totalBytesUsed} + ${safeBytes}`,
        active: sql`GREATEST(0, ${proxyEntitlements.remainingBytes} - ${safeBytes}) > 0`,
        updatedAt: now,
      })
      .where(eq(proxyEntitlements.uid, uid))
      .returning({
        remainingBytes: proxyEntitlements.remainingBytes,
        active: proxyEntitlements.active,
      });
    return updated[0] ?? null;
  } catch (error) {
    console.error('[proxy-bytes] Failed to deduct proxy bytes:', error);
    return null;
  }
}

export async function claimPendingImpressionsForOwner(ownerUid: string) {
  try {
    const now = new Date();
    return await db.transaction(async (tx) => {
      const ownerRows = await tx
        .select({ visitCredits: users.visitCredits })
        .from(users)
        .where(eq(users.uid, ownerUid))
        .for('update')
        .limit(1);

      const availableCredits = ownerRows[0]?.visitCredits ?? 0;
      if (availableCredits <= 0) {
        return {
          claimed: [] as Array<{
            id: string;
            linkId: string;
            targetUrl: string;
            country: string | null;
          }>,
          remainingCredits: Math.max(0, availableCredits),
        };
      }

      const pendingRows = await tx
        .select()
        .from(linkImpressions)
        .where(
          and(eq(linkImpressions.ownerUid, ownerUid), eq(linkImpressions.status, 'pending'))
        )
        .orderBy(asc(linkImpressions.createdAt))
        .limit(availableCredits);

      if (pendingRows.length === 0) {
        return {
          claimed: [] as Array<{
            id: string;
            linkId: string;
            targetUrl: string;
            country: string | null;
          }>,
          remainingCredits: availableCredits,
        };
      }

      const claimedIds = pendingRows.map((row) => row.id);
      const updatedUserRows = await tx
        .update(users)
        .set({
          visitCredits: sql`GREATEST(0, ${users.visitCredits} - ${pendingRows.length})`,
          updatedAt: now,
        })
        .where(eq(users.uid, ownerUid))
        .returning({ visitCredits: users.visitCredits });

      await tx
        .update(linkImpressions)
        .set({
          status: 'delivered',
          deliveredAt: now,
        })
        .where(inArray(linkImpressions.id, claimedIds));

      const countByLink = new Map<string, number>();
      for (const row of pendingRows) {
        countByLink.set(row.linkId, (countByLink.get(row.linkId) ?? 0) + 1);
      }

      for (const [linkId, count] of countByLink.entries()) {
        await tx
          .update(links)
          .set({
            impressionsDelivered: sql`${links.impressionsDelivered} + ${count}`,
            pendingImpressions: sql`GREATEST(0, ${links.pendingImpressions} - ${count})`,
            updatedAt: now,
          })
          .where(eq(links.id, linkId));
      }

      return {
        claimed: pendingRows.map((row) => ({
          id: row.id,
          linkId: row.linkId,
          targetUrl: row.targetUrl,
          country: row.country ?? null,
        })),
        remainingCredits: updatedUserRows[0]?.visitCredits ?? Math.max(0, availableCredits - pendingRows.length),
      };
    });
  } catch (error) {
    wrapDbError(error, 'Failed to release pending impressions.');
  }
}

export async function reportLink(params: {
  linkId: string;
  reporterUid: string;
  reporterUsername: string;
  reason: string;
}) {
  try {
    const cleanReason = (params.reason || '').trim().slice(0, 240);
    if (cleanReason.length < 5) {
      throw new DomainError('Please provide a clear reason (at least 5 characters).');
    }

    const reportId = `${params.reporterUid}_${params.linkId}`;
    const now = new Date();

    await db.transaction(async (tx) => {
      const existingReport = await tx
        .select({ id: linkReports.id })
        .from(linkReports)
        .where(eq(linkReports.id, reportId))
        .limit(1);

      if (existingReport.length > 0) {
        throw new DomainError('You have already submitted a report for this link.', 409);
      }

      const linkRows = await tx
        .select()
        .from(links)
        .where(eq(links.id, params.linkId))
        .limit(1);
      if (linkRows.length === 0) {
        throw new DomainError('This link is no longer available.', 404);
      }

      const targetLink = linkRows[0];

      await tx.insert(linkReports).values({
        id: reportId,
        linkId: targetLink.id,
        linkTitle: targetLink.title.slice(0, 80),
        linkUrl: targetLink.url.slice(0, 500),
        reporterId: params.reporterUid,
        reporterUsername: params.reporterUsername.slice(0, 32),
        reason: cleanReason,
        status: 'open',
        createdAt: now,
        updatedAt: now,
      });

      await tx
        .update(links)
        .set({
          reportCount: Math.min(10000, targetLink.reportCount + 1),
          updatedAt: now,
        })
        .where(eq(links.id, targetLink.id));
    });
  } catch (error) {
    wrapDbError(error, 'Failed to submit link report.');
  }
}

export async function getAdminOverview() {
  try {
    const [allLinkRows, reportRows, logRows, paymentRows] = await Promise.all([
      db.select().from(links).orderBy(desc(links.updatedAt)).limit(200),
      db.select().from(linkReports).orderBy(desc(linkReports.createdAt)).limit(150),
      db.select().from(moderationLogs).orderBy(desc(moderationLogs.createdAt)).limit(150),
      db.select().from(paymentRequests).orderBy(desc(paymentRequests.createdAt)).limit(150),
    ]);

    return {
      links: allLinkRows.map(mapLinkRow),
      reports: reportRows.map((r) => ({
        id: r.id,
        linkId: r.linkId,
        linkTitle: r.linkTitle,
        linkUrl: r.linkUrl,
        reporterId: r.reporterId,
        reporterUsername: r.reporterUsername,
        reason: r.reason,
        status:
          r.status === 'resolved' || r.status === 'dismissed'
            ? (r.status as 'resolved' | 'dismissed')
            : ('open' as const),
        adminNote: r.adminNote ?? undefined,
        createdAtMs: r.createdAt.getTime(),
        updatedAtMs: r.updatedAt.getTime(),
      })),
      logs: logRows.map((l) => ({
        id: l.id,
        linkId: l.linkId,
        linkTitle: l.linkTitle,
        targetOwnerId: l.targetOwnerId,
        action: l.action as
          | 'approve'
          | 'reject'
          | 'remove'
          | 'resolve_report'
          | 'dismiss_report',
        reason: l.reason,
        adminUid: l.adminUid,
        adminEmail: l.adminEmail,
        createdAtMs: l.createdAt.getTime(),
      })),
      paymentRequests: paymentRows
        .map(mapPaymentRow)
        .sort((a, b) => {
          if (a.status === 'pending' && b.status !== 'pending') return -1;
          if (a.status !== 'pending' && b.status === 'pending') return 1;
          return b.createdAtMs - a.createdAtMs;
        }),
    };
  } catch (error) {
    wrapDbError(error, 'Failed to load admin overview.');
  }
}

export async function moderateLink(params: {
  linkId: string;
  decision: 'approved' | 'rejected';
  note: string;
  adminUid: string;
  adminEmail: string;
}) {
  try {
    const cleanNote = (params.note || '').trim().slice(0, 240);
    const now = new Date();

    await db.transaction(async (tx) => {
      const rows = await tx
        .select()
        .from(links)
        .where(eq(links.id, params.linkId))
        .limit(1);
      if (rows.length === 0) {
        throw new DomainError('This link no longer exists.', 404);
      }

      const target = rows[0];
      await tx
        .update(links)
        .set({
          status: params.decision,
          moderationNote: cleanNote,
          moderatedBy: params.adminUid,
          moderatedAt: now,
          updatedAt: now,
        })
        .where(eq(links.id, params.linkId));

      await tx.insert(moderationLogs).values({
        id: crypto.randomUUID(),
        linkId: target.id,
        linkTitle: target.title.slice(0, 80),
        targetOwnerId: target.ownerId,
        action: params.decision === 'approved' ? 'approve' : 'reject',
        reason:
          cleanNote ||
          (params.decision === 'approved'
            ? 'Approved for public directory'
            : 'Rejected by moderator'),
        adminUid: params.adminUid,
        adminEmail: params.adminEmail.slice(0, 120),
        createdAt: now,
      });
    });
  } catch (error) {
    wrapDbError(error, 'Failed to moderate link.');
  }
}

export async function resolveReport(params: {
  reportId: string;
  action: 'resolve_and_remove' | 'dismiss';
  adminNote: string;
  adminUid: string;
  adminEmail: string;
}) {
  try {
    const cleanNote = (params.adminNote || '').trim().slice(0, 240);
    const now = new Date();

    await db.transaction(async (tx) => {
      const reportRows = await tx
        .select()
        .from(linkReports)
        .where(eq(linkReports.id, params.reportId))
        .limit(1);
      if (reportRows.length === 0) {
        throw new DomainError('Report not found.', 404);
      }
      const rep = reportRows[0];

      await tx
        .update(linkReports)
        .set({
          status: params.action === 'resolve_and_remove' ? 'resolved' : 'dismissed',
          adminNote:
            cleanNote ||
            (params.action === 'resolve_and_remove' ? 'Link removed' : 'Report dismissed'),
          updatedAt: now,
        })
        .where(eq(linkReports.id, params.reportId));

      let targetOwnerId = rep.reporterId;
      if (params.action === 'resolve_and_remove' && rep.linkId) {
        const linkRows = await tx
          .select()
          .from(links)
          .where(eq(links.id, rep.linkId))
          .limit(1);
        if (linkRows.length > 0) {
          targetOwnerId = linkRows[0].ownerId;
          await tx.delete(links).where(eq(links.id, rep.linkId));
        }
      }

      await tx.insert(moderationLogs).values({
        id: crypto.randomUUID(),
        linkId: rep.linkId,
        linkTitle: rep.linkTitle.slice(0, 80),
        targetOwnerId,
        action: params.action === 'resolve_and_remove' ? 'resolve_report' : 'dismiss_report',
        reason: (
          cleanNote ||
          (params.action === 'resolve_and_remove'
            ? `Removed reported link: ${rep.reason}`
            : `Dismissed report: ${rep.reason}`)
        ).slice(0, 240),
        adminUid: params.adminUid,
        adminEmail: params.adminEmail.slice(0, 120),
        createdAt: now,
      });
    });
  } catch (error) {
    wrapDbError(error, 'Failed to resolve report.');
  }
}

function mapPaymentRow(row: typeof paymentRequests.$inferSelect) {
  const plan = resolvePaymentPlan(row.planId);
  return {
    id: row.id,
    uid: row.uid,
    userName: row.userName,
    userUsername: row.userUsername,
    planId: plan.planId,
    amountBdt: row.amountBdt,
    creditsAmount: plan.creditsAmount > 0 ? plan.creditsAmount : undefined,
    proxyPointsAmount: plan.proxyPointsAmount > 0 ? plan.proxyPointsAmount : undefined,
    proxyMbAmount: plan.proxyMbAmount > 0 ? plan.proxyMbAmount : undefined,
    paymentMethod: row.paymentMethod === 'nagad' ? ('nagad' as const) : ('bkash' as const),
    paymentNumber: row.paymentNumber,
    senderNumber: row.senderNumber ?? undefined,
    transactionId: row.transactionId,
    screenshotUrl: row.screenshotUrl,
    status:
      row.status === 'approved' || row.status === 'rejected'
        ? (row.status as 'approved' | 'rejected')
        : ('pending' as const),
    adminNote: row.adminNote ?? undefined,
    reviewedBy: row.reviewedBy ?? undefined,
    reviewedByEmail: row.reviewedByEmail ?? undefined,
    reviewedAtMs: row.reviewedAt ? row.reviewedAt.getTime() : undefined,
    createdAtMs: row.createdAt.getTime(),
    updatedAtMs: row.updatedAt.getTime(),
  };
}

export async function getPaymentConfig(defaults: {
  bkashNumber: string;
  nagadNumber: string;
}) {
  try {
    const rows = await db
      .select()
      .from(paymentConfig)
      .where(eq(paymentConfig.id, MULTI5_PLAN_ID))
      .limit(1);

    if (rows.length === 0) {
      return {
        id: MULTI5_PLAN_ID as 'multi_5',
        bkashNumber: defaults.bkashNumber,
        nagadNumber: defaults.nagadNumber,
      };
    }

    const row = rows[0];
    const cleanBkash = (row.bkashNumber || '').trim();
    const cleanNagad = (row.nagadNumber || '').trim();
    return {
      id: MULTI5_PLAN_ID as 'multi_5',
      bkashNumber:
        !cleanBkash || cleanBkash === '01700-000000' ? defaults.bkashNumber : cleanBkash,
      nagadNumber:
        !cleanNagad || cleanNagad === '01800-000000' ? defaults.nagadNumber : cleanNagad,
      updatedBy: row.updatedBy ?? undefined,
      updatedByEmail: row.updatedByEmail ?? undefined,
      updatedAtMs: row.updatedAt.getTime(),
    };
  } catch (error) {
    wrapDbError(error, 'Failed to load payment numbers configuration.');
  }
}

export async function updatePaymentConfig(params: {
  bkashNumber: string;
  nagadNumber: string;
  adminUid: string;
  adminEmail: string;
}) {
  try {
    const now = new Date();
    await db
      .insert(paymentConfig)
      .values({
        id: MULTI5_PLAN_ID,
        bkashNumber: params.bkashNumber,
        nagadNumber: params.nagadNumber,
        updatedBy: params.adminUid,
        updatedByEmail: params.adminEmail.slice(0, 120),
        updatedAt: now,
      })
      .onConflictDoUpdate({
        target: paymentConfig.id,
        set: {
          bkashNumber: params.bkashNumber,
          nagadNumber: params.nagadNumber,
          updatedBy: params.adminUid,
          updatedByEmail: params.adminEmail.slice(0, 120),
          updatedAt: now,
        },
      });

    return {
      id: MULTI5_PLAN_ID as 'multi_5',
      bkashNumber: params.bkashNumber,
      nagadNumber: params.nagadNumber,
      updatedBy: params.adminUid,
      updatedByEmail: params.adminEmail,
      updatedAtMs: now.getTime(),
    };
  } catch (error) {
    wrapDbError(error, 'Failed to update payment configuration.');
  }
}

export async function isTransactionIdUsed(txKey: string) {
  try {
    const rows = await db
      .select({ id: paymentRequests.id })
      .from(paymentRequests)
      .where(eq(paymentRequests.transactionId, txKey))
      .limit(1);
    return rows.length > 0;
  } catch (error) {
    wrapDbError(error, 'Failed to verify Transaction ID uniqueness.');
  }
}

export async function getMyPaymentsAndEntitlement(uid: string) {
  try {
    const [reqRows, entRows, proxyRows, userRows] = await Promise.all([
      db
        .select()
        .from(paymentRequests)
        .where(eq(paymentRequests.uid, uid))
        .orderBy(desc(paymentRequests.createdAt))
        .limit(25),
      db
        .select()
        .from(multiEntitlements)
        .where(eq(multiEntitlements.uid, uid))
        .limit(1),
      db
        .select()
        .from(proxyEntitlements)
        .where(eq(proxyEntitlements.uid, uid))
        .limit(1),
      db
        .select({ visitCredits: users.visitCredits })
        .from(users)
        .where(eq(users.uid, uid))
        .limit(1),
    ]);

    const ent = entRows[0];
    const proxyEnt = proxyRows[0];
    return {
      requests: reqRows.map(mapPaymentRow),
      visitCredits: userRows[0]?.visitCredits ?? 0,
      entitlement: ent
        ? {
            uid: ent.uid,
            planId: MULTI5_PLAN_ID as 'multi_5',
            active: ent.active,
            maxConcurrentLinks: ent.maxConcurrentLinks,
            amountBdt: ent.amountBdt,
            sourceRequestId: ent.sourceRequestId,
            transactionId: ent.transactionId,
            approvedBy: ent.approvedBy,
            approvedByEmail: ent.approvedByEmail,
            activatedAtMs: ent.activatedAt.getTime(),
            // 🔴 NEW: expiresAtMs রিটার্ন করা হচ্ছে
            expiresAtMs: ent.expiresAt
              ? ent.expiresAt.getTime()
              : ent.activatedAt.getTime() + MULTI5_SUBSCRIPTION_MS,
            isTrial: Boolean(ent.isTrial),
            trialUsed: Boolean(ent.trialUsed),
            updatedAtMs: ent.updatedAt.getTime(),
          }
        : null,
      proxyEntitlement: proxyEnt
        ? {
            uid: proxyEnt.uid,
            planId: (isProxyPlanId(proxyEnt.planId)
              ? proxyEnt.planId
              : PROXY_200MB_PLAN_ID) as
              | 'proxy_unlock'
              | 'proxy_100pts'
              | 'proxy_250pts'
              | 'proxy_400pts'
              | 'proxy_200mb'
              | 'proxy_500mb'
              | 'proxy_800mb',
            active: proxyEnt.active && (proxyEnt.remainingBytes ?? 0) > 0,
            amountBdt: proxyEnt.amountBdt,
            totalBytesPurchased: Math.max(0, Number(proxyEnt.totalBytesPurchased ?? 0)),
            totalBytesUsed: Math.max(0, Number(proxyEnt.totalBytesUsed ?? 0)),
            remainingBytes: Math.max(0, Number(proxyEnt.remainingBytes ?? 0)),
            totalPointsPurchased: Math.max(0, Number(proxyEnt.totalPointsPurchased ?? 0)),
            totalPointsUsed: Math.max(0, Number(proxyEnt.totalPointsUsed ?? 0)),
            remainingPoints: Math.max(0, Number(proxyEnt.remainingPoints ?? 0)),
            sourceRequestId: proxyEnt.sourceRequestId,
            transactionId: proxyEnt.transactionId,
            approvedBy: proxyEnt.approvedBy,
            approvedByEmail: proxyEnt.approvedByEmail,
            activatedAtMs: proxyEnt.activatedAt.getTime(),
            expiresAtMs: proxyEnt.expiresAt
              ? proxyEnt.expiresAt.getTime()
              : proxyEnt.activatedAt.getTime() + PROXY_UNLOCK_SUBSCRIPTION_MS,
            updatedAtMs: proxyEnt.updatedAt.getTime(),
          }
        : null,
    };
  } catch (error) {
    wrapDbError(error, 'Failed to load payment status.');
  }
}

/**
 * One-time 5-day Multi (5) free trial activation.
 * Atomic: uses a primary-key unique insert so concurrent calls can never grant twice.
 * Once claimed (trialUsed = true) or after any Multi (5) purchase, it can never be claimed again.
 */
export async function claimMulti5FreeTrial(uid: string) {
  try {
    const now = new Date();
    const expiresAt = new Date(now.getTime() + MULTI5_TRIAL_MS);

    return await db.transaction(async (tx) => {
      const inserted = await tx
        .insert(multiEntitlements)
        .values({
          uid,
          planId: MULTI5_PLAN_ID,
          active: true,
          maxConcurrentLinks: MULTI5_CONCURRENT_LINKS,
          amountBdt: 0,
          sourceRequestId: 'trial_5d',
          transactionId: 'FREE-TRIAL-5D',
          approvedBy: 'system_trial',
          approvedByEmail: 'system@infinity-rewards',
          activatedAt: now,
          expiresAt,
          isTrial: true,
          trialUsed: true,
          updatedAt: now,
        })
        .onConflictDoNothing({ target: multiEntitlements.uid })
        .returning();

      if (inserted.length === 0) {
        throw new DomainError(
          'Your one-time 5-day Multi (5) free trial has already been used. Renew for 50 BDT (30 days) to continue.',
          409
        );
      }

      const ent = inserted[0];

      await tx.insert(activities).values({
        id: crypto.randomUUID(),
        uid,
        type: 'points',
        title: 'Activated Multi (5) 5-Day Free Trial',
        description: 'One-time 5-day free trial started. Afterward Multi (5) is 50 BDT per 30 days.',
        category: 'Multi (5)',
        pointsDelta: 0,
        targetId: 'trial_5d',
        createdAt: now,
      });

      return {
        entitlement: {
          uid: ent.uid,
          planId: MULTI5_PLAN_ID as 'multi_5',
          active: ent.active,
          maxConcurrentLinks: ent.maxConcurrentLinks,
          amountBdt: ent.amountBdt,
          sourceRequestId: ent.sourceRequestId,
          transactionId: ent.transactionId,
          approvedBy: ent.approvedBy,
          approvedByEmail: ent.approvedByEmail,
          activatedAtMs: ent.activatedAt.getTime(),
          expiresAtMs: ent.expiresAt.getTime(),
          isTrial: true,
          trialUsed: true,
          updatedAtMs: ent.updatedAt.getTime(),
        },
      };
    });
  } catch (error) {
    wrapDbError(error, 'Failed to activate Multi (5) free trial.');
  }
}

export async function createPaymentRequest(params: {
  uid: string;
  userName: string;
  userUsername: string;
  planId?: unknown;
  paymentMethod: 'bkash' | 'nagad';
  paymentNumber: string;
  senderNumber?: string;
  transactionId: string;
  screenshotUrl: string;
}) {
  try {
    const id = crypto.randomUUID();
    const now = new Date();
    const plan = resolvePaymentPlan(params.planId);

    await db.insert(paymentRequests).values({
      id,
      uid: params.uid,
      userName: params.userName.trim().slice(0, 50) || 'Member',
      userUsername: params.userUsername.trim().slice(0, 32) || '@member',
      planId: plan.planId,
      amountBdt: plan.amountBdt,
      paymentMethod: params.paymentMethod === 'nagad' ? 'nagad' : 'bkash',
      paymentNumber: params.paymentNumber.slice(0, 24),
      senderNumber: params.senderNumber ? params.senderNumber.slice(0, 24) : null,
      transactionId: params.transactionId,
      screenshotUrl: params.screenshotUrl.slice(0, 260000),
      status: 'pending',
      createdAt: now,
      updatedAt: now,
    });

    return { id };
  } catch (error) {
    if (
      typeof error === 'object' &&
      error !== null &&
      'code' in error &&
      (error as { code?: string }).code === '23505'
    ) {
      throw new DomainError(
        'This Transaction ID has already been submitted. Duplicate Transaction IDs are not permitted.',
        409
      );
    }
    wrapDbError(error, 'Failed to submit payment request.');
  }
}

/**
 * Admin approve/reject রিভিউ।
 *
 * Multi (5) এখন মাসিক (৩০ দিন) সাবস্ক্রিপশন।
 * - প্রথমবার approve হলে: expiresAt = now + 30 দিন
 * - আগে থেকে active থাকলে (রিনিউ): expiresAt = existing.expiresAt + 30 দিন
 * - মেয়াদ শেষ হয়ে থাকলে: expiresAt = now + 30 দিন
 */
export async function reviewPaymentRequest(params: {
  requestId: string;
  decision: 'approved' | 'rejected';
  adminNote?: string;
  verifiedProof?: boolean;
  adminUid: string;
  adminEmail: string;
}) {
  try {
    const cleanNote = (params.adminNote ?? '').trim().slice(0, 240);
    const now = new Date();

    return await db.transaction(async (tx) => {
      const rows = await tx
        .select()
        .from(paymentRequests)
        .where(eq(paymentRequests.id, params.requestId))
        .limit(1);

      if (rows.length === 0) {
        throw new DomainError('Payment request not found.', 404);
      }

      const paymentReq = rows[0];
      if (paymentReq.status !== 'pending') {
        throw new DomainError('Only pending payment requests can be reviewed.');
      }

      const plan = resolvePaymentPlan(paymentReq.planId);

      if (params.decision === 'approved') {
        if (!params.verifiedProof) {
          throw new DomainError(
            `Please verify the Transaction ID and Payment Screenshot before approving ${plan.label}.`
          );
        }
        if (
          !paymentReq.transactionId ||
          !paymentReq.screenshotUrl ||
          paymentReq.amountBdt !== plan.amountBdt
        ) {
          throw new DomainError(
            `Incomplete payment proof: cannot approve without valid ${plan.amountBdt} BDT proof.`
          );
        }
      }

      await tx
        .update(paymentRequests)
        .set({
          status: params.decision,
          adminNote:
            cleanNote ||
            (params.decision === 'approved'
              ? plan.creditsAmount > 0
                ? `Payment verified — ${plan.creditsAmount} Visit Credits added to your ID.`
                : plan.proxyMbAmount > 0
                  ? `Payment verified — ${plan.proxyMbAmount} MB Proxy Data added to your account.`
                  : 'Payment verified — Multi (5) subscription activated/extended.'
              : 'Payment proof could not be verified.'),
          reviewedBy: params.adminUid,
          reviewedByEmail: params.adminEmail.slice(0, 120),
          reviewedAt: now,
          updatedAt: now,
        })
        .where(eq(paymentRequests.id, paymentReq.id));

      if (params.decision === 'approved') {
        if (plan.planId === CREDITS_100_PLAN_ID || plan.planId === CREDITS_200_PLAN_ID) {
          await tx
            .update(users)
            .set({
              visitCredits: sql`LEAST(1000000, ${users.visitCredits} + ${plan.creditsAmount})`,
              updatedAt: now,
            })
            .where(eq(users.uid, paymentReq.uid));

          await tx.insert(activities).values({
            id: crypto.randomUUID(),
            uid: paymentReq.uid,
            type: 'points',
            title: `Purchased ${plan.creditsAmount} Visit Credits`,
            description: `Approved ${plan.amountBdt} BDT ${paymentReq.paymentMethod.toUpperCase()} payment (${paymentReq.transactionId})`.slice(0, 180),
            category: 'Credits',
            pointsDelta: 0,
            targetId: paymentReq.id,
            createdAt: now,
          });

          return {
            uid: paymentReq.uid,
            planId: plan.planId,
            creditsAdded: plan.creditsAmount,
          };
        }

        if (isProxyPlanId(plan.planId)) {
          const addBytes = Math.max(0, plan.proxyMbAmount) * BYTES_PER_MB;
          const existingProxyRows = await tx
            .select()
            .from(proxyEntitlements)
            .where(eq(proxyEntitlements.uid, paymentReq.uid))
            .limit(1);

          const existingProxy = existingProxyRows[0];
          const nextExpiresAt = new Date(now.getTime() + PROXY_UNLOCK_SUBSCRIPTION_MS);

          if (existingProxy) {
            await tx
              .update(proxyEntitlements)
              .set({
                planId: plan.planId,
                active: true,
                amountBdt: plan.amountBdt,
                totalBytesPurchased: sql`${proxyEntitlements.totalBytesPurchased} + ${addBytes}`,
                remainingBytes: sql`${proxyEntitlements.remainingBytes} + ${addBytes}`,
                sourceRequestId: paymentReq.id,
                transactionId: paymentReq.transactionId,
                approvedBy: params.adminUid,
                approvedByEmail: params.adminEmail.slice(0, 120),
                expiresAt: nextExpiresAt,
                updatedAt: now,
              })
              .where(eq(proxyEntitlements.uid, paymentReq.uid));
          } else {
            await tx.insert(proxyEntitlements).values({
              uid: paymentReq.uid,
              planId: plan.planId,
              active: true,
              amountBdt: plan.amountBdt,
              totalPointsPurchased: 0,
              totalPointsUsed: 0,
              remainingPoints: 0,
              totalBytesPurchased: addBytes,
              totalBytesUsed: 0,
              remainingBytes: addBytes,
              sourceRequestId: paymentReq.id,
              transactionId: paymentReq.transactionId,
              approvedBy: params.adminUid,
              approvedByEmail: params.adminEmail.slice(0, 120),
              activatedAt: now,
              expiresAt: nextExpiresAt,
              updatedAt: now,
            });
          }

          await tx.insert(activities).values({
            id: crypto.randomUUID(),
            uid: paymentReq.uid,
            type: 'points',
            title: `Purchased ${plan.proxyMbAmount} MB Proxy Data`,
            description: `Approved ${plan.amountBdt} BDT ${paymentReq.paymentMethod.toUpperCase()} payment (${paymentReq.transactionId}) — Foreign IP visits enabled.`.slice(0, 180),
            category: 'Proxy Data',
            pointsDelta: 0,
            targetId: paymentReq.id,
            createdAt: now,
          });

          return {
            uid: paymentReq.uid,
            planId: plan.planId,
            creditsAdded: 0,
          };
        }

        // 🔴 NEW: বর্তমান entitlement চেক করে expiresAt হিসাব করা
        const existingRows = await tx
          .select()
          .from(multiEntitlements)
          .where(eq(multiEntitlements.uid, paymentReq.uid))
          .limit(1);

        const existing = existingRows[0];
        const nowMs = now.getTime();

        const existingExpiresMs = existing
          ? (existing.expiresAt
              ? existing.expiresAt.getTime()
              : existing.activatedAt.getTime() + MULTI5_SUBSCRIPTION_MS)
          : 0;

        // রিনিউ হলে বর্তমান expiry থেকে ৩০ দিন যোগ, নাহলে এখন থেকে ৩০ দিন
        const nextExpiresMs =
          existing && existing.active && existingExpiresMs > nowMs
            ? existingExpiresMs + MULTI5_SUBSCRIPTION_MS
            : nowMs + MULTI5_SUBSCRIPTION_MS;

        const nextExpiresAt = new Date(nextExpiresMs);
        const nextActivatedAt = existing ? existing.activatedAt : now;

        if (existing) {
          // আপডেট (রিনিউ বা ট্রায়াল থেকে পেইড আপগ্রেড — trialUsed সবসময় true থাকবে)
          await tx
            .update(multiEntitlements)
            .set({
              active: true,
              maxConcurrentLinks: MULTI5_CONCURRENT_LINKS,
              amountBdt: MULTI5_PRICE_BDT,
              sourceRequestId: paymentReq.id,
              transactionId: paymentReq.transactionId,
              approvedBy: params.adminUid,
              approvedByEmail: params.adminEmail.slice(0, 120),
              activatedAt: nextActivatedAt,
              expiresAt: nextExpiresAt,
              isTrial: false,
              trialUsed: true,
              updatedAt: now,
            })
            .where(eq(multiEntitlements.uid, paymentReq.uid));
        } else {
          // নতুন পেইড entitlement তৈরি (একবার Multi 5 নিলে আর ফ্রি ট্রায়াল দেওয়া হবে না)
          await tx.insert(multiEntitlements).values({
            uid: paymentReq.uid,
            planId: MULTI5_PLAN_ID,
            active: true,
            maxConcurrentLinks: MULTI5_CONCURRENT_LINKS,
            amountBdt: MULTI5_PRICE_BDT,
            sourceRequestId: paymentReq.id,
            transactionId: paymentReq.transactionId,
            approvedBy: params.adminUid,
            approvedByEmail: params.adminEmail.slice(0, 120),
            activatedAt: now,
            expiresAt: nextExpiresAt,
            isTrial: false,
            trialUsed: true,
            updatedAt: now,
          });
        }
      }

      return {
        uid: paymentReq.uid,
        planId: plan.planId,
        creditsAdded: 0,
      };
    });
  } catch (error) {
    wrapDbError(error, 'Failed to review payment request.');
  }
}

export async function revokePaymentAccess(params: {
  requestId: string;
  adminNote?: string;
  adminUid: string;
  adminEmail: string;
}) {
  try {
    const cleanNote = (params.adminNote ?? '').trim().slice(0, 240);
    const now = new Date();

    await db.transaction(async (tx) => {
      const rows = await tx
        .select()
        .from(paymentRequests)
        .where(eq(paymentRequests.id, params.requestId))
        .limit(1);

      if (rows.length === 0) {
        throw new DomainError('Payment request not found.', 404);
      }
      const paymentReq = rows[0];
      const isMulti5 = paymentReq.planId === MULTI5_PLAN_ID;
      const isProxyUnlock = isProxyPlanId(paymentReq.planId);
      if (!isMulti5 && !isProxyUnlock) {
        throw new DomainError('Only approved Multi (5) or Proxy Data requests can be revoked.');
      }
      if (paymentReq.status !== 'approved') {
        throw new DomainError('Only approved Multi (5) or Proxy Data requests can be revoked.');
      }

      const plan = resolvePaymentPlan(paymentReq.planId);

      await tx
        .update(paymentRequests)
        .set({
          status: 'rejected',
          adminNote:
            cleanNote ||
            (isProxyUnlock
              ? `Proxy Data (${plan.proxyMbAmount} MB) revoked by administrator.`
              : 'Multi (5) access revoked by administrator.'),
          reviewedBy: params.adminUid,
          reviewedByEmail: params.adminEmail.slice(0, 120),
          reviewedAt: now,
          updatedAt: now,
        })
        .where(eq(paymentRequests.id, paymentReq.id));

      if (isProxyUnlock) {
        const deductBytes = Math.max(0, plan.proxyMbAmount) * BYTES_PER_MB;
        await tx
          .update(proxyEntitlements)
          .set({
            remainingBytes: sql`GREATEST(0, ${proxyEntitlements.remainingBytes} - ${deductBytes})`,
            active: sql`GREATEST(0, ${proxyEntitlements.remainingBytes} - ${deductBytes}) > 0`,
            updatedAt: now,
          })
          .where(eq(proxyEntitlements.uid, paymentReq.uid));
      } else {
        // Deactivate instead of deleting so trialUsed remains permanently true
        await tx
          .update(multiEntitlements)
          .set({
            active: false,
            isTrial: false,
            trialUsed: true,
            expiresAt: now,
            updatedAt: now,
          })
          .where(eq(multiEntitlements.uid, paymentReq.uid));
      }
    });
  } catch (error) {
    wrapDbError(error, 'Failed to revoke subscription access.');
  }
}

export async function getAdsterraVaultRecord(uid: string) {
  try {
    const rows = await db
      .select()
      .from(adsterraVault)
      .where(eq(adsterraVault.uid, uid))
      .limit(1);
    return rows[0] ?? null;
  } catch (error) {
    wrapDbError(error, 'Failed to read Adsterra vault record.');
  }
}

export async function upsertAdsterraVaultRecord(
  uid: string,
  payload: Omit<typeof adsterraVault.$inferInsert, 'uid'>
) {
  try {
    const [saved] = await db
      .insert(adsterraVault)
      .values({ uid, ...payload })
      .onConflictDoUpdate({
        target: adsterraVault.uid,
        set: payload,
      })
      .returning();
    return saved;
  } catch (error) {
    wrapDbError(error, 'Failed to save Adsterra vault record.');
  }
}

export async function deleteAdsterraVaultRecord(uid: string) {
  try {
    await db.delete(adsterraVault).where(eq(adsterraVault.uid, uid));
  } catch (error) {
    wrapDbError(error, 'Failed to remove Adsterra vault record.');
  }
}

export async function getAdsterraIntegration(uid: string) {
  try {
    const rows = await db
      .select()
      .from(adsterraIntegrations)
      .where(eq(adsterraIntegrations.uid, uid))
      .limit(1);

    if (rows.length === 0) return null;
    const row = rows[0];
    return {
      uid: row.uid,
      ownerUserId: row.ownerUserId,
      connectionMode:
        row.connectionMode === 'official_api_key'
          ? ('official_api_key' as const)
          : ('manual_smartlink' as const),
      status: row.status === 'connected' ? ('connected' as const) : ('disconnected' as const),
      publisherId: row.publisherId,
      publisherLabel: row.publisherLabel,
      smartlinkUrl: row.smartlinkUrl,
      smartlinkTitle: row.smartlinkTitle,
      hasApiKey: row.hasApiKey,
      apiKeyHint: row.apiKeyHint,
      apiVerified: row.apiVerified,
      verifiedDomainsCount: row.verifiedDomainsCount,
      verifiedPlacementsCount: row.verifiedPlacementsCount,
      lastSyncedAtMs: row.lastSyncedAt ? row.lastSyncedAt.getTime() : undefined,
      createdAtMs: row.createdAt.getTime(),
      updatedAtMs: row.updatedAt.getTime(),
    };
  } catch (error) {
    wrapDbError(error, 'Failed to load Adsterra integration.');
  }
}

export async function upsertAdsterraIntegration(params: {
  uid: string;
  publisherId: string;
  publisherLabel: string;
  smartlinkTitle: string;
  smartlinkUrl: string;
  connectionMode: 'manual_smartlink' | 'official_api_key';
  hasApiKey: boolean;
  apiKeyHint: string;
  apiVerified: boolean;
  verifiedDomainsCount: number;
  verifiedPlacementsCount: number;
  lastSyncedAtMs?: number | null;
}) {
  try {
    let validatedUrl = '';
    if (params.smartlinkUrl.trim()) {
      const urlResult = validateAndNormalizeUrl(params.smartlinkUrl);
      if (!urlResult.valid || (!urlResult.url && !urlResult.normalizedUrl)) {
        throw new DomainError(
          urlResult.error || 'Please enter a valid Smartlink URL (https://...)'
        );
      }
      validatedUrl = urlResult.url || urlResult.normalizedUrl || '';
    }

    if (!validatedUrl && !params.hasApiKey) {
      throw new DomainError(
        'Provide your personal Smartlink URL (or verify an Adsterra Publisher API Key) to connect.'
      );
    }

    const now = new Date();
    const lastSyncedAt =
      typeof params.lastSyncedAtMs === 'number' && params.lastSyncedAtMs > 0
        ? new Date(params.lastSyncedAtMs)
        : null;

    await db
      .insert(adsterraIntegrations)
      .values({
        uid: params.uid,
        ownerUserId: params.uid,
        connectionMode:
          params.connectionMode === 'official_api_key' ? 'official_api_key' : 'manual_smartlink',
        status: 'connected',
        publisherId: params.publisherId.trim().slice(0, 64),
        publisherLabel: params.publisherLabel.trim().slice(0, 60),
        smartlinkUrl: validatedUrl,
        smartlinkTitle:
          params.smartlinkTitle.trim().slice(0, 80) ||
          (validatedUrl ? 'Primary Adsterra Smartlink' : ''),
        hasApiKey: Boolean(params.hasApiKey),
        apiKeyHint: (params.apiKeyHint || '').slice(0, 16),
        apiVerified: Boolean(params.apiVerified),
        verifiedDomainsCount: Math.max(0, Math.min(1000, params.verifiedDomainsCount || 0)),
        verifiedPlacementsCount: Math.max(0, Math.min(5000, params.verifiedPlacementsCount || 0)),
        lastSyncedAt,
        createdAt: now,
        updatedAt: now,
      })
      .onConflictDoUpdate({
        target: adsterraIntegrations.uid,
        set: {
          connectionMode:
            params.connectionMode === 'official_api_key'
              ? 'official_api_key'
              : 'manual_smartlink',
          status: 'connected',
          publisherId: params.publisherId.trim().slice(0, 64),
          publisherLabel: params.publisherLabel.trim().slice(0, 60),
          smartlinkUrl: validatedUrl,
          smartlinkTitle:
            params.smartlinkTitle.trim().slice(0, 80) ||
            (validatedUrl ? 'Primary Adsterra Smartlink' : ''),
          hasApiKey: Boolean(params.hasApiKey),
          apiKeyHint: (params.apiKeyHint || '').slice(0, 16),
          apiVerified: Boolean(params.apiVerified),
          verifiedDomainsCount: Math.max(0, Math.min(1000, params.verifiedDomainsCount || 0)),
          verifiedPlacementsCount: Math.max(
            0,
            Math.min(5000, params.verifiedPlacementsCount || 0)
          ),
          lastSyncedAt,
          updatedAt: now,
        },
      });
  } catch (error) {
    wrapDbError(error, 'Failed to save Adsterra integration.');
  }
}

export async function disconnectAdsterraIntegration(uid: string) {
  try {
    const now = new Date();
    await db
      .update(adsterraIntegrations)
      .set({
        connectionMode: 'manual_smartlink',
        status: 'disconnected',
        publisherId: '',
        publisherLabel: '',
        smartlinkUrl: '',
        smartlinkTitle: '',
        hasApiKey: false,
        apiKeyHint: '',
        apiVerified: false,
        verifiedDomainsCount: 0,
        verifiedPlacementsCount: 0,
        updatedAt: now,
      })
      .where(eq(adsterraIntegrations.uid, uid));
  } catch (error) {
    wrapDbError(error, 'Failed to disconnect Adsterra integration.');
  }
}

export async function getUserSmartlinks(uid: string) {
  try {
    const rows = await db
      .select()
      .from(userSmartlinks)
      .where(eq(userSmartlinks.ownerUserId, uid))
      .orderBy(desc(userSmartlinks.createdAt))
      .limit(100);

    return rows.map((row) => ({
      id: row.id,
      ownerUserId: row.ownerUserId,
      title: row.title,
      url: row.url,
      domain: row.domain,
      category: row.category,
      isHttps: row.isHttps,
      createdAtMs: row.createdAt.getTime(),
      updatedAtMs: row.updatedAt.getTime(),
    }));
  } catch (error) {
    wrapDbError(error, 'Failed to load personal Smartlinks.');
  }
}

export async function createUserSmartlink(params: {
  uid: string;
  title: string;
  rawUrl: string;
  category: string;
}) {
  try {
    const cleanTitle = (params.title || '').trim().slice(0, 80);
    if (cleanTitle.length < 2) {
      throw new DomainError('Smartlink title must be at least 2 characters.');
    }

    const urlCheck = validateAndNormalizeUrl(params.rawUrl || '');
    const resolvedUrl = urlCheck.url || urlCheck.normalizedUrl;
    if (!urlCheck.valid || !resolvedUrl || !urlCheck.domain) {
      throw new DomainError(urlCheck.error || 'Please enter a valid Smartlink URL.');
    }

    const existingSmartlinks = await db
      .select({ count: sql<number>`count(*)::int` })
      .from(userSmartlinks)
      .where(eq(userSmartlinks.ownerUserId, params.uid));
    if ((existingSmartlinks[0]?.count ?? 0) >= MAX_LINKS_PER_USER) {
      throw new DomainError(
        `Maximum ${MAX_LINKS_PER_USER} links allowed per account. Delete an existing link to add a new one.`,
        400
      );
    }

    const id = crypto.randomUUID();
    const now = new Date();

    await db.insert(userSmartlinks).values({
      id,
      ownerUserId: params.uid,
      title: cleanTitle,
      url: resolvedUrl,
      domain: urlCheck.domain.slice(0, 120),
      category: (params.category || '').trim().slice(0, 40) || 'Other',
      isHttps: Boolean(urlCheck.isHttps),
      createdAt: now,
      updatedAt: now,
    });

    return { id };
  } catch (error) {
    wrapDbError(error, 'Failed to save personal Smartlink.');
  }
}

export async function updateUserSmartlink(params: {
  uid: string;
  id: string;
  title: string;
  rawUrl: string;
  category: string;
}) {
  try {
    const cleanTitle = (params.title || '').trim().slice(0, 80);
    if (cleanTitle.length < 2) {
      throw new DomainError('Smartlink title must be at least 2 characters.');
    }

    const urlCheck = validateAndNormalizeUrl(params.rawUrl || '');
    const resolvedUrl = urlCheck.url || urlCheck.normalizedUrl;
    if (!urlCheck.valid || !resolvedUrl || !urlCheck.domain) {
      throw new DomainError(urlCheck.error || 'Please enter a valid Smartlink URL.');
    }

    const existing = await db
      .select()
      .from(userSmartlinks)
      .where(eq(userSmartlinks.id, params.id))
      .limit(1);

    if (existing.length === 0) {
      throw new DomainError('Personal Smartlink not found.', 404);
    }
    if (existing[0].ownerUserId !== params.uid) {
      throw new DomainError('You can only edit your own personal Smartlinks.', 403);
    }

    await db
      .update(userSmartlinks)
      .set({
        title: cleanTitle,
        url: resolvedUrl,
        domain: urlCheck.domain.slice(0, 120),
        category: (params.category || '').trim().slice(0, 40) || 'Other',
        isHttps: Boolean(urlCheck.isHttps),
        updatedAt: new Date(),
      })
      .where(eq(userSmartlinks.id, params.id));
  } catch (error) {
    wrapDbError(error, 'Failed to update personal Smartlink.');
  }
}

export async function deleteUserSmartlink(params: { uid: string; id: string }) {
  try {
    const existing = await db
      .select()
      .from(userSmartlinks)
      .where(eq(userSmartlinks.id, params.id))
      .limit(1);

    if (existing.length === 0) {
      return;
    }
    if (existing[0].ownerUserId !== params.uid) {
      throw new DomainError('You can only delete your own personal Smartlinks.', 403);
    }

    await db.delete(userSmartlinks).where(eq(userSmartlinks.id, params.id));
  } catch (error) {
    wrapDbError(error, 'Failed to delete personal Smartlink.');
  }
}

// =============================================================================
// MULTI-ADMIN ACCESS MANAGEMENT (PRIMARY SUPER ADMIN IMMUTABLE)
// =============================================================================

export const PRIMARY_SUPER_ADMIN_EMAIL = 'yafrizvi1234@gmail.com';
const MAX_SECONDARY_ADMINS = 20;
const EMAIL_FORMAT_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;

function sanitizeAdminEmailList(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  const cleaned: string[] = [];
  const seen = new Set<string>();
  for (const item of raw) {
    if (typeof item !== 'string') continue;
    const norm = item.trim().toLowerCase().slice(0, 160);
    if (!norm || norm === PRIMARY_SUPER_ADMIN_EMAIL || !EMAIL_FORMAT_REGEX.test(norm)) continue;
    if (seen.has(norm)) continue;
    seen.add(norm);
    cleaned.push(norm);
    if (cleaned.length >= MAX_SECONDARY_ADMINS) break;
  }
  return cleaned;
}

export async function getStoredAdminEmails(): Promise<string[]> {
  try {
    const rows = await db
      .select({ adminEmails: systemSettings.adminEmails })
      .from(systemSettings)
      .where(eq(systemSettings.id, 'default'))
      .limit(1);

    if (rows.length === 0) return [];
    return sanitizeAdminEmailList(rows[0].adminEmails);
  } catch {
    return [];
  }
}

export async function getAdminTeamList(): Promise<{
  primaryAdmin: string;
  secondaryAdmins: string[];
}> {
  const secondaryAdmins = await getStoredAdminEmails();
  return {
    primaryAdmin: PRIMARY_SUPER_ADMIN_EMAIL,
    secondaryAdmins,
  };
}

export async function addSecondaryAdminEmail(params: {
  email: string;
  actorUid: string;
  actorEmail: string;
}): Promise<{ primaryAdmin: string; secondaryAdmins: string[] }> {
  const actorNorm = params.actorEmail.trim().toLowerCase();
  if (actorNorm !== PRIMARY_SUPER_ADMIN_EMAIL) {
    throw new DomainError('Only Primary Super Admin can add or remove admins.', 403);
  }

  const candidate = String(params.email || '')
    .trim()
    .toLowerCase()
    .slice(0, 160);
  if (!candidate || !EMAIL_FORMAT_REGEX.test(candidate)) {
    throw new DomainError('Please enter a valid email address.', 400);
  }
  if (candidate === PRIMARY_SUPER_ADMIN_EMAIL) {
    throw new DomainError('Primary Super Admin already has permanent full access.', 400);
  }

  try {
    const current = await getStoredAdminEmails();
    if (current.includes(candidate)) {
      throw new DomainError('This email is already an admin.', 409);
    }
    if (current.length >= MAX_SECONDARY_ADMINS) {
      throw new DomainError(`Maximum limit of ${MAX_SECONDARY_ADMINS} secondary admins reached.`, 400);
    }

    const nextList = [...current, candidate];
    const now = new Date();

    await db
      .insert(systemSettings)
      .values({
        id: 'default',
        websiteModerationRequired: DEFAULT_ADMIN_SYSTEM_SETTINGS.websiteModerationRequired,
        referralBonusCredits: DEFAULT_ADMIN_SYSTEM_SETTINGS.referralBonusCredits,
        pointsPerVisit: DEFAULT_ADMIN_SYSTEM_SETTINGS.pointsPerVisit,
        blockedDomains: DEFAULT_ADMIN_SYSTEM_SETTINGS.blockedDomains,
        adminEmails: nextList,
        maintenanceMode: DEFAULT_ADMIN_SYSTEM_SETTINGS.maintenanceMode,
        maintenanceMessage: DEFAULT_ADMIN_SYSTEM_SETTINGS.maintenanceMessage,
        updatedBy: params.actorUid,
        updatedByEmail: actorNorm.slice(0, 120),
        updatedAt: now,
      })
      .onConflictDoUpdate({
        target: systemSettings.id,
        set: {
          adminEmails: nextList,
          updatedBy: params.actorUid,
          updatedByEmail: actorNorm.slice(0, 120),
          updatedAt: now,
        },
      });

    await db.insert(moderationLogs).values({
      id: `log_${crypto.randomUUID()}`,
      linkId: 'admin-access',
      linkTitle: `Admin Added: ${candidate}`,
      targetOwnerId: params.actorUid,
      action: 'admin_added',
      reason: `Granted admin panel access to ${candidate}`,
      adminUid: params.actorUid,
      adminEmail: actorNorm.slice(0, 120),
      createdAt: now,
    });

    return {
      primaryAdmin: PRIMARY_SUPER_ADMIN_EMAIL,
      secondaryAdmins: nextList,
    };
  } catch (error) {
    wrapDbError(error, 'Failed to add admin email.');
  }
}

export async function removeSecondaryAdminEmail(params: {
  email: string;
  actorUid: string;
  actorEmail: string;
}): Promise<{ primaryAdmin: string; secondaryAdmins: string[] }> {
  const actorNorm = params.actorEmail.trim().toLowerCase();
  if (actorNorm !== PRIMARY_SUPER_ADMIN_EMAIL) {
    throw new DomainError('Only Primary Super Admin can add or remove admins.', 403);
  }

  const candidate = String(params.email || '')
    .trim()
    .toLowerCase()
    .slice(0, 160);
  if (!candidate) {
    throw new DomainError('Admin email is required.', 400);
  }
  if (candidate === PRIMARY_SUPER_ADMIN_EMAIL) {
    throw new DomainError('Primary Super Admin cannot be removed.', 403);
  }

  try {
    const current = await getStoredAdminEmails();
    const nextList = current.filter((item) => item !== candidate);
    if (nextList.length === current.length) {
      throw new DomainError('Admin email not found.', 404);
    }

    const now = new Date();
    await db
      .insert(systemSettings)
      .values({
        id: 'default',
        websiteModerationRequired: DEFAULT_ADMIN_SYSTEM_SETTINGS.websiteModerationRequired,
        referralBonusCredits: DEFAULT_ADMIN_SYSTEM_SETTINGS.referralBonusCredits,
        pointsPerVisit: DEFAULT_ADMIN_SYSTEM_SETTINGS.pointsPerVisit,
        blockedDomains: DEFAULT_ADMIN_SYSTEM_SETTINGS.blockedDomains,
        adminEmails: nextList,
        maintenanceMode: DEFAULT_ADMIN_SYSTEM_SETTINGS.maintenanceMode,
        maintenanceMessage: DEFAULT_ADMIN_SYSTEM_SETTINGS.maintenanceMessage,
        updatedBy: params.actorUid,
        updatedByEmail: actorNorm.slice(0, 120),
        updatedAt: now,
      })
      .onConflictDoUpdate({
        target: systemSettings.id,
        set: {
          adminEmails: nextList,
          updatedBy: params.actorUid,
          updatedByEmail: actorNorm.slice(0, 120),
          updatedAt: now,
        },
      });

    await db.insert(moderationLogs).values({
      id: `log_${crypto.randomUUID()}`,
      linkId: 'admin-access',
      linkTitle: `Admin Removed: ${candidate}`,
      targetOwnerId: params.actorUid,
      action: 'admin_removed',
      reason: `Revoked admin panel access from ${candidate}`,
      adminUid: params.actorUid,
      adminEmail: actorNorm.slice(0, 120),
      createdAt: now,
    });

    return {
      primaryAdmin: PRIMARY_SUPER_ADMIN_EMAIL,
      secondaryAdmins: nextList,
    };
  } catch (error) {
    wrapDbError(error, 'Failed to remove admin email.');
  }
}

// =============================================================================
// REAL-TIME ONLINE & WORKING USER PRESENCE (POSTGRES)
// =============================================================================

const PRESENCE_CACHE_TTL_MS = 2_000;
let cachedPresenceSummary: LivePresenceSummary | null = null;
let cachedPresenceAtMs = 0;

export function invalidatePresenceCache(): void {
  cachedPresenceSummary = null;
  cachedPresenceAtMs = 0;
}

export async function getLivePresenceSummary(): Promise<LivePresenceSummary> {
  const nowMs = Date.now();
  if (cachedPresenceSummary && nowMs - cachedPresenceAtMs < PRESENCE_CACHE_TTL_MS) {
    return cachedPresenceSummary;
  }

  try {
    const result = await db.execute(sql`
      SELECT
        COUNT(*)::int AS total_members,
        COUNT(*) FILTER (WHERE last_active_at >= NOW() - INTERVAL '90 seconds')::int AS online_count,
        COUNT(*) FILTER (
          WHERE last_working_at >= NOW() - INTERVAL '75 seconds'
            AND last_active_at >= NOW() - INTERVAL '90 seconds'
        )::int AS working_count
      FROM users
    `);

    const rows = (result as { rows?: Array<Record<string, unknown>> }).rows ?? [];
    const first = rows[0] ?? {};
    const totalMembers = Math.max(0, Number(first.total_members ?? 0) || 0);
    const onlineCount = Math.max(0, Number(first.online_count ?? 0) || 0);
    const workingCount = Math.min(
      onlineCount,
      Math.max(0, Number(first.working_count ?? 0) || 0)
    );

    const summary: LivePresenceSummary = {
      onlineCount,
      workingCount,
      totalMembers,
      updatedAtMs: Date.now(),
    };
    cachedPresenceSummary = summary;
    cachedPresenceAtMs = Date.now();
    return summary;
  } catch {
    return (
      cachedPresenceSummary ?? {
        onlineCount: 0,
        workingCount: 0,
        totalMembers: 0,
        updatedAtMs: Date.now(),
      }
    );
  }
}

export async function pingUserPresence(params: {
  uid: string;
  working: boolean;
}): Promise<LivePresenceSummary> {
  const now = new Date();
  try {
    await db
      .update(users)
      .set({
        lastActiveAt: now,
        lastWorkingAt: params.working ? now : null,
      })
      .where(eq(users.uid, params.uid));
  } catch {
    // Non-fatal if user row not yet bootstrapped
  }
  invalidatePresenceCache();
  return getLivePresenceSummary();
}

export async function markUserOffline(uid: string): Promise<void> {
  try {
    await db
      .update(users)
      .set({
        lastActiveAt: null,
        lastWorkingAt: null,
      })
      .where(eq(users.uid, uid));
  } catch {
    // Ignore errors on sign-out
  }
  invalidatePresenceCache();
}


