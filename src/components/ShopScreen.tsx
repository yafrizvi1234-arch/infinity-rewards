import React, { useState } from 'react';
import { Check, Coins, Globe, Lock, Palette, ShieldCheck, ShoppingBag, Sparkles } from 'lucide-react';
import { SHOP_ITEMS } from '../data/demoData';
import {
  CREDIT_PACK_100,
  CREDIT_PACK_200,
  PROXY_DATA_PACKS,
  ProxyDataPlanId,
  formatProxyDataSize,
} from '../services/paymentService';
import { ProxyEntitlementRecord, ShopRewardItem, UserProfileData } from '../types';

interface ShopScreenProps {
  demoPoints: number;
  visitCredits?: number;
  unlockedShopIds: string[];
  activeAccent: UserProfileData['activeAccent'];
  isMulti5Active: boolean;
  isMulti5TrialEligible?: boolean;
  isMulti5TrialActive?: boolean;
  multi5DaysLeft?: number | null;
  hasPendingMultiPayment: boolean;
  hasPendingCreditPayment?: boolean;
  isProxyUnlockActive?: boolean;
  proxyEntitlement?: ProxyEntitlementRecord | null;
  hasPendingProxyPayment?: boolean;
  onUnlockShopItem: (item: ShopRewardItem) => Promise<void> | void;
  onApplyAccent: (accent: UserProfileData['activeAccent']) => Promise<void> | void;
  onOpenProLocked: () => void;
  onOpenProxyUnlock?: (planId: ProxyDataPlanId) => void;
  onOpenBuyCredits?: (planId: 'credits_100' | 'credits_200') => void;
}

type ShopTab = 'credits' | 'proxy' | 'multi' | 'rewards';

export const ShopScreen: React.FC<ShopScreenProps> = ({
  demoPoints,
  visitCredits = 0,
  unlockedShopIds,
  activeAccent,
  isMulti5Active,
  isMulti5TrialEligible = false,
  isMulti5TrialActive = false,
  multi5DaysLeft = null,
  hasPendingMultiPayment,
  hasPendingCreditPayment = false,
  isProxyUnlockActive = false,
  proxyEntitlement = null,
  hasPendingProxyPayment = false,
  onUnlockShopItem,
  onApplyAccent,
  onOpenProLocked,
  onOpenProxyUnlock,
  onOpenBuyCredits,
}) => {
  const [activeTab, setActiveTab] = useState<ShopTab>('credits');
  const [busyItemId, setBusyItemId] = useState<string | null>(null);

  const handleUnlockClick = async (item: ShopRewardItem) => {
    if (busyItemId) return;
    setBusyItemId(item.id);
    try {
      await onUnlockShopItem(item);
    } finally {
      setBusyItemId(null);
    }
  };

  const handleApplyClick = async (itemId: string, accent: UserProfileData['activeAccent']) => {
    if (busyItemId) return;
    setBusyItemId(itemId);
    try {
      await onApplyAccent(accent);
    } finally {
      setBusyItemId(null);
    }
  };

  const multiItems = SHOP_ITEMS.filter((item) => item.isProPreview);
  const rewardItems = SHOP_ITEMS.filter((item) => !item.isProPreview);
  const visibleItems = activeTab === 'multi' ? multiItems : activeTab === 'rewards' ? rewardItems : [];

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h1 className="font-display neon-text-spectrum text-2xl font-extrabold tracking-tight sm:text-3xl">
          Shop
        </h1>

        <div className="flex flex-wrap items-center gap-2">
          <div className="neon-card-cyan flex items-center gap-1.5 rounded-xl px-3 py-2 text-xs">
            <Coins className="h-3.5 w-3.5 text-[#00F5FF]" />
            <span className="font-mono-num font-extrabold text-[#00F5FF]">{visitCredits} CR</span>
          </div>
          <div className="neon-card-green flex items-center gap-1.5 rounded-xl px-3 py-2 text-xs">
            <ShoppingBag className="h-3.5 w-3.5 text-[#00FF87]" />
            <span className="font-mono-num font-extrabold text-[#00FF87]">{demoPoints} PTS</span>
          </div>
        </div>
      </div>

      {/* Section Tabs */}
      <nav
        role="tablist"
        aria-label="Shop sections"
        className="grid grid-cols-4 gap-1.5 rounded-2xl border border-white/10 bg-[#050816]/85 p-1.5"
      >
        {(
          [
            { id: 'credits', label: 'Credits' },
            { id: 'proxy', label: 'Proxy' },
            { id: 'multi', label: 'Multi (5)' },
            { id: 'rewards', label: 'Themes' },
          ] as const
        ).map((tab) => (
          <button
            key={tab.id}
            type="button"
            role="tab"
            aria-selected={activeTab === tab.id}
            onClick={() => setActiveTab(tab.id)}
            className={`min-h-[40px] rounded-xl px-2 py-1.5 text-xs font-semibold whitespace-nowrap transition-all ${
              activeTab === tab.id
                ? 'border border-[#FF2E93]/55 bg-gradient-to-r from-[#FF2E93]/22 via-[#B84DFF]/22 to-[#00F5FF]/15 text-white'
                : 'border border-transparent text-slate-400 hover:text-white'
            }`}
          >
            {tab.label}
          </button>
        ))}
      </nav>

      {/* TAB: Credits */}
      {activeTab === 'credits' && onOpenBuyCredits && (
        <div className="space-y-3">
          <div className="glass-subtle flex items-center gap-2 rounded-xl px-3.5 py-2.5 text-xs text-slate-300">
            <ShieldCheck className="h-4 w-4 shrink-0 text-[#00F5FF]" />
            <span>1 Credit = 1 Visit</span>
          </div>
          <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
            {[CREDIT_PACK_100, CREDIT_PACK_200].map((pack) => (
              <div
                key={pack.planId}
                className="neon-prism-panel flex flex-col justify-between rounded-3xl p-5"
              >
                <div>
                  <div className="flex items-start justify-between gap-3">
                    <div className="flex h-10 w-10 items-center justify-center rounded-2xl border border-[#00FF87]/45 bg-[#00FF87]/15 text-[#00FF87]">
                      <Coins className="h-5 w-5" />
                    </div>
                    <span className="font-mono-num text-xs font-bold text-[#00FF87]">
                      {pack.priceBdt} BDT
                    </span>
                  </div>
                  <h2 className="font-display mt-3 text-base font-bold text-white">
                    {pack.creditsAmount} Credits
                  </h2>
                </div>
                <div className="mt-4">
                  <button
                    type="button"
                    onClick={() => onOpenBuyCredits(pack.planId)}
                    className={`flex min-h-[44px] w-full items-center justify-center gap-2 rounded-xl px-4 py-2 text-xs font-bold transition-all ${
                      hasPendingCreditPayment
                        ? 'border border-[#FFB800]/50 bg-[#FFB800]/15 text-[#FFD166]'
                        : 'neon-btn-emerald'
                    }`}
                  >
                    <Coins className="h-3.5 w-3.5" />
                    <span>
                      {hasPendingCreditPayment
                        ? 'Payment Pending'
                        : `Buy — ${pack.priceBdt} BDT`}
                    </span>
                  </button>
                </div>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* TAB: Proxy Data Packs (৳50 / ৳100 / ৳150) */}
      {activeTab === 'proxy' && onOpenProxyUnlock && (() => {
        const remainingBytes = Math.max(0, proxyEntitlement?.remainingBytes ?? 0);
        const totalPurchased = Math.max(0, proxyEntitlement?.totalBytesPurchased ?? 0);
        const totalUsed = Math.max(0, proxyEntitlement?.totalBytesUsed ?? 0);
        const pct = totalPurchased > 0 ? Math.min(100, Math.round((remainingBytes / totalPurchased) * 100)) : 0;

        return (
          <div className="space-y-4">
            <div className="neon-card-cyan rounded-3xl p-5 space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2.5">
                  <div className="flex h-10 w-10 items-center justify-center rounded-2xl border border-[#00F5FF]/45 bg-[#00F5FF]/15 text-[#00F5FF]">
                    <Globe className="h-5 w-5" />
                  </div>
                  <div>
                    <p className="text-[11px] font-semibold uppercase tracking-wide text-slate-400">
                      Proxy Data Balance
                    </p>
                    <p className="font-mono-num text-xl font-extrabold text-[#00FF87]">
                      {formatProxyDataSize(remainingBytes)}
                    </p>
                  </div>
                </div>
                <span
                  className={`rounded-lg border px-2.5 py-1 text-[11px] font-bold ${
                    isProxyUnlockActive
                      ? 'border-[#00FF87]/45 bg-[#00FF87]/15 text-[#00FF87]'
                      : 'border-white/15 bg-white/5 text-slate-300'
                  }`}
                >
                  {isProxyUnlockActive ? 'Foreign IP Active' : '0 MB · BD Direct Mode'}
                </span>
              </div>

              {totalPurchased > 0 && (
                <div className="space-y-1.5">
                  <div className="h-2 w-full overflow-hidden rounded-full bg-white/10">
                    <div
                      className="h-full rounded-full bg-gradient-to-r from-[#00F5FF] to-[#00FF87] transition-all"
                      style={{ width: `${pct}%` }}
                    />
                  </div>
                  <div className="flex items-center justify-between text-[11px] text-slate-400">
                    <span>Used: {formatProxyDataSize(totalUsed)}</span>
                    <span>Total Bought: {formatProxyDataSize(totalPurchased)}</span>
                  </div>
                </div>
              )}

              <p className="text-xs leading-relaxed text-slate-300">
                ব্যালেন্স থাকলে আপনার লিংকে ফ্রি ইউজার ভিজিট করলেও বিদেশি (Non-BD) IP দিয়ে ইমপ্রেশন যাবে। ব্যালেন্স 0 MB হলেই অটোমেটিক BD ডিরেক্ট মোডে চলে যাবে।
              </p>
            </div>

            <div className="grid grid-cols-1 gap-4 md:grid-cols-3">
              {PROXY_DATA_PACKS.map((pack) => (
                <div
                  key={pack.planId}
                  className="neon-prism-panel flex flex-col justify-between rounded-3xl p-5"
                >
                  <div>
                    <div className="flex items-start justify-between gap-2">
                      <div className="flex h-10 w-10 items-center justify-center rounded-2xl border border-[#00F5FF]/45 bg-[#00F5FF]/15 text-[#00F5FF]">
                        <Globe className="h-5 w-5" />
                      </div>
                      <span className="font-mono-num text-sm font-extrabold text-[#00FF87]">
                        ৳{pack.priceBdt}
                      </span>
                    </div>
                    <h2 className="font-display mt-3 text-base font-bold text-white">
                      {pack.title}
                    </h2>
                    <p className="mt-1 text-xs text-slate-400">{pack.subtitle}</p>
                  </div>

                  <div className="mt-4">
                    <button
                      type="button"
                      onClick={() => onOpenProxyUnlock(pack.planId)}
                      className={`flex min-h-[44px] w-full items-center justify-center gap-2 rounded-xl px-4 py-2 text-xs font-bold transition-all ${
                        hasPendingProxyPayment
                          ? 'border border-[#FFB800]/50 bg-[#FFB800]/15 text-[#FFD166]'
                          : 'neon-btn-emerald'
                      }`}
                    >
                      <Globe className="h-3.5 w-3.5" />
                      <span>
                        {hasPendingProxyPayment
                          ? 'Payment Pending'
                          : `Buy ${pack.mbAmount >= 1000 ? '1 GB' : `${pack.mbAmount} MB`} — ৳${pack.priceBdt}`}
                      </span>
                    </button>
                  </div>
                </div>
              ))}
            </div>
          </div>
        );
      })()}

      {/* TAB: Multi (5) / Themes */}
      {visibleItems.length > 0 && (
      <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
        {visibleItems.map((item) => {
          const isUnlocked = unlockedShopIds.includes(item.id);
          const isApplied = item.category === 'Theme' && activeAccent === item.previewAccent && isUnlocked;
          const canAfford = demoPoints >= item.demoCost;

          const cardAura = item.isProPreview
            ? 'neon-prism-panel'
            : item.previewAccent === 'cyan'
              ? 'neon-card-cyan'
              : item.previewAccent === 'purple'
                ? 'neon-card-purple'
                : 'neon-card-blue';

          const accentIconColor =
            item.previewAccent === 'cyan'
              ? 'text-[#00F5FF] border-[#00F5FF]/45 bg-[#00F5FF]/15'
              : item.previewAccent === 'purple'
                ? 'text-[#C084FC] border-[#B84DFF]/45 bg-[#B84DFF]/15'
                : 'text-[#60A5FA] border-[#3B82F6]/45 bg-[#3B82F6]/15';

          return (
            <div
              key={item.id}
              className={`${cardAura} flex flex-col justify-between rounded-3xl p-5 transition-transform hover:-translate-y-0.5`}
            >
              <div>
                <div className="flex items-start justify-between gap-3">
                  <div
                    className={`flex h-11 w-11 items-center justify-center rounded-2xl border ${accentIconColor}`}
                  >
                    {item.category === 'Theme' ? (
                      <Palette className="h-5 w-5" />
                    ) : item.isProPreview ? (
                      isMulti5Active ? (
                        <Sparkles className="h-5 w-5 text-[#00FF87]" />
                      ) : (
                        <Lock className="h-5 w-5 text-[#FF4DA6]" />
                      )
                    ) : (
                      <Sparkles className="h-5 w-5" />
                    )}
                  </div>
                  <span className="font-mono-num text-xs font-semibold text-slate-300">
                    {item.category} ·{' '}
                    {item.isProPreview
                      ? isMulti5Active
                        ? isMulti5TrialActive
                          ? `Trial (${multi5DaysLeft ?? 0}d left)`
                          : multi5DaysLeft !== null
                            ? `Active (${multi5DaysLeft}d left)`
                            : 'Multi (5) Active'
                        : isMulti5TrialEligible
                          ? '5-Day Free Trial'
                          : '৳50 / 30 Days'
                      : `${item.demoCost} PTS`}
                  </span>
                </div>

                <h2 className="font-display mt-3 text-base font-bold text-white">
                  {item.isProPreview ? 'Multi (5) Access' : item.title}
                </h2>
                <p className="mt-1 text-xs text-slate-400">
                  {item.isProPreview
                    ? isMulti5TrialEligible && !isMulti5Active
                      ? 'First-time users get 5 days free, then ৳50 per 30 days'
                      : 'Visit 5 links at once · ৳50 per 30 days'
                    : item.subtitle}
                </p>
              </div>

              <div className="mt-5">
                {item.isProPreview ? (
                  <button
                    type="button"
                    onClick={onOpenProLocked}
                    className={`flex min-h-[44px] w-full items-center justify-center gap-2 rounded-xl px-4 py-2 text-xs font-bold transition-all ${
                      isMulti5Active
                        ? 'border border-[#00FF87]/55 bg-[#00FF87]/15 text-[#00FF87] hover:bg-[#00FF87]/25'
                        : hasPendingMultiPayment
                          ? 'border border-[#FFB800]/50 bg-[#FFB800]/15 text-[#FFD166] hover:bg-[#FFB800]/25'
                          : isMulti5TrialEligible
                            ? 'neon-btn-emerald'
                            : 'neon-btn-primary'
                    }`}
                  >
                    {isMulti5Active ? (
                      <>
                        <Check className="h-3.5 w-3.5" />
                        <span>
                          {isMulti5TrialActive
                            ? `Free Trial Active (${multi5DaysLeft ?? 0}d left)`
                            : 'Multi (5) Active · View Plan'}
                        </span>
                      </>
                    ) : hasPendingMultiPayment ? (
                      <>
                        <Lock className="h-3.5 w-3.5" />
                        <span>Payment Pending Verification</span>
                      </>
                    ) : isMulti5TrialEligible ? (
                      <>
                        <Sparkles className="h-3.5 w-3.5" />
                        <span>Start 5-Day Free Trial (Free)</span>
                      </>
                    ) : (
                      <>
                        <Lock className="h-3.5 w-3.5" />
                        <span>Renew Multi (5) — ৳50 / 30 Days</span>
                      </>
                    )}
                  </button>
                ) : isUnlocked ? (
                  item.category === 'Theme' ? (
                    <button
                      type="button"
                      disabled={busyItemId !== null}
                      onClick={() => void handleApplyClick(item.id, item.previewAccent)}
                      className={`flex min-h-[44px] w-full items-center justify-center gap-2 rounded-xl px-4 py-2 text-xs font-semibold transition-colors disabled:opacity-60 ${
                        isApplied
                          ? 'border border-[#00FF87]/55 bg-[#00FF87]/15 text-[#00FF87]'
                          : 'bg-white/10 text-white hover:bg-white/15'
                      }`}
                    >
                      <Check className="h-3.5 w-3.5" />
                      <span>
                        {busyItemId === item.id
                          ? 'Applying...'
                          : isApplied
                            ? 'Active Profile Frame'
                            : 'Apply Frame'}
                      </span>
                    </button>
                  ) : (
                    <div className="flex min-h-[44px] w-full items-center justify-center gap-2 rounded-xl border border-[#00F5FF]/45 bg-[#00F5FF]/12 text-xs font-semibold text-[#67E8F9]">
                      <Check className="h-3.5 w-3.5" />
                      <span>Unlocked in Profile</span>
                    </div>
                  )
                ) : (
                  <button
                    type="button"
                    disabled={!canAfford || busyItemId !== null}
                    onClick={() => void handleUnlockClick(item)}
                    className={`flex min-h-[44px] w-full items-center justify-center gap-2 rounded-xl px-4 py-2 text-xs font-bold transition-all ${
                      canAfford
                        ? 'neon-btn-primary disabled:opacity-60'
                        : 'cursor-not-allowed border border-white/10 bg-[#050816]/80 text-slate-400'
                    }`}
                  >
                    <span>
                      {busyItemId === item.id
                        ? 'Unlocking...'
                        : canAfford
                          ? `Unlock Milestone (${item.demoCost} PTS)`
                          : `Earn ${item.demoCost - demoPoints} more PTS to unlock`}
                    </span>
                  </button>
                )}
              </div>
            </div>
          );
        })}
      </div>
      )}
    </div>
  );
};
