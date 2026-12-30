import { auth } from '../firebase';
import {
  LinkReportRecord,
  ManagedLink,
  ModerationLogRecord,
  MultiEntitlementRecord,
  PaymentMethod,
  PaymentNumbersConfig,
  PaymentPlanId,
  PaymentRequestRecord,
  ProxyEntitlementRecord,
  BYTES_PER_MB,
  PROXY_UNLOCK_DAYS,
  PROXY_UNLOCK_MS,
  PROXY_UNLOCK_PRICE_BDT,
  formatProxyDataSize,
  formatProxyPoints,
  isProxyEntitlementLive,
  getProxyDaysLeft,
  // NEW: Multi 5 monthly subscription & trial helpers
  MULTI5_TRIAL_DAYS,
  MULTI5_TRIAL_MS,
  MULTI5_SUBSCRIPTION_DAYS,
  MULTI5_SUBSCRIPTION_MS,
  MULTI5_RENEW_WARN_DAYS,
  isMulti5EntitlementLive,
  getMulti5DaysLeft,
  computeNextMulti5ExpiryMs,
  isMulti5RenewalSoon,
} from '../types';
import {
  apiRequest,
  createPollingSubscription,
  emitSyncTopics,
} from './apiClient';
import { assertVerifiedAdminSession } from './linkService';
import { uploadPaymentScreenshot } from './storageService';

// Re-export Multi 5 & Proxy Data helpers so components can import from a single place
export {
  MULTI5_TRIAL_DAYS,
  MULTI5_TRIAL_MS,
  MULTI5_SUBSCRIPTION_DAYS,
  MULTI5_SUBSCRIPTION_MS,
  MULTI5_RENEW_WARN_DAYS,
  isMulti5EntitlementLive,
  getMulti5DaysLeft,
  computeNextMulti5ExpiryMs,
  isMulti5RenewalSoon,
  BYTES_PER_MB,
  PROXY_UNLOCK_DAYS,
  PROXY_UNLOCK_MS,
  PROXY_UNLOCK_PRICE_BDT,
  formatProxyDataSize,
  formatProxyPoints,
  isProxyEntitlementLive,
  getProxyDaysLeft,
};

export const MULTI5_PLAN_ID = 'multi_5' as const;
export const MULTI5_PRICE_BDT = 50;
export const MULTI5_CONCURRENT_LINKS = 5;
export const PROXY_UNLOCK_PLAN_ID = 'proxy_unlock' as const;

export type ProxyDataPlanId = 'proxy_200mb' | 'proxy_500mb' | 'proxy_800mb';
export type ProxyPointPlanId = ProxyDataPlanId | 'proxy_100pts' | 'proxy_250pts' | 'proxy_400pts';

export const PROXY_DATA_PACKS: Array<{
  planId: ProxyDataPlanId;
  mbAmount: number;
  priceBdt: number;
  banglaPrice: string;
  title: string;
  subtitle: string;
}> = [
  {
    planId: 'proxy_200mb',
    mbAmount: 320,
    priceBdt: 50,
    banglaPrice: '৫০ টাকা',
    title: '320 MB Proxy Data',
    subtitle: 'Starter pack · Foreign IP visits',
  },
  {
    planId: 'proxy_500mb',
    mbAmount: 650,
    priceBdt: 100,
    banglaPrice: '১০০ টাকা',
    title: '650 MB Proxy Data',
    subtitle: 'Best value · Foreign IP visits',
  },
  {
    planId: 'proxy_800mb',
    mbAmount: 1000,
    priceBdt: 150,
    banglaPrice: '১৫০ টাকা',
    title: '1000 MB (1 GB) Proxy Data',
    subtitle: 'Power pack · Foreign IP visits',
  },
];

// Kept for backward compatibility
export const PROXY_POINT_PACKS = PROXY_DATA_PACKS.map((p) => ({
  ...p,
  pointsAmount: p.mbAmount,
}));

export function isProxyPlanId(planId?: PaymentPlanId | string | null): boolean {
  return (
    planId === 'proxy_200mb' ||
    planId === 'proxy_500mb' ||
    planId === 'proxy_800mb' ||
    planId === 'proxy_100pts' ||
    planId === 'proxy_250pts' ||
    planId === 'proxy_400pts' ||
    planId === 'proxy_unlock'
  );
}

export const CREDIT_PACK_100 = {
  planId: 'credits_100' as const,
  creditsAmount: 100,
  priceBdt: 50,
  title: '100 Visit Credits',
  banglaPrice: '৫০ টাকা',
  subtitle: 'Receive up to 100 real impressions on your links',
};

export const CREDIT_PACK_200 = {
  planId: 'credits_200' as const,
  creditsAmount: 200,
  priceBdt: 100,
  title: '200 Visit Credits',
  banglaPrice: '১০০ টাকা',
  subtitle: 'Receive up to 200 real impressions on your links',
};

export function getPaymentPlanMeta(planId?: PaymentPlanId | null): {
  planId: PaymentPlanId;
  title: string;
  priceBdt: number;
  banglaPrice: string;
  creditsAmount: number;
  proxyPointsAmount: number;
  proxyMbAmount: number;
  isCreditPack: boolean;
  isProxyPack: boolean;
} {
  const proxyPack = PROXY_DATA_PACKS.find((p) => p.planId === planId);
  if (proxyPack) {
    return {
      planId: proxyPack.planId,
      title: proxyPack.title,
      priceBdt: proxyPack.priceBdt,
      banglaPrice: proxyPack.banglaPrice,
      creditsAmount: 0,
      proxyPointsAmount: 0,
      proxyMbAmount: proxyPack.mbAmount,
      isCreditPack: false,
      isProxyPack: true,
    };
  }
  if (planId === 'proxy_100pts') {
    return {
      planId: 'proxy_100pts',
      title: '320 MB Proxy Data',
      priceBdt: 50,
      banglaPrice: '৫০ টাকা',
      creditsAmount: 0,
      proxyPointsAmount: 100,
      proxyMbAmount: 320,
      isCreditPack: false,
      isProxyPack: true,
    };
  }
  if (planId === 'proxy_250pts') {
    return {
      planId: 'proxy_250pts',
      title: '650 MB Proxy Data',
      priceBdt: 100,
      banglaPrice: '১০০ টাকা',
      creditsAmount: 0,
      proxyPointsAmount: 250,
      proxyMbAmount: 650,
      isCreditPack: false,
      isProxyPack: true,
    };
  }
  if (planId === 'proxy_400pts') {
    return {
      planId: 'proxy_400pts',
      title: '1000 MB (1 GB) Proxy Data',
      priceBdt: 150,
      banglaPrice: '১৫০ টাকা',
      creditsAmount: 0,
      proxyPointsAmount: 400,
      proxyMbAmount: 1000,
      isCreditPack: false,
      isProxyPack: true,
    };
  }
  if (planId === 'proxy_unlock') {
    return {
      planId: 'proxy_unlock',
      title: 'Proxy Data · 650 MB (Legacy)',
      priceBdt: 90,
      banglaPrice: '৯০ টাকা',
      creditsAmount: 0,
      proxyPointsAmount: 0,
      proxyMbAmount: 650,
      isCreditPack: false,
      isProxyPack: true,
    };
  }
  if (planId === 'credits_100') {
    return {
      planId: 'credits_100',
      title: CREDIT_PACK_100.title,
      priceBdt: CREDIT_PACK_100.priceBdt,
      banglaPrice: CREDIT_PACK_100.banglaPrice,
      creditsAmount: CREDIT_PACK_100.creditsAmount,
      proxyPointsAmount: 0,
      proxyMbAmount: 0,
      isCreditPack: true,
      isProxyPack: false,
    };
  }
  if (planId === 'credits_200') {
    return {
      planId: 'credits_200',
      title: CREDIT_PACK_200.title,
      priceBdt: CREDIT_PACK_200.priceBdt,
      banglaPrice: CREDIT_PACK_200.banglaPrice,
      creditsAmount: CREDIT_PACK_200.creditsAmount,
      proxyPointsAmount: 0,
      proxyMbAmount: 0,
      isCreditPack: true,
      isProxyPack: false,
    };
  }
  return {
    planId: 'multi_5',
    title: 'Multi (5) Batch Visit Plan',
    priceBdt: MULTI5_PRICE_BDT,
    banglaPrice: '৫০ টাকা',
    creditsAmount: 0,
    proxyPointsAmount: 0,
    proxyMbAmount: 0,
    isCreditPack: false,
    isProxyPack: false,
  };
}

const envVars = (import.meta as { env?: Record<string, string | undefined> }).env;

export const DEFAULT_PAYMENT_NUMBER = '01768735122';

export const DEFAULT_PAYMENT_NUMBERS: PaymentNumbersConfig = {
  id: MULTI5_PLAN_ID,
  bkashNumber: envVars?.VITE_BKASH_PERSONAL_NUMBER?.trim() || DEFAULT_PAYMENT_NUMBER,
  nagadNumber: envVars?.VITE_NAGAD_PERSONAL_NUMBER?.trim() || DEFAULT_PAYMENT_NUMBER,
};

export interface PaymentChannelConfig {
  id: PaymentMethod;
  label: string;
  accountType: 'Personal';
  number: string;
  instructions: string[];
}

export const PAYMENT_CHANNELS: Record<PaymentMethod, PaymentChannelConfig> = {
  bkash: {
    id: 'bkash',
    label: 'bKash (Personal)',
    accountType: 'Personal',
    number: envVars?.VITE_BKASH_PERSONAL_NUMBER?.trim() || DEFAULT_PAYMENT_NUMBER,
    instructions: [
      'bKash অ্যাপ থেকে "Send Money" অপশন নির্বাচন করুন (Cash In বা Mobile Recharge করবেন না)।',
      'নিচের Personal নম্বরে ঠিক ৫০ টাকা (50 BDT) Send Money করুন।',
      'পেমেন্ট সম্পন্ন হলে ট্রানজেকশন মেসেজ থেকে সঠিক Transaction ID (TrxID) কপি করুন।',
      'পেমেন্টের স্পষ্ট Screenshot এবং Transaction ID নিচে জমা দিন।',
    ],
  },
  nagad: {
    id: 'nagad',
    label: 'Nagad (Personal)',
    accountType: 'Personal',
    number: envVars?.VITE_NAGAD_PERSONAL_NUMBER?.trim() || DEFAULT_PAYMENT_NUMBER,
    instructions: [
      'Nagad অ্যাপ থেকে "Send Money" অপশন নির্বাচন করুন (Cash In বা Recharge করবেন না)।',
      'নিচের Personal নম্বরে ঠিক ৫০ টাকা (50 BDT) Send Money করুন।',
      'পেমেন্ট সফল হওয়ার পর পাওয়া সঠিক Transaction ID (TxnID) কপি করুন।',
      'পেমেন্টের স্পষ্ট Screenshot এবং Transaction ID নিচে জমা দিন।',
    ],
  },
};

export function normalizeAndValidateTransactionId(raw: string): string {
  const normalized = raw.trim().toUpperCase();
  if (normalized.length < 6 || normalized.length > 40) {
    throw new Error('Transaction ID must be between 6 and 40 characters.');
  }
  if (!/^[A-Z0-9_-]+$/.test(normalized)) {
    throw new Error(
      'Transaction ID can only contain letters, numbers, hyphens (-), and underscores (_).'
    );
  }
  return normalized;
}

export function validatePersonalPaymentNumber(raw: string, channelLabel: string): string {
  const cleaned = raw.trim().replace(/\s+/g, ' ');
  if (cleaned.length < 6 || cleaned.length > 24 || !/^[0-9+\-\s]{6,24}$/.test(cleaned)) {
    throw new Error(
      `${channelLabel} number must be 6 to 24 characters using only digits, spaces, + or -.`
    );
  }
  const digitsOnly = cleaned.replace(/\D/g, '');
  if (digitsOnly.length < 11) {
    throw new Error(`${channelLabel} number must contain at least 11 digits (e.g. 01XXXXXXXXX).`);
  }
  return cleaned;
}

export async function isTransactionIdAlreadyUsed(txKey: string): Promise<boolean> {
  const res = await apiRequest<{ used: boolean }>(
    `/api/payments/tx-check?txKey=${encodeURIComponent(txKey)}`,
    { method: 'GET' }
  );
  return Boolean(res.used);
}

export function subscribePaymentNumbersConfig(
  onUpdate: (config: PaymentNumbersConfig) => void,
  onError?: (err: Error) => void
): () => void {
  return createPollingSubscription<PaymentNumbersConfig>(
    'payments-config',
    async () => {
      const res = await apiRequest<{ config: PaymentNumbersConfig }>('/api/payments/config');
      return res.config || DEFAULT_PAYMENT_NUMBERS;
    },
    onUpdate,
    onError,
    30000
  );
}

export async function updatePaymentNumbersConfigSecure(params: {
  bkashNumber: string;
  nagadNumber: string;
}): Promise<PaymentNumbersConfig> {
  await assertVerifiedAdminSession();
  const bkashNumber = validatePersonalPaymentNumber(params.bkashNumber, 'bKash (Personal)');
  const nagadNumber = validatePersonalPaymentNumber(params.nagadNumber, 'Nagad (Personal)');

  const res = await apiRequest<{ config: PaymentNumbersConfig }>('/api/admin/payments/config', {
    method: 'PUT',
    body: {
      bkashNumber,
      nagadNumber,
    },
  });

  emitSyncTopics('payments-config');
  return res.config;
}

/**
 * প্রথমবার Multi (5) নেওয়ার জন্য ১ বারের ৫ দিনের ফ্রি ট্রায়াল চালু করে।
 * একবার ব্যবহার হয়ে গেলে বা Multi (5) কিনলে আর কখনো ফ্রি ট্রায়াল পাওয়া যাবে না।
 */
export async function claimMulti5FreeTrialSecure(): Promise<MultiEntitlementRecord> {
  const current = auth.currentUser;
  if (!current || !current.emailVerified) {
    throw new Error('Verified user session is required to activate the free trial.');
  }
  const res = await apiRequest<{ entitlement: MultiEntitlementRecord }>(
    '/api/payments/multi5/trial',
    { method: 'POST' }
  );
  emitSyncTopics('payments-me', 'activities');
  return res.entitlement;
}

/**
 * Multi (5) সাবস্ক্রিপশন কেনা / রিনিউ করার জন্য নতুন পেমেন্ট রিকোয়েস্ট।
 *
 * রিনিউ করার ক্ষেত্রেও এই একই ফাংশন ব্যবহার করা হয় — ব্যাকএন্ডে
 * admin approve করার সময় বর্তমান expiresAtMs দেখে ৩০ দিন যোগ হবে
 * (মেয়াদ শেষ হয়ে থাকলে এখন থেকে ৩০ দিন)।
 */
export async function submitMulti5PaymentRequest(params: {
  uid: string;
  userName: string;
  userUsername: string;
  planId?: PaymentPlanId;
  paymentMethod: PaymentMethod;
  paymentNumber?: string;
  senderNumber?: string;
  transactionId: string;
  screenshotFile: File;
}): Promise<string> {
  const current = auth.currentUser;
  if (!current || current.uid !== params.uid || !current.emailVerified) {
    throw new Error('Verified user session is required to submit a payment request.');
  }

  const txKey = normalizeAndValidateTransactionId(params.transactionId);
  const cleanSender = (params.senderNumber ?? '').trim().slice(0, 24);
  if (cleanSender && !/^[0-9+\-\s]{6,24}$/.test(cleanSender)) {
    throw new Error('Please enter a valid sender mobile number (or leave it blank).');
  }

  const channel = PAYMENT_CHANNELS[params.paymentMethod];
  const receiverNumber = (params.paymentNumber?.trim() || channel.number).slice(0, 24);
  if (!/^[0-9+\-\s]{6,24}$/.test(receiverNumber)) {
    throw new Error('Active payment receiver number is invalid. Please contact admin.');
  }

  const alreadyUsed = await isTransactionIdAlreadyUsed(txKey);
  if (alreadyUsed) {
    throw new Error(
      'This Transaction ID has already been submitted. Duplicate Transaction IDs are not permitted.'
    );
  }

  const tempReqId = `req_${Date.now()}`;
  const uploadResult = await uploadPaymentScreenshot(params.uid, tempReqId, params.screenshotFile);

  const res = await apiRequest<{ id: string }>('/api/payments/request', {
    method: 'POST',
    body: {
      userName: params.userName,
      userUsername: params.userUsername,
      planId: params.planId || MULTI5_PLAN_ID,
      paymentMethod: params.paymentMethod,
      paymentNumber: receiverNumber,
      senderNumber: cleanSender,
      transactionId: txKey,
      screenshotUrl: uploadResult.screenshotUrl,
    },
  });

  emitSyncTopics('payments-me', 'admin-overview');
  return res.id;
}

/**
 * Admin approve/reject। Approve হলে ব্যাকএন্ডে Multi 5 entitlement
 * তৈরি বা রিনিউ হবে (expiresAtMs সহ)।
 */
export async function reviewPaymentRequestSecure(params: {
  request: PaymentRequestRecord;
  decision: 'approved' | 'rejected';
  adminNote?: string;
  verifiedProof?: boolean;
}): Promise<void> {
  await assertVerifiedAdminSession();
  await apiRequest(`/api/admin/payments/${encodeURIComponent(params.request.id)}/review`, {
    method: 'POST',
    body: {
      decision: params.decision,
      adminNote: params.adminNote,
      verifiedProof: Boolean(params.verifiedProof),
    },
  });

  emitSyncTopics('payments-me', 'admin-overview', 'links-mine', 'activities');
}

export async function revokeMulti5PaymentAccessSecure(params: {
  request: PaymentRequestRecord;
  adminNote?: string;
}): Promise<void> {
  await assertVerifiedAdminSession();
  await apiRequest(`/api/admin/payments/${encodeURIComponent(params.request.id)}/revoke`, {
    method: 'POST',
    body: {
      adminNote: params.adminNote,
    },
  });

  emitSyncTopics('payments-me', 'admin-overview');
}

export function subscribeMyPaymentRequests(
  _uid: string,
  onUpdate: (requests: PaymentRequestRecord[]) => void,
  onError?: (err: Error) => void,
  onVisitCredits?: (visitCredits: number) => void,
  onProxyEntitlement?: (entitlement: ProxyEntitlementRecord | null) => void
): () => void {
  return createPollingSubscription<PaymentRequestRecord[]>(
    'payments-me',
    async () => {
      const res = await apiRequest<{
        requests: PaymentRequestRecord[];
        entitlement: MultiEntitlementRecord | null;
        proxyEntitlement?: ProxyEntitlementRecord | null;
        visitCredits?: number;
      }>('/api/payments/me');
      if (onVisitCredits && typeof res.visitCredits === 'number') {
        onVisitCredits(res.visitCredits);
      }
      if (onProxyEntitlement) {
        onProxyEntitlement(res.proxyEntitlement ?? null);
      }
      return res.requests || [];
    },
    onUpdate,
    onError,
    20000
  );
}

/**
 * ব্যাকএন্ড থেকে entitlement নিয়ে আসে এবং `expiresAtMs` নিশ্চিত করে।
 *
 * ব্যাকওয়ার্ড কম্প্যাটিবিলিটি:
 * - যদি API পুরোনো ফরম্যাটে শুধু `activatedAtMs` পাঠায় (expiresAtMs ছাড়া),
 *   তাহলে `activatedAtMs + 30 দিন` ধরে ফিল্ডটি তৈরি করা হয়।
 * - যদি দুটোই না থাকে, expiresAtMs = 0 (expired হিসেবে ধরা হবে)।
 */
export function subscribeMyMultiEntitlement(
  _uid: string,
  onUpdate: (entitlement: MultiEntitlementRecord | null) => void,
  onError?: (err: Error) => void
): () => void {
  return createPollingSubscription<MultiEntitlementRecord | null>(
    'payments-me',
    async () => {
      const res = await apiRequest<{
        requests: PaymentRequestRecord[];
        entitlement: MultiEntitlementRecord | null;
      }>('/api/payments/me');

      const ent = res.entitlement;
      if (!ent) return null;

      // Normalize expiresAtMs for backwards compatibility
      const rawExpires = (ent as Partial<MultiEntitlementRecord>).expiresAtMs;
      if (typeof rawExpires === 'number' && rawExpires > 0) {
        return ent;
      }

      const activatedAtMs =
        typeof ent.activatedAtMs === 'number' && ent.activatedAtMs > 0
          ? ent.activatedAtMs
          : 0;

      return {
        ...ent,
        expiresAtMs: activatedAtMs > 0 ? activatedAtMs + MULTI5_SUBSCRIPTION_MS : 0,
      };
    },
    onUpdate,
    onError,
    20000
  );
}

export function subscribeAdminPaymentRequests(
  onUpdate: (requests: PaymentRequestRecord[]) => void,
  onError?: (err: Error) => void
): () => void {
  return createPollingSubscription<PaymentRequestRecord[]>(
    'admin-overview',
    async () => {
      const res = await apiRequest<{
        links: ManagedLink[];
        reports: LinkReportRecord[];
        logs: ModerationLogRecord[];
        paymentRequests: PaymentRequestRecord[];
      }>('/api/admin/overview');
      return res.paymentRequests || [];
    },
    onUpdate,
    onError,
    20000
  );
}

// ---------------------------------------------------------------------------
// Multi (5) Monthly Subscription — UI Status Helper
// ---------------------------------------------------------------------------

export interface Multi5SubscriptionStatus {
  /** এখন Multi 5 সক্রিয় কি না (active + expiresAtMs > now) */
  active: boolean;
  /** বর্তমান সক্রিয় অ্যাক্সেসটি ৫ দিনের ফ্রি ট্রায়াল কি না */
  isTrial: boolean;
  /** ইউজার একবার ফ্রি ট্রায়াল বা Multi 5 নিয়েছে কি না */
  trialUsed: boolean;
  /** ইউজার ৫ দিনের ফ্রি ট্রায়াল ক্লেম করতে পারবে কি না */
  isTrialEligible: boolean;
  /** কত দিন বাকি (rounded up), expired হলে null */
  daysLeft: number | null;
  /** expiry timestamp (epoch ms), না থাকলে null */
  expiresAtMs: number | null;
  /** ৩ দিন বা কম বাকি — রিনিউ ওয়ার্নিং দেখানোর জন্য */
  isExpiringSoon: boolean;
  /** মেয়াদ শেষ হয়ে গেছে (activated কিন্তু expiresAtMs <= now) */
  isExpired: boolean;
  /** নতুন পেমেন্ট (কেনা বা রিনিউ) সাবমিট করা যাবে কি না */
  canPurchaseOrRenew: boolean;
  /** UI-তে দেখানোর জন্য রেডি-মেড লেবেল */
  label: string;
}

/**
 * Multi 5 সাবস্ক্রিপশনের সম্পূর্ণ স্টেটাস এক জায়গায়।
 *
 * App.tsx / VisitModal.tsx / HomeDashboard.tsx — সব জায়গায় এটাই ব্যবহার করুন।
 */
export function getMulti5SubscriptionStatus(
  entitlement: MultiEntitlementRecord | null | undefined,
  nowMs: number = Date.now()
): Multi5SubscriptionStatus {
  const active = isMulti5EntitlementLive(entitlement, nowMs);
  const trialUsed = Boolean(entitlement?.trialUsed || entitlement?.isTrial || entitlement);
  const isTrial = Boolean(active && entitlement?.isTrial);
  const isTrialEligible = !trialUsed;
  const daysLeft = getMulti5DaysLeft(entitlement, nowMs);
  const expiresAtMs =
    entitlement && typeof entitlement.expiresAtMs === 'number'
      ? entitlement.expiresAtMs
      : null;
  const isExpiringSoon = isMulti5RenewalSoon(entitlement, nowMs);
  const isExpired = Boolean(
    entitlement &&
      typeof entitlement.expiresAtMs === 'number' &&
      entitlement.expiresAtMs <= nowMs
  );

  let label: string;
  if (active && daysLeft !== null) {
    if (isTrial) {
      label = `Trial · ${daysLeft}d left`;
    } else {
      label = isExpiringSoon ? `Renew in ${daysLeft}d` : `${daysLeft}d left`;
    }
  } else if (isExpired) {
    label = 'Expired · ৳50 / 30d';
  } else if (isTrialEligible) {
    label = '5-Day Free Trial';
  } else {
    label = '৳50 / 30d';
  }

  return {
    active,
    isTrial,
    trialUsed,
    isTrialEligible,
    daysLeft,
    expiresAtMs,
    isExpiringSoon,
    isExpired,
    canPurchaseOrRenew: !active || isTrial || isExpiringSoon,
    label,
  };
}
