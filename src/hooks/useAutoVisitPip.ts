import { useCallback, useEffect, useRef, useState } from 'react';

export interface AutoVisitPipState {
  isOpen: boolean;
  isPaused: boolean;
  isProcessing: boolean;
  isCoolingDown: boolean;
  cooldownLabel: string;
  remainingSec: number;
  progressPct: number;
  domain: string;
  modeLabel: string;
  completedCount: number;
  readyOwnersCount: number;
}

export type PipToggleOutcome =
  | 'opened'
  | 'closed'
  | 'fullscreen_pip'
  | 'native_player'
  | 'unsupported'
  | 'blocked';
export type PipKind = 'none' | 'document' | 'video' | 'fullscreen';

interface UseAutoVisitPipOptions extends AutoVisitPipState {
  onTogglePause: (paused?: boolean) => void;
  onSkip: () => void;
  onFeedback?: (message: string) => void;
}

interface SafariVideoElement extends HTMLVideoElement {
  autoPictureInPicture?: boolean;
  webkitSupportsPresentationMode?: (mode: string) => boolean;
  webkitSetPresentationMode?: (mode: string) => void;
  webkitPresentationMode?: string;
  webkitRequestFullscreen?: () => Promise<void> | void;
}

interface DocumentPictureInPictureApi {
  window?: Window | null;
  requestWindow: (options?: { width?: number; height?: number }) => Promise<Window>;
}

interface NavigatorWithBrave extends Navigator {
  brave?: {
    isBrave?: () => Promise<boolean>;
  };
}

interface WindowWithDocumentPip extends Window {
  documentPictureInPicture?: DocumentPictureInPictureApi;
}

interface CanvasCaptureTrack extends MediaStreamTrack {
  requestFrame?: () => void;
}

const PIP_WIDTH = 480;
const PIP_HEIGHT = 270;

function detectBrowserNameSync(): string {
  if (typeof navigator === 'undefined') return 'Browser';
  const ua = navigator.userAgent || '';
  if (/DuckDuckGo/i.test(ua)) return 'DuckDuckGo';
  if (/SamsungBrowser/i.test(ua)) return 'Samsung Internet';
  if (/EdgA?|EdgiOS/i.test(ua)) return 'Edge';
  if (/OPR|Opera/i.test(ua)) return 'Opera';
  if (/Vivaldi/i.test(ua)) return 'Vivaldi';
  if (/YaBrowser/i.test(ua)) return 'Yandex';
  if (/UCBrowser/i.test(ua)) return 'UC Browser';
  if (/Firefox|FxiOS/i.test(ua)) return 'Firefox';
  if (/Brave/i.test(ua)) return 'Brave';
  if (/CriOS/i.test(ua)) return 'Chrome';
  if (/Safari/i.test(ua) && !/Chrome|Chromium/i.test(ua)) return 'Safari';
  if (/Chrome|Chromium/i.test(ua)) return 'Chrome';
  return 'Browser';
}

function getBrowserPipTip(browserName: string, inFrame: boolean): string {
  if (inFrame) {
    return 'প্রিভিউ ফ্রেম ফ্লোট ব্লক করে — ব্রাউজারে সরাসরি খুলুন।';
  }
  if (browserName === 'Firefox') {
    return 'ভিডিওর কোণার PiP আইকনে ট্যাপ করে ভাসিয়ে নিন।';
  }
  if (browserName === 'Safari') {
    return 'ভিডিওর Picture-in-Picture আইকনে ট্যাপ করুন।';
  }
  if (browserName === 'DuckDuckGo') {
    return 'মিনি পিল চালু হয়েছে — টাইমার ব্যাকগ্রাউন্ডে চলবে।';
  }
  return `উপরে "X" থাকলে ⋮ → Open in ${browserName} দিন, অথবা মিনি পিল ব্যবহার করুন।`;
}

function truncateLabel(text: string, maxChars: number): string {
  const clean = text.trim();
  if (clean.length <= maxChars) return clean;
  return `${clean.slice(0, Math.max(1, maxChars - 1))}…`;
}

function drawRoundedRectPath(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number
) {
  const radius = Math.min(r, w / 2, h / 2);
  ctx.beginPath();
  ctx.moveTo(x + radius, y);
  ctx.lineTo(x + w - radius, y);
  ctx.quadraticCurveTo(x + w, y, x + w, y + radius);
  ctx.lineTo(x + w, y + h - radius);
  ctx.quadraticCurveTo(x + w, y + h, x + w - radius, y + h);
  ctx.lineTo(x + radius, y + h);
  ctx.quadraticCurveTo(x, y + h, x, y + h - radius);
  ctx.lineTo(x, y + radius);
  ctx.quadraticCurveTo(x, y, x + radius, y);
  ctx.closePath();
}

function drawPipCanvasFrame(
  canvas: HTMLCanvasElement,
  state: AutoVisitPipState,
  pulseTick: number,
  isFullscreenMode: boolean = false
): void {
  const ctx = canvas.getContext('2d');
  if (!ctx) return;

  if (canvas.width !== PIP_WIDTH) canvas.width = PIP_WIDTH;
  if (canvas.height !== PIP_HEIGHT) canvas.height = PIP_HEIGHT;

  // Background
  ctx.fillStyle = '#040713';
  ctx.fillRect(0, 0, PIP_WIDTH, PIP_HEIGHT);

  // Subtle ambient glow
  const glowTop = ctx.createRadialGradient(90, 40, 10, 90, 40, 220);
  glowTop.addColorStop(0, 'rgba(0, 245, 255, 0.18)');
  glowTop.addColorStop(1, 'rgba(4, 7, 19, 0)');
  ctx.fillStyle = glowTop;
  ctx.fillRect(0, 0, PIP_WIDTH, PIP_HEIGHT);

  const glowRight = ctx.createRadialGradient(420, 220, 10, 420, 220, 210);
  glowRight.addColorStop(0, 'rgba(184, 77, 255, 0.18)');
  glowRight.addColorStop(1, 'rgba(4, 7, 19, 0)');
  ctx.fillStyle = glowRight;
  ctx.fillRect(0, 0, PIP_WIDTH, PIP_HEIGHT);

  // Subtle outer frame
  ctx.strokeStyle = 'rgba(0, 245, 255, 0.32)';
  ctx.lineWidth = 2;
  drawRoundedRectPath(ctx, 8, 8, PIP_WIDTH - 16, PIP_HEIGHT - 16, 18);
  ctx.stroke();

  // Top Header Row
  ctx.font = '700 13px "Plus Jakarta Sans", system-ui, -apple-system, sans-serif';
  ctx.fillStyle = '#94A3B8';
  ctx.textAlign = 'left';
  ctx.textBaseline = 'middle';
  ctx.fillText('INFINITY REWARDS', 24, 34);

  ctx.fillStyle = '#00F5FF';
  ctx.font = '700 13px "DM Sans", system-ui, sans-serif';
  ctx.fillText(`· ${truncateLabel(state.modeLabel, 20)}`, 164, 34);

  const statusText = state.isPaused
    ? 'PAUSED'
    : state.isProcessing
      ? 'SYNCING'
      : state.isCoolingDown
        ? 'COOLDOWN'
        : 'LIVE';
  const statusColor = state.isPaused
    ? '#FFB800'
    : state.isProcessing
      ? '#00F5FF'
      : state.isCoolingDown
        ? '#C084FC'
        : '#00FF87';

  ctx.textAlign = 'right';
  ctx.font = '700 13px "JetBrains Mono", monospace';
  ctx.fillStyle = statusColor;
  ctx.fillText(statusText, PIP_WIDTH - 24, 34);

  // Hairline divider
  ctx.strokeStyle = 'rgba(255, 255, 255, 0.1)';
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.moveTo(24, 54);
  ctx.lineTo(PIP_WIDTH - 24, 54);
  ctx.stroke();

  // Progress Ring (Left)
  const cx = 96;
  const cy = 148;
  const radius = 50;
  const strokeWidth = 9;

  ctx.strokeStyle = 'rgba(255, 255, 255, 0.1)';
  ctx.lineWidth = strokeWidth;
  ctx.beginPath();
  ctx.arc(cx, cy, radius, 0, Math.PI * 2);
  ctx.stroke();

  const pct = state.isProcessing
    ? 100
    : state.isCoolingDown
      ? 0
      : Math.max(0, Math.min(100, state.progressPct));

  if (pct > 0) {
    const startAngle = -Math.PI / 2;
    const endAngle = startAngle + (pct / 100) * Math.PI * 2;
    const ringGrad = ctx.createLinearGradient(cx - radius, cy - radius, cx + radius, cy + radius);
    ringGrad.addColorStop(0, '#00F5FF');
    ringGrad.addColorStop(0.55, '#B84DFF');
    ringGrad.addColorStop(1, '#00FF87');
    ctx.strokeStyle = ringGrad;
    ctx.lineCap = 'round';
    ctx.lineWidth = strokeWidth;
    ctx.beginPath();
    ctx.arc(cx, cy, radius, startAngle, endAngle);
    ctx.stroke();
    ctx.lineCap = 'butt';
  }

  // Ring Center Text
  ctx.textAlign = 'center';
  ctx.fillStyle = '#FFFFFF';
  ctx.font = '700 28px "JetBrains Mono", monospace';
  const mainTimerText = state.isProcessing
    ? '...'
    : state.isCoolingDown
      ? 'WAIT'
      : `${Math.max(0, state.remainingSec)}s`;
  ctx.fillText(mainTimerText, cx, cy - 4);

  ctx.fillStyle = '#94A3B8';
  ctx.font = '600 11px "DM Sans", system-ui, sans-serif';
  ctx.fillText(state.isPaused ? 'PAUSED' : state.isCoolingDown ? 'QUEUE' : 'DWELL', cx, cy + 20);

  // Right Panel Info
  const rightX = 172;
  ctx.textAlign = 'left';

  ctx.fillStyle = '#94A3B8';
  ctx.font = '600 12px "DM Sans", system-ui, sans-serif';
  ctx.fillText(state.isCoolingDown ? 'Waiting for next ready link' : 'Visiting via Proxy', rightX, 94);

  ctx.fillStyle = '#FFFFFF';
  ctx.font = '700 22px "Plus Jakarta Sans", system-ui, sans-serif';
  const domainDisplay = state.isCoolingDown
    ? truncateLabel(state.cooldownLabel || 'Queue cooling down', 24)
    : truncateLabel(state.domain || 'Auto Visit Queue', 22);
  ctx.fillText(domainDisplay, rightX, 126);

  ctx.fillStyle = '#00FF87';
  ctx.font = '700 16px "JetBrains Mono", monospace';
  const earnedPts = state.completedCount * 10;
  ctx.fillText(`Done ${state.completedCount}  ·  +${earnedPts} PTS`, rightX, 164);

  ctx.fillStyle = '#CBD5E1';
  ctx.font = '500 13px "DM Sans", system-ui, sans-serif';
  ctx.fillText(`${state.readyOwnersCount} owners ready  ·  Background active`, rightX, 194);

  // Subtle live frame pulse so Brave/Chrome/Firefox/Safari recognize continuous video stream
  const pulseX = 28 + (pulseTick % 40) * 10;
  ctx.fillStyle = pulseTick % 2 === 0 ? 'rgba(0,245,255,0.28)' : 'rgba(0,255,135,0.28)';
  ctx.fillRect(pulseX, PIP_HEIGHT - 20, 4, 4);

  ctx.fillStyle = isFullscreenMode ? '#00F5FF' : '#64748B';
  ctx.font = isFullscreenMode
    ? '700 13px "DM Sans", system-ui, sans-serif'
    : '500 11px "DM Sans", system-ui, sans-serif';
  ctx.fillText(
    isFullscreenMode
      ? 'Press Home button now to float over other apps'
      : 'Floating over other apps · Auto Visit running',
    24,
    240
  );

  // Bottom progress strip
  const barY = PIP_HEIGHT - 12;
  const barW = PIP_WIDTH - 48;
  ctx.fillStyle = 'rgba(255, 255, 255, 0.08)';
  ctx.fillRect(24, barY, barW, 4);

  if (pct > 0) {
    const barGrad = ctx.createLinearGradient(24, barY, 24 + barW, barY);
    barGrad.addColorStop(0, '#00F5FF');
    barGrad.addColorStop(0.5, '#FF2E93');
    barGrad.addColorStop(1, '#00FF87');
    ctx.fillStyle = barGrad;
    ctx.fillRect(24, barY, (barW * pct) / 100, 4);
  }
}

function buildDocumentPipMarkup(win: Window): {
  statusEl: HTMLElement;
  timerEl: HTMLElement;
  domainEl: HTMLElement;
  statsEl: HTMLElement;
  barFillEl: HTMLElement;
  pauseBtn: HTMLButtonElement;
  skipBtn: HTMLButtonElement;
  closeBtn: HTMLButtonElement;
} {
  const doc = win.document;
  doc.title = 'Infinity Rewards · Auto Visit';
  const style = doc.createElement('style');
  style.textContent = `
    * { box-sizing: border-box; margin: 0; padding: 0; }
    html, body {
      width: 100%; height: 100%; overflow: hidden;
      background: #040713; color: #f8fafc;
      font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
    }
    .wrap {
      height: 100%; display: flex; flex-direction: column; justify-content: space-between;
      padding: 10px 12px;
      border: 1.5px solid rgba(0, 245, 255, 0.35);
      background:
        radial-gradient(circle at 12% 10%, rgba(0,245,255,0.16), transparent 52%),
        radial-gradient(circle at 92% 90%, rgba(184,77,255,0.16), transparent 52%),
        #040713;
    }
    .row { display: flex; align-items: center; justify-content: space-between; gap: 8px; }
    .brand { font-size: 10px; font-weight: 800; letter-spacing: .08em; color: #94a3b8; }
    .badge { font-size: 10px; font-weight: 800; letter-spacing: .06em; color: #00ff87; }
    .main { display: flex; align-items: center; gap: 10px; margin: 6px 0; }
    .timer {
      min-width: 56px; text-align: center; font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
      font-size: 20px; font-weight: 800; color: #00f5ff;
      padding: 6px 4px; border-radius: 10px;
      background: rgba(0,245,255,0.12); border: 1px solid rgba(0,245,255,0.38);
    }
    .info { min-width: 0; flex: 1; }
    .domain { font-size: 13px; font-weight: 700; color: #fff; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
    .stats { font-size: 11px; color: #00ff87; margin-top: 2px; font-weight: 600; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
    .bar { height: 4px; width: 100%; border-radius: 99px; background: rgba(255,255,255,0.1); overflow: hidden; margin-bottom: 8px; }
    .bar-fill { height: 100%; width: 0%; background: linear-gradient(90deg, #00f5ff, #b84dff, #ff2e93, #00ff87); transition: width 250ms linear; }
    .actions { display: flex; gap: 6px; }
    button {
      flex: 1; height: 28px; border-radius: 8px; font-size: 11px; font-weight: 700;
      border: 1px solid rgba(255,255,255,0.16); background: rgba(255,255,255,0.06);
      color: #f1f5f9; cursor: pointer;
    }
    button:hover { background: rgba(255,255,255,0.14); }
    button.primary { border-color: rgba(0,245,255,0.45); background: rgba(0,245,255,0.15); color: #67e8f9; }
    button.close { flex: 0 0 64px; border-color: rgba(255,77,109,0.4); background: rgba(255,46,147,0.14); color: #fda4af; }
  `;
  doc.head.replaceChildren(style);

  const wrap = doc.createElement('div');
  wrap.className = 'wrap';

  const topRow = doc.createElement('div');
  topRow.className = 'row';
  const brand = doc.createElement('span');
  brand.className = 'brand';
  brand.textContent = 'INFINITY REWARDS';
  const statusEl = doc.createElement('span');
  statusEl.className = 'badge';
  statusEl.textContent = 'LIVE';
  topRow.append(brand, statusEl);

  const main = doc.createElement('div');
  main.className = 'main';
  const timerEl = doc.createElement('div');
  timerEl.className = 'timer';
  timerEl.textContent = '0s';
  const info = doc.createElement('div');
  info.className = 'info';
  const domainEl = doc.createElement('div');
  domainEl.className = 'domain';
  domainEl.textContent = 'Auto Visit';
  const statsEl = doc.createElement('div');
  statsEl.className = 'stats';
  statsEl.textContent = 'Done 0 · +0 PTS';
  info.append(domainEl, statsEl);
  main.append(timerEl, info);

  const bar = doc.createElement('div');
  bar.className = 'bar';
  const barFillEl = doc.createElement('div');
  barFillEl.className = 'bar-fill';
  bar.append(barFillEl);

  const actions = doc.createElement('div');
  actions.className = 'actions';
  const pauseBtn = doc.createElement('button');
  pauseBtn.type = 'button';
  pauseBtn.className = 'primary';
  pauseBtn.textContent = 'Pause';
  const skipBtn = doc.createElement('button');
  skipBtn.type = 'button';
  skipBtn.textContent = 'Skip';
  const closeBtn = doc.createElement('button');
  closeBtn.type = 'button';
  closeBtn.className = 'close';
  closeBtn.textContent = 'Expand';
  actions.append(pauseBtn, skipBtn, closeBtn);

  wrap.append(topRow, main, bar, actions);
  doc.body.replaceChildren(wrap);

  return { statusEl, timerEl, domainEl, statsEl, barFillEl, pauseBtn, skipBtn, closeBtn };
}

function isRunningInCrossOriginFrame(): boolean {
  if (typeof window === 'undefined') return false;
  try {
    return window.self !== window.top;
  } catch {
    return true;
  }
}

export function useAutoVisitPip({
  isOpen,
  isPaused,
  isProcessing,
  isCoolingDown,
  cooldownLabel,
  remainingSec,
  progressPct,
  domain,
  modeLabel,
  completedCount,
  readyOwnersCount,
  onTogglePause,
  onSkip,
  onFeedback,
}: UseAutoVisitPipOptions) {
  const [isPipActive, setIsPipActive] = useState(false);
  const [pipKind, setPipKind] = useState<PipKind>('none');
  const [pipErrorText, setPipErrorText] = useState<string | null>(null);
  const [showNativeVideo, setShowNativeVideo] = useState(false);
  const [browserName, setBrowserName] = useState<string>(() => detectBrowserNameSync());
  const isFullscreenRef = useRef(false);
  const isAndroidDevice =
    typeof navigator !== 'undefined' && /Android/i.test(navigator.userAgent || '');

  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const docPipWindowRef = useRef<Window | null>(null);
  const docPipRefsRef = useRef<ReturnType<typeof buildDocumentPipMarkup> | null>(null);
  const pulseTickRef = useRef(0);

  // Detect Brave accurately using Brave's native async detector
  useEffect(() => {
    if (typeof navigator === 'undefined') return;
    const nav = navigator as NavigatorWithBrave;
    if (nav.brave && typeof nav.brave.isBrave === 'function') {
      void nav.brave
        .isBrave()
        .then((isBrave) => {
          if (isBrave) setBrowserName('Brave');
        })
        .catch(() => {});
    }
  }, []);

  const latestStateRef = useRef<AutoVisitPipState>({
    isOpen,
    isPaused,
    isProcessing,
    isCoolingDown,
    cooldownLabel,
    remainingSec,
    progressPct,
    domain,
    modeLabel,
    completedCount,
    readyOwnersCount,
  });

  latestStateRef.current = {
    isOpen,
    isPaused,
    isProcessing,
    isCoolingDown,
    cooldownLabel,
    remainingSec,
    progressPct,
    domain,
    modeLabel,
    completedCount,
    readyOwnersCount,
  };

  const onTogglePauseRef = useRef(onTogglePause);
  onTogglePauseRef.current = onTogglePause;
  const onSkipRef = useRef(onSkip);
  onSkipRef.current = onSkip;
  const onFeedbackRef = useRef(onFeedback);
  onFeedbackRef.current = onFeedback;

  const hasDocumentPip =
    typeof window !== 'undefined' &&
    typeof (window as WindowWithDocumentPip).documentPictureInPicture?.requestWindow === 'function';

  const hasCaptureStream =
    typeof HTMLCanvasElement !== 'undefined' &&
    typeof (HTMLCanvasElement.prototype as HTMLCanvasElement & { captureStream?: unknown })
      .captureStream === 'function';

  const hasStandardVideoPip =
    typeof document !== 'undefined' && Boolean(document.pictureInPictureEnabled);

  const hasSafariVideoPip =
    typeof HTMLVideoElement !== 'undefined' &&
    'webkitSetPresentationMode' in HTMLVideoElement.prototype;

  const hasAnyVideoStream = hasCaptureStream;
  const isPipSupported = hasDocumentPip || hasCaptureStream;

  const syncDocumentPipUi = useCallback(() => {
    const refs = docPipRefsRef.current;
    if (!refs) return;
    const s = latestStateRef.current;
    refs.statusEl.textContent = s.isPaused
      ? 'PAUSED'
      : s.isProcessing
        ? 'SYNCING'
        : s.isCoolingDown
          ? 'COOLDOWN'
          : 'LIVE';
    refs.statusEl.style.color = s.isPaused
      ? '#ffb800'
      : s.isProcessing
        ? '#00f5ff'
        : s.isCoolingDown
          ? '#c084fc'
          : '#00ff87';
    refs.timerEl.textContent = s.isProcessing
      ? '...'
      : s.isCoolingDown
        ? 'WAIT'
        : `${Math.max(0, s.remainingSec)}s`;
    refs.domainEl.textContent = s.isCoolingDown
      ? truncateLabel(s.cooldownLabel || 'Queue cooling down', 28)
      : truncateLabel(s.domain || 'Auto Visit Queue', 26);
    refs.statsEl.textContent = `Done ${s.completedCount} · +${s.completedCount * 10} PTS · ${s.modeLabel}`;
    const pct = s.isProcessing
      ? 100
      : s.isCoolingDown
        ? 0
        : Math.max(0, Math.min(100, s.progressPct));
    refs.barFillEl.style.width = `${pct}%`;
    refs.pauseBtn.textContent = s.isPaused ? 'Resume' : 'Pause';
  }, []);

  const ensurePrewarmedVideoStream = useCallback(() => {
    const canvas = canvasRef.current;
    const video = videoRef.current as SafariVideoElement | null;
    if (!canvas || !video || !hasAnyVideoStream) return null;

    try {
      pulseTickRef.current += 1;
      drawPipCanvasFrame(
        canvas,
        latestStateRef.current,
        pulseTickRef.current,
        isFullscreenRef.current
      );

      if (
        !streamRef.current ||
        streamRef.current.getVideoTracks().every((t) => t.readyState === 'ended')
      ) {
        const captureFn = (
          canvas as HTMLCanvasElement & { captureStream: (fps?: number) => MediaStream }
        ).captureStream;
        streamRef.current = captureFn.call(canvas, 20);
      }

      // Draw a second tick frame immediately so Android Brave/Chrome always marks metadata ready
      pulseTickRef.current += 1;
      drawPipCanvasFrame(
        canvas,
        latestStateRef.current,
        pulseTickRef.current,
        isFullscreenRef.current
      );

      const track = streamRef.current.getVideoTracks()[0] as CanvasCaptureTrack | undefined;
      if (track && typeof track.requestFrame === 'function') {
        try {
          track.requestFrame();
        } catch {
          // Ignore non-manual capture streams
        }
      }

      if (video.srcObject !== streamRef.current) {
        video.srcObject = streamRef.current;
      }
      video.muted = true;
      video.defaultMuted = true;
      video.playsInline = true;
      video.autoplay = true;
      video.loop = true;
      video.disablePictureInPicture = false;
      video.autoPictureInPicture = true;

      return { canvas, video };
    } catch {
      return null;
    }
  }, [hasAnyVideoStream]);

  const stopPipMediaStream = useCallback(() => {
    const video = videoRef.current as SafariVideoElement | null;
    if (video) {
      try {
        video.pause();
      } catch {
        // Ignore pause cleanup errors
      }
      video.srcObject = null;
    }
    if (streamRef.current) {
      for (const track of streamRef.current.getTracks()) {
        try {
          track.stop();
        } catch {
          // Ignore track stop errors
        }
      }
      streamRef.current = null;
    }
  }, []);

  const exitPip = useCallback(async () => {
    if (docPipWindowRef.current) {
      try {
        docPipWindowRef.current.close();
      } catch {
        // Ignore already closed window
      }
      docPipWindowRef.current = null;
      docPipRefsRef.current = null;
    }
    const doc = typeof document !== 'undefined' ? document : null;
    const video = videoRef.current as SafariVideoElement | null;
    try {
      if (doc?.pictureInPictureElement && typeof doc.exitPictureInPicture === 'function') {
        await doc.exitPictureInPicture();
      } else if (
        video?.webkitPresentationMode === 'picture-in-picture' &&
        video.webkitSetPresentationMode
      ) {
        video.webkitSetPresentationMode('inline');
      } else if (
        doc?.fullscreenElement === video &&
        typeof doc.exitFullscreen === 'function'
      ) {
        await doc.exitFullscreen();
      }
    } catch {
      // Ignore exit errors cleanly
    } finally {
      isFullscreenRef.current = false;
      setIsPipActive(false);
      setPipKind('none');
    }
  }, []);

  // Pre-warm live video stream whenever Auto Visit is open so Brave, Chrome, Edge, Opera,
  // Firefox, Samsung Internet, and Safari all have an immediately ready PiP stream.
  useEffect(() => {
    if (!isOpen || !hasAnyVideoStream) {
      stopPipMediaStream();
      return;
    }

    const media = ensurePrewarmedVideoStream();
    if (!media) return;
    void media.video.play().catch(() => {
      // Autoplay may wait for first user tap on strict mobile browsers
    });

    const warm1 = window.setTimeout(() => ensurePrewarmedVideoStream(), 50);
    const warm2 = window.setTimeout(() => ensurePrewarmedVideoStream(), 160);
    const keepAliveTimer = window.setInterval(
      () => {
        ensurePrewarmedVideoStream();
        if (docPipRefsRef.current) {
          syncDocumentPipUi();
        }
      },
      isPipActive || showNativeVideo ? 250 : 400
    );

    return () => {
      window.clearTimeout(warm1);
      window.clearTimeout(warm2);
      window.clearInterval(keepAliveTimer);
    };
  }, [
    ensurePrewarmedVideoStream,
    hasAnyVideoStream,
    isOpen,
    isPipActive,
    showNativeVideo,
    stopPipMediaStream,
    syncDocumentPipUi,
  ]);

  // Attach Video PiP lifecycle listeners
  useEffect(() => {
    const video = videoRef.current as SafariVideoElement | null;
    if (!video) return;

    const handleEnter = () => {
      setPipErrorText(null);
      setShowNativeVideo(false);
      setIsPipActive(true);
      setPipKind('video');
    };
    const handleLeave = () => {
      if (!docPipWindowRef.current) {
        setIsPipActive(false);
        setPipKind('none');
      }
    };
    const handleWebkitChange = () => {
      const mode = video.webkitPresentationMode;
      if (mode === 'picture-in-picture') {
        setPipErrorText(null);
        setShowNativeVideo(false);
        setIsPipActive(true);
        setPipKind('video');
      } else if (!docPipWindowRef.current) {
        setIsPipActive(false);
        setPipKind('none');
      }
    };

    const handleFullscreenChange = () => {
      const fsEl =
        document.fullscreenElement ||
        (document as Document & { webkitFullscreenElement?: Element | null })
          .webkitFullscreenElement;
      const inFs = fsEl === video;
      isFullscreenRef.current = inFs;
      if (canvasRef.current) {
        pulseTickRef.current += 1;
        drawPipCanvasFrame(canvasRef.current, latestStateRef.current, pulseTickRef.current, inFs);
      }
      if (inFs) {
        setPipErrorText(null);
        setShowNativeVideo(false);
        setIsPipActive(true);
        setPipKind('fullscreen');
      } else if (!docPipWindowRef.current && !document.pictureInPictureElement) {
        setIsPipActive(false);
        setPipKind('none');
      }
    };

    video.addEventListener('enterpictureinpicture', handleEnter);
    video.addEventListener('leavepictureinpicture', handleLeave);
    video.addEventListener('webkitpresentationmodechanged', handleWebkitChange);
    document.addEventListener('fullscreenchange', handleFullscreenChange);
    document.addEventListener('webkitfullscreenchange', handleFullscreenChange);

    return () => {
      video.removeEventListener('enterpictureinpicture', handleEnter);
      video.removeEventListener('leavepictureinpicture', handleLeave);
      video.removeEventListener('webkitpresentationmodechanged', handleWebkitChange);
      document.removeEventListener('fullscreenchange', handleFullscreenChange);
      document.removeEventListener('webkitfullscreenchange', handleFullscreenChange);
    };
  }, [isOpen]);

  // Redraw immediately on visible state updates
  useEffect(() => {
    if (!isOpen) return;
    if (pipKind === 'document') {
      syncDocumentPipUi();
    }
    if ((isPipActive || showNativeVideo) && canvasRef.current) {
      pulseTickRef.current += 1;
      drawPipCanvasFrame(
        canvasRef.current,
        latestStateRef.current,
        pulseTickRef.current,
        isFullscreenRef.current
      );
    }
  }, [
    isOpen,
    isPipActive,
    showNativeVideo,
    pipKind,
    isPaused,
    isProcessing,
    isCoolingDown,
    cooldownLabel,
    remainingSec,
    progressPct,
    domain,
    modeLabel,
    completedCount,
    readyOwnersCount,
    syncDocumentPipUi,
  ]);

  // Universal MediaSession controls + auto-PiP when user taps Home / switches apps
  useEffect(() => {
    if (!isOpen || typeof navigator === 'undefined' || !('mediaSession' in navigator)) {
      return;
    }

    const mediaSession = navigator.mediaSession as MediaSession & {
      setActionHandler: (action: string, handler: (() => void) | null) => void;
    };
    try {
      if ('MediaMetadata' in window) {
        mediaSession.metadata = new MediaMetadata({
          title: domain || 'Auto Visit Active',
          artist: `${modeLabel} · Done ${completedCount}`,
          album: 'Infinity Rewards',
        });
      }
      mediaSession.playbackState = isPaused ? 'paused' : 'playing';
      mediaSession.setActionHandler('play', () => onTogglePauseRef.current(false));
      mediaSession.setActionHandler('pause', () => onTogglePauseRef.current(true));
      mediaSession.setActionHandler('nexttrack', () => onSkipRef.current());
      if (hasStandardVideoPip && hasAnyVideoStream) {
        try {
          mediaSession.setActionHandler('enterpictureinpicture', () => {
            const media = ensurePrewarmedVideoStream();
            if (media && typeof media.video.requestPictureInPicture === 'function') {
              void media.video.play().catch(() => {});
              void media.video.requestPictureInPicture().catch(() => {});
            }
          });
        } catch {
          // Silently skip on browsers without auto-PiP action
        }
      }
    } catch {
      // Ignore partial MediaSession support
    }

    return () => {
      try {
        mediaSession.setActionHandler('play', null);
        mediaSession.setActionHandler('pause', null);
        mediaSession.setActionHandler('nexttrack', null);
        mediaSession.setActionHandler('enterpictureinpicture', null);
      } catch {
        // Ignore cleanup errors
      }
    };
  }, [
    isOpen,
    isPaused,
    domain,
    modeLabel,
    completedCount,
    hasStandardVideoPip,
    hasAnyVideoStream,
    ensurePrewarmedVideoStream,
  ]);

  // Close PiP on dock close/unmount
  useEffect(() => {
    if (!isOpen) {
      setPipErrorText(null);
      setShowNativeVideo(false);
      void exitPip().then(() => stopPipMediaStream());
    }
  }, [isOpen, exitPip, stopPipMediaStream]);

  useEffect(() => {
    return () => {
      void exitPip().then(() => stopPipMediaStream());
    };
  }, [exitPip, stopPipMediaStream]);

  const dismissNativeVideo = useCallback(() => {
    setShowNativeVideo(false);
  }, []);

  const togglePip = useCallback(async (): Promise<PipToggleOutcome> => {
    if (isPipActive) {
      await exitPip();
      setPipErrorText(null);
      setShowNativeVideo(false);
      onFeedbackRef.current?.('Floating mini window closed.');
      return 'closed';
    }

    setPipErrorText(null);
    const inFrame = isRunningInCrossOriginFrame();

    // 1) Document Picture-in-Picture (Desktop Brave, Chrome, Edge, Opera, Vivaldi, Yandex)
    //    Only attempt when NOT in a cross-origin iframe and NOT on mobile so we never burn
    //    the user-gesture activation token before trying Video PiP on Android/iOS!
    const isMobileDevice =
      typeof navigator !== 'undefined' &&
      /Android|iPhone|iPad|iPod|Mobile/i.test(navigator.userAgent || '');
    const docPipApi = (window as WindowWithDocumentPip).documentPictureInPicture;
    if (!inFrame && !isMobileDevice && docPipApi && typeof docPipApi.requestWindow === 'function') {
      try {
        const pipWin = await docPipApi.requestWindow({ width: 320, height: 156 });
        if (!latestStateRef.current.isOpen) {
          try {
            pipWin.close();
          } catch {
            // Ignore already closed window
          }
          return 'closed';
        }
        docPipWindowRef.current = pipWin;
        const refs = buildDocumentPipMarkup(pipWin);
        docPipRefsRef.current = refs;

        refs.pauseBtn.addEventListener('click', () => onTogglePauseRef.current());
        refs.skipBtn.addEventListener('click', () => onSkipRef.current());
        refs.closeBtn.addEventListener('click', () => {
          void exitPip();
        });
        pipWin.addEventListener(
          'pagehide',
          () => {
            docPipWindowRef.current = null;
            docPipRefsRef.current = null;
            setIsPipActive(false);
            setPipKind('none');
          },
          { once: true }
        );

        syncDocumentPipUi();
        setShowNativeVideo(false);
        setIsPipActive(true);
        setPipKind('document');
        onFeedbackRef.current?.(
          'ফ্লোটিং উইন্ডো চালু হয়েছে! এখন অন্য যেকোনো অ্যাপ বা ট্যাব চালাতে পারবেন।'
        );
        return 'opened';
      } catch {
        // Fall through to universal Video PiP below
      }
    }

    // 2) Standard Video PiP (Brave Android/Desktop, Chrome, Edge, Opera, Samsung Internet, Yandex, UC)
    //    & Safari Video PiP (macOS/iOS) — invoked synchronously without prior `await`!
    const media = ensurePrewarmedVideoStream();
    if (media) {
      const { video } = media;
      video.disablePictureInPicture = false;
      video.muted = true;
      video.playsInline = true;

      const waitForVideoMetadata = () =>
        new Promise<void>((resolve) => {
          if (video.readyState >= 1) {
            resolve();
            return;
          }
          const done = () => {
            video.removeEventListener('loadedmetadata', done);
            video.removeEventListener('canplay', done);
            window.clearTimeout(timer);
            resolve();
          };
          const timer = window.setTimeout(done, 1200);
          video.addEventListener('loadedmetadata', done, { once: true });
          video.addEventListener('canplay', done, { once: true });
        });

      const playPromise = video.play();
      if (playPromise && typeof playPromise.catch === 'function') {
        playPromise.catch(() => {});
      }

      // 2a) Standard Web Video PiP (try whenever method exists, even on Android forks)
      if (hasStandardVideoPip && typeof video.requestPictureInPicture === 'function') {
        try {
          try {
            await video.requestPictureInPicture();
          } catch (firstErr) {
            const errName = firstErr instanceof Error ? firstErr.name : '';
            if (errName === 'InvalidStateError' && video.readyState < 1) {
              await waitForVideoMetadata();
              ensurePrewarmedVideoStream();
              await video.requestPictureInPicture();
            } else {
              throw firstErr;
            }
          }
          setShowNativeVideo(false);
          setIsPipActive(true);
          setPipKind('video');
          onFeedbackRef.current?.(
            'স্ক্রিনের কোণায় ফ্লোটিং উইন্ডো চালু হয়েছে!'
          );
          return 'opened';
        } catch {
          // Continue to Safari / Android Fullscreen-to-PiP fallback
        }
      }

      // 2b) Safari iOS/macOS presentation mode PiP
      if (
        hasSafariVideoPip &&
        video.webkitSupportsPresentationMode?.('picture-in-picture') &&
        video.webkitSetPresentationMode
      ) {
        try {
          video.webkitSetPresentationMode('picture-in-picture');
          setShowNativeVideo(false);
          setIsPipActive(true);
          setPipKind('video');
          onFeedbackRef.current?.(
            'স্ক্রিনের কোণায় ফ্লোটিং উইন্ডো চালু হয়েছে!'
          );
          return 'opened';
        } catch {
          // Continue to fallback
        }
      }

      // 2c) Android Chrome/Brave OS-level PiP via Fullscreen Video:
      //     Android Chromium disables document.pictureInPictureEnabled; entering fullscreen
      //     on a playing >=200px video lets the Android Home button pop it into OS PiP!
      if (isAndroidDevice && !inFrame) {
        const fsFn = video.requestFullscreen || video.webkitRequestFullscreen;
        if (typeof fsFn === 'function') {
          try {
            isFullscreenRef.current = true;
            if (canvasRef.current) {
              pulseTickRef.current += 1;
              drawPipCanvasFrame(
                canvasRef.current,
                latestStateRef.current,
                pulseTickRef.current,
                true
              );
            }
            const fsRes = fsFn.call(video);
            if (fsRes && typeof (fsRes as Promise<void>).then === 'function') {
              await fsRes;
            }
            setShowNativeVideo(false);
            setIsPipActive(true);
            setPipKind('fullscreen');
            onFeedbackRef.current?.(
              'এখন ফোনের Home বাটন চাপুন — স্ক্রিনের কোণায় ভেসে থাকবে!'
            );
            return 'fullscreen_pip';
          } catch {
            isFullscreenRef.current = false;
            // Fall through to concise mini pill + tip (e.g. Custom Tab blocks fullscreen PiP)
          }
        }
      }

      // 3) Universal Native Video Player Fallback (Desktop Firefox, iOS fallback, Brave Custom Tab)
      setShowNativeVideo(browserName === 'Firefox' || browserName === 'Safari');
      void video.play().catch(() => {});
      const tip = getBrowserPipTip(browserName, inFrame);
      setPipErrorText(tip);
      onFeedbackRef.current?.(tip);
      return 'native_player';
    }

    // 4) Pure fallback when even canvas capture is restricted (e.g. strict privacy WebView)
    const tip = getBrowserPipTip(browserName, inFrame);
    setPipErrorText(tip);
    onFeedbackRef.current?.(tip);
    return inFrame ? 'unsupported' : 'blocked';
  }, [
    browserName,
    ensurePrewarmedVideoStream,
    exitPip,
    hasSafariVideoPip,
    hasStandardVideoPip,
    isAndroidDevice,
    isPipActive,
    syncDocumentPipUi,
  ]);

  const dismissPipError = useCallback(() => {
    setPipErrorText(null);
  }, []);

  return {
    isPipSupported,
    isPipActive,
    pipKind,
    pipErrorText,
    showNativeVideo,
    dismissNativeVideo,
    dismissPipError,
    browserName,
    isAndroidDevice,
    canvasRef,
    videoRef,
    togglePip,
  };
}
