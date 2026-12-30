export type MainScreen =
  | 'home'
  | 'leaderboard'
  | 'shop'
  | 'adsterra'
  | 'profile'
  | 'links'
  | 'settings'
  | 'admin';

export type VisitTab = 'smartlink' | 'website';
export type VisitMode = 'single' | 'multi';

export type ActivityType = 'visit' | 'points' | 'follow' | 'unfollow' | 'profile_update';

export type LinkStatus = 'pending' | 'approved' | 'rejected';

export type PaymentMethod = 'bkash' | 'nagad';
export type PaymentStatus = 'pending' | 'approved' | 'rejected';
export type PaymentPlanId =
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

export interface PaymentRequestRecord {
  id: string;
  uid: string;
  userName: string;
  userUsername: string;
  planId: PaymentPlanId;
  amountBdt: number;
  creditsAmount?: number;
  proxyPointsAmount?: number;
  proxyMbAmount?: number;
  paymentMethod: PaymentMethod;
  paymentNumber: string;
  senderNumber?: string;
  transactionId: string;
  screenshotUrl: string;
  status: PaymentStatus;
  adminNote?: string;
  reviewedBy?: string;
  reviewedByEmail?: string;
  reviewedAtMs?: number;
  createdAtMs: number;
  updatedAtMs: number;
}

/**
 * Multi (5) Monthly Subscription Entitlement
 *
 * Multi 5 এখন মাসিক (৩০ দিন) সাবস্ক্রিপশন হিসেবে কাজ করবে।
 * - `activatedAtMs` : প্রথমবার অ্যাক্টিভ হওয়ার (বা সর্বশেষ রিনিউর) সময়
 * - `expiresAtMs`   : কারেন্ট সাবস্ক্রিপশন কখন শেষ হবে (epoch ms)
 *
 * অ্যাপে `isMulti5Active` নির্ধারণের সময় অবশ্যই
 * `expiresAtMs > Date.now()` চেক করতে হবে।
 */
export interface MultiEntitlementRecord {
  uid: string;
  planId: 'multi_5';
  active: boolean;
  maxConcurrentLinks: number;
  amountBdt: number;
  sourceRequestId: string;
  transactionId: string;
  approvedBy: string;
  approvedByEmail: string;
  activatedAtMs: number;
  /** epoch ms — কখন সাবস্ক্রিপশন/ট্রায়াল শেষ হবে */
  expiresAtMs: number;
  /** বর্তমান অ্যাক্টিভেশনটি ৫ দিনের ফ্রি ট্রায়াল কি না */
  isTrial?: boolean;
  /** ইউজার একবার ফ্রি ট্রায়াল ব্যবহার করে ফেলেছে কি না (স্থায়ী ফ্ল্যাগ) */
  trialUsed?: boolean;
  updatedAtMs: number;
}

// ---------------------------------------------------------------------------
// Multi (5) Monthly Subscription Helpers
// ---------------------------------------------------------------------------

/** Multi 5 প্রথমবারের ফ্রি ট্রায়াল মেয়াদ (দিন) */
export const MULTI5_TRIAL_DAYS = 5;

/** Multi 5 প্রথমবারের ফ্রি ট্রায়াল মেয়াদ (মিলিসেকেন্ড) */
export const MULTI5_TRIAL_MS =
  MULTI5_TRIAL_DAYS * 24 * 60 * 60 * 1000;

/** Multi 5 সাবস্ক্রিপশনের মেয়াদ (দিন) */
export const MULTI5_SUBSCRIPTION_DAYS = 30;

/** Multi 5 সাবস্ক্রিপশনের মেয়াদ (মিলিসেকেন্ড) */
export const MULTI5_SUBSCRIPTION_MS =
  MULTI5_SUBSCRIPTION_DAYS * 24 * 60 * 60 * 1000;

/** মেয়াদ শেষ হওয়ার কত দিন আগে "Renew soon" ওয়ার্নিং দেখানো হবে */
export const MULTI5_RENEW_WARN_DAYS = 3;

/**
 * Multi 5 সাবস্ক্রিপশন এখনো সক্রিয় কি না
 */
export function isMulti5EntitlementLive(
  entitlement: MultiEntitlementRecord | null | undefined,
  nowMs: number = Date.now()
): boolean {
  if (!entitlement) return false;
  if (!entitlement.active) return false;
  if (typeof entitlement.expiresAtMs !== 'number') return false;
  return entitlement.expiresAtMs > nowMs;
}

/**
 * Multi 5 সাবস্ক্রিপশনে কত দিন বাকি আছে (সম্পূর্ণ দিন, up-rounded)
 * মেয়াদ শেষ হলে null রিটার্ন করবে।
 */
export function getMulti5DaysLeft(
  entitlement: MultiEntitlementRecord | null | undefined,
  nowMs: number = Date.now()
): number | null {
  if (!isMulti5EntitlementLive(entitlement, nowMs)) return null;
  const remainingMs = entitlement!.expiresAtMs - nowMs;
  return Math.max(1, Math.ceil(remainingMs / (24 * 60 * 60 * 1000)));
}

/**
 * নতুন সাবস্ক্রিপশন বা রিনিউর জন্য পরবর্তী expiresAtMs হিসাব করে
 * - যদি কারেন্ট entitlement সক্রিয় থাকে → বর্তমান expiresAtMs থেকে ৩০ দিন যোগ
 * - যদি না থাকে বা মেয়াদ শেষ হয়ে থাকে → এখন থেকে ৩০ দিন
 */
export function computeNextMulti5ExpiryMs(
  existing: MultiEntitlementRecord | null | undefined,
  nowMs: number = Date.now()
): number {
  const subMs = MULTI5_SUBSCRIPTION_MS;
  if (
    existing &&
    existing.active &&
    typeof existing.expiresAtMs === 'number' &&
    existing.expiresAtMs > nowMs
  ) {
    return existing.expiresAtMs + subMs;
  }
  return nowMs + subMs;
}

/**
 * মেয়াদ শেষ হওয়ার কত দিন বাকি (রিনিউ ওয়ার্নিংয়ের জন্য)
 */
export function isMulti5RenewalSoon(
  entitlement: MultiEntitlementRecord | null | undefined,
  nowMs: number = Date.now()
): boolean {
  const daysLeft = getMulti5DaysLeft(entitlement, nowMs);
  if (daysLeft === null) return false;
  return daysLeft <= MULTI5_RENEW_WARN_DAYS;
}

export interface ProxyEntitlementRecord {
  uid: string;
  planId:
    | 'proxy_unlock'
    | 'proxy_100pts'
    | 'proxy_250pts'
    | 'proxy_400pts'
    | 'proxy_200mb'
    | 'proxy_500mb'
    | 'proxy_800mb';
  active: boolean;
  amountBdt: number;
  totalPointsPurchased: number;
  totalPointsUsed: number;
  remainingPoints: number;
  totalBytesPurchased?: number;
  totalBytesUsed?: number;
  remainingBytes?: number;
  sourceRequestId: string;
  transactionId: string;
  approvedBy: string;
  approvedByEmail: string;
  activatedAtMs: number;
  expiresAtMs: number;
  updatedAtMs: number;
}

export const BYTES_PER_MB = 1024 * 1024;
export const PROXY_UNLOCK_DAYS = 365;
export const PROXY_UNLOCK_MS = PROXY_UNLOCK_DAYS * 24 * 60 * 60 * 1000;
export const PROXY_UNLOCK_PRICE_BDT = 50;

export function formatProxyPoints(points: number): string {
  const safe = Math.max(0, Math.floor(Number.isFinite(points) ? points : 0));
  return `${safe.toLocaleString()} PTS`;
}

export function formatProxyDataSize(bytes: number): string {
  const safe = Math.max(0, Number.isFinite(bytes) ? bytes : 0);
  const mb = safe / BYTES_PER_MB;
  if (mb >= 1024) {
    return `${(mb / 1024).toFixed(2)} GB`;
  }
  return `${mb < 10 && mb > 0 ? mb.toFixed(1) : Math.round(mb)} MB`;
}

export function isProxyEntitlementLive(
  entitlement: ProxyEntitlementRecord | null | undefined,
  _nowMs: number = Date.now()
): boolean {
  if (!entitlement) return false;
  if (!entitlement.active) return false;
  return (entitlement.remainingPoints ?? 0) > 0;
}

export function getProxyDaysLeft(
  entitlement: ProxyEntitlementRecord | null | undefined,
  nowMs: number = Date.now()
): number | null {
  if (!isProxyEntitlementLive(entitlement, nowMs)) return null;
  const remainingMs = Math.max(0, entitlement!.expiresAtMs - nowMs);
  return Math.max(1, Math.ceil(remainingMs / (24 * 60 * 60 * 1000)));
}

export interface PaymentNumbersConfig {
  id: 'multi_5';
  bkashNumber: string;
  nagadNumber: string;
  updatedBy?: string;
  updatedByEmail?: string;
  updatedAtMs?: number;
}

export type AdsterraConnectionMode = 'manual_smartlink' | 'official_api_key';
export type AdsterraConnectionStatus = 'disconnected' | 'connected';

export interface AdsterraIntegrationRecord {
  uid: string;
  ownerUserId: string;
  connectionMode: AdsterraConnectionMode;
  status: AdsterraConnectionStatus;
  publisherId: string;
  publisherLabel: string;
  smartlinkUrl: string;
  smartlinkTitle: string;
  hasApiKey: boolean;
  apiKeyHint: string;
  apiVerified: boolean;
  verifiedDomainsCount: number;
  verifiedPlacementsCount: number;
  lastSyncedAtMs?: number;
  createdAtMs: number;
  updatedAtMs: number;
}

export type AdsterraDatePreset = 'today' | 'yesterday' | '7d' | '30d' | 'custom';

export interface AdsterraMetricTotals {
  impressions: number;
  clicks: number;
  ctr: number;
  cpm: number;
  revenue: number;
  rpc: number;
}

export interface AdsterraStatRow extends AdsterraMetricTotals {
  key: string;
  label: string;
  sublabel?: string;
}

export interface AdsterraDetailedStats {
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

export interface AdsterraBackendStatus {
  backendReachable?: boolean;
  hasApiKey: boolean;
  apiKeyHint: string;
  apiVerified: boolean;
  verifiedDomainsCount: number;
  verifiedPlacementsCount: number;
  domainsPreview: Array<{ id: string; title: string }>;
  placementsPreview: Array<{
    id: string;
    domainId: string;
    title: string;
    type?: string;
    status?: string;
    directUrl?: string;
  }>;
  statsSummary?: {
    startDate: string;
    finishDate: string;
    impressions: number;
    clicks: number;
    revenue: number;
    cpm?: number;
    ctr?: number;
  } | null;
  detailedStats?: AdsterraDetailedStats | null;
  lastSyncedAtMs: number | null;
}

export interface UserPersonalSmartlink {
  id: string;
  ownerUserId: string;
  title: string;
  url: string;
  domain: string;
  category: string;
  isHttps: boolean;
  createdAtMs: number;
  updatedAtMs: number;
}

export const LINK_CATEGORIES = [
  'Tools',
  'Design',
  'Development',
  'Education',
  'Community',
  'Content',
  'Documentation',
  'Other',
] as const;

export const TARGET_GEO_OPTIONS = [
  { code: 'US', iso: 'US', label: 'US', flag: '🇺🇸' },
  { code: 'UK', iso: 'GB', label: 'UK', flag: '🇬🇧' },
  { code: 'UAE', iso: 'AE', label: 'UAE', flag: '🇦🇪' },
  { code: 'AU', iso: 'AU', label: 'AU', flag: '🇦🇺' },
  { code: 'UA', iso: 'UA', label: 'UA', flag: '🇺🇦' },
  { code: 'CA', iso: 'CA', label: 'CA', flag: '🇨🇦' },
  { code: 'GLOBAL', iso: 'GLOBAL', label: 'Global', flag: '🌍' },
] as const;

export const DEFAULT_TIER1_TARGET_GEOS: string[] = ['US', 'UK', 'UAE', 'AU'];

export interface ManagedLink {
  id: string;
  ownerId: string;
  ownerName: string;
  ownerUsername: string;
  ownerAvatar: string;
  type: VisitTab;
  title: string;
  description: string;
  url: string;
  normalizedUrl: string;
  urlKey: string;
  domain: string;
  isHttps: boolean;
  category: string;
  status: LinkStatus;
  cooldownSec: number;
  targetGeos?: string[];
  impressionsDelivered?: number;
  pendingImpressions?: number;
  ownerProxyUnlocked?: boolean;
  reportCount: number;
  moderationNote?: string;
  moderatedBy?: string;
  moderatedAtMs?: number;
  createdAtMs: number;
  updatedAtMs: number;
}

export interface LinkVisitRecord {
  id: string;
  uid: string;
  linkId: string;
  linkTitle: string;
  linkType: VisitTab;
  category: string;
  domain: string;
  url: string;
  createdAtMs: number;
}

export interface LinkReportRecord {
  id: string;
  linkId: string;
  linkTitle: string;
  linkUrl: string;
  reporterId: string;
  reporterUsername: string;
  reason: string;
  status: 'open' | 'resolved' | 'dismissed';
  adminNote?: string;
  createdAtMs: number;
  updatedAtMs: number;
}

export interface ModerationLogRecord {
  id: string;
  linkId: string;
  linkTitle: string;
  targetOwnerId: string;
  action: 'approve' | 'reject' | 'remove' | 'resolve_report' | 'dismiss_report';
  reason: string;
  adminUid: string;
  adminEmail: string;
  createdAtMs: number;
}

export interface SuggestedUser {
  id: string;
  username: string;
  handle: string;
  avatar: string;
  specialty: string;
  followers: number;
  demoScore: number;
  isRealUser?: boolean;
}

export interface VisitLinkItem {
  id: string;
  type: VisitTab;
  title: string;
  userId: string;
  userName: string;
  userHandle: string;
  userAvatar: string;
  category: string;
  durationSec: number;
  demoPoints: number;
  cooldownSec: number;
  previewSummary: string;
  destinationDomain: string;
}

export interface NotificationItem {
  id: string;
  title: string;
  message: string;
  timeAgo: string;
  read: boolean;
  targetScreen?: MainScreen;
}

export interface VisitHistoryEntry {
  id: string;
  linkId: string;
  title: string;
  type: VisitTab;
  userName: string;
  category: string;
  demoPoints: number;
  timestamp: number;
}

export interface ActivityRecord {
  id: string;
  uid: string;
  type: ActivityType;
  title: string;
  description: string;
  category: string;
  pointsDelta: number;
  targetId?: string;
  createdAtMs: number;
}

export interface PublicProfile {
  uid: string;
  username: string;
  displayName: string;
  bio: string;
  photoURL: string;
  specialty: string;
  activeAccent: 'cyan' | 'purple' | 'blue';
  totalPoints: number;
  totalVisits: number;
  followersCount: number;
  followingCount: number;
}

export interface FollowRelation {
  id: string;
  followerId: string;
  followerName: string;
  followerUsername: string;
  followerAvatar: string;
  targetId: string;
  targetName: string;
  targetUsername: string;
  targetAvatar: string;
  isRealTarget: boolean;
  createdAtMs: number;
}

export interface ShopRewardItem {
  id: string;
  title: string;
  subtitle: string;
  category: 'Theme' | 'Badge' | 'Perks';
  demoCost: number;
  previewAccent: 'cyan' | 'purple' | 'blue';
  isProPreview?: boolean;
}

export interface LeaderboardEntry {
  id: string;
  rank: number;
  username: string;
  handle: string;
  avatar: string;
  specialty: string;
  demoPointsToday: number;
  demoPointsWeekly: number;
  demoPointsAllTime: number;
  visitsCount: number;
  isCurrentUser?: boolean;
}

export interface UserProfileData {
  displayName: string;
  username: string;
  handle: string;
  bio: string;
  avatar: string;
  activeAccent: 'cyan' | 'purple' | 'blue';
  email?: string | null;
  createdAtText?: string;
}

export interface ReferralRecord {
  id: string;
  referrerUid: string;
  referredUid: string;
  referredName: string;
  referredUsername: string;
  referralCode: string;
  creditsAwarded: number;
  createdAtMs: number;
}

export interface AppPersistedState {
  activeScreen: MainScreen;
  visitTab: VisitTab;
  followedUserIds: string[];
  cooldowns: Record<string, number>; // linkId -> epoch ms when cooldown ends
  demoPoints: number;
  visitCredits: number;
  referralCode: string;
  referredByUid: string | null;
  referralCount: number;
  referralCreditsEarned: number;
  totalVisits: number;
  successfulVisits: number;
  visitedToday: number;
  visitHistory: VisitHistoryEntry[];
  notifications: NotificationItem[];
  unlockedShopIds: string[];
  profile: UserProfileData;
  skippedOffsets: Record<VisitTab, number>;
}

export type ProxyGeoMode = 'tier1' | 'global' | 'custom';
export type ProxyDeviceProfile = 'mixed' | 'mobile' | 'desktop';
export type VisitPacingMode = 'safe' | 'normal';

export interface UserSettings {
  proxyGeoMode: ProxyGeoMode;
  preferredGeos: string[];
  deviceProfile: ProxyDeviceProfile;
  visitPacing: VisitPacingMode;
  pauseLinksWhenLowCredits: boolean;
  minCreditsToKeepLive: number;
  autoSkipSlowLinks: boolean;
  autoPublishSmartlinks: boolean;
  anonymousLeaderboard: boolean;
  dailyGoalUsd: number;
  lowCpmWarningUsd: number;
  alertLowCredits: boolean;
  alertMulti5Expiry: boolean;
  alertPaymentUpdates: boolean;
}

export const DEFAULT_USER_SETTINGS: UserSettings = {
  proxyGeoMode: 'tier1',
  preferredGeos: ['BG', 'US', 'GB', 'AE', 'AU', 'CA', 'DE', 'NL', 'SE', 'NZ', 'BE', 'AT', 'IE'],
  deviceProfile: 'mixed',
  visitPacing: 'normal',
  pauseLinksWhenLowCredits: false,
  minCreditsToKeepLive: 0,
  autoSkipSlowLinks: true,
  autoPublishSmartlinks: true,
  anonymousLeaderboard: false,
  dailyGoalUsd: 2.0,
  lowCpmWarningUsd: 0.4,
  alertLowCredits: true,
  alertMulti5Expiry: true,
  alertPaymentUpdates: true,
};

export interface AdminSystemSettings {
  id: 'default';
  websiteModerationRequired: boolean;
  referralBonusCredits: number;
  pointsPerVisit: number;
  blockedDomains: string[];
  maintenanceMode: boolean;
  maintenanceMessage: string;
  updatedBy?: string;
  updatedByEmail?: string;
  updatedAtMs?: number;
}

export const DEFAULT_ADMIN_SYSTEM_SETTINGS: AdminSystemSettings = {
  id: 'default',
  websiteModerationRequired: true,
  referralBonusCredits: 50,
  pointsPerVisit: 10,
  blockedDomains: [],
  maintenanceMode: false,
  maintenanceMessage: '',
};

export interface AdminTeamResponse {
  primaryAdmin: string;
  secondaryAdmins: string[];
  isSuperAdmin?: boolean;
}

export interface LivePresenceSummary {
  onlineCount: number;
  workingCount: number;
  totalMembers: number;
  updatedAtMs: number;
}


