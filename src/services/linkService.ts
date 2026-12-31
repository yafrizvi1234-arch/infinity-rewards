import { User } from 'firebase/auth';
import { USER_AVATAR } from '../data/demoData';
import { auth } from '../firebase';
import {
  AdminTeamResponse,
  LinkReportRecord,
  LinkVisitRecord,
  ManagedLink,
  ModerationLogRecord,
  PaymentRequestRecord,
  ProxyGeoMode,
  VisitTab,
} from '../types';
import { computeUrlKey, validateAndNormalizeUrl } from '../utils/urlValidator';
import {
  apiRequest,
  createPollingSubscription,
  emitSyncTopics,
} from './apiClient';

export const SUPER_ADMIN_EMAIL = 'yafrizvi1234@gmail.com';
export const ADMIN_EMAIL = SUPER_ADMIN_EMAIL;
export const MIN_COOLDOWN_SEC = 12 * 3600;
export const MAX_COOLDOWN_SEC = 24 * 3600;
export const DEFAULT_SPAM_COOLDOWN_SEC = 18 * 3600;
export const MAX_LINKS_PER_USER = 20;

// Exact 20 countries configured in the Rainproxy pool (strictly excluding BD)
const RANDOM_PROXY_COUNTRIES = [
  'US', 'AE', 'GB', 'CA', 'AU', 'DE', 'NL', 'SE', 'NZ', 'BE',
  'AT', 'IE', 'BG', 'BR', 'CL', 'DJ', 'HK', 'JP', 'SG', 'MM',
] as const;

// Priority pool: Bulgaria (BG) + Adsterra Tier-1 countries (balanced rotation)
const PRIORITY_BG_TIER1_COUNTRIES = [
  'BG', 'US', 'GB', 'AE', 'CA', 'AU', 'DE', 'NL', 'SE', 'NZ', 'BE', 'AT', 'IE',
] as const;

// Remaining exact countries from the proxy pool
const SECONDARY_PROXY_COUNTRIES = ['BR', 'CL', 'DJ', 'HK', 'JP', 'SG', 'MM'] as const;

function pickProxyCountryForVisit(
  proxyGeoMode?: ProxyGeoMode,
  preferredGeos?: string[]
): string {
  const mode: ProxyGeoMode = proxyGeoMode ?? 'tier1';
  if (mode === 'custom' && Array.isArray(preferredGeos) && preferredGeos.length > 0) {
    const valid = preferredGeos
      .map((c) => {
        const up = c.trim().toUpperCase();
        if (up === 'UK') return 'GB';
        if (up === 'UAE') return 'AE';
        return up;
      })
      .filter((c) => c !== 'BD' && (RANDOM_PROXY_COUNTRIES as readonly string[]).includes(c));
    if (valid.length > 0) {
      return valid[Math.floor(Math.random() * valid.length)];
    }
  }
  if (mode === 'tier1') {
    // 80% Bulgaria + Adsterra Tier-1 (with extra weight on BG), 20% remaining proxy countries
    if (Math.random() < 0.8) {
      return PRIORITY_BG_TIER1_COUNTRIES[
        Math.floor(Math.random() * PRIORITY_BG_TIER1_COUNTRIES.length)
      ];
    }
    return SECONDARY_PROXY_COUNTRIES[
      Math.floor(Math.random() * SECONDARY_PROXY_COUNTRIES.length)
    ];
  }
  return RANDOM_PROXY_COUNTRIES[
    Math.floor(Math.random() * RANDOM_PROXY_COUNTRIES.length)
  ];
}

export function getRandomCooldownSec(): number {
  return (
    Math.floor(Math.random() * (MAX_COOLDOWN_SEC - MIN_COOLDOWN_SEC + 1)) +
    MIN_COOLDOWN_SEC
  );
}

export function clampSafeCooldownSec(rawSec?: number | null): number {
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

export function formatCooldownDuration(totalSec: number): string {
  const sec = Math.max(0, Math.ceil(totalSec));
  if (sec >= 3600) {
    const hrs = Math.floor(sec / 3600);
    const mins = Math.floor((sec % 3600) / 60);
    return mins > 0 ? `${hrs}h ${mins}m` : `${hrs}h`;
  }
  if (sec >= 60) {
    const mins = Math.floor(sec / 60);
    const remSec = sec % 60;
    return remSec > 0 ? `${mins}m ${remSec}s` : `${mins}m`;
  }
  return `${sec}s`;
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

export function isAdminEmail(
  email: string | null | undefined,
  emailVerified: boolean
): boolean {
  if (!emailVerified || !email) return false;
  return email.trim().toLowerCase() === SUPER_ADMIN_EMAIL;
}

const ADMIN_ROLE_CACHE_TTL_MS = 30_000;
const cachedAdminRoles = new Map<
  string,
  { isAdmin: boolean; isSuperAdmin: boolean; fetchedAt: number }
>();

export async function fetchAdminRoleStatus(
  user: User | null,
  forceRefresh = false
): Promise<{ isAdmin: boolean; isSuperAdmin: boolean }> {
  if (!user || !user.email || !user.emailVerified) {
    return { isAdmin: false, isSuperAdmin: false };
  }
  const normEmail = user.email.trim().toLowerCase();
  const cacheKey = `${user.uid}|${normEmail}`;

  try {
    const tokenResult = await user.getIdTokenResult(forceRefresh);
    const tokenEmail =
      typeof tokenResult.claims.email === 'string'
        ? tokenResult.claims.email.trim().toLowerCase()
        : '';
    const tokenVerified = tokenResult.claims.email_verified === true;
    if (!tokenVerified || !tokenEmail) {
      return { isAdmin: false, isSuperAdmin: false };
    }

    const cached = cachedAdminRoles.get(cacheKey);
    if (!forceRefresh && cached && Date.now() - cached.fetchedAt < ADMIN_ROLE_CACHE_TTL_MS) {
      return { isAdmin: cached.isAdmin, isSuperAdmin: cached.isSuperAdmin };
    }

    try {
      const res = await apiRequest<{ isAdmin: boolean; isSuperAdmin: boolean }>(
        '/api/auth/admin-status',
        { method: 'GET' }
      );
      const result = {
        isAdmin: Boolean(res.isAdmin),
        isSuperAdmin: Boolean(res.isSuperAdmin),
      };
      cachedAdminRoles.set(cacheKey, { ...result, fetchedAt: Date.now() });
      return result;
    } catch {
      if (isAdminEmail(tokenEmail, tokenVerified)) {
        return { isAdmin: true, isSuperAdmin: true };
      }
      if (cached) {
        return { isAdmin: cached.isAdmin, isSuperAdmin: cached.isSuperAdmin };
      }
      return { isAdmin: false, isSuperAdmin: false };
    }
  } catch {
    return { isAdmin: false, isSuperAdmin: false };
  }
}

export async function assertVerifiedAdminSession(): Promise<{ uid: string; email: string }> {
  const current = auth.currentUser;
  if (!current || !(await checkIsAdminUser(current, false))) {
    throw new Error('Unauthorized: Verified admin email required.');
  }
  return {
    uid: current.uid,
    email: current.email!.trim().toLowerCase(),
  };
}

export async function checkIsAdminUser(
  user: User | null,
  forceRefresh = true
): Promise<boolean> {
  const status = await fetchAdminRoleStatus(user, forceRefresh);
  return status.isAdmin;
}

export async function fetchAdminTeamList(): Promise<AdminTeamResponse> {
  await assertVerifiedAdminSession();
  return apiRequest<AdminTeamResponse>('/api/admin/admins', { method: 'GET' });
}

export async function addSecondaryAdminEmail(email: string): Promise<AdminTeamResponse> {
  const res = await apiRequest<AdminTeamResponse>('/api/admin/admins', {
    method: 'POST',
    body: { email: email.trim().toLowerCase() },
  });
  cachedAdminRoles.clear();
  emitSyncTopics('admin-overview');
  return res;
}

export async function removeSecondaryAdminEmail(email: string): Promise<AdminTeamResponse> {
  const res = await apiRequest<AdminTeamResponse>('/api/admin/admins', {
    method: 'DELETE',
    body: { email: email.trim().toLowerCase() },
  });
  cachedAdminRoles.clear();
  emitSyncTopics('admin-overview');
  return res;
}

export async function checkDuplicateUrlKey(urlKey: string): Promise<{
  isDuplicate: boolean;
  existingLinkId?: string;
}> {
  return apiRequest<{ isDuplicate: boolean; existingLinkId?: string }>(
    `/api/links/check-duplicate?urlKey=${encodeURIComponent(urlKey)}`,
    { method: 'GET' }
  );
}

export async function submitLinkSecure(params: {
  uid: string;
  ownerName: string;
  ownerUsername: string;
  ownerAvatar: string;
  type: VisitTab;
  title: string;
  description: string;
  rawUrl: string;
  category: string;
  cooldownSec?: number;
  targetGeos?: string[];
}): Promise<string> {
  const validation = validateAndNormalizeUrl(params.rawUrl);
  if (!validation.valid || !validation.url || !validation.normalizedUrl || !validation.domain) {
    throw new Error(validation.error || 'Invalid URL.');
  }

  const cleanTitle = params.title.trim().slice(0, 80);
  if (cleanTitle.length < 3) {
    throw new Error('Link title must be at least 3 characters.');
  }

  const cleanDescription = params.description.trim().slice(0, 300);
  if (cleanDescription.length < 10) {
    throw new Error('Description must be at least 10 characters.');
  }

  const urlKey = await computeUrlKey(validation.normalizedUrl);
  const dup = await checkDuplicateUrlKey(urlKey);
  if (dup.isDuplicate) {
    throw new Error('This URL has already been submitted. Duplicate links are not permitted.');
  }

  const res = await apiRequest<{ id: string }>('/api/links', {
    method: 'POST',
    body: {
      ownerName: params.ownerName,
      ownerUsername: params.ownerUsername,
      ownerAvatar: params.ownerAvatar,
      type: params.type,
      title: cleanTitle,
      description: cleanDescription,
      rawUrl: params.rawUrl,
      category: params.category.trim().slice(0, 40) || 'Other',
      cooldownSec: clampSafeCooldownSec(params.cooldownSec),
      targetGeos: sanitizeTargetGeos(params.targetGeos),
    },
  });

  emitSyncTopics('links-approved', 'links-mine', 'admin-overview');
  return res.id;
}

export async function updateOwnLinkSecure(params: {
  uid: string;
  existingLink: ManagedLink;
  type: VisitTab;
  title: string;
  description: string;
  rawUrl: string;
  category: string;
  targetGeos?: string[];
}): Promise<void> {
  if (params.existingLink.ownerId !== params.uid) {
    throw new Error('You can only edit links you submitted.');
  }

  await apiRequest(`/api/links/${encodeURIComponent(params.existingLink.id)}`, {
    method: 'PUT',
    body: {
      type: params.type,
      title: params.title,
      description: params.description,
      rawUrl: params.rawUrl,
      category: params.category,
      targetGeos: sanitizeTargetGeos(params.targetGeos ?? params.existingLink.targetGeos),
    },
  });

  emitSyncTopics('links-approved', 'links-mine', 'admin-overview');
}

export async function deleteLinkSecure(params: {
  link: ManagedLink;
  actorUid: string;
  actorEmail?: string | null;
  asAdmin?: boolean;
  reason?: string;
}): Promise<void> {
  const { link, actorUid, asAdmin, reason } = params;
  if (!asAdmin && link.ownerId !== actorUid) {
    throw new Error('You can only delete your own links.');
  }
  if (asAdmin) {
    await assertVerifiedAdminSession();
  }

  await apiRequest(`/api/links/${encodeURIComponent(link.id)}`, {
    method: 'DELETE',
    body: {
      asAdmin: Boolean(asAdmin),
      reason,
    },
  });

  emitSyncTopics('links-approved', 'links-mine', 'admin-overview');
}

export interface ExternalLinkOpenResult {
  id: string;
  impressionStatus?: 'delivered' | 'pending' | 'skipped';
  ownerProxyUnlocked?: boolean;
  proxyVisit?: {
    ok?: boolean;
    queued?: boolean;
    routedVia?: 'proxy' | 'direct_bd';
    directVisitUrl?: string;
    skipped?: boolean;
    pendingCredit?: boolean;
    reason?: string;
  } | null;
}

export async function recordExternalLinkOpen(params: {
  uid: string;
  link: ManagedLink;
  deviceProfile?: 'mixed' | 'mobile' | 'desktop';
  proxyGeoMode?: ProxyGeoMode;
  preferredGeos?: string[];
}): Promise<ExternalLinkOpenResult> {
  // ইউজারের Proxy GEO সেটিংস (ডিফল্ট Tier-1) অনুযায়ী বিদেশি রেসিডেন্সিয়াল প্রক্সি দেশ নির্বাচন করা হচ্ছে।
  const targetCountry = pickProxyCountryForVisit(params.proxyGeoMode, params.preferredGeos);

  const res = await apiRequest<ExternalLinkOpenResult>(
    '/api/links/visit-open',
    {
      method: 'POST',
      body: {
        linkId: params.link.id,
        linkTitle: params.link.title,
        linkType: params.link.type,
        category: params.link.category,
        domain: params.link.domain,
        url: params.link.url,
        country: targetCountry,
        deviceProfile: params.deviceProfile ?? 'mixed',
        cooldownSec: clampSafeCooldownSec(params.link.cooldownSec),
      },
    }
  );

  emitSyncTopics('links-visits');
  return res;
}

export async function reportLinkSecure(params: {
  link: ManagedLink;
  reporterUid: string;
  reporterUsername: string;
  reason: string;
}): Promise<void> {
  const cleanReason = params.reason.trim().slice(0, 240);
  if (cleanReason.length < 5) {
    throw new Error('Please provide a clear reason (at least 5 characters).');
  }

  await apiRequest('/api/links/report', {
    method: 'POST',
    body: {
      linkId: params.link.id,
      reporterUsername: params.reporterUsername,
      reason: cleanReason,
    },
  });

  emitSyncTopics('links-approved', 'admin-overview');
}

export async function moderateLinkSecure(params: {
  link: ManagedLink;
  decision: 'approved' | 'rejected';
  note: string;
  adminUid: string;
  adminEmail: string | null;
}): Promise<void> {
  await assertVerifiedAdminSession();

  await apiRequest(`/api/admin/links/${encodeURIComponent(params.link.id)}/moderate`, {
    method: 'POST',
    body: {
      decision: params.decision,
      note: params.note,
    },
  });

  emitSyncTopics('links-approved', 'links-mine', 'admin-overview');
}

export async function resolveReportSecure(params: {
  report: LinkReportRecord;
  linkedItem?: ManagedLink;
  action: 'resolve_and_remove' | 'dismiss';
  adminNote: string;
  adminUid: string;
  adminEmail: string | null;
}): Promise<void> {
  await assertVerifiedAdminSession();

  await apiRequest(`/api/admin/reports/${encodeURIComponent(params.report.id)}/resolve`, {
    method: 'POST',
    body: {
      action: params.action,
      adminNote: params.adminNote,
    },
  });

  emitSyncTopics('links-approved', 'links-mine', 'admin-overview');
}

function hydrateLinkAvatar(link: ManagedLink): ManagedLink {
  return {
    ...link,
    ownerAvatar: link.ownerAvatar || USER_AVATAR,
  };
}

export function subscribeApprovedLinks(
  onUpdate: (links: ManagedLink[]) => void,
  onError?: (err: Error) => void
): () => void {
  return createPollingSubscription<ManagedLink[]>(
    'links-approved',
    async () => {
      const res = await apiRequest<{ links: ManagedLink[] }>('/api/links/approved');
      return (res.links || []).map(hydrateLinkAvatar);
    },
    onUpdate,
    onError,
    20000
  );
}

export function subscribeMySubmittedLinks(
  _uid: string,
  onUpdate: (links: ManagedLink[]) => void,
  onError?: (err: Error) => void
): () => void {
  return createPollingSubscription<ManagedLink[]>(
    'links-mine',
    async () => {
      const res = await apiRequest<{ links: ManagedLink[] }>('/api/links/mine');
      return (res.links || []).map(hydrateLinkAvatar);
    },
    onUpdate,
    onError,
    20000
  );
}

export function subscribeMyLinkVisits(
  _uid: string,
  onUpdate: (visits: LinkVisitRecord[]) => void,
  onError?: (err: Error) => void
): () => void {
  return createPollingSubscription<LinkVisitRecord[]>(
    'links-visits',
    async () => {
      const res = await apiRequest<{ visits: LinkVisitRecord[] }>('/api/links/visits');
      return res.visits || [];
    },
    onUpdate,
    onError,
    25000
  );
}

interface AdminOverviewResponse {
  links: ManagedLink[];
  reports: LinkReportRecord[];
  logs: ModerationLogRecord[];
  paymentRequests: PaymentRequestRecord[];
}

export function subscribeAdminAllLinks(
  onUpdate: (links: ManagedLink[]) => void,
  onError?: (err: Error) => void
): () => void {
  return createPollingSubscription<ManagedLink[]>(
    'admin-overview',
    async () => {
      const res = await apiRequest<AdminOverviewResponse>('/api/admin/overview');
      return (res.links || []).map(hydrateLinkAvatar);
    },
    onUpdate,
    onError,
    20000
  );
}

export function subscribeAdminReports(
  onUpdate: (reports: LinkReportRecord[]) => void,
  onError?: (err: Error) => void
): () => void {
  return createPollingSubscription<LinkReportRecord[]>(
    'admin-overview',
    async () => {
      const res = await apiRequest<AdminOverviewResponse>('/api/admin/overview');
      return res.reports || [];
    },
    onUpdate,
    onError,
    20000
  );
}

export function subscribeAdminModerationLogs(
  onUpdate: (logs: ModerationLogRecord[]) => void,
  onError?: (err: Error) => void
): () => void {
  return createPollingSubscription<ModerationLogRecord[]>(
    'admin-overview',
    async () => {
      const res = await apiRequest<AdminOverviewResponse>('/api/admin/overview');
      return res.logs || [];
    },
    onUpdate,
    onError,
    20000
  );
}

const clientFrameCheckCache = new Map<string, { embeddable: boolean; reason: string }>();

export async function checkLinkFrameEmbeddable(
  url: string
): Promise<{ embeddable: boolean; reason: string }> {
  const trimmed = (url || '').trim();
  if (!/^https?:\/\//i.test(trimmed)) {
    return { embeddable: false, reason: 'invalid-url' };
  }
  const cached = clientFrameCheckCache.get(trimmed);
  if (cached) return cached;

  try {
    const res = await apiRequest<{ ok: boolean; embeddable: boolean; reason?: string }>(
      `/api/links/frame-check?url=${encodeURIComponent(trimmed)}`,
      { method: 'GET' }
    );
    const verdict = {
      embeddable: Boolean(res.embeddable),
      reason: res.reason || (res.embeddable ? 'embeddable' : 'blocked'),
    };
    clientFrameCheckCache.set(trimmed, verdict);
    return verdict;
  } catch {
    return { embeddable: false, reason: 'check-failed' };
  }
}
