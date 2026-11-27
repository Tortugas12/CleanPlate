'use client';

import React, { useState } from 'react';
import { useRouter } from 'next/navigation';
import { UtensilsCrossed } from 'lucide-react';
import { Button, Card, ErrorBanner } from '@/components/ui';

type AuthMode = 'login' | 'register-create' | 'register-join';

export default function LoginPage() {
  const router = useRouter();
  const [mode, setMode] = useState<AuthMode>('login');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [displayName, setDisplayName] = useState('');
  const [householdName, setHouseholdName] = useState('');
  const [inviteCode, setInviteCode] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    setSubmitting(true);

    try {
      const endpoint = mode === 'login' ? '/api/auth/login' : '/api/auth/register';
      const payload =
        mode === 'login'
          ? { email, password }
          : {
              email,
              password,
              displayName,
              mode: mode === 'register-join' ? 'join' : 'create',
              householdName: mode === 'register-create' ? householdName : undefined,
              inviteCode:
                mode === 'register-join' ? inviteCode.trim().toUpperCase() : undefined,
            };

      const res = await fetch(endpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });

      const data = (await res.json()) as { error?: string };
      if (!res.ok) {
        setError(data.error || 'Authentication failed');
        setSubmitting(false);
        return;
      }

      router.push('/');
      router.refresh();
    } catch {
      setError('Could not reach the CleanPlate server. Check your network connection.');
      setSubmitting(false);
    }
  }

  return (
    <div className="min-h-screen flex items-center justify-center px-4 py-10">
      <div className="w-full max-w-md space-y-6">
        <div className="text-center space-y-2">
          <div className="w-14 h-14 rounded-2xl cp-accent-bg flex items-center justify-center mx-auto shadow-sm">
            <UtensilsCrossed className="w-7 h-7" />
          </div>
          <h1 className="text-3xl font-extrabold tracking-tight cp-ink">
            CleanPlate
          </h1>
          <p className="text-base cp-ink-muted">
            Zero-fluff recipes, pantry, and groceries for your household.
          </p>
        </div>

        <Card className="space-y-5">
          {/* Mode Switcher */}
          <div className="grid grid-cols-3 gap-1.5 p-1 rounded-xl cp-surface-muted">
            {(
              [
                { id: 'login', label: 'Sign In' },
                { id: 'register-create', label: 'New Kitchen' },
                { id: 'register-join', label: 'Join Code' },
              ] as const
            ).map((tab) => (
              <button
                key={tab.id}
                type="button"
                onClick={() => {
                  setMode(tab.id);
                  setError(null);
                }}
                className={`min-h-[42px] rounded-lg text-sm font-semibold transition-colors cursor-pointer ${
                  mode === tab.id
                    ? 'cp-surface cp-ink shadow-2xs'
                    : 'cp-ink-muted hover:cp-ink'
                }`}
              >
                {tab.label}
              </button>
            ))}
          </div>

          {error ? (
            <ErrorBanner message={error} onDismiss={() => setError(null)} />
          ) : null}

          <form onSubmit={handleSubmit} className="space-y-4">
            {mode !== 'login' ? (
              <div className="space-y-1.5">
                <label className="block text-sm font-semibold cp-ink" htmlFor="displayName">
                  Your Name
                </label>
                <input
                  id="displayName"
                  type="text"
                  required
                  value={displayName}
                  onChange={(e) => setDisplayName(e.target.value)}
                  placeholder="Alex"
                  className="w-full min-h-[48px] px-3.5 rounded-xl border cp-border cp-surface cp-ink text-base"
                />
              </div>
            ) : null}

            <div className="space-y-1.5">
              <label className="block text-sm font-semibold cp-ink" htmlFor="email">
                Email
              </label>
              <input
                id="email"
                type="email"
                required
                autoComplete="email"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                placeholder="alex@home.local"
                className="w-full min-h-[48px] px-3.5 rounded-xl border cp-border cp-surface cp-ink text-base"
              />
            </div>

            <div className="space-y-1.5">
              <label className="block text-sm font-semibold cp-ink" htmlFor="password">
                Password
              </label>
              <input
                id="password"
                type="password"
                required
                minLength={mode === 'login' ? 1 : 8}
                autoComplete={mode === 'login' ? 'current-password' : 'new-password'}
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                placeholder={mode === 'login' ? '••••••••' : 'At least 8 characters'}
                className="w-full min-h-[48px] px-3.5 rounded-xl border cp-border cp-surface cp-ink text-base"
              />
            </div>

            {mode === 'register-create' ? (
              <div className="space-y-1.5">
                <label className="block text-sm font-semibold cp-ink" htmlFor="householdName">
                  Household Name
                </label>
                <input
                  id="householdName"
                  type="text"
                  value={householdName}
                  onChange={(e) => setHouseholdName(e.target.value)}
                  placeholder="The Rivera Kitchen"
                  className="w-full min-h-[48px] px-3.5 rounded-xl border cp-border cp-surface cp-ink text-base"
                />
              </div>
            ) : null}

            {mode === 'register-join' ? (
              <div className="space-y-1.5">
                <label className="block text-sm font-semibold cp-ink" htmlFor="inviteCode">
                  6-Character Household Invite Code
                </label>
                <input
                  id="inviteCode"
                  type="text"
                  required
                  maxLength={6}
                  value={inviteCode}
                  onChange={(e) => setInviteCode(e.target.value.toUpperCase())}
                  placeholder="ABC234"
                  className="w-full min-h-[48px] px-3.5 rounded-xl border cp-border cp-surface cp-ink text-lg font-mono tracking-widest uppercase"
                />
              </div>
            ) : null}

            <Button
              type="submit"
              disabled={submitting}
              className="w-full"
              size="lg"
            >
              {submitting
                ? 'Please wait…'
                : mode === 'login'
                  ? 'Sign In'
                  : mode === 'register-create'
                    ? 'Create Household & Start'
                    : 'Join Household'}
            </Button>
          </form>
        </Card>
      </div>
    </div>
  );
}
