import React, { useEffect, useMemo, useState } from 'react';
import {
  ActivityRecord,
  AdminSystemSettings,
  DEFAULT_ADMIN_SYSTEM_SETTINGS,
  DEFAULT_USER_SETTINGS,
  LinkVisitRecord,
  ProxyDeviceProfile,
  ProxyGeoMode,
  UserSettings,
  VisitPacingMode,
} from '../types';
import {
  ArrowLeft,
  Bell,
  Bot,
  CheckCircle2,
  Download,
  Globe,
  KeyRound,
  Lock,
  LogOut,
  RotateCcw,
  Save,
  ShieldAlert,
  ShieldCheck,
  SlidersHorizontal,
  Sparkles,
  Target,
  UserCheck,
  Wrench,
} from 'lucide-react';

interface SettingsScreenProps {
  isAdmin: boolean;
  userEmail: string | null | undefined;
  userSettings: UserSettings;
  systemSettings: AdminSystemSettings;
  keepScreenOn?: boolean;
  onToggleKeepScreenOn?: (next: boolean) => void;
  activities: ActivityRecord[];
  myLinkVisits: LinkVisitRecord[];
  onBack: () => void;
  onSaveUserSettings: (next: UserSettings) => Promise<void>;
  onSaveAdminSystemSettings: (next: AdminSystemSettings) => Promise<void>;
  onSendPasswordReset: () => Promise<void>;
  onResetLocalPrefs: () => void;
  onOpenAdminPanel: () => void;
  onLogout: () => Promise<void>;
}

type SettingsTab = 'traffic' | 'autopilot' | 'privacy' | 'goals' | 'admin';

const PROXY_GEO_CHOICES: Array<{ code: string; label: string; flag: string }> = [
  { code: 'BG', label: 'BG (Bulgaria)', flag: '🇧🇬' },
  { code: 'US', label: 'US', flag: '🇺🇸' },
  { code: 'GB', label: 'UK', flag: '🇬🇧' },
  { code: 'AE', label: 'UAE', flag: '🇦🇪' },
  { code: 'AU', label: 'AU', flag: '🇦🇺' },
  { code: 'CA', label: 'CA', flag: '🇨🇦' },
  { code: 'DE', label: 'DE', flag: '🇩🇪' },
  { code: 'NL', label: 'NL', flag: '🇳🇱' },
  { code: 'SE', label: 'SE', flag: '🇸🇪' },
  { code: 'NZ', label: 'NZ', flag: '🇳🇿' },
  { code: 'BE', label: 'BE', flag: '🇧🇪' },
  { code: 'AT', label: 'AT', flag: '🇦🇹' },
  { code: 'IE', label: 'IE', flag: '🇮🇪' },
  { code: 'BR', label: 'BR', flag: '🇧🇷' },
  { code: 'CL', label: 'CL', flag: '🇨🇱' },
  { code: 'DJ', label: 'DJ', flag: '🇩🇯' },
  { code: 'HK', label: 'HK', flag: '🇭🇰' },
  { code: 'JP', label: 'JP', flag: '🇯🇵' },
  { code: 'SG', label: 'SG', flag: '🇸🇬' },
  { code: 'MM', label: 'MM', flag: '🇲🇲' },
];

function csvEscape(value: unknown): string {
  const str = value === null || value === undefined ? '' : String(value);
  if (/[",\r\n]/.test(str)) {
    return `"${str.replace(/"/g, '""')}"`;
  }
  return str;
}

function downloadCsvFile(filename: string, headers: string[], rows: unknown[][]): void {
  const lines = [
    headers.map(csvEscape).join(','),
    ...rows.map((row) => row.map(csvEscape).join(',')),
  ];
  const blob = new Blob([lines.join('\r\n')], { type: 'text/csv;charset=utf-8;' });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = filename;
  document.body.appendChild(anchor);
  anchor.click();
  document.body.removeChild(anchor);
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

const ToggleRow: React.FC<{
  title: string;
  description: string;
  checked: boolean;
  accent?: 'cyan' | 'green' | 'purple' | 'amber';
  onChange: (next: boolean) => void;
}> = ({ title, description, checked, accent = 'cyan', onChange }) => {
  const activeTrack =
    accent === 'green'
      ? 'border-[#00FF87]/70 bg-[#00FF87]/30'
      : accent === 'purple'
        ? 'border-[#B84DFF]/70 bg-[#B84DFF]/30'
        : accent === 'amber'
          ? 'border-[#FFB800]/70 bg-[#FFB800]/30'
          : 'border-[#00F5FF]/70 bg-[#00F5FF]/30';
  const activeThumb =
    accent === 'green'
      ? 'bg-[#00FF87]'
      : accent === 'purple'
        ? 'bg-[#D8B4FE]'
        : accent === 'amber'
          ? 'bg-[#FFD166]'
          : 'bg-[#00F5FF]';

  return (
    <div className="flex items-center justify-between gap-4 rounded-2xl border border-white/10 bg-[#050817]/75 p-4">
      <div className="min-w-0">
        <p className="text-sm font-semibold text-white">{title}</p>
        <p className="mt-0.5 text-xs text-slate-400">{description}</p>
      </div>
      <button
        type="button"
        role="switch"
        aria-checked={checked}
        onClick={() => onChange(!checked)}
        className={`relative flex h-7 w-12 shrink-0 items-center rounded-full border transition-all ${
          checked ? activeTrack : 'border-white/15 bg-white/10'
        }`}
      >
        <span
          className={`h-5 w-5 rounded-full transition-transform ${
            checked ? `translate-x-6 ${activeThumb}` : 'translate-x-1 bg-slate-400'
          }`}
        />
      </button>
    </div>
  );
};

export const SettingsScreen: React.FC<SettingsScreenProps> = ({
  isAdmin,
  userEmail,
  userSettings,
  systemSettings,
  keepScreenOn = true,
  onToggleKeepScreenOn,
  activities,
  myLinkVisits,
  onBack,
  onSaveUserSettings,
  onSaveAdminSystemSettings,
  onSendPasswordReset,
  onResetLocalPrefs,
  onOpenAdminPanel,
  onLogout,
}) => {
  const [activeTab, setActiveTab] = useState<SettingsTab>('traffic');
  const [draft, setDraft] = useState<UserSettings>(userSettings);
  const [adminDraft, setAdminDraft] = useState<AdminSystemSettings>(systemSettings);
  const [blockedDomainsText, setBlockedDomainsText] = useState<string>(
    (systemSettings.blockedDomains || []).join(', ')
  );
  const [savingUser, setSavingUser] = useState(false);
  const [savingAdmin, setSavingAdmin] = useState(false);
  const [sendingReset, setSendingReset] = useState(false);
  const [statusBanner, setStatusBanner] = useState<{
    type: 'success' | 'error';
    message: string;
  } | null>(null);

  useEffect(() => {
    setDraft(userSettings);
  }, [userSettings]);

  useEffect(() => {
    setAdminDraft(systemSettings);
    setBlockedDomainsText((systemSettings.blockedDomains || []).join(', '));
  }, [systemSettings]);

  useEffect(() => {
    if (!isAdmin && activeTab === 'admin') {
      setActiveTab('traffic');
    }
  }, [isAdmin, activeTab]);

  const hasUserChanges = useMemo(
    () => JSON.stringify(draft) !== JSON.stringify(userSettings),
    [draft, userSettings]
  );

  const toggleGeo = (code: string) => {
    setDraft((prev) => {
      const exists = prev.preferredGeos.includes(code);
      if (exists) {
        if (prev.preferredGeos.length <= 1) return prev;
        return { ...prev, preferredGeos: prev.preferredGeos.filter((c) => c !== code) };
      }
      return { ...prev, preferredGeos: [...prev.preferredGeos, code].slice(0, 20) };
    });
  };

  const handleSaveUser = async () => {
    if (savingUser) return;
    setStatusBanner(null);
    setSavingUser(true);
    try {
      await onSaveUserSettings(draft);
      setStatusBanner({ type: 'success', message: 'Settings saved to your account.' });
    } catch (err) {
      setStatusBanner({
        type: 'error',
        message: err instanceof Error ? err.message : 'Failed to save settings.',
      });
    } finally {
      setSavingUser(false);
    }
  };

  const handleSaveAdmin = async () => {
    if (savingAdmin || !isAdmin) return;
    setStatusBanner(null);
    setSavingAdmin(true);
    try {
      const parsedDomains = blockedDomainsText
        .split(/[\n,\s]+/)
        .map((d) =>
          d
            .trim()
            .toLowerCase()
            .replace(/^https?:\/\//, '')
            .replace(/\/.*$/, '')
            .replace(/^www\./, '')
        )
        .filter(Boolean);

      await onSaveAdminSystemSettings({
        ...adminDraft,
        blockedDomains: Array.from(new Set(parsedDomains)).slice(0, 50),
      });
      setStatusBanner({
        type: 'success',
        message: 'Platform rules updated. Paid purchase manual verification remains locked.',
      });
    } catch (err) {
      setStatusBanner({
        type: 'error',
        message: err instanceof Error ? err.message : 'Failed to save admin settings.',
      });
    } finally {
      setSavingAdmin(false);
    }
  };

  const handleExportVisitCsv = () => {
    downloadCsvFile(
      `infinity-visit-history-${new Date().toISOString().slice(0, 10)}.csv`,
      ['ID', 'Title', 'Type', 'Category', 'Domain', 'URL', 'Timestamp'],
      myLinkVisits.map((v) => [
        v.id,
        v.linkTitle,
        v.linkType,
        v.category,
        v.domain,
        v.url,
        new Date(v.createdAtMs).toISOString(),
      ])
    );
    setStatusBanner({
      type: 'success',
      message: `Exported ${myLinkVisits.length} visit records to CSV.`,
    });
  };

  const handleExportActivityCsv = () => {
    downloadCsvFile(
      `infinity-activity-ledger-${new Date().toISOString().slice(0, 10)}.csv`,
      ['ID', 'Type', 'Title', 'Description', 'Category', 'PointsDelta', 'Timestamp'],
      activities.map((a) => [
        a.id,
        a.type,
        a.title,
        a.description,
        a.category,
        a.pointsDelta,
        new Date(a.createdAtMs).toISOString(),
      ])
    );
    setStatusBanner({
      type: 'success',
      message: `Exported ${activities.length} activity records to CSV.`,
    });
  };

  const handlePasswordReset = async () => {
    if (sendingReset) return;
    setStatusBanner(null);
    setSendingReset(true);
    try {
      await onSendPasswordReset();
      setStatusBanner({
        type: 'success',
        message: userEmail
          ? `Password reset email sent to ${userEmail}.`
          : 'Password reset email sent.',
      });
    } catch (err) {
      setStatusBanner({
        type: 'error',
        message: err instanceof Error ? err.message : 'Failed to send password reset email.',
      });
    } finally {
      setSendingReset(false);
    }
  };

  const tabs: Array<{ id: SettingsTab; label: string; icon: React.ComponentType<{ className?: string }> }> = [
    { id: 'traffic', label: 'Traffic', icon: Globe },
    { id: 'autopilot', label: 'Auto-Pilot', icon: Bot },
    { id: 'privacy', label: 'Privacy', icon: Lock },
    { id: 'goals', label: 'Goals', icon: Target },
    ...(isAdmin ? [{ id: 'admin' as const, label: 'Admin', icon: ShieldCheck }] : []),
  ];

  return (
    <div className="space-y-5">
      {/* Header */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-3">
          <button
            type="button"
            onClick={onBack}
            className="flex min-h-[42px] min-w-[42px] items-center justify-center rounded-xl border border-white/15 bg-white/5 text-slate-200 transition-colors hover:border-[#00F5FF]/50 hover:text-white"
            aria-label="Back to previous screen"
          >
            <ArrowLeft className="h-4 w-4" />
          </button>
          <div>
            <h1 className="font-display neon-text-spectrum flex items-center gap-2 text-2xl font-extrabold tracking-tight sm:text-3xl">
              <SlidersHorizontal className="h-6 w-6 text-[#00F5FF]" />
              <span>Settings</span>
            </h1>
            <p className="text-xs text-slate-400">
              {userEmail ? `${userEmail} · ` : ''}Traffic, auto-pilot, privacy &amp; revenue goals
            </p>
          </div>
        </div>

        {activeTab !== 'admin' && activeTab !== 'privacy' && (
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => setDraft(DEFAULT_USER_SETTINGS)}
              className="flex min-h-[40px] items-center gap-1.5 rounded-xl border border-white/15 bg-white/5 px-3 py-1.5 text-xs font-semibold text-slate-300 hover:border-white/30 hover:text-white"
            >
              <RotateCcw className="h-3.5 w-3.5" />
              <span>Defaults</span>
            </button>
            <button
              type="button"
              disabled={savingUser || !hasUserChanges}
              onClick={() => void handleSaveUser()}
              className="neon-btn-primary flex min-h-[40px] items-center gap-1.5 rounded-xl px-4 py-1.5 text-xs font-bold disabled:opacity-45"
            >
              <Save className="h-3.5 w-3.5" />
              <span>{savingUser ? 'Saving...' : 'Save Changes'}</span>
            </button>
          </div>
        )}
      </div>

      {/* Category Tabs */}
      <nav
        role="tablist"
        aria-label="Settings categories"
        className={`grid gap-1.5 rounded-2xl border border-white/10 bg-[#050816]/85 p-1.5 ${
          isAdmin ? 'grid-cols-3 sm:grid-cols-5' : 'grid-cols-2 sm:grid-cols-4'
        }`}
      >
        {tabs.map(({ id, label, icon: Icon }) => {
          const active = activeTab === id;
          return (
            <button
              key={id}
              type="button"
              role="tab"
              aria-selected={active}
              onClick={() => {
                setStatusBanner(null);
                setActiveTab(id);
              }}
              className={`flex min-h-[42px] items-center justify-center gap-1.5 rounded-xl px-3 py-2 text-xs font-semibold transition-all ${
                active
                  ? id === 'admin'
                    ? 'border border-[#FF2E93]/60 bg-gradient-to-r from-[#FF2E93]/25 via-[#B84DFF]/20 to-[#00F5FF]/15 text-white'
                    : 'border border-[#00F5FF]/60 bg-gradient-to-r from-[#00F5FF]/20 via-[#B84DFF]/20 to-[#00FF87]/15 text-white'
                  : 'border border-transparent text-slate-400 hover:text-white'
              }`}
            >
              <Icon className="h-3.5 w-3.5 shrink-0" />
              <span>{label}</span>
            </button>
          );
        })}
      </nav>

      {statusBanner && (
        <div
          role="status"
          className={`flex items-center gap-2 rounded-2xl border px-4 py-3 text-xs font-medium ${
            statusBanner.type === 'success'
              ? 'border-[#00FF87]/45 bg-[#00FF87]/12 text-[#00FF87]'
              : 'border-[#FF4D6D]/45 bg-[#FF2E93]/12 text-rose-200'
          }`}
        >
          {statusBanner.type === 'success' ? (
            <CheckCircle2 className="h-4 w-4 shrink-0" />
          ) : (
            <ShieldAlert className="h-4 w-4 shrink-0" />
          )}
          <span>{statusBanner.message}</span>
        </div>
      )}

      {/* TAB 1: TRAFFIC & PROXY */}
      {activeTab === 'traffic' && (
        <section className="neon-prism-panel space-y-5 rounded-3xl p-5 sm:p-6">
          <div>
            <h2 className="font-display text-base font-bold text-white">Proxy &amp; Traffic Routing</h2>
            <p className="mt-0.5 text-xs text-slate-400">
              Choose proxy GEO targeting, device fingerprint profile, and visit pacing speed.
            </p>
          </div>

          {/* Geo Routing Mode */}
          <div className="space-y-2.5">
            <label className="block text-xs font-semibold text-[#00F5FF]">Proxy GEO Mode</label>
            <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-3">
              {(
                [
                  {
                    id: 'tier1' as ProxyGeoMode,
                    title: 'Tier-1 + Bulgaria Priority',
                    sub: '80% BG & Tier-1 · 20% other proxy GEOs',
                  },
                  {
                    id: 'global' as ProxyGeoMode,
                    title: 'All 20 Proxy Countries',
                    sub: 'Equal rotation across all 20 proxy GEOs',
                  },
                  {
                    id: 'custom' as ProxyGeoMode,
                    title: 'Custom Selection',
                    sub: 'Only use selected countries below',
                  },
                ]
              ).map((opt) => (
                <button
                  key={opt.id}
                  type="button"
                  onClick={() => setDraft((p) => ({ ...p, proxyGeoMode: opt.id }))}
                  className={`rounded-2xl border p-3.5 text-left transition-all ${
                    draft.proxyGeoMode === opt.id
                      ? 'border-[#00F5FF]/65 bg-[#00F5FF]/15 text-white shadow-[0_0_18px_-6px_rgba(0,245,255,0.5)]'
                      : 'border-white/10 bg-[#050817]/75 text-slate-300 hover:border-white/25'
                  }`}
                >
                  <p className="text-sm font-bold">{opt.title}</p>
                  <p className="mt-1 text-[11px] text-slate-400">{opt.sub}</p>
                </button>
              ))}
            </div>
          </div>

          {/* Country Chips */}
          <div className="space-y-2.5">
            <div className="flex items-center justify-between gap-2">
              <label className="text-xs font-semibold text-[#00FF87]">
                Preferred Proxy GEOs ({draft.preferredGeos.length} selected)
              </label>
              {draft.proxyGeoMode !== 'custom' && (
                <span className="text-[11px] text-slate-400">
                  Switch mode to Custom Selection to restrict exclusively
                </span>
              )}
            </div>
            <div className="flex flex-wrap gap-2">
              {PROXY_GEO_CHOICES.map((g) => {
                const selected = draft.preferredGeos.includes(g.code);
                return (
                  <button
                    key={g.code}
                    type="button"
                    onClick={() => toggleGeo(g.code)}
                    className={`min-h-[38px] rounded-xl border px-3 py-1.5 text-xs font-semibold transition-all ${
                      selected
                        ? 'border-[#00FF87]/60 bg-[#00FF87]/15 text-[#00FF87]'
                        : 'border-white/10 bg-[#050817]/80 text-slate-400 hover:border-white/25 hover:text-white'
                    }`}
                  >
                    {g.flag} {g.label}
                  </button>
                );
              })}
            </div>
          </div>

          {/* Device Profile & Pacing */}
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <div className="space-y-2">
              <label className="block text-xs font-semibold text-[#C084FC]">Device Profile</label>
              <div className="grid grid-cols-3 gap-2">
                {(
                  [
                    { id: 'mixed' as ProxyDeviceProfile, label: 'Mixed' },
                    { id: 'mobile' as ProxyDeviceProfile, label: 'Mobile' },
                    { id: 'desktop' as ProxyDeviceProfile, label: 'Desktop' },
                  ]
                ).map((item) => (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => setDraft((p) => ({ ...p, deviceProfile: item.id }))}
                    className={`min-h-[40px] rounded-xl border px-2 py-2 text-xs font-semibold transition-all ${
                      draft.deviceProfile === item.id
                        ? 'border-[#B84DFF]/65 bg-[#B84DFF]/20 text-white'
                        : 'border-white/10 bg-[#050817]/75 text-slate-300 hover:border-white/25'
                    }`}
                  >
                    {item.label}
                  </button>
                ))}
              </div>
            </div>

            <div className="space-y-2">
              <label className="block text-xs font-semibold text-[#FFB800]">Visit Pacing</label>
              <div className="grid grid-cols-2 gap-2">
                {(
                  [
                    { id: 'normal' as VisitPacingMode, label: 'Normal (20–35s)' },
                    { id: 'safe' as VisitPacingMode, label: 'Safe Slow (+6s)' },
                  ]
                ).map((item) => (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => setDraft((p) => ({ ...p, visitPacing: item.id }))}
                    className={`min-h-[40px] rounded-xl border px-2 py-2 text-xs font-semibold transition-all ${
                      draft.visitPacing === item.id
                        ? 'border-[#FFB800]/65 bg-[#FFB800]/20 text-[#FFD166]'
                        : 'border-white/10 bg-[#050817]/75 text-slate-300 hover:border-white/25'
                    }`}
                  >
                    {item.label}
                  </button>
                ))}
              </div>
            </div>
          </div>

          <div className="flex justify-end pt-1">
            <button
              type="button"
              disabled={savingUser || !hasUserChanges}
              onClick={() => void handleSaveUser()}
              className="neon-btn-primary flex min-h-[42px] items-center gap-2 rounded-xl px-5 py-2 text-xs font-bold disabled:opacity-45"
            >
              <Save className="h-4 w-4" />
              <span>{savingUser ? 'Saving...' : 'Save Traffic Settings'}</span>
            </button>
          </div>
        </section>
      )}

      {/* TAB 2: AUTO-PILOT */}
      {activeTab === 'autopilot' && (
        <section className="neon-prism-panel space-y-4 rounded-3xl p-5 sm:p-6">
          <div>
            <h2 className="font-display text-base font-bold text-white">Auto-Pilot Controls</h2>
            <p className="mt-0.5 text-xs text-slate-400">
              Automate link protection, Smartlink publishing, and slow-link skipping.
            </p>
          </div>

          <ToggleRow
            title="Auto-Pause My Links on Low Credits"
            description="Temporarily hide your published links from the community pool when your visit credits reach or fall below the minimum threshold."
            checked={draft.pauseLinksWhenLowCredits}
            accent="amber"
            onChange={(val) => setDraft((p) => ({ ...p, pauseLinksWhenLowCredits: val }))}
          />

          {draft.pauseLinksWhenLowCredits && (
            <div className="rounded-2xl border border-[#FFB800]/30 bg-[#FFB800]/10 p-4">
              <label className="block text-xs font-semibold text-[#FFD166]">
                Minimum Credits Threshold to Keep Links Live
              </label>
              <div className="mt-2 flex items-center gap-3">
                <input
                  type="number"
                  min={0}
                  max={500}
                  value={draft.minCreditsToKeepLive}
                  onChange={(e) =>
                    setDraft((p) => ({
                      ...p,
                      minCreditsToKeepLive: Math.max(0, Math.min(500, Number(e.target.value) || 0)),
                    }))
                  }
                  className="font-mono-num min-h-[40px] w-32 rounded-xl border border-white/15 bg-[#050817] px-3 text-sm font-bold text-white focus:border-[#FFB800] focus:outline-none"
                />
                <span className="text-xs text-slate-300">
                  Links pause automatically when credits ≤ {draft.minCreditsToKeepLive}.
                </span>
              </div>
            </div>
          )}

          <ToggleRow
            title="Auto-Skip Slow or Failing Links"
            description="Automatically advance the queue if a target link responds slowly during batch verification."
            checked={draft.autoSkipSlowLinks}
            accent="cyan"
            onChange={(val) => setDraft((p) => ({ ...p, autoSkipSlowLinks: val }))}
          />

          <ToggleRow
            title="Auto-Publish Synced Adsterra Smartlinks"
            description="Automatically share newly synced Adsterra Smartlinks to the mutual community exchange ring."
            checked={draft.autoPublishSmartlinks}
            accent="green"
            onChange={(val) => setDraft((p) => ({ ...p, autoPublishSmartlinks: val }))}
          />

          {onToggleKeepScreenOn && (
            <ToggleRow
              title="Keep Mobile Screen Awake (Prevent Screen Lock)"
              description="Uses browser Screen Wake Lock so your phone display does not lock or dim out while working inside the app."
              checked={keepScreenOn}
              accent="amber"
              onChange={(val) => onToggleKeepScreenOn(val)}
            />
          )}

          <div className="flex justify-end pt-1">
            <button
              type="button"
              disabled={savingUser || !hasUserChanges}
              onClick={() => void handleSaveUser()}
              className="neon-btn-primary flex min-h-[42px] items-center gap-2 rounded-xl px-5 py-2 text-xs font-bold disabled:opacity-45"
            >
              <Save className="h-4 w-4" />
              <span>{savingUser ? 'Saving...' : 'Save Auto-Pilot'}</span>
            </button>
          </div>
        </section>
      )}

      {/* TAB 3: PRIVACY & DATA VAULT */}
      {activeTab === 'privacy' && (
        <section className="neon-prism-panel space-y-5 rounded-3xl p-5 sm:p-6">
          <div>
            <h2 className="font-display text-base font-bold text-white">Privacy &amp; Data Vault</h2>
            <p className="mt-0.5 text-xs text-slate-400">
              Control public visibility, download CSV reports, or manage account security.
            </p>
          </div>

          <ToggleRow
            title="Anonymous Mode on Leaderboard &amp; Community"
            description="Hide your display name, @handle, and avatar from other members on Leaderboard and Member Discovery (your stats still rank normally)."
            checked={draft.anonymousLeaderboard}
            accent="purple"
            onChange={(val) => {
              const next = { ...draft, anonymousLeaderboard: val };
              setDraft(next);
            }}
          />

          {hasUserChanges && (
            <div className="flex justify-end">
              <button
                type="button"
                disabled={savingUser}
                onClick={() => void handleSaveUser()}
                className="neon-btn-primary flex min-h-[40px] items-center gap-2 rounded-xl px-4 py-2 text-xs font-bold disabled:opacity-45"
              >
                <UserCheck className="h-4 w-4" />
                <span>{savingUser ? 'Saving...' : 'Save Privacy Setting'}</span>
              </button>
            </div>
          )}

          {/* CSV Data Exports */}
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <button
              type="button"
              onClick={handleExportVisitCsv}
              className="flex min-h-[54px] items-center justify-between gap-3 rounded-2xl border border-[#00F5FF]/35 bg-[#00F5FF]/10 px-4 py-3 text-left transition-all hover:border-[#00F5FF]/65 hover:bg-[#00F5FF]/18"
            >
              <div>
                <p className="text-xs font-bold text-white">Export Visit History CSV</p>
                <p className="text-[11px] text-slate-400">{myLinkVisits.length} visit records</p>
              </div>
              <Download className="h-4 w-4 shrink-0 text-[#00F5FF]" />
            </button>

            <button
              type="button"
              onClick={handleExportActivityCsv}
              className="flex min-h-[54px] items-center justify-between gap-3 rounded-2xl border border-[#00FF87]/35 bg-[#00FF87]/10 px-4 py-3 text-left transition-all hover:border-[#00FF87]/65 hover:bg-[#00FF87]/18"
            >
              <div>
                <p className="text-xs font-bold text-white">Export Activity Ledger CSV</p>
                <p className="text-[11px] text-slate-400">{activities.length} ledger events</p>
              </div>
              <Download className="h-4 w-4 shrink-0 text-[#00FF87]" />
            </button>
          </div>

          {/* Account Security Actions */}
          <div className="grid grid-cols-1 gap-3 border-t border-white/10 pt-4 sm:grid-cols-3">
            <button
              type="button"
              disabled={sendingReset}
              onClick={() => void handlePasswordReset()}
              className="flex min-h-[46px] items-center justify-center gap-2 rounded-xl border border-[#B84DFF]/40 bg-[#B84DFF]/15 px-3 py-2 text-xs font-semibold text-purple-100 hover:bg-[#B84DFF]/25 disabled:opacity-50"
            >
              <KeyRound className="h-4 w-4 text-[#C084FC]" />
              <span>{sendingReset ? 'Sending...' : 'Reset Password'}</span>
            </button>

            <button
              type="button"
              onClick={() => {
                onResetLocalPrefs();
                setStatusBanner({
                  type: 'success',
                  message: 'Local queue skips, notifications & UI cache cleared.',
                });
              }}
              className="flex min-h-[46px] items-center justify-center gap-2 rounded-xl border border-white/15 bg-white/5 px-3 py-2 text-xs font-semibold text-slate-200 hover:border-white/30"
            >
              <RotateCcw className="h-4 w-4 text-[#00F5FF]" />
              <span>Reset Local Queue</span>
            </button>

            <button
              type="button"
              onClick={() => void onLogout()}
              className="flex min-h-[46px] items-center justify-center gap-2 rounded-xl border border-[#FF4D6D]/45 bg-[#FF4D6D]/15 px-3 py-2 text-xs font-semibold text-rose-200 hover:bg-[#FF4D6D]/25"
            >
              <LogOut className="h-4 w-4" />
              <span>Sign Out</span>
            </button>
          </div>
        </section>
      )}

      {/* TAB 4: GOALS & ALERTS */}
      {activeTab === 'goals' && (
        <section className="neon-prism-panel space-y-5 rounded-3xl p-5 sm:p-6">
          <div>
            <h2 className="font-display text-base font-bold text-white">Revenue Goals &amp; Alerts</h2>
            <p className="mt-0.5 text-xs text-slate-400">
              Set daily Adsterra USD targets and alert thresholds shown on your Stats &amp; Dashboard.
            </p>
          </div>

          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <div className="rounded-2xl border border-[#00FF87]/25 bg-[#050817]/75 p-4">
              <label className="flex items-center gap-1.5 text-xs font-semibold text-[#00FF87]">
                <Sparkles className="h-3.5 w-3.5" />
                <span>Daily Revenue Goal (USD)</span>
              </label>
              <input
                type="number"
                step="0.5"
                min={0.1}
                max={1000}
                value={draft.dailyGoalUsd}
                onChange={(e) =>
                  setDraft((p) => ({
                    ...p,
                    dailyGoalUsd: Math.max(0.1, Math.min(1000, Number(e.target.value) || 0.1)),
                  }))
                }
                className="font-mono-num mt-2 min-h-[42px] w-full rounded-xl border border-white/15 bg-[#070B20] px-3 text-sm font-bold text-white focus:border-[#00FF87] focus:outline-none"
              />
              <p className="mt-1.5 text-[11px] text-slate-400">
                Tracks daily progress bar inside Adsterra Stats.
              </p>
            </div>

            <div className="rounded-2xl border border-[#FFB800]/25 bg-[#050817]/75 p-4">
              <label className="flex items-center gap-1.5 text-xs font-semibold text-[#FFD166]">
                <Bell className="h-3.5 w-3.5" />
                <span>Low CPM Warning Threshold (USD)</span>
              </label>
              <input
                type="number"
                step="0.05"
                min={0.01}
                max={100}
                value={draft.lowCpmWarningUsd}
                onChange={(e) =>
                  setDraft((p) => ({
                    ...p,
                    lowCpmWarningUsd: Math.max(0.01, Math.min(100, Number(e.target.value) || 0.01)),
                  }))
                }
                className="font-mono-num mt-2 min-h-[42px] w-full rounded-xl border border-white/15 bg-[#070B20] px-3 text-sm font-bold text-white focus:border-[#FFB800] focus:outline-none"
              />
              <p className="mt-1.5 text-[11px] text-slate-400">
                Flags Stats when live eCPM drops under ${draft.lowCpmWarningUsd.toFixed(2)}.
              </p>
            </div>
          </div>

          <div className="space-y-3">
            <ToggleRow
              title="Low Credits Alert"
              description="Highlight when your visit credits balance runs low."
              checked={draft.alertLowCredits}
              accent="amber"
              onChange={(val) => setDraft((p) => ({ ...p, alertLowCredits: val }))}
            />
            <ToggleRow
              title="Multi (5) Expiry Reminder"
              description="Show renewal reminders 3 days before your Multi (5) subscription expires."
              checked={draft.alertMulti5Expiry}
              accent="cyan"
              onChange={(val) => setDraft((p) => ({ ...p, alertMulti5Expiry: val }))}
            />
            <ToggleRow
              title="Payment Review Updates"
              description="Notify inside the app when admin approves or rejects your manual payment request."
              checked={draft.alertPaymentUpdates}
              accent="green"
              onChange={(val) => setDraft((p) => ({ ...p, alertPaymentUpdates: val }))}
            />
          </div>

          <div className="flex justify-end pt-1">
            <button
              type="button"
              disabled={savingUser || !hasUserChanges}
              onClick={() => void handleSaveUser()}
              className="neon-btn-primary flex min-h-[42px] items-center gap-2 rounded-xl px-5 py-2 text-xs font-bold disabled:opacity-45"
            >
              <Save className="h-4 w-4" />
              <span>{savingUser ? 'Saving...' : 'Save Goals & Alerts'}</span>
            </button>
          </div>
        </section>
      )}

      {/* TAB 5: ADMIN RULES (Admin only, ZERO payment auto-approve) */}
      {activeTab === 'admin' && isAdmin && (
        <section className="neon-prism-panel space-y-5 rounded-3xl p-5 sm:p-6">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <h2 className="font-display text-base font-bold text-white">Platform Admin Rules</h2>
              <p className="mt-0.5 text-xs text-slate-400">
                Global platform moderation, rewards, blocked domains, and maintenance controls.
              </p>
            </div>
            <button
              type="button"
              onClick={onOpenAdminPanel}
              className="flex min-h-[38px] items-center gap-1.5 rounded-xl border border-[#FF2E93]/50 bg-[#FF2E93]/15 px-3.5 py-1.5 text-xs font-bold text-[#FF9AD0] hover:bg-[#FF2E93]/25"
            >
              <ShieldCheck className="h-4 w-4" />
              <span>Open Admin Panel</span>
            </button>
          </div>

          {/* Locked Security Guardrail Banner */}
          <div className="rounded-2xl border border-[#00FF87]/45 bg-[#00FF87]/10 p-4">
            <div className="flex items-start gap-3">
              <Lock className="mt-0.5 h-5 w-5 shrink-0 text-[#00FF87]" />
              <div>
                <p className="text-xs font-bold text-[#00FF87]">
                  Paid Purchases Always Require Manual Admin Approval (Locked)
                </p>
                <p className="mt-1 text-xs text-slate-200">
                  Multi (5) subscriptions (50 BDT) and Credit Packs (100 / 200 Credits) can never be
                  auto-approved. Every TxID and payment screenshot must be verified manually by an
                  admin inside the Admin Panel before activation.
                </p>
              </div>
            </div>
          </div>

          <ToggleRow
            title="Website Moderation Queue Required"
            description="Require admin approval before new community Website links appear in the exchange ring (does not affect payments)."
            checked={adminDraft.websiteModerationRequired}
            accent="cyan"
            onChange={(val) => setAdminDraft((p) => ({ ...p, websiteModerationRequired: val }))}
          />

          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <div className="rounded-2xl border border-white/10 bg-[#050817]/75 p-4">
              <label className="block text-xs font-semibold text-[#00FF87]">
                Referral Bonus Credits (1–500)
              </label>
              <input
                type="number"
                min={1}
                max={500}
                value={adminDraft.referralBonusCredits}
                onChange={(e) =>
                  setAdminDraft((p) => ({
                    ...p,
                    referralBonusCredits: Math.max(1, Math.min(500, Number(e.target.value) || 50)),
                  }))
                }
                className="font-mono-num mt-2 min-h-[40px] w-full rounded-xl border border-white/15 bg-[#070B20] px-3 text-sm font-bold text-white focus:border-[#00FF87] focus:outline-none"
              />
            </div>

            <div className="rounded-2xl border border-white/10 bg-[#050817]/75 p-4">
              <label className="block text-xs font-semibold text-[#00F5FF]">
                Points Per Verified Visit (1–35)
              </label>
              <input
                type="number"
                min={1}
                max={35}
                value={adminDraft.pointsPerVisit}
                onChange={(e) =>
                  setAdminDraft((p) => ({
                    ...p,
                    pointsPerVisit: Math.max(1, Math.min(35, Number(e.target.value) || 10)),
                  }))
                }
                className="font-mono-num mt-2 min-h-[40px] w-full rounded-xl border border-white/15 bg-[#070B20] px-3 text-sm font-bold text-white focus:border-[#00F5FF] focus:outline-none"
              />
            </div>
          </div>

          <div className="space-y-2 rounded-2xl border border-white/10 bg-[#050817]/75 p-4">
            <label className="block text-xs font-semibold text-[#FF9AD0]">
              Blocked Domains (comma or newline separated)
            </label>
            <textarea
              rows={3}
              value={blockedDomainsText}
              onChange={(e) => setBlockedDomainsText(e.target.value)}
              placeholder="spam-site.com, fake-domain.xyz"
              className="w-full rounded-xl border border-white/15 bg-[#070B20] p-3 text-xs text-white placeholder:text-slate-500 focus:border-[#FF2E93] focus:outline-none"
            />
          </div>

          <ToggleRow
            title="Maintenance Banner Mode"
            description="Display a platform-wide maintenance notice banner to signed-in users."
            checked={adminDraft.maintenanceMode}
            accent="amber"
            onChange={(val) => setAdminDraft((p) => ({ ...p, maintenanceMode: val }))}
          />

          {adminDraft.maintenanceMode && (
            <div className="rounded-2xl border border-[#FFB800]/35 bg-[#FFB800]/10 p-4">
              <label className="flex items-center gap-1.5 text-xs font-semibold text-[#FFD166]">
                <Wrench className="h-3.5 w-3.5" />
                <span>Maintenance Notice Message</span>
              </label>
              <input
                type="text"
                maxLength={240}
                value={adminDraft.maintenanceMessage}
                onChange={(e) => setAdminDraft((p) => ({ ...p, maintenanceMessage: e.target.value }))}
                placeholder="Scheduled server upgrade in progress..."
                className="mt-2 min-h-[40px] w-full rounded-xl border border-white/15 bg-[#050817] px-3 text-xs text-white placeholder:text-slate-500 focus:border-[#FFB800] focus:outline-none"
              />
            </div>
          )}

          <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
            <button
              type="button"
              onClick={() => {
                setAdminDraft(DEFAULT_ADMIN_SYSTEM_SETTINGS);
                setBlockedDomainsText('');
              }}
              className="flex min-h-[40px] items-center gap-1.5 rounded-xl border border-white/15 bg-white/5 px-3 py-1.5 text-xs font-semibold text-slate-300 hover:text-white"
            >
              <RotateCcw className="h-3.5 w-3.5" />
              <span>Reset Admin Defaults</span>
            </button>

            <button
              type="button"
              disabled={savingAdmin}
              onClick={() => void handleSaveAdmin()}
              className="neon-btn-primary flex min-h-[42px] items-center gap-2 rounded-xl px-5 py-2 text-xs font-bold disabled:opacity-45"
            >
              <Save className="h-4 w-4" />
              <span>{savingAdmin ? 'Saving...' : 'Save Platform Rules'}</span>
            </button>
          </div>
        </section>
      )}
    </div>
  );
};
