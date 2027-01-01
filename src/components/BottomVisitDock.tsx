import React, { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import { AnimatePresence, motion, useReducedMotion } from 'motion/react';
import {
  CheckCircle2, ChevronDown, ChevronUp, Clock, ExternalLink, Fingerprint, Globe,
  Layers, Loader2, Maximize2, Minimize2, Moon, Pause, PictureInPicture2, Play, Route,
  ShieldCheck, SkipForward, Sparkles, Sun, Timer, Users, Wifi, X,
} from 'lucide-react';
import { useAutoVisitPip } from '../hooks/useAutoVisitPip';
import {
  checkLinkFrameEmbeddable,
  clampSafeCooldownSec,
  formatCooldownDuration,
} from '../services/linkService';
import { ManagedLink, ProxyDeviceProfile, VisitMode, VisitPacingMode, VisitTab } from '../types';

export interface AutoVisitQueueItem {
  id: string; title: string; url: string; domain: string; category: string;
  type: VisitTab; cooldownSec: number; targetGeos?: string[];
  isCommunityLink: boolean; managedLink?: ManagedLink;
}

interface BottomVisitDockProps {
  isOpen: boolean;
  links: AutoVisitQueueItem[];
  initialLinkId?: string | null;
  preferredBatchIds?: string[];
  sessionNonce: number;
  isMulti5Active: boolean;
  hasPendingMultiPayment: boolean;
  multi5DaysLeft?: number | null;  // NEW: null = expired/none, >0 = active with days remaining
  visitMode: VisitMode;
  cooldowns: Record<string, number>;
  nowMs: number;
  visitorGeoCode?: string;
  visitPacing?: VisitPacingMode;
  deviceProfile?: ProxyDeviceProfile;
  autoSkipSlowLinks?: boolean;
  keepScreenOn?: boolean;
  releasedDirectUrls?: string[];
  onDismissReleasedDirectUrl?: (url: string) => void;
  onToggleKeepScreenOn?: (next: boolean) => void;
  onNotify?: (message: string) => void;
  onChangeVisitMode?: (mode: VisitMode) => void;
  onCompleteLinkVisit: (item: AutoVisitQueueItem, dwellSec?: number) => Promise<void>;
  onOpenProLocked: () => void;
  onClose: () => void;
}

type SlotVisitState = 'queued' | 'visiting' | 'processing' | 'done' | 'error';

interface SparkParticle {
  id: number; dx: number; dy: number; rotate: number; delay: number;
  sizeClass: string; colorClass: string; originLeftClass: string;
}
interface CelebrationBurst { id: number; earnedPts: number; count: number; }

const DWELL_MIN_SEC = 20;
const DWELL_MAX_SEC = 35;
const STAGGER_MIN_MS = 3800;
const STAGGER_MAX_MS = 8600;
const TICK_INTERVAL_MS = 250;
const MULTI_CONCURRENCY_LIMIT = 5;
const CELEBRATION_DURATION_MS = 950;

const NEON = {
  cyan: '#00F5FF', blue: '#3B82F6', purple: '#B84DFF',
  pink: '#FF2E93', amber: '#FFB800', green: '#00FF87',
} as const;

function randomInt(min: number, max: number): number {
  const low = Math.ceil(min); const high = Math.floor(max);
  return Math.floor(Math.random() * (high - low + 1)) + low;
}
function getItemOwnerKey(item: AutoVisitQueueItem): string {
  return item.managedLink?.ownerId || `slot_${item.id}`;
}
function buildStaggerSchedule(batchIds: string[], visitPacing: VisitPacingMode = 'normal') {
  const openAtMsById: Record<string, number> = {};
  const dwellSecById: Record<string, number> = {};
  const safeExtraSec = visitPacing === 'safe' ? 6 : 0;
  if (batchIds.length === 0) return { openAtMsById, dwellSecById, cycleDurationSec: DWELL_MIN_SEC + safeExtraSec };
  let cumulativeMs = 0; let prevGapMs = 0;
  batchIds.forEach((id, idx) => {
    if (idx === 0) { openAtMsById[id] = 0; return; }
    let gapMs = randomInt(STAGGER_MIN_MS, STAGGER_MAX_MS);
    if (Math.abs(gapMs - 5000) < 250 || Math.abs(gapMs - prevGapMs) < 400) {
      gapMs = gapMs < 5500 ? randomInt(6100, STAGGER_MAX_MS) : randomInt(STAGGER_MIN_MS, 4650);
    }
    prevGapMs = gapMs; cumulativeMs += gapMs; openAtMsById[id] = cumulativeMs;
  });
  if (batchIds.length === 1) {
    const singleDwell = randomInt(DWELL_MIN_SEC, DWELL_MAX_SEC);
    dwellSecById[batchIds[0]] = singleDwell;
    return { openAtMsById, dwellSecById, cycleDurationSec: singleDwell + safeExtraSec };
  }
  const lastOpenSec = Math.ceil(cumulativeMs / 1000);
  const postLastDwellSec = randomInt(DWELL_MIN_SEC, DWELL_MAX_SEC);
  const cycleDurationSec = lastOpenSec + postLastDwellSec + safeExtraSec;
  for (const id of batchIds) {
    const openSec = Math.floor((openAtMsById[id] ?? 0) / 1000);
    dwellSecById[id] = Math.min(DWELL_MAX_SEC, Math.max(DWELL_MIN_SEC, cycleDurationSec - openSec));
  }
  return { openAtMsById, dwellSecById, cycleDurationSec };
}

const SPARK_PARTICLES: SparkParticle[] = [
  { id: 0, dx: -38, dy: -42, rotate: -65, delay: 0.0, sizeClass: 'h-1.5 w-1.5 rounded-full', colorClass: 'bg-[#00F5FF]', originLeftClass: 'left-7' },
  { id: 1, dx: -16, dy: -54, rotate: 40, delay: 0.02, sizeClass: 'h-2 w-1 rounded-[1px]', colorClass: 'bg-[#00FF87]', originLeftClass: 'left-7' },
  { id: 2, dx: 12, dy: -58, rotate: 110, delay: 0.01, sizeClass: 'h-1.5 w-1.5 rounded-full', colorClass: 'bg-[#FFB800]', originLeftClass: 'left-7' },
  { id: 3, dx: 38, dy: -46, rotate: 145, delay: 0.03, sizeClass: 'h-2 w-1 rounded-[1px]', colorClass: 'bg-[#FF2E93]', originLeftClass: 'left-7' },
  { id: 4, dx: 58, dy: -26, rotate: -95, delay: 0.04, sizeClass: 'h-1.5 w-1.5 rounded-full', colorClass: 'bg-[#B84DFF]', originLeftClass: 'left-7' },
  { id: 5, dx: -52, dy: -18, rotate: -120, delay: 0.03, sizeClass: 'h-1.5 w-1 rounded-[1px]', colorClass: 'bg-[#00FF87]', originLeftClass: 'left-7' },
  { id: 6, dx: -28, dy: 24, rotate: 75, delay: 0.05, sizeClass: 'h-1 w-1 rounded-full', colorClass: 'bg-[#3B82F6]', originLeftClass: 'left-7' },
  { id: 7, dx: 30, dy: 22, rotate: -45, delay: 0.04, sizeClass: 'h-1.5 w-1 rounded-[1px]', colorClass: 'bg-[#FFB800]', originLeftClass: 'left-7' },
  { id: 8, dx: -24, dy: -48, rotate: 95, delay: 0.02, sizeClass: 'h-2 w-1 rounded-[1px]', colorClass: 'bg-[#00F5FF]', originLeftClass: 'left-1/2' },
  { id: 9, dx: 4, dy: -56, rotate: -55, delay: 0.0, sizeClass: 'h-1.5 w-1.5 rounded-full', colorClass: 'bg-[#00FF87]', originLeftClass: 'left-1/2' },
  { id: 10, dx: 32, dy: -44, rotate: 130, delay: 0.03, sizeClass: 'h-2 w-1 rounded-[1px]', colorClass: 'bg-[#FF2E93]', originLeftClass: 'left-1/2' },
  { id: 11, dx: -44, dy: -32, rotate: -80, delay: 0.05, sizeClass: 'h-1 w-1 rounded-full', colorClass: 'bg-[#FFB800]', originLeftClass: 'left-1/2' },
  { id: 12, dx: 48, dy: -30, rotate: 60, delay: 0.04, sizeClass: 'h-1.5 w-1.5 rounded-full', colorClass: 'bg-[#B84DFF]', originLeftClass: 'left-1/2' },
  { id: 13, dx: -14, dy: -36, rotate: -140, delay: 0.06, sizeClass: 'h-1.5 w-1 rounded-[1px]', colorClass: 'bg-white', originLeftClass: 'left-1/2' },
  { id: 14, dx: 18, dy: -38, rotate: 85, delay: 0.06, sizeClass: 'h-1 w-1 rounded-full', colorClass: 'bg-[#00FF87]', originLeftClass: 'left-1/2' },
  { id: 15, dx: 0, dy: -62, rotate: 180, delay: 0.02, sizeClass: 'h-2 w-1 rounded-[1px]', colorClass: 'bg-[#00F5FF]', originLeftClass: 'left-1/2' },
];

type RingVariant = 'spectrum' | 'amber' | 'processing';

const ProgressRing: React.FC<{
  progress: number; secondsLabel: string; size?: number; stroke?: number;
  variant?: RingVariant; showSpinner?: boolean;
}> = ({ progress, secondsLabel, size = 92, stroke = 7, variant = 'spectrum', showSpinner = false }) => {
  const uid = useId().replace(/:/g, '');
  const gradId = `ring-grad-${uid}`;
  const glowId = `ring-glow-${uid}`;
  const radius = (size - stroke) / 2;
  const circumference = 2 * Math.PI * radius;
  const clamped = Math.max(0, Math.min(100, progress));
  const dashOffset = circumference - (clamped / 100) * circumference;

  const stops =
    variant === 'amber'
      ? [{ offset: '0%', color: NEON.amber }, { offset: '50%', color: NEON.pink }, { offset: '100%', color: NEON.purple }]
      : variant === 'processing'
        ? [{ offset: '0%', color: NEON.cyan }, { offset: '35%', color: NEON.purple }, { offset: '70%', color: NEON.pink }, { offset: '100%', color: NEON.green }]
        : [{ offset: '0%', color: NEON.cyan }, { offset: '22%', color: NEON.blue }, { offset: '45%', color: NEON.purple }, { offset: '68%', color: NEON.pink }, { offset: '86%', color: NEON.amber }, { offset: '100%', color: NEON.green }];

  const glowColor = variant === 'amber' ? 'rgba(255,184,0,0.45)' : variant === 'processing' ? 'rgba(184,77,255,0.5)' : 'rgba(0,245,255,0.45)';

  return (
    <div className="relative shrink-0" style={{ width: size, height: size, filter: `drop-shadow(0 0 10px ${glowColor})` }}>
      <svg width={size} height={size} className="-rotate-90">
        <defs>
          <linearGradient id={gradId} x1="0%" y1="0%" x2="100%" y2="100%">
            {stops.map((s) => <stop key={s.offset} offset={s.offset} stopColor={s.color} />)}
          </linearGradient>
          <radialGradient id={glowId} cx="50%" cy="50%" r="50%">
            <stop offset="0%" stopColor={stops[0].color} stopOpacity="0.28" />
            <stop offset="70%" stopColor={stops[Math.floor(stops.length / 2)].color} stopOpacity="0.10" />
            <stop offset="100%" stopColor="transparent" stopOpacity="0" />
          </radialGradient>
        </defs>
        <circle cx={size / 2} cy={size / 2} r={radius} fill={`url(#${glowId})`} />
        <circle cx={size / 2} cy={size / 2} r={radius} fill="none" stroke="rgba(255,255,255,0.08)" strokeWidth={stroke} />
        <circle cx={size / 2} cy={size / 2} r={radius} fill="none" stroke={`url(#${gradId})`} strokeWidth={stroke} strokeDasharray={circumference} strokeDashoffset={dashOffset} strokeLinecap="round" style={{ transition: 'stroke-dashoffset 300ms linear' }} className={variant === 'processing' ? 'animate-spin' : undefined} />
      </svg>
      <div className="absolute inset-0 flex flex-col items-center justify-center">
        {showSpinner ? <Loader2 className="h-6 w-6 animate-spin text-[#00F5FF]" /> : <span className="font-mono-num neon-text-spectrum text-base font-extrabold leading-none">{secondsLabel}</span>}
        <span className="mt-0.5 text-[8px] font-semibold uppercase tracking-widest text-slate-400">
          {variant === 'amber' ? 'Queue' : variant === 'processing' ? 'Sync' : 'Dwell'}
        </span>
      </div>
    </div>
  );
};

export const BottomVisitDock: React.FC<BottomVisitDockProps> = ({
  isOpen, links, initialLinkId, preferredBatchIds, sessionNonce,
  isMulti5Active, multi5DaysLeft, visitMode, cooldowns, nowMs,
  visitorGeoCode = 'XX', visitPacing = 'normal', deviceProfile = 'mixed',
  keepScreenOn = true, releasedDirectUrls = [], onDismissReleasedDirectUrl,
  onToggleKeepScreenOn, onNotify, onChangeVisitMode, onCompleteLinkVisit,
  onOpenProLocked, onClose,
}) => {
  const prefersReducedMotion = useReducedMotion();
  const isMultiRunning = isMulti5Active && visitMode === 'multi';
  const concurrencyLimit = isMultiRunning ? MULTI_CONCURRENCY_LIMIT : 1;

  const [isPaused, setIsPaused] = useState(false);
  const [showPreview, setShowPreview] = useState(true);
  const [isExpanded, setIsExpanded] = useState(false);
  const [pillPos, setPillPos] = useState<{ x: number; y: number } | null>(null);
  const dragStateRef = useRef<{
    pointerId: number;
    startX: number;
    startY: number;
    originX: number;
    originY: number;
    moved: boolean;
  } | null>(null);
  const [cycleDurationSec, setCycleDurationSec] = useState(DWELL_MIN_SEC);
  const [elapsedActiveMs, setElapsedActiveMs] = useState(0);
  const [activeBatchIds, setActiveBatchIds] = useState<string[]>([]);
  const [openAtMsById, setOpenAtMsById] = useState<Record<string, number>>({});
  const [focusedSlotId, setFocusedSlotId] = useState<string | null>(null);
  const [slotStates, setSlotStates] = useState<Record<string, SlotVisitState>>({});
  const [isProcessingBatch, setIsProcessingBatch] = useState(false);
  const [completedCount, setCompletedCount] = useState(0);
  const [celebrationBurst, setCelebrationBurst] = useState<CelebrationBurst | null>(null);
  const [openedBdTabKeys, setOpenedBdTabKeys] = useState<Record<string, boolean>>({});
  const [frameStatusByUrl, setFrameStatusByUrl] = useState<
    Record<string, 'checking' | 'embeddable' | 'blocked'>
  >({});
  const [isBraveBrowser, setIsBraveBrowser] = useState(false);
  const [dismissedBraveBanner, setDismissedBraveBanner] = useState(false);
  const probedUrlsRef = useRef<Set<string>>(new Set());

  useEffect(() => {
    let active = true;
    const nav =
      typeof navigator !== 'undefined'
        ? (navigator as Navigator & {
            brave?: { isBrave?: () => Promise<boolean> };
          })
        : null;
    if (nav?.brave?.isBrave) {
      void nav.brave
        .isBrave()
        .then((res) => {
          if (active && res) setIsBraveBrowser(true);
        })
        .catch(() => {});
    }
    return () => {
      active = false;
    };
  }, []);

  const cursorRef = useRef(0);
  const elapsedActiveMsRef = useRef(0);
  const batchStartedAtMsRef = useRef<number>(Date.now());
  const elapsedBeforePauseMsRef = useRef<number>(0);
  const isPausedRef = useRef<boolean>(false);
  const cycleDurationSecRef = useRef(DWELL_MIN_SEC);
  const openAtMsByIdRef = useRef<Record<string, number>>({});
  const dwellSecByIdRef = useRef<Record<string, number>>({});
  const userSelectedTabInBatchRef = useRef(false);
  const lastAutoFocusedIdRef = useRef<string | null>(null);
  const localHoldUntilRef = useRef<Record<string, number>>({});
  const completingCycleRef = useRef(false);
  const sessionTokenRef = useRef(0);
  const celebrationTimerRef = useRef<number | null>(null);
  const burstCounterRef = useRef(0);

  isPausedRef.current = isPaused;

  // Automatically probe BD Direct URLs to detect iframe-blocked links (never runs for Proxy-active owners)
  useEffect(() => {
    if (!isOpen || activeBatchIds.length === 0) return;
    const byId = new Map(links.map((l) => [l.id, l]));
    for (const id of activeBatchIds) {
      const item = byId.get(id);
      if (!item) continue;
      const isBd = Boolean(item.isCommunityLink && !item.managedLink?.ownerProxyUnlocked);
      if (!isBd || !/^https?:\/\//i.test(item.url)) continue;
      if (probedUrlsRef.current.has(item.url)) continue;
      probedUrlsRef.current.add(item.url);

      const url = item.url;
      setFrameStatusByUrl((prev) => ({ ...prev, [url]: 'checking' }));
      void checkLinkFrameEmbeddable(url).then((res) => {
        setFrameStatusByUrl((prev) => ({
          ...prev,
          [url]: res.embeddable ? 'embeddable' : 'blocked',
        }));
      });
    }
  }, [isOpen, activeBatchIds, links]);

  const getWallClockElapsedMs = useCallback(() => {
    if (isPausedRef.current) {
      return elapsedBeforePauseMsRef.current;
    }
    return (
      elapsedBeforePauseMsRef.current +
      Math.max(0, Date.now() - batchStartedAtMsRef.current)
    );
  }, []);

  const setPausedState = useCallback(
    (nextPaused: boolean) => {
      if (nextPaused === isPausedRef.current) return;
      if (nextPaused) {
        const snapshot = getWallClockElapsedMs();
        elapsedBeforePauseMsRef.current = snapshot;
        elapsedActiveMsRef.current = snapshot;
        setElapsedActiveMs(snapshot);
      } else {
        batchStartedAtMsRef.current = Date.now();
      }
      isPausedRef.current = nextPaused;
      setIsPaused(nextPaused);
    },
    [getWallClockElapsedMs]
  );

  const clearCelebrationTimer = useCallback(() => {
    if (celebrationTimerRef.current !== null) { window.clearTimeout(celebrationTimerRef.current); celebrationTimerRef.current = null; }
  }, []);

  const triggerCelebrationBurst = useCallback((count: number) => {
    if (count <= 0) return;
    clearCelebrationTimer();
    burstCounterRef.current += 1;
    setCelebrationBurst({ id: burstCounterRef.current, earnedPts: count * 10, count });
    celebrationTimerRef.current = window.setTimeout(() => { celebrationTimerRef.current = null; setCelebrationBurst(null); }, CELEBRATION_DURATION_MS);
  }, [clearCelebrationTimer]);

  useEffect(() => () => clearCelebrationTimer(), [clearCelebrationTimer]);

  const linksRef = useRef(links); linksRef.current = links;
  const cooldownsRef = useRef(cooldowns); cooldownsRef.current = cooldowns;
  const concurrencyLimitRef = useRef(concurrencyLimit); concurrencyLimitRef.current = concurrencyLimit;
  const onCompleteLinkVisitRef = useRef(onCompleteLinkVisit); onCompleteLinkVisitRef.current = onCompleteLinkVisit;
  const preferredBatchIdsRef = useRef(preferredBatchIds); preferredBatchIdsRef.current = preferredBatchIds;
  const activeBatchIdsRef = useRef<string[]>([]); activeBatchIdsRef.current = activeBatchIds;

  const linksById = useMemo(() => { const map = new Map<string, AutoVisitQueueItem>(); for (const item of links) map.set(item.id, item); return map; }, [links]);

  const getEffectiveCooldownEnd = useCallback((item: AutoVisitQueueItem): number => Math.max(cooldownsRef.current[item.id] ?? 0, localHoldUntilRef.current[item.id] ?? 0), []);

  const pickNextBatch = useCallback((preferredFirstId?: string | null, limitOverride?: number, preferredIds?: string[] | null): string[] => {
    const pool = linksRef.current; if (pool.length === 0) return [];
    const limit = Math.max(1, limitOverride ?? concurrencyLimitRef.current);
    const currentNow = Date.now();
    const ready = pool.filter((item) => getEffectiveCooldownEnd(item) <= currentNow);
    if (ready.length === 0) return [];
    const picked: AutoVisitQueueItem[] = [];
    const usedIds = new Set<string>(); const usedOwners = new Set<string>();
    const canPickDistinctOwner = (item: AutoVisitQueueItem) => { if (usedIds.has(item.id)) return false; return !usedOwners.has(getItemOwnerKey(item)); };
    const addCandidate = (item: AutoVisitQueueItem) => { picked.push(item); usedIds.add(item.id); usedOwners.add(getItemOwnerKey(item)); };
    let startIdx = cursorRef.current % ready.length;
    if (preferredFirstId) {
      const preferredReadyIdx = ready.findIndex((item) => item.id === preferredFirstId);
      if (preferredReadyIdx >= 0 && canPickDistinctOwner(ready[preferredReadyIdx])) {
        addCandidate(ready[preferredReadyIdx]); startIdx = (preferredReadyIdx + 1) % ready.length;
      }
    }
    if (preferredIds && preferredIds.length > 0 && picked.length < limit) {
      for (const prefId of preferredIds) {
        if (picked.length >= limit) break;
        const candidate = ready.find((item) => item.id === prefId);
        if (candidate && canPickDistinctOwner(candidate)) addCandidate(candidate);
      }
    }
    for (let offset = 0; offset < ready.length && picked.length < limit; offset++) {
      const candidate = ready[(startIdx + offset) % ready.length];
      if (canPickDistinctOwner(candidate)) addCandidate(candidate);
    }
    cursorRef.current = (startIdx + picked.length) % Math.max(1, ready.length);
    return picked.map((item) => item.id);
  }, [getEffectiveCooldownEnd]);

  const initializeBatchSchedule = useCallback((batchIds: string[]) => {
    const schedule = buildStaggerSchedule(batchIds, visitPacing);
    elapsedBeforePauseMsRef.current = 0;
    batchStartedAtMsRef.current = Date.now();
    elapsedActiveMsRef.current = 0;
    cycleDurationSecRef.current = schedule.cycleDurationSec;
    openAtMsByIdRef.current = schedule.openAtMsById;
    dwellSecByIdRef.current = schedule.dwellSecById;
    userSelectedTabInBatchRef.current = false;
    lastAutoFocusedIdRef.current = batchIds[0] ?? null;
    setElapsedActiveMs(0); setCycleDurationSec(schedule.cycleDurationSec);
    setOpenAtMsById(schedule.openAtMsById); setActiveBatchIds(batchIds);
    setFocusedSlotId(batchIds[0] ?? null);
    const initStates: Record<string, SlotVisitState> = {};
    for (const id of batchIds) initStates[id] = (schedule.openAtMsById[id] ?? 0) === 0 ? 'visiting' : 'queued';
    setSlotStates(initStates);
  }, [visitPacing]);

  useEffect(() => {
    sessionTokenRef.current += 1;
    if (!isOpen) {
      clearCelebrationTimer(); setCelebrationBurst(null);
      setActiveBatchIds([]); setOpenAtMsById({});
      openAtMsByIdRef.current = {}; dwellSecByIdRef.current = {};
      setFocusedSlotId(null); setSlotStates({});
      setIsProcessingBatch(false);
      isPausedRef.current = false;
      setIsPaused(false);
      setIsExpanded(false);
      setPillPos(null);
      elapsedBeforePauseMsRef.current = 0;
      batchStartedAtMsRef.current = Date.now();
      elapsedActiveMsRef.current = 0; setElapsedActiveMs(0);
      cycleDurationSecRef.current = DWELL_MIN_SEC; setCycleDurationSec(DWELL_MIN_SEC);
      completingCycleRef.current = false; return;
    }
    cursorRef.current = 0; localHoldUntilRef.current = {};
    completingCycleRef.current = false;
    isPausedRef.current = false;
    setIsPaused(false);
    setIsProcessingBatch(false);
    const initialBatch = pickNextBatch(initialLinkId, concurrencyLimit, preferredBatchIdsRef.current);
    initializeBatchSchedule(initialBatch);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isOpen, sessionNonce, initialLinkId]);

  useEffect(() => {
    if (!isOpen || completingCycleRef.current) return;
    const currentNow = Date.now();
    const prev = activeBatchIdsRef.current;
    const seenOwners = new Set<string>(); const valid: string[] = [];
    for (const id of prev) {
      const item = linksById.get(id);
      if (!item || getEffectiveCooldownEnd(item) > currentNow) continue;
      const ownerKey = getItemOwnerKey(item);
      if (seenOwners.has(ownerKey)) continue;
      seenOwners.add(ownerKey); valid.push(id);
    }
    if (valid.length === 0) {
      const nextBatch = pickNextBatch(null, concurrencyLimit, preferredBatchIdsRef.current);
      if (nextBatch.length === 0 && prev.length === 0) return;
      initializeBatchSchedule(nextBatch); return;
    }
    if (valid.length > concurrencyLimit) { initializeBatchSchedule(valid.slice(0, concurrencyLimit)); return; }
    if (valid.length < concurrencyLimit) {
      const used = new Set(valid);
      const ready = links.filter((item) => getEffectiveCooldownEnd(item) <= currentNow);
      const extras: string[] = []; const needed = concurrencyLimit - valid.length;
      const tryAddExtra = (candidate?: AutoVisitQueueItem) => {
        if (!candidate || extras.length >= needed) return;
        if (used.has(candidate.id)) return;
        const ownerKey = getItemOwnerKey(candidate);
        if (seenOwners.has(ownerKey)) return;
        seenOwners.add(ownerKey); used.add(candidate.id); extras.push(candidate.id);
      };
      if (preferredBatchIdsRef.current && preferredBatchIdsRef.current.length > 0) {
        for (const prefId of preferredBatchIdsRef.current) { if (extras.length >= needed) break; tryAddExtra(ready.find((item) => item.id === prefId)); }
      }
      if (extras.length < needed && ready.length > 0) {
        const startIdx = cursorRef.current % ready.length;
        for (let offset = 0; offset < ready.length && extras.length < needed; offset++) tryAddExtra(ready[(startIdx + offset) % ready.length]);
      }
      if (extras.length > 0) {
        if (ready.length > 0) cursorRef.current = (cursorRef.current + extras.length) % ready.length;
        const combined = [...valid, ...extras];
        const nextOpenAt = { ...openAtMsByIdRef.current };
        let maxScheduled = 0; for (const id of valid) maxScheduled = Math.max(maxScheduled, nextOpenAt[id] ?? 0);
        let cursorMs = Math.max(elapsedActiveMsRef.current, maxScheduled);
        for (const extraId of extras) {
          let gapMs = randomInt(STAGGER_MIN_MS, STAGGER_MAX_MS);
          if (Math.abs(gapMs - 5000) < 250) gapMs = randomInt(5700, STAGGER_MAX_MS);
          cursorMs += gapMs; nextOpenAt[extraId] = cursorMs;
        }
        const nextTotalSec = Math.max(cycleDurationSecRef.current, Math.ceil(cursorMs / 1000) + randomInt(DWELL_MIN_SEC, DWELL_MAX_SEC));
        const nextDwellById = { ...dwellSecByIdRef.current };
        for (const id of combined) {
          const openSec = Math.floor((nextOpenAt[id] ?? 0) / 1000);
          nextDwellById[id] = Math.max(DWELL_MIN_SEC, nextTotalSec - openSec);
        }
        openAtMsByIdRef.current = nextOpenAt; dwellSecByIdRef.current = nextDwellById;
        cycleDurationSecRef.current = nextTotalSec;
        setOpenAtMsById(nextOpenAt); setCycleDurationSec(nextTotalSec); setActiveBatchIds(combined);
        setSlotStates((prevStates) => {
          const updated = { ...prevStates };
          for (const extraId of extras) updated[extraId] = elapsedActiveMsRef.current >= (nextOpenAt[extraId] ?? 0) ? 'visiting' : 'queued';
          return updated;
        });
        return;
      }
    }
    if (valid.length !== prev.length) {
      setActiveBatchIds(valid);
      if (focusedSlotId && !valid.includes(focusedSlotId)) setFocusedSlotId(valid[0] ?? null);
    }
  }, [concurrencyLimit, focusedSlotId, getEffectiveCooldownEnd, initializeBatchSchedule, isOpen, links, linksById, pickNextBatch]);

  const activeItems = useMemo(() => activeBatchIds.map((id) => linksById.get(id)).filter((item): item is AutoVisitQueueItem => Boolean(item)), [activeBatchIds, linksById]);

  const readyDistinctOwnersCount = useMemo(() => {
    const owners = new Set<string>();
    for (const item of links) {
      const cooldownEnd = Math.max(cooldowns[item.id] ?? 0, localHoldUntilRef.current[item.id] ?? 0);
      if (cooldownEnd <= nowMs) owners.add(getItemOwnerKey(item));
    }
    return owners.size;
  }, [cooldowns, links, nowMs]);

  const queueCooldownMetrics = useMemo(() => {
    let readyCount = 0; let coolingCount = 0; let minRemainingMs = Infinity;
    for (const item of links) {
      const cooldownEnd = Math.max(cooldowns[item.id] ?? 0, localHoldUntilRef.current[item.id] ?? 0);
      const remMs = cooldownEnd - nowMs;
      if (remMs > 0) { coolingCount += 1; if (remMs < minRemainingMs) minRemainingMs = remMs; } else readyCount += 1;
    }
    return { readyCount, coolingCount, shortestCooldownSec: minRemainingMs === Infinity ? 0 : Math.max(1, Math.ceil(minRemainingMs / 1000)) };
  }, [cooldowns, links, nowMs]);

  const executeConcurrentBatch = useCallback(async (recordCurrent: boolean) => {
    if (completingCycleRef.current) return;
    completingCycleRef.current = true;
    const activeSessionToken = sessionTokenRef.current;
    try {
      const snapshot = activeBatchIdsRef.current.map((id) => linksById.get(id)).filter((item): item is AutoVisitQueueItem => Boolean(item));
      if (recordCurrent && snapshot.length > 0) {
        setIsProcessingBatch(true);
        const openedSnapshot = snapshot.filter((item) => elapsedActiveMsRef.current >= (openAtMsByIdRef.current[item.id] ?? 0));
        const batchSlice = (openedSnapshot.length > 0 ? openedSnapshot : snapshot).slice(0, concurrencyLimitRef.current);
        const processingStates: Record<string, SlotVisitState> = {};
        for (const item of batchSlice) processingStates[item.id] = 'processing';
        setSlotStates((prev) => ({ ...prev, ...processingStates }));
        const results = await Promise.all(batchSlice.map(async (item) => {
          const safeCooldownSec = clampSafeCooldownSec(item.cooldownSec);
          const cooldownMs = safeCooldownSec * 1000;
          const actualDwellSec = dwellSecByIdRef.current[item.id] ?? randomInt(DWELL_MIN_SEC, DWELL_MAX_SEC);
          try {
            await onCompleteLinkVisitRef.current(item, actualDwellSec);
            localHoldUntilRef.current[item.id] = Date.now() + cooldownMs;
            if (sessionTokenRef.current === activeSessionToken) setSlotStates((prev) => ({ ...prev, [item.id]: 'done' }));
            return true;
          } catch {
            localHoldUntilRef.current[item.id] = Date.now() + cooldownMs;
            if (sessionTokenRef.current === activeSessionToken) setSlotStates((prev) => ({ ...prev, [item.id]: 'error' }));
            return false;
          }
        }));
        if (sessionTokenRef.current !== activeSessionToken) return;
        const succeededCount = results.filter(Boolean).length;
        if (succeededCount > 0) { setCompletedCount((c) => c + succeededCount); triggerCelebrationBurst(succeededCount); }
      }
      if (sessionTokenRef.current !== activeSessionToken) return;
      const nextBatch = pickNextBatch(null, concurrencyLimitRef.current);
      initializeBatchSchedule(nextBatch);
    } finally {
      if (sessionTokenRef.current === activeSessionToken) setIsProcessingBatch(false);
      completingCycleRef.current = false;
    }
  }, [initializeBatchSchedule, linksById, pickNextBatch, triggerCelebrationBurst]);

  useEffect(() => {
    if (!isOpen || isPaused || isProcessingBatch || activeItems.length > 0 || links.length === 0) return;
    const readyNow = pickNextBatch(null, concurrencyLimit);
    if (readyNow.length > 0) initializeBatchSchedule(readyNow);
  }, [activeItems.length, concurrencyLimit, initializeBatchSchedule, isOpen, isPaused, isProcessingBatch, links.length, nowMs, pickNextBatch]);

  const executeConcurrentBatchRef = useRef(executeConcurrentBatch);
  executeConcurrentBatchRef.current = executeConcurrentBatch;

  useEffect(() => {
    if (!isOpen || isPaused || isProcessingBatch || activeItems.length === 0) return;

    const advanceWallClock = () => {
      const nextElapsed = getWallClockElapsedMs();
      const totalCycleMs = cycleDurationSecRef.current * 1000;
      if (nextElapsed >= totalCycleMs) {
        elapsedActiveMsRef.current = totalCycleMs;
        setElapsedActiveMs(totalCycleMs);
        void executeConcurrentBatchRef.current(true);
        return;
      }
      elapsedActiveMsRef.current = nextElapsed;
      setElapsedActiveMs(nextElapsed);
      const schedule = openAtMsByIdRef.current;
      let newlyOpenedId: string | null = null;
      setSlotStates((prev) => {
        let changed = false;
        const next = { ...prev };
        for (const id of activeBatchIdsRef.current) {
          const openAt = schedule[id] ?? 0;
          if (nextElapsed >= openAt && next[id] === 'queued') {
            next[id] = 'visiting';
            newlyOpenedId = id;
            changed = true;
          }
        }
        return changed ? next : prev;
      });
      if (newlyOpenedId && !userSelectedTabInBatchRef.current && lastAutoFocusedIdRef.current !== newlyOpenedId) {
        lastAutoFocusedIdRef.current = newlyOpenedId;
        setFocusedSlotId(newlyOpenedId);
      }
    };

    advanceWallClock();
    const timer = window.setInterval(advanceWallClock, TICK_INTERVAL_MS);
    const handleResumeSync = () => {
      if (document.visibilityState === 'visible') {
        advanceWallClock();
      }
    };
    document.addEventListener('visibilitychange', handleResumeSync);
    window.addEventListener('focus', handleResumeSync);

    return () => {
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', handleResumeSync);
      window.removeEventListener('focus', handleResumeSync);
    };
  }, [activeItems.length, getWallClockElapsedMs, isOpen, isPaused, isProcessingBatch]);

  const remainingSec = Math.max(0, cycleDurationSec - Math.floor(elapsedActiveMs / 1000));
  const progressPct = activeItems.length > 0 ? (isProcessingBatch ? 100 : Math.min(100, Math.max(0, (elapsedActiveMs / (cycleDurationSec * 1000)) * 100))) : 0;

  const effectiveFocusedId = focusedSlotId && activeItems.some((i) => i.id === focusedSlotId) ? focusedSlotId : activeItems[0]?.id ?? null;
  const focusedItem = activeItems.find((i) => i.id === effectiveFocusedId) ?? activeItems[0] ?? null;
  const openedCount = activeItems.filter((item) => elapsedActiveMs >= (openAtMsById[item.id] ?? 0)).length;

  const cooldownLabelText =
    links.length === 0
      ? 'No links in queue'
      : `Next ${formatCooldownDuration(queueCooldownMetrics.shortestCooldownSec)}`;

  const {
    isPipSupported,
    isPipActive,
    pipErrorText,
    showNativeVideo,
    dismissNativeVideo,
    dismissPipError,
    browserName,
    canvasRef,
    videoRef,
    togglePip,
  } = useAutoVisitPip({
    isOpen,
    isPaused,
    isProcessing: isProcessingBatch,
    isCoolingDown: activeItems.length === 0,
    cooldownLabel: cooldownLabelText,
    remainingSec,
    progressPct,
    domain: focusedItem?.domain || focusedItem?.title || 'Auto Visit Queue',
    modeLabel: isMultiRunning ? `Multi 5x · ${openedCount}/${activeItems.length}` : 'Single Visit',
    completedCount,
    readyOwnersCount: readyDistinctOwnersCount,
    onTogglePause: (paused) => {
      setPausedState(typeof paused === 'boolean' ? paused : !isPausedRef.current);
    },
    onSkip: () => {
      if (links.length > 0 && !completingCycleRef.current) {
        void executeConcurrentBatchRef.current(false);
      }
    },
    onFeedback: onNotify,
  });

  const handleMinimizePip = async () => {
    const outcome = await togglePip();
    if (outcome === 'closed') {
      setShowPreview(true);
    } else {
      // Immediately collapse into compact pill for 'opened', 'fullscreen_pip',
      // 'native_player', 'blocked', or 'unsupported' so Minimize ALWAYS responds cleanly!
      setIsExpanded(false);
      setShowPreview(false);
    }
  };

  const handleMinimizeToPill = () => {
    setIsExpanded(false);
    setShowPreview(false);
  };

  const handlePillPointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    const target = e.target as HTMLElement | null;
    if (target?.closest('button')) return;
    const rect = e.currentTarget.getBoundingClientRect();
    const originX = pillPos ? pillPos.x : rect.left;
    const originY = pillPos ? pillPos.y : rect.top;
    dragStateRef.current = {
      pointerId: e.pointerId,
      startX: e.clientX,
      startY: e.clientY,
      originX,
      originY,
      moved: false,
    };
    e.currentTarget.setPointerCapture(e.pointerId);
  };

  const handlePillPointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    const drag = dragStateRef.current;
    if (!drag || drag.pointerId !== e.pointerId) return;
    const dx = e.clientX - drag.startX;
    const dy = e.clientY - drag.startY;
    if (Math.abs(dx) > 4 || Math.abs(dy) > 4) {
      drag.moved = true;
    }
    const maxX = Math.max(8, window.innerWidth - 260);
    const maxY = Math.max(8, window.innerHeight - 60);
    const nextX = Math.max(8, Math.min(maxX, drag.originX + dx));
    const nextY = Math.max(8, Math.min(maxY, drag.originY + dy));
    setPillPos({ x: nextX, y: nextY });
  };

  const handlePillPointerUp = (e: React.PointerEvent<HTMLDivElement>) => {
    const drag = dragStateRef.current;
    if (!drag || drag.pointerId !== e.pointerId) return;
    dragStateRef.current = null;
    try {
      e.currentTarget.releasePointerCapture(e.pointerId);
    } catch {
      // Ignore already released pointer capture
    }
  };

  if (!isOpen) return null;

  const getPipelineStage = (progress: number): number => { if (progress < 12) return 0; if (progress < 35) return 1; if (progress < 88) return 2; return 3; };
  const focusedOpenAt = focusedItem ? openAtMsById[focusedItem.id] ?? 0 : 0;
  const focusedIsOpen = focusedItem ? elapsedActiveMs >= focusedOpenAt : false;
  const focusedStatus = focusedItem ? slotStates[focusedItem.id] ?? (focusedIsOpen ? 'visiting' : 'queued') : 'queued';
  const itemIsProcessing = isProcessingBatch || focusedStatus === 'processing';
  const stageIndex = itemIsProcessing ? 3 : getPipelineStage(progressPct);

  const pipelineSteps = [
    { label: 'Proxy Tunnel', icon: Route, color: NEON.cyan, border: 'border-[#00F5FF]/50', bg: 'bg-[#00F5FF]/15', text: 'text-[#67E8F9]' },
    { label: 'Rotate IP', icon: Wifi, color: NEON.purple, border: 'border-[#B84DFF]/50', bg: 'bg-[#B84DFF]/15', text: 'text-[#D8B4FE]' },
    { label: 'Fetch Target', icon: Globe, color: NEON.pink, border: 'border-[#FF2E93]/50', bg: 'bg-[#FF2E93]/15', text: 'text-[#FF9AD0]' },
    { label: 'Verify Visit', icon: CheckCircle2, color: NEON.green, border: 'border-[#00FF87]/50', bg: 'bg-[#00FF87]/15', text: 'text-[#00FF87]' },
  ] as const;

  // NEW: Multi 5 subscription state helpers
  const showExpiryBadge = isMulti5Active && typeof multi5DaysLeft === 'number' && multi5DaysLeft > 0;
  const expiryIsUrgent = showExpiryBadge && multi5DaysLeft <= 3;
  const expiryDaysText = showExpiryBadge
    ? (multi5DaysLeft === 1 ? '1d' : `${multi5DaysLeft}d`)
    : '';
  const isCompactMinimized = !isExpanded && !showPreview;
  const isBdDirectItem = (item: AutoVisitQueueItem): boolean =>
    Boolean(item.isCommunityLink && !item.managedLink?.ownerProxyUnlocked);
  const hasAnyBdDirectInBatch = activeItems.some(isBdDirectItem);
  const focusedIsBdDirect = focusedItem ? isBdDirectItem(focusedItem) : false;
  const openedBdDirectItems = activeItems.filter(
    (it) =>
      isBdDirectItem(it) &&
      elapsedActiveMs >= (openAtMsById[it.id] ?? 0) &&
      /^https?:\/\//i.test(it.url)
  );
  const makeBdTabKey = (itemId: string) => `${sessionNonce}:${completedCount}:${itemId}`;
  const markBdTabOpened = (itemId: string) => {
    const key = makeBdTabKey(itemId);
    setOpenedBdTabKeys((prev) => (prev[key] ? prev : { ...prev, [key]: true }));
  };
  const unopenedBdDirectItems = openedBdDirectItems.filter(
    (it) => !openedBdTabKeys[makeBdTabKey(it.id)]
  );
  const nextUnopenedBdItem = unopenedBdDirectItems[0] ?? null;
  const pillInlineStyle: React.CSSProperties | undefined =
    isCompactMinimized && pillPos && !showNativeVideo
      ? { left: pillPos.x, top: pillPos.y, right: 'auto', bottom: 'auto' }
      : undefined;

  return (
    <aside
      aria-label="In-app proxied visit dock"
      style={pillInlineStyle}
      className={`fixed z-40 transition-all ${
        isExpanded
          ? 'inset-2 sm:inset-5'
          : isCompactMinimized && !showNativeVideo
            ? 'right-3 bottom-[76px] w-auto lg:right-5 lg:bottom-5'
            : isCompactMinimized
              ? 'right-3 bottom-[72px] left-3 max-w-[360px] lg:right-5 lg:bottom-5 lg:left-auto'
              : `right-3 bottom-[72px] left-3 lg:right-5 lg:bottom-5 lg:left-auto ${isMultiRunning ? 'lg:w-[690px]' : 'lg:w-[550px]'}`
      }`}
    >
      <AnimatePresence>
        {celebrationBurst && (
          <motion.div key={celebrationBurst.id} aria-hidden="true" className="pointer-events-none absolute inset-0 z-30 overflow-visible" initial={{ opacity: 1 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} transition={{ duration: 0.2 }}>
            {!prefersReducedMotion && (
              <>
                <motion.span className="absolute top-6 left-6 h-8 w-8 -translate-x-1/2 -translate-y-1/2 rounded-full border border-emerald-300/80 bg-cyan-300/10" initial={{ scale: 0.5, opacity: 0.9 }} animate={{ scale: 2.3, opacity: 0 }} transition={{ duration: 0.65, ease: 'easeOut' }} />
                {SPARK_PARTICLES.map((particle) => (
                  <motion.span key={particle.id} className={`absolute top-5 ${particle.originLeftClass} ${particle.sizeClass} ${particle.colorClass} shadow-[0_0_8px_rgba(34,211,238,0.65)]`} initial={{ x: 0, y: 0, scale: 0.5, opacity: 1, rotate: 0 }} animate={{ x: particle.dx, y: particle.dy, scale: [0.6, 1.2, 0.25], opacity: [1, 1, 0], rotate: particle.rotate }} transition={{ duration: 0.82, delay: particle.delay, ease: [0.16, 1, 0.3, 1] }} />
                ))}
              </>
            )}
            <motion.div className="font-mono-num absolute -top-3 right-4 flex items-center gap-1 rounded-md border border-emerald-400/50 bg-emerald-950/95 px-2 py-0.5 text-[11px] font-bold text-emerald-300 shadow-lg shadow-emerald-500/20" initial={prefersReducedMotion ? { opacity: 0 } : { opacity: 0, y: 8, scale: 0.9 }} animate={prefersReducedMotion ? { opacity: [0, 1, 1, 0] } : { opacity: [0, 1, 1, 0], y: [8, -6, -12, -18], scale: [0.9, 1.05, 1, 0.98] }} transition={{ duration: 0.9, ease: 'easeOut' }}>
              <Sparkles className="h-3 w-3 text-cyan-300" />
              <span>+{celebrationBurst.earnedPts} PTS</span>
              {celebrationBurst.count > 1 && <span className="text-[10px] text-cyan-300">×{celebrationBurst.count}</span>}
            </motion.div>
          </motion.div>
        )}
      </AnimatePresence>

      {isCompactMinimized && !showNativeVideo ? (
        <div className="flex flex-col items-end gap-1.5">
          {pipErrorText && !isPipActive && (
            <div
              role="status"
              className="flex max-w-[270px] items-center gap-1.5 rounded-xl border border-amber-400/35 bg-[#090d20]/95 px-2.5 py-1.5 text-[10px] leading-tight text-amber-100 shadow-lg backdrop-blur-xl"
            >
              <span className="min-w-0 flex-1">{pipErrorText}</span>
              <button
                type="button"
                onClick={dismissPipError}
                aria-label="Dismiss tip"
                className="flex h-5 w-5 shrink-0 items-center justify-center rounded-md bg-white/10 text-amber-100 hover:bg-white/20"
              >
                <X className="h-3 w-3" />
              </button>
            </div>
          )}

          <div
            onPointerDown={handlePillPointerDown}
            onPointerMove={handlePillPointerMove}
            onPointerUp={handlePillPointerUp}
            onPointerCancel={handlePillPointerUp}
            className={`touch-none select-none rounded-full p-[1.5px] shadow-[0_0_24px_-4px_rgba(0,245,255,0.55)] cursor-grab active:cursor-grabbing ${
              isPipActive
                ? 'bg-gradient-to-r from-[#00FF87] via-[#00F5FF] to-[#B84DFF]'
                : 'bg-gradient-to-r from-[#00F5FF] via-[#B84DFF] to-[#FF2E93]'
            }`}
          >
            <div className="flex h-10 items-center gap-1.5 rounded-full bg-[#040713]/95 px-2.5 backdrop-blur-xl">
              <span
                className={`h-2 w-2 shrink-0 rounded-full ${
                  isPaused
                    ? 'bg-[#FFB800]'
                    : itemIsProcessing
                      ? 'animate-ping bg-[#00F5FF]'
                      : 'animate-pulse bg-[#00FF87]'
                }`}
              />
              <span className="font-mono-num whitespace-nowrap text-xs font-extrabold text-[#67E8F9]">
                {activeItems.length > 0
                  ? itemIsProcessing
                    ? '...'
                    : `${remainingSec}s`
                  : 'WAIT'}
              </span>
              <span className="font-mono-num whitespace-nowrap text-[10px] font-semibold text-slate-300">
                · {completedCount}
              </span>
              {hasAnyBdDirectInBatch && (
                <span className="rounded border border-amber-400/50 bg-amber-500/20 px-1 py-0.5 text-[9px] font-bold text-amber-200">
                  BD
                </span>
              )}

              <button
                type="button"
                onClick={() => void handleMinimizePip()}
                aria-label={isPipActive ? 'Close floating PiP window' : 'Float window over apps'}
                title="Float over other apps"
                className={`ml-0.5 flex h-7 w-7 items-center justify-center rounded-full border transition-colors ${
                  isPipActive
                    ? 'border-[#00FF87]/65 bg-[#00FF87]/20 text-[#00FF87]'
                    : 'border-[#00F5FF]/45 bg-[#00F5FF]/15 text-[#67E8F9] hover:bg-[#00F5FF]/25'
                }`}
              >
                <PictureInPicture2 className="h-3.5 w-3.5" />
              </button>

              <button
                type="button"
                onClick={() => setPausedState(!isPaused)}
                aria-label={isPaused ? 'Resume auto visit' : 'Pause auto visit'}
                className="flex h-7 w-7 items-center justify-center rounded-full border border-white/12 bg-white/5 text-slate-100 hover:bg-white/12"
              >
                {isPaused ? (
                  <Play className="h-3.5 w-3.5 text-[#00FF87]" />
                ) : (
                  <Pause className="h-3.5 w-3.5 text-[#00F5FF]" />
                )}
              </button>

              <button
                type="button"
                onClick={() => {
                  setPillPos(null);
                  setShowPreview(true);
                }}
                aria-label="Restore dock"
                title="Restore visit dock"
                className="flex h-7 w-7 items-center justify-center rounded-full border border-white/12 bg-white/5 text-slate-100 hover:bg-white/12"
              >
                <Maximize2 className="h-3.5 w-3.5 text-[#FFB800]" />
              </button>

              <button
                type="button"
                onClick={onClose}
                aria-label="Stop and close visit dock"
                className="flex h-7 w-7 items-center justify-center rounded-full border border-rose-400/35 bg-rose-500/15 text-rose-200 hover:bg-rose-500/25"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            </div>
          </div>
        </div>
      ) : (
      <>
      <div className={`rounded-2xl p-[1.5px] transition-all duration-300 ${
        celebrationBurst
          ? 'bg-gradient-to-r from-[#00FF87] via-[#00F5FF] via-[#B84DFF] to-[#FFB800] shadow-[0_0_36px_-6px_rgba(0,255,135,0.55)]'
          : 'bg-gradient-to-r from-[#00F5FF] via-[#3B82F6] via-[#B84DFF] via-[#FF2E93] to-[#FFB800] shadow-[0_0_32px_-8px_rgba(0,245,255,0.45)]'
      }`}>
        <div className="flex h-full flex-col overflow-hidden rounded-[15px] bg-[#040713]/95 backdrop-blur-xl">
          <div className="h-1.5 w-full shrink-0 bg-[#050817]">
            <div className={`h-full transition-[width] duration-300 ${celebrationBurst ? 'bg-gradient-to-r from-[#00FF87] via-[#00F5FF] to-[#FFB800]' : 'bg-gradient-to-r from-[#00F5FF] via-[#3B82F6] via-[#B84DFF] via-[#FF2E93] to-[#FFB800]'}`} style={{ width: `${progressPct}%` }} />
          </div>

          <div className="flex shrink-0 items-center justify-between gap-2 px-3 py-2">
            <div className="flex min-w-0 items-center gap-2">
              <motion.span animate={celebrationBurst && !prefersReducedMotion ? { scale: [1, 1.22, 1], rotate: [0, -8, 8, 0] } : { scale: 1, rotate: 0 }} transition={{ duration: 0.45, ease: 'easeOut' }} className={`flex h-8 w-8 shrink-0 items-center justify-center rounded-xl border transition-colors ${
                celebrationBurst ? 'border-[#00FF87]/80 bg-[#00FF87]/25 text-[#00FF87]'
                  : isMultiRunning ? 'border-[#FF2E93]/60 bg-gradient-to-br from-[#FF2E93]/25 to-[#B84DFF]/25 text-[#FF9AD0]'
                  : 'border-[#00F5FF]/60 bg-gradient-to-br from-[#00F5FF]/20 to-[#3B82F6]/20 text-[#67E8F9]'
              }`}>
                {isMultiRunning ? <Layers className="h-4 w-4" /> : <Globe className="h-4 w-4" />}
              </motion.span>

              <div className="min-w-0">
                <div className="flex items-center gap-1.5 text-xs font-bold">
                  <span className="neon-text-spectrum truncate font-display">
                    {focusedIsBdDirect
                      ? isMultiRunning
                        ? `BD Direct (5) · ${openedCount}/${activeItems.length} Owners`
                        : 'BD Direct Session'
                      : isMultiRunning
                        ? `Multi (5) · ${openedCount}/${activeItems.length} Owners`
                        : 'Secure Proxy Session'}
                  </span>
                  {activeItems.length > 0 && (
                    <span className="font-mono-num rounded-md border border-[#00F5FF]/40 bg-[#00F5FF]/15 px-1.5 py-0.5 text-[10px] font-bold text-[#67E8F9]">
                      {itemIsProcessing ? 'Finalizing' : `${remainingSec}s`}
                    </span>
                  )}
                  {/* NEW: Multi 5 expiry badge */}
                  {showExpiryBadge && (
                    <span className={`font-mono-num inline-flex items-center gap-1 rounded-md border px-1.5 py-0.5 text-[10px] font-bold ${
                      expiryIsUrgent
                        ? 'border-[#FFB800]/60 bg-[#FFB800]/20 text-[#FFD166]'
                        : 'border-[#00FF87]/45 bg-[#00FF87]/12 text-[#00FF87]'
                    }`}>
                      <Timer className="h-2.5 w-2.5" />
                      {expiryIsUrgent ? `Renew in ${expiryDaysText}` : `${expiryDaysText} left`}
                    </span>
                  )}
                </div>
                <p className="font-mono-num truncate text-[11px] text-slate-300">
                  {activeItems.length > 0
                    ? `${focusedItem?.domain || focusedItem?.title || ''} · ${readyDistinctOwnersCount} owners ready · Done ${completedCount}`
                    : links.length === 0
                      ? 'No links in queue'
                      : `Cooldown ${formatCooldownDuration(queueCooldownMetrics.shortestCooldownSec)} · ${queueCooldownMetrics.coolingCount} waiting`}
                </p>
              </div>
            </div>

            <div className="flex shrink-0 items-center gap-1">
              <button
                type="button"
                onClick={() => void handleMinimizePip()}
                title={
                  isPipActive
                    ? 'Floating PiP active — click to close mini window'
                    : isPipSupported
                      ? 'Minimize to Floating Window (Brave, Chrome, Edge, Opera, Firefox & Safari)'
                      : 'Show Floating Mini Player'
                }
                aria-label={isPipActive ? 'Close floating PiP window' : 'Open floating PiP mini window'}
                className={`flex h-8 w-8 items-center justify-center rounded-lg border transition-colors ${
                  isPipActive
                    ? 'border-[#00FF87]/65 bg-[#00FF87]/20 text-[#00FF87] shadow-[0_0_12px_-3px_rgba(0,255,135,0.55)]'
                    : 'border-[#00F5FF]/40 bg-[#00F5FF]/12 text-[#67E8F9] hover:bg-[#00F5FF]/22'
                }`}
              >
                <PictureInPicture2 className="h-3.5 w-3.5" />
              </button>

              <button type="button" onClick={() => setPausedState(!isPaused)} aria-label={isPaused ? 'Resume auto visit' : 'Pause auto visit'} className="flex h-8 w-8 items-center justify-center rounded-lg border border-white/10 bg-white/5 text-slate-200 hover:bg-white/10">
                {isPaused ? <Play className="h-3.5 w-3.5 text-[#00FF87]" /> : <Pause className="h-3.5 w-3.5 text-[#00F5FF]" />}
              </button>

              <button type="button" disabled={links.length === 0 || isProcessingBatch} onClick={() => void executeConcurrentBatch(false)} aria-label="Skip to next links" className="flex h-8 w-8 items-center justify-center rounded-lg border border-white/10 bg-white/5 text-slate-200 hover:bg-white/10 disabled:opacity-40">
                <SkipForward className="h-3.5 w-3.5 text-[#B84DFF]" />
              </button>

              <button type="button" onClick={() => { setShowPreview(true); setIsExpanded((e) => !e); }} aria-label={isExpanded ? 'Restore dock size' : 'Expand full in-app view'} className="flex h-8 w-8 items-center justify-center rounded-lg border border-white/10 bg-white/5 text-slate-200 hover:bg-white/10">
                {isExpanded ? <Minimize2 className="h-3.5 w-3.5 text-[#00FF87]" /> : <Maximize2 className="h-3.5 w-3.5 text-[#FFB800]" />}
              </button>

              {!isExpanded && (
                <button type="button" onClick={handleMinimizeToPill} aria-label="Minimize to floating pill" title="Minimize to mini floating pill" className="flex h-8 w-8 items-center justify-center rounded-lg border border-white/10 bg-white/5 text-slate-200 hover:bg-white/10">
                  {showPreview ? <ChevronDown className="h-3.5 w-3.5" /> : <ChevronUp className="h-3.5 w-3.5" />}
                </button>
              )}

              <button type="button" onClick={onClose} aria-label="Stop and close in-app visit" className="flex h-8 w-8 items-center justify-center rounded-lg border border-rose-400/30 bg-rose-500/10 text-rose-200 hover:bg-rose-500/20">
                <X className="h-3.5 w-3.5" />
              </button>
            </div>
          </div>

          {(showPreview || isExpanded) && (
            <div className="flex shrink-0 items-center justify-between gap-2 border-t border-white/10 bg-[#050817]/95 px-3 py-1.5">
              <div className="flex min-w-0 items-center gap-1.5">
                {isMulti5Active && onChangeVisitMode ? (
                  <button
                    type="button"
                    onClick={() => onChangeVisitMode(isMultiRunning ? 'single' : 'multi')}
                    className={`shrink-0 whitespace-nowrap rounded-lg border px-2.5 py-1 text-[11px] font-bold transition-all ${
                      isMultiRunning
                        ? 'border-[#FF2E93]/60 bg-gradient-to-r from-[#FF2E93]/25 via-[#B84DFF]/25 to-[#00F5FF]/20 text-[#FF9AD0]'
                        : 'border-[#00F5FF]/50 bg-[#00F5FF]/12 text-[#67E8F9] hover:brightness-110'
                    }`}
                  >
                    {isMultiRunning ? '5x Mode ON' : 'Go 5x'}
                  </button>
                ) : (
                  <button
                    type="button"
                    onClick={onOpenProLocked}
                    className="shrink-0 whitespace-nowrap rounded-lg border border-[#FFB800]/50 bg-[#FFB800]/15 px-2.5 py-1 text-[11px] font-bold text-[#FFD166] hover:brightness-110"
                  >
                    5x PRO
                  </button>
                )}

                {onToggleKeepScreenOn && (
                  <button
                    type="button"
                    onClick={() => onToggleKeepScreenOn(!keepScreenOn)}
                    title={keepScreenOn ? 'Screen Wake Lock: ON (keeps mobile screen awake)' : 'Screen Wake Lock: OFF'}
                    className={`flex shrink-0 items-center gap-1 whitespace-nowrap rounded-lg border px-2.5 py-1 text-[11px] font-semibold transition-colors ${
                      keepScreenOn
                        ? 'border-[#FFB800]/50 bg-[#FFB800]/15 text-[#FFD166] hover:bg-[#FFB800]/22'
                        : 'border-white/10 bg-white/5 text-slate-400 hover:bg-white/10'
                    }`}
                  >
                    {keepScreenOn ? <Sun className="h-3 w-3" /> : <Moon className="h-3 w-3" />}
                    <span>{keepScreenOn ? 'Screen On' : 'Auto Lock'}</span>
                  </button>
                )}
              </div>

              <button
                type="button"
                onClick={() => void handleMinimizePip()}
                className={`flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-lg border px-2.5 py-1 text-[11px] font-bold transition-all ${
                  isPipActive
                    ? 'border-[#00FF87]/65 bg-[#00FF87]/18 text-[#00FF87] shadow-[0_0_12px_-4px_rgba(0,255,135,0.5)]'
                    : 'border-[#00F5FF]/50 bg-[#00F5FF]/15 text-[#67E8F9] hover:bg-[#00F5FF]/25'
                }`}
              >
                <PictureInPicture2 className="h-3.5 w-3.5" />
                <span>{isPipActive ? 'Floating ON' : 'Float Window'}</span>
              </button>
            </div>
          )}

          {pipErrorText && !isPipActive && (
            <div
              role="alert"
              className="flex shrink-0 items-center justify-between gap-2 border-t border-amber-400/35 bg-amber-500/12 px-3 py-1.5 text-[11px] leading-snug text-amber-100"
            >
              <span>{pipErrorText}</span>
              <button
                type="button"
                onClick={showNativeVideo ? dismissNativeVideo : dismissPipError}
                className="shrink-0 rounded-md border border-amber-300/40 bg-amber-400/15 px-2 py-0.5 text-[10px] font-bold text-amber-100 hover:bg-amber-400/25"
              >
                {showNativeVideo ? 'Hide' : 'OK'}
              </button>
            </div>
          )}

          {activeItems.length > 0 ? (
            <div
              className={
                showPreview || isExpanded
                  ? 'flex min-h-0 flex-1 flex-col border-t border-white/10 bg-[#040713]/90'
                  : 'pointer-events-none fixed top-0 -left-[9999px] h-[260px] w-[360px] opacity-0'
              }
            >
              <div className="flex shrink-0 items-center gap-1.5 overflow-x-auto border-b border-white/10 bg-[#050817]/95 px-2.5 py-1.5">
                {activeItems.map((item, idx) => {
                  const openAtMs = openAtMsById[item.id] ?? 0;
                  const isOpened = elapsedActiveMs >= openAtMs;
                  const waitSec = Math.max(1, Math.ceil((openAtMs - elapsedActiveMs) / 1000));
                  const status = slotStates[item.id] ?? (isOpened ? 'visiting' : 'queued');
                  const isFocused = item.id === effectiveFocusedId;
                  const tabNeonPalette = [
                    'border-[#00F5FF]/60 bg-[#00F5FF]/15 text-[#67E8F9]',
                    'border-[#B84DFF]/60 bg-[#B84DFF]/15 text-[#D8B4FE]',
                    'border-[#FF2E93]/60 bg-[#FF2E93]/15 text-[#FF9AD0]',
                    'border-[#FFB800]/60 bg-[#FFB800]/15 text-[#FFD166]',
                    'border-[#00FF87]/60 bg-[#00FF87]/15 text-[#00FF87]',
                  ];
                  const focusedTabClass = tabNeonPalette[idx % tabNeonPalette.length];
                  const itemIsBd = isBdDirectItem(item);
                  const itemTabOpened = Boolean(openedBdTabKeys[makeBdTabKey(item.id)]);
                  const itemFrameStatus = frameStatusByUrl[item.url];
                  const itemNeedsTab = itemIsBd && itemFrameStatus === 'blocked';
                  return (
                    <button key={item.id} type="button" onClick={() => { userSelectedTabInBatchRef.current = true; setFocusedSlotId(item.id); }} className={`flex max-w-[195px] shrink-0 items-center gap-1.5 rounded-lg border px-2 py-1 text-[11px] transition-all ${
                      isFocused ? `${focusedTabClass} font-bold shadow-[0_0_12px_-4px_rgba(0,245,255,0.6)]`
                        : isOpened ? 'border-white/10 bg-white/5 text-slate-300 hover:bg-white/10'
                        : 'border-white/5 bg-white/[0.02] text-slate-400'
                    }`}>
                      <span className={`h-1.5 w-1.5 shrink-0 rounded-full ${status === 'done' ? 'bg-[#00FF87]' : status === 'processing' ? 'animate-pulse bg-[#FFB800]' : isOpened ? (itemIsBd ? (itemNeedsTab ? 'bg-[#FF2E93]' : 'bg-amber-400') : 'bg-[#00F5FF]') : 'bg-slate-500'}`} />
                      <span className="truncate">{activeItems.length > 1 ? `${idx + 1}. ` : ''}{item.domain || item.title}</span>
                      {itemIsBd && isOpened && !itemTabOpened && (
                        <span className={`shrink-0 rounded px-1 text-[8px] font-bold ${itemNeedsTab ? 'bg-[#FF2E93]/25 text-[#FF9AD0]' : 'bg-amber-500/20 text-amber-200'}`}>
                          {itemNeedsTab ? 'TAB' : 'BD'}
                        </span>
                      )}
                      {itemIsBd && itemTabOpened && <CheckCircle2 className="h-3 w-3 shrink-0 text-[#00FF87]" />}
                      {!isOpened && <span className="font-mono-num shrink-0 text-[9px] text-[#FFD166]">+{waitSec}s</span>}
                      {status === 'done' && <span className="shrink-0 text-[9px] font-bold text-[#00FF87]">OK</span>}
                    </button>
                  );
                })}
              </div>

              <div className={`relative w-full overflow-hidden bg-[#050814] ${isExpanded ? 'min-h-[340px] flex-1' : 'h-[255px] sm:h-[295px]'}`}>
                <div aria-hidden="true" className="pointer-events-none absolute -top-24 -left-16 h-56 w-56 rounded-full bg-[#00F5FF]/18 blur-[85px]" />
                <div aria-hidden="true" className="pointer-events-none absolute -top-16 right-0 h-56 w-56 rounded-full bg-[#B84DFF]/18 blur-[85px]" />
                <div aria-hidden="true" className="pointer-events-none absolute bottom-0 left-1/3 h-48 w-48 rounded-full bg-[#FF2E93]/14 blur-[80px]" />
                <div aria-hidden="true" className="pointer-events-none absolute -bottom-16 right-10 h-44 w-44 rounded-full bg-[#00FF87]/12 blur-[75px]" />
                <div aria-hidden="true" className="pointer-events-none absolute inset-0 opacity-35" style={{ backgroundImage: 'linear-gradient(rgba(0,245,255,0.07) 1px, transparent 1px), linear-gradient(90deg, rgba(184,77,255,0.07) 1px, transparent 1px)', backgroundSize: '28px 28px' }} />

                {activeItems.map((item) => {
                  const openAtMs = openAtMsById[item.id] ?? 0;
                  const isOpened = elapsedActiveMs >= openAtMs;
                  const isFocused = item.id === effectiveFocusedId;
                  const isBdDirect = isBdDirectItem(item);
                  const safeItemUrl = /^https?:\/\//i.test(item.url) ? item.url : '';
                  const keepBgMounted = isBdDirect && isOpened && Boolean(safeItemUrl);

                  // Keep ALL opened BD Direct iframes alive in Multi (5) mode so all 5 load concurrently.
                  if (!isFocused && !keepBgMounted) return null;

                  if (!isOpened) {
                    const waitSec = Math.max(1, Math.ceil((openAtMs - elapsedActiveMs) / 1000));
                    const waitProgress = openAtMs > 0 ? Math.min(100, (elapsedActiveMs / openAtMs) * 100) : 0;
                    return (
                      <div key={item.id} className="relative z-20 flex h-full items-center justify-center gap-4 bg-[#050814] px-5">
                        <ProgressRing progress={waitProgress} secondsLabel={`${waitSec}s`} variant="amber" />
                        <div className="min-w-0 text-left">
                          <p className="inline-flex items-center gap-1 rounded-md border border-[#FFB800]/40 bg-[#FFB800]/10 px-2 py-0.5 text-[10px] font-bold uppercase tracking-wider text-[#FFD166]">
                            <Timer className="h-3 w-3" />
                            Queued in Rotation
                          </p>
                          <p className="mt-1.5 truncate text-sm font-bold text-white">{item.domain || item.title}</p>
                          <p className="mt-1 text-[11px] text-slate-400">Opening in {waitSec}s · randomized human delay · publisher {item.managedLink?.ownerName || 'Member'}</p>
                        </div>
                      </div>
                    );
                  }

                  const bdTabOpened = Boolean(openedBdTabKeys[makeBdTabKey(item.id)]);
                  const frameStatus = frameStatusByUrl[item.url] ?? 'checking';
                  const isFrameBlocked = frameStatus === 'blocked';

                  return (
                    <div
                      key={item.id}
                      aria-hidden={!isFocused}
                      className={
                        isFocused
                          ? 'relative z-20 flex h-full flex-col justify-between gap-2 bg-[#050814] px-3 py-2.5 sm:px-4'
                          : 'pointer-events-none absolute inset-0 z-0 flex h-full flex-col justify-between gap-2 bg-[#050814] px-3 py-2.5 opacity-[0.01] sm:px-4'
                      }
                    >
                      {isBdDirect && safeItemUrl ? (
                        <>
                          {isFocused && isBraveBrowser && hasAnyBdDirectInBatch && !dismissedBraveBanner && (
                            <div
                              role="status"
                              className="flex shrink-0 items-center justify-between gap-2 rounded-lg border border-amber-400/50 bg-amber-500/18 px-2.5 py-1 text-[10px] leading-snug text-amber-100"
                            >
                              <span>
                                Brave Shields চালু থাকলে Adsterra অ্যাড ব্লক হয় — Shields অফ করুন বা Chrome ব্যবহার করুন।
                              </span>
                              <button
                                type="button"
                                onClick={() => setDismissedBraveBanner(true)}
                                aria-label="Dismiss Brave notice"
                                className="shrink-0 rounded border border-amber-300/35 px-1.5 py-0.5 text-[9px] font-bold text-amber-100 hover:bg-amber-400/20"
                              >
                                OK
                              </button>
                            </div>
                          )}

                          <div className="flex shrink-0 flex-wrap items-center justify-between gap-2">
                            <div className="flex min-w-0 items-center gap-2">
                              <ProgressRing
                                progress={itemIsProcessing ? 100 : progressPct}
                                secondsLabel={itemIsProcessing ? '•••' : `${remainingSec}s`}
                                showSpinner={itemIsProcessing}
                                size={44}
                                stroke={4}
                                variant={itemIsProcessing ? 'processing' : 'spectrum'}
                              />
                              <div className="min-w-0">
                                <div className="flex flex-wrap items-center gap-1">
                                  <span
                                    className={`inline-flex items-center gap-1 rounded-md border px-1.5 py-0.5 text-[10px] font-bold ${
                                      isFrameBlocked
                                        ? 'border-[#FF2E93]/50 bg-[#FF2E93]/18 text-[#FF9AD0]'
                                        : frameStatus === 'embeddable'
                                          ? 'border-[#00FF87]/45 bg-[#00FF87]/15 text-[#00FF87]'
                                          : 'border-amber-400/45 bg-amber-500/15 text-amber-200'
                                    }`}
                                  >
                                    <Globe className="h-2.5 w-2.5" />
                                    {isFrameBlocked
                                      ? 'BD Tab Needed'
                                      : frameStatus === 'embeddable'
                                        ? 'In-Frame OK'
                                        : 'Loading Frame'}
                                  </span>
                                  <span className="truncate text-xs font-bold text-white">
                                    {item.domain || item.title}
                                  </span>
                                </div>
                                <p className="truncate text-[10px] text-slate-400">
                                  {isFrameBlocked
                                    ? 'Frame header restricted · Tap Open BD Tab for real tab hit'
                                    : frameStatus === 'embeddable'
                                      ? 'Auto-loading live in-frame on BD IP (or tap Open BD Tab)'
                                      : 'Loading directly in-frame on your BD IP'}
                                </p>
                              </div>
                            </div>

                            <a
                              href={safeItemUrl}
                              target="_blank"
                              rel="noopener noreferrer"
                              onClick={() => markBdTabOpened(item.id)}
                              className={`inline-flex min-h-[34px] shrink-0 items-center gap-1.5 rounded-lg border px-2.5 py-1 text-[11px] font-bold transition-colors ${
                                bdTabOpened
                                  ? 'border-[#00F5FF]/55 bg-[#00F5FF]/18 text-[#67E8F9] hover:bg-[#00F5FF]/28'
                                  : isFrameBlocked
                                    ? 'border-[#FF2E93]/70 bg-[#FF2E93]/25 text-[#FF9AD0] shadow-[0_0_12px_-4px_rgba(255,46,147,0.6)] hover:bg-[#FF2E93]/35'
                                    : 'border-[#00FF87]/65 bg-[#00FF87]/20 text-[#00FF87] shadow-[0_0_12px_-4px_rgba(0,255,135,0.55)] hover:bg-[#00FF87]/30'
                              }`}
                            >
                              {bdTabOpened ? (
                                <>
                                  <CheckCircle2 className="h-3.5 w-3.5" />
                                  <span>Opened ✓</span>
                                </>
                              ) : (
                                <>
                                  <ExternalLink className="h-3.5 w-3.5" />
                                  <span>Open BD Tab</span>
                                </>
                              )}
                            </a>
                          </div>

                          <div className="relative min-h-[135px] flex-1 overflow-hidden rounded-xl border border-white/15 bg-white">
                            <iframe
                              key={`${item.id}-${sessionNonce}-${openAtMs}`}
                              src={safeItemUrl}
                              title={`BD direct visit ${item.domain || item.title}`}
                              referrerPolicy="no-referrer-when-downgrade"
                              sandbox="allow-scripts allow-same-origin allow-forms allow-popups allow-popups-to-escape-sandbox allow-top-navigation-by-user-activation allow-downloads"
                              allow="autoplay; fullscreen; picture-in-picture"
                              loading="eager"
                              className="h-full w-full border-0 bg-white"
                            />
                            {isFocused && isFrameBlocked && !bdTabOpened && (
                              <div className="pointer-events-auto absolute inset-x-2 bottom-2 flex flex-wrap items-center justify-between gap-2 rounded-lg border border-[#FF2E93]/60 bg-[#090d20]/92 px-2.5 py-1.5 text-[10px] text-slate-100 backdrop-blur-sm">
                                <span className="min-w-0 flex-1 font-medium text-[#FF9AD0]">
                                  ব্ল্যাংক দেখলে আসল ট্যাবে খুলুন:
                                </span>
                                <a
                                  href={safeItemUrl}
                                  target="_blank"
                                  rel="noopener noreferrer"
                                  onClick={() => markBdTabOpened(item.id)}
                                  className="inline-flex shrink-0 items-center gap-1 rounded-md border border-[#00FF87]/70 bg-[#00FF87]/22 px-2.5 py-1 font-bold text-[#00FF87] hover:bg-[#00FF87]/32"
                                >
                                  <ExternalLink className="h-3 w-3" />
                                  <span>Open BD Tab</span>
                                </a>
                              </div>
                            )}
                            {isFocused && !isFrameBlocked && (
                              <div className="pointer-events-none absolute right-2 bottom-2 left-2 flex justify-center sm:left-auto">
                                <span className="rounded-md border border-slate-900/20 bg-slate-950/85 px-2 py-0.5 text-center text-[9px] font-semibold text-amber-200 backdrop-blur-sm">
                                  ব্ল্যাংক দেখলে উপরে &quot;Open BD Tab&quot; চাপুন — আসল ট্যাবে ইম্প্রেশন কাউন্ট হবে
                                </span>
                              </div>
                            )}
                          </div>

                          {isFocused && openedBdDirectItems.length > 1 && (
                            <div className="flex shrink-0 flex-wrap items-center justify-between gap-1.5 rounded-lg border border-amber-400/30 bg-amber-500/10 px-2 py-1 text-[10px] text-amber-100">
                              <div className="flex flex-wrap items-center gap-1.5">
                                <span className="font-bold text-amber-200">
                                  Quick BD Tabs ({openedBdDirectItems.length}):
                                </span>
                                {openedBdDirectItems.map((bdItem, bdIdx) => {
                                  const opened = Boolean(openedBdTabKeys[makeBdTabKey(bdItem.id)]);
                                  return (
                                    <a
                                      key={bdItem.id}
                                      href={bdItem.url}
                                      target="_blank"
                                      rel="noopener noreferrer"
                                      onClick={() => markBdTabOpened(bdItem.id)}
                                      className={`inline-flex items-center gap-1 rounded border px-1.5 py-0.5 font-bold transition-colors ${
                                        opened
                                          ? 'border-[#00F5FF]/45 bg-[#00F5FF]/15 text-[#67E8F9]'
                                          : 'border-[#00FF87]/45 bg-[#00FF87]/15 text-[#00FF87] hover:bg-[#00FF87]/25'
                                      }`}
                                    >
                                      {opened ? (
                                        <CheckCircle2 className="h-2.5 w-2.5" />
                                      ) : (
                                        <ExternalLink className="h-2.5 w-2.5" />
                                      )}
                                      <span>#{bdIdx + 1}</span>
                                    </a>
                                  );
                                })}
                              </div>

                              {nextUnopenedBdItem && (
                                <a
                                  href={nextUnopenedBdItem.url}
                                  target="_blank"
                                  rel="noopener noreferrer"
                                  onClick={() => markBdTabOpened(nextUnopenedBdItem.id)}
                                  className="inline-flex shrink-0 items-center gap-1 rounded-md border border-[#00FF87]/70 bg-[#00FF87]/22 px-2 py-0.5 font-extrabold text-[#00FF87] hover:bg-[#00FF87]/32"
                                >
                                  <ExternalLink className="h-2.5 w-2.5" />
                                  <span>Next Tab ({unopenedBdDirectItems.length})</span>
                                </a>
                              )}
                            </div>
                          )}

                          {isFocused && releasedDirectUrls.length > 0 && (
                            <div className="flex shrink-0 flex-wrap items-center gap-1.5 rounded-lg border border-[#00F5FF]/35 bg-[#00F5FF]/10 px-2.5 py-1 text-[10px] text-cyan-100">
                              <span className="font-bold text-[#00F5FF]">
                                Released BD Visit ({releasedDirectUrls.length}):
                              </span>
                              {releasedDirectUrls.slice(0, 3).map((u, idx) => (
                                <span key={u + idx} className="inline-flex items-center gap-1">
                                  <a
                                    href={u}
                                    target="_blank"
                                    rel="noopener noreferrer"
                                    onClick={() => onDismissReleasedDirectUrl?.(u)}
                                    className="inline-flex items-center gap-1 rounded border border-[#00FF87]/45 bg-[#00FF87]/15 px-1.5 py-0.5 font-bold text-[#00FF87] hover:bg-[#00FF87]/25"
                                  >
                                    <ExternalLink className="h-2.5 w-2.5" />
                                    Open #{idx + 1}
                                  </a>
                                  {onDismissReleasedDirectUrl && (
                                    <button
                                      type="button"
                                      onClick={() => onDismissReleasedDirectUrl(u)}
                                      aria-label="Dismiss released link"
                                      className="text-slate-400 hover:text-white"
                                    >
                                      ×
                                    </button>
                                  )}
                                </span>
                              ))}
                            </div>
                          )}
                        </>
                      ) : (
                        <>
                          <div className="flex items-center gap-4">
                            <ProgressRing progress={itemIsProcessing ? 100 : progressPct} secondsLabel={itemIsProcessing ? '•••' : `${remainingSec}s`} showSpinner={itemIsProcessing} variant={itemIsProcessing ? 'processing' : 'spectrum'} />
                            <div className="min-w-0 flex-1">
                              <div className="flex flex-wrap items-center gap-1.5">
                                <span className="inline-flex items-center gap-1 rounded-md border border-[#00FF87]/45 bg-[#00FF87]/12 px-1.5 py-0.5 text-[10px] font-bold text-[#00FF87]">
                                  <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-[#00FF87]" />
                                  LIVE
                                </span>
                                <span className="inline-flex items-center gap-1 rounded-md border border-[#00F5FF]/45 bg-[#00F5FF]/12 px-1.5 py-0.5 text-[10px] font-semibold text-[#67E8F9]">
                                  <ShieldCheck className="h-3 w-3" />
                                  Proxy Active
                                </span>
                                <span className="inline-flex items-center gap-1 rounded-md border border-[#B84DFF]/45 bg-[#B84DFF]/12 px-1.5 py-0.5 text-[10px] font-semibold text-[#D8B4FE]">
                                  <Fingerprint className="h-3 w-3" />
                                  Chrome TLS · Real JS ({deviceProfile === 'mobile' ? 'Mobile' : deviceProfile === 'desktop' ? 'Desktop' : 'Mixed'})
                                </span>
                              </div>
                              <p className="mt-1.5 truncate text-sm font-bold text-white">{item.domain || item.title}</p>
                              <p className="truncate text-[11px] text-slate-400">{item.title} · publisher {item.managedLink?.ownerName || 'Member'}</p>
                            </div>
                          </div>

                          <div className="flex items-center justify-between gap-1 rounded-xl border border-white/10 bg-[#050817]/85 px-2 py-2">
                            {pipelineSteps.map((step, idx) => {
                              const Icon = step.icon;
                              const done = idx < stageIndex || itemIsProcessing;
                              const active = idx === stageIndex && !itemIsProcessing;
                              return (
                                <React.Fragment key={step.label}>
                                  <div className="flex min-w-0 flex-1 flex-col items-center gap-1">
                                    <span className={`flex h-6 w-6 items-center justify-center rounded-full border transition-all ${done ? 'border-[#00FF87]/60 bg-[#00FF87]/20 text-[#00FF87]' : active ? `${step.border} ${step.bg} ${step.text} shadow-[0_0_12px_-2px_currentColor]` : 'border-white/15 bg-white/5 text-slate-500'}`}>
                                      {done ? <CheckCircle2 className="h-3.5 w-3.5" /> : <Icon className={`h-3.5 w-3.5 ${active ? 'animate-pulse' : ''}`} />}
                                    </span>
                                    <span className={`truncate text-[9px] font-semibold uppercase tracking-wide ${done ? 'text-[#00FF87]' : active ? step.text : 'text-slate-500'}`}>{step.label}</span>
                                  </div>
                                  {idx < pipelineSteps.length - 1 && (
                                    <span className="h-px w-3 shrink-0 rounded-full" style={{ background: idx < stageIndex || itemIsProcessing ? 'linear-gradient(90deg, #00F5FF, #B84DFF, #FF2E93, #00FF87)' : 'rgba(255,255,255,0.1)' }} />
                                  )}
                                </React.Fragment>
                              );
                            })}
                          </div>

                          <div className="flex flex-wrap items-center justify-between gap-2 text-[10px] text-slate-400">
                            <span className="inline-flex items-center gap-1.5">
                              <Timer className="h-3 w-3 text-[#C084FC]" />
                              Dwell window 20–35s · server-side fetch
                              {visitPacing === 'safe' ? ' · Safe Pacing (+6s)' : ''}
                            </span>
                            <span className="font-mono-num inline-flex items-center gap-1.5 text-slate-300"><Clock className="h-3 w-3 text-[#00F5FF]" />{itemIsProcessing ? 'Finalizing…' : `${remainingSec}s remaining`}</span>
                          </div>
                        </>
                      )}
                    </div>
                  );
                })}
              </div>

              <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-t border-white/10 bg-[#050817] px-3 py-1.5 text-[10px] text-slate-400">
                <span className="flex items-center gap-1.5 truncate">
                  <ShieldCheck className="h-3 w-3 shrink-0 text-[#00FF87]" />
                  <span className="truncate">
                    {focusedItem?.isCommunityLink && !focusedItem?.managedLink?.ownerProxyUnlocked
                      ? 'BD Direct Mode · Real visitor IP (0 MB Proxy Data on owner)'
                      : 'Rotating Residential Proxy · No client IP leak'}
                    {focusedItem?.targetGeos && focusedItem.targetGeos.length > 0 && focusedItem?.managedLink?.ownerProxyUnlocked ? ` · GEO: ${focusedItem.targetGeos.slice(0, 4).join('/')}` : ''}
                    {visitorGeoCode && visitorGeoCode !== 'XX' ? ` (You: ${visitorGeoCode})` : ''}
                  </span>
                </span>
                <span className="font-mono-num flex shrink-0 items-center gap-2 text-slate-300">
                  {isMultiRunning && (
                    <span className="flex items-center gap-1 text-[#FF9AD0]"><Users className="h-3 w-3" />{activeItems.length}/5 Owners</span>
                  )}
                  <span className="neon-text-spectrum font-bold">{isPaused ? 'Paused' : `${remainingSec}s left`}</span>
                </span>
              </div>
            </div>
          ) : !isCompactMinimized ? (
            <div className="flex items-center justify-between border-t border-white/10 bg-[#050817]/70 px-3 py-2 text-[11px] text-slate-300">
              <span className="flex items-center gap-1.5">
                <Clock className="h-3.5 w-3.5 text-[#C084FC]" />
                <span>
                  {links.length === 0
                    ? 'Waiting for links…'
                    : `${queueCooldownMetrics.coolingCount} cooling · next ${formatCooldownDuration(queueCooldownMetrics.shortestCooldownSec)}`}
                </span>
              </span>
            </div>
          ) : null}
        </div>
      </div>

      </>
      )}

      {/* Single persistent video + canvas elements (never unmounted when toggling minimized pill) */}
      <div
        className={
          showNativeVideo && !isPipActive
            ? 'mt-2 rounded-xl border border-[#00F5FF]/30 bg-[#040713]/95 p-2 shadow-xl backdrop-blur-xl'
            : 'pointer-events-none fixed right-0 bottom-0 z-0 h-[124px] w-[220px] overflow-hidden opacity-[0.01]'
        }
      >
        {showNativeVideo && !isPipActive && (
          <div className="mb-1.5 flex items-center justify-between gap-2">
            <p className="text-[10px] font-semibold text-[#67E8F9]">
              {browserName} Native PiP · Tap the video&apos;s PiP icon
            </p>
            <button
              type="button"
              onClick={dismissNativeVideo}
              className="rounded-md border border-white/15 bg-white/10 px-1.5 py-0.5 text-[10px] font-bold text-slate-200 hover:bg-white/20"
            >
              Hide
            </button>
          </div>
        )}
        <video
          ref={videoRef}
          width={480}
          height={270}
          autoPlay
          muted
          playsInline
          loop
          controls={showNativeVideo && !isPipActive}
          aria-hidden={!(showNativeVideo && !isPipActive)}
          className={
            showNativeVideo && !isPipActive
              ? 'mx-auto block aspect-video w-full max-w-[320px] rounded-lg border border-[#00F5FF]/30 bg-[#050814]'
              : 'h-full w-full'
          }
        />
      </div>
      <canvas
        ref={canvasRef}
        width={480}
        height={270}
        aria-hidden="true"
        className="pointer-events-none fixed right-0 bottom-0 -z-10 h-[124px] w-[220px] opacity-[0.02]"
      />
    </aside>
  );
};
