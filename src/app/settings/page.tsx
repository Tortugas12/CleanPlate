'use client';

import React, { useCallback, useEffect, useState } from 'react';
import { useRouter } from 'next/navigation';
import {
  Bell,
  BellOff,
  Check,
  Copy,
  Cpu,
  Database,
  LogOut,
  RefreshCw,
  Users,
} from 'lucide-react';
import { Button, Card, ErrorBanner, LoadingSkeleton } from '@/components/ui';
import { usePreferences } from '@/hooks/usePreferences';
import { usePushNotifications } from '@/hooks/usePushNotifications';
import type { TextScale, ThemePreference, UnitSystem } from '@/domain/types';

interface HouseholdInfo {
  id: string;
  name: string;
  inviteCode: string;
  members: Array<{
    id: string;
    displayName: string;
    email: string;
  }>;
}

interface HealthInfo {
  status: string;
  database: string;
  ollama: {
    reachable: boolean;
    model: string;
    modelAvailable: boolean;
  };
}

export default function SettingsPage() {
  const router = useRouter();
  const { prefs, updatePreferences } = usePreferences();
  const push = usePushNotifications();
  const [household, setHousehold] = useState<HouseholdInfo | null>(null);
  const [health, setHealth] = useState<HealthInfo | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const [joinCode, setJoinCode] = useState('');
  const [joining, setJoining] = useState(false);
  const [joinError, setJoinError] = useState<string | null>(null);

  const fetchSettingsData = useCallback(async () => {
    const [hhRes, healthRes] = await Promise.all([
      fetch('/api/household/info', { cache: 'no-store' }),
      fetch('/api/health', { cache: 'no-store' }),
    ]);

    if (hhRes.status === 401) {
      router.push('/login');
      return null;
    }
    if (!hhRes.ok) {
      throw new Error('Failed to load household details');
    }
    const hhData = (await hhRes.json()) as { household: HouseholdInfo };
    let healthData: HealthInfo | null = null;
    if (healthRes.ok || healthRes.status === 503) {
      healthData = (await healthRes.json()) as HealthInfo;
    }
    return { household: hhData.household, health: healthData };
  }, [router]);

  const loadData = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const result = await fetchSettingsData();
      if (result) {
        setHousehold(result.household);
        setHealth(result.health);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to load settings');
    } finally {
      setLoading(false);
    }
  }, [fetchSettingsData]);

  useEffect(() => {
    let active = true;
    fetchSettingsData()
      .then((result) => {
        if (!active || !result) return;
        setHousehold(result.household);
        setHealth(result.health);
        setLoading(false);
      })
      .catch((err: unknown) => {
        if (!active) return;
        setError(err instanceof Error ? err.message : 'Unable to load settings');
        setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [fetchSettingsData]);

  async function copyInviteCode() {
    if (!household) return;
    try {
      await navigator.clipboard.writeText(household.inviteCode);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      // Clipboard API may be blocked on non-HTTPS LAN
    }
  }

  async function handleJoinHousehold(e: React.FormEvent) {
    e.preventDefault();
    setJoinError(null);
    setJoining(true);
    try {
      const res = await fetch('/api/household/join', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ inviteCode: joinCode.trim().toUpperCase() }),
      });
      const data = (await res.json()) as { error?: string };
      if (!res.ok) {
        setJoinError(data.error || 'Could not join household');
        return;
      }
      setJoinCode('');
      await loadData();
    } catch {
      setJoinError('Network error while switching household');
    } finally {
      setJoining(false);
    }
  }

  async function handleSignOut() {
    await fetch('/api/auth/logout', { method: 'POST' });
    router.push('/login');
    router.refresh();
  }

  return (
    <div className="space-y-6 max-w-3xl">
      <div className="flex items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl sm:text-3xl font-extrabold cp-ink">Settings</h1>
          <p className="text-sm sm:text-base cp-ink-muted">
            Household sync, kitchen display preferences, and local server health.
          </p>
        </div>
        <Button variant="secondary" size="sm" onClick={handleSignOut}>
          <LogOut className="w-4 h-4" />
          Sign Out
        </Button>
      </div>

      {error ? <ErrorBanner message={error} onRetry={loadData} /> : null}

      {loading ? (
        <LoadingSkeleton rows={3} />
      ) : (
        <>
          {/* Household Invite & Members */}
          {household ? (
            <Card className="space-y-4">
              <div className="flex items-center gap-2.5">
                <Users className="w-5 h-5 cp-accent-text" />
                <h2 className="text-lg font-bold cp-ink">{household.name}</h2>
              </div>

              <div className="p-4 rounded-xl cp-surface-muted flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                <div>
                  <p className="text-xs font-semibold uppercase tracking-wider cp-ink-muted">
                    Household Invite Code
                  </p>
                  <p className="text-2xl font-mono font-extrabold tracking-widest cp-ink mt-0.5">
                    {household.inviteCode}
                  </p>
                </div>
                <Button variant="secondary" onClick={copyInviteCode}>
                  {copied ? (
                    <>
                      <Check className="w-4 h-4" />
                      Copied
                    </>
                  ) : (
                    <>
                      <Copy className="w-4 h-4" />
                      Copy Code
                    </>
                  )}
                </Button>
              </div>

              <div>
                <p className="text-sm font-semibold cp-ink mb-2">
                  Members ({household.members.length})
                </p>
                <ul className="divide-y cp-border">
                  {household.members.map((m) => (
                    <li
                      key={m.id}
                      className="py-2 flex items-center justify-between text-sm"
                    >
                      <span className="font-semibold cp-ink">{m.displayName}</span>
                      <span className="cp-ink-muted">{m.email}</span>
                    </li>
                  ))}
                </ul>
              </div>

              <form
                onSubmit={handleJoinHousehold}
                className="pt-3 border-t cp-border space-y-2"
              >
                <label className="block text-sm font-semibold cp-ink" htmlFor="switchCode">
                  Switch to Another Household
                </label>
                <div className="flex flex-col sm:flex-row gap-2">
                  <input
                    id="switchCode"
                    type="text"
                    maxLength={6}
                    value={joinCode}
                    onChange={(e) => setJoinCode(e.target.value.toUpperCase())}
                    placeholder="Enter 6-char code"
                    className="flex-1 min-h-[48px] px-3.5 rounded-xl border cp-border cp-surface cp-ink font-mono uppercase tracking-widest"
                  />
                  <Button
                    type="submit"
                    variant="secondary"
                    disabled={joining || joinCode.trim().length !== 6}
                  >
                    {joining ? 'Joining…' : 'Join Household'}
                  </Button>
                </div>
                {joinError ? (
                  <p className="text-sm text-[#C62828] dark:text-[#ef5350] font-medium">
                    {joinError}
                  </p>
                ) : null}
              </form>
            </Card>
          ) : null}

          {/* Kitchen Display Preferences */}
          <Card className="space-y-5">
            <h2 className="text-lg font-bold cp-ink">Kitchen Display & Units</h2>

            <div className="space-y-2">
              <p className="text-sm font-semibold cp-ink">Theme</p>
              <div className="grid grid-cols-3 gap-2">
                {(['system', 'light', 'dark'] as ThemePreference[]).map((t) => (
                  <Button
                    key={t}
                    variant={prefs.theme === t ? 'primary' : 'secondary'}
                    onClick={() => updatePreferences({ theme: t })}
                    className="capitalize"
                  >
                    {t}
                  </Button>
                ))}
              </div>
            </div>

            <div className="space-y-2">
              <p className="text-sm font-semibold cp-ink">
                Cook Mode Default Text Size
              </p>
              <div className="grid grid-cols-4 gap-2">
                {(['S', 'M', 'L', 'XL'] as TextScale[]).map((s) => (
                  <Button
                    key={s}
                    variant={prefs.textScale === s ? 'primary' : 'secondary'}
                    onClick={() => updatePreferences({ textScale: s })}
                  >
                    {s}
                  </Button>
                ))}
              </div>
            </div>

            <div className="space-y-2">
              <p className="text-sm font-semibold cp-ink">Default Measurement System</p>
              <div className="grid grid-cols-2 gap-2">
                {(
                  [
                    { id: 'us', label: 'US (cups, oz, lb)' },
                    { id: 'metric', label: 'Metric (ml, g, kg)' },
                  ] as Array<{ id: UnitSystem; label: string }>
                ).map((u) => (
                  <Button
                    key={u.id}
                    variant={prefs.unitSystem === u.id ? 'primary' : 'secondary'}
                    onClick={() => updatePreferences({ unitSystem: u.id })}
                  >
                    {u.label}
                  </Button>
                ))}
              </div>
            </div>
          </Card>

          {/* Push Notifications */}
          <Card className="space-y-4">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              <div className="space-y-1">
                <h2 className="text-lg font-bold cp-ink flex items-center gap-2">
                  {push.subscribed ? (
                    <Bell className="w-5 h-5 cp-accent-text" />
                  ) : (
                    <BellOff className="w-5 h-5 cp-ink-muted" />
                  )}
                  Notifications
                </h2>
                <p className="text-sm cp-ink-muted">
                  Get lock-screen alerts when background recipe imports finish, even
                  if your phone screen is off.
                </p>
              </div>
              {push.supported && !push.needsIosHomeScreen ? (
                <Button
                  type="button"
                  variant={push.subscribed ? 'secondary' : 'primary'}
                  disabled={push.busy || push.permission === 'denied'}
                  onClick={() =>
                    void (push.subscribed ? push.disablePush() : push.enablePush())
                  }
                >
                  {push.busy
                    ? 'Updating…'
                    : push.subscribed
                      ? 'Disable Notifications'
                      : 'Enable Notifications'}
                </Button>
              ) : null}
            </div>

            {push.needsIosHomeScreen ? (
              <p className="text-sm cp-ink-muted p-3 rounded-xl cp-surface-muted border cp-border">
                On iPhone or iPad, tap <strong>Share → Add to Home Screen</strong>{' '}
                and open CleanPlate from your Home Screen to enable push
                notifications.
              </p>
            ) : !push.supported ? (
              <p className="text-sm cp-ink-muted">
                Push notifications require HTTPS (such as Tailscale HTTPS) and a
                supported browser.
              </p>
            ) : push.permission === 'denied' ? (
              <p className="text-sm text-[#C62828] dark:text-[#ef5350] font-medium">
                Notifications are blocked for this site. Re-enable them in your
                browser&apos;s site settings.
              </p>
            ) : push.subscribed ? (
              <p className="text-sm font-medium cp-ink-muted">
                Enabled on this device — tapping a notification opens the recipe
                directly for review.
              </p>
            ) : null}

            {push.error ? (
              <p className="text-sm text-[#C62828] dark:text-[#ef5350] font-medium">
                {push.error}
              </p>
            ) : null}
          </Card>

          {/* Local Self-Hosted Services Status */}
          <Card className="space-y-4">
            <div className="flex items-center justify-between">
              <h2 className="text-lg font-bold cp-ink">Local Services Status</h2>
              <Button variant="ghost" size="sm" onClick={loadData}>
                <RefreshCw className="w-4 h-4" />
                Refresh
              </Button>
            </div>

            <div className="grid sm:grid-cols-2 gap-3">
              <div className="p-4 rounded-xl cp-surface-muted flex items-start gap-3">
                <Database className="w-5 h-5 mt-0.5 cp-accent-text shrink-0" />
                <div>
                  <p className="font-semibold cp-ink">MariaDB Database</p>
                  <p className="text-sm cp-ink-muted">
                    {health?.database === 'connected'
                      ? 'Connected & healthy'
                      : 'Unreachable'}
                  </p>
                </div>
              </div>

              <div className="p-4 rounded-xl cp-surface-muted flex items-start gap-3">
                <Cpu className="w-5 h-5 mt-0.5 cp-accent-text shrink-0" />
                <div>
                  <p className="font-semibold cp-ink">Ollama Local AI</p>
                  <p className="text-sm cp-ink-muted">
                    {health?.ollama.reachable
                      ? health.ollama.modelAvailable
                        ? `Ready (${health.ollama.model})`
                        : `Connected — pull model "${health.ollama.model}"`
                      : `Offline (${health?.ollama.model || 'qwen2.5:1.5b'})`}
                  </p>
                </div>
              </div>
            </div>
          </Card>
        </>
      )}
    </div>
  );
}
