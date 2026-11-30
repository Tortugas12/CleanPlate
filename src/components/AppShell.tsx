'use client';

import React, { useCallback, useEffect, useState } from 'react';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import {
  BookOpen,
  CalendarDays,
  Compass,
  Link2,
  PackageCheck,
  Settings,
  ShoppingCart,
  UtensilsCrossed,
  WifiOff,
} from 'lucide-react';
import { useHouseholdSync } from '@/hooks/useHouseholdSync';

const NAV_ITEMS = [
  { href: '/', label: 'Recipes', icon: BookOpen, mobile: true },
  { href: '/discover', label: 'Discover', icon: Compass, mobile: true },
  { href: '/pantry', label: 'Pantry', icon: PackageCheck, mobile: true },
  { href: '/meal-plan', label: 'Meal Plan', icon: CalendarDays, mobile: true },
  { href: '/groceries', label: 'Groceries', icon: ShoppingCart, mobile: true },
  { href: '/import', label: 'Import Link', icon: Link2, mobile: false },
  { href: '/settings', label: 'Settings', icon: Settings, mobile: false },
];

interface QueueCounts {
  ready: number;
  active: number;
}

export function AppShell({ children }: { children: React.ReactNode }) {
  const pathname = usePathname();
  const [offline, setOffline] = useState(false);
  const [queueCounts, setQueueCounts] = useState<QueueCounts>({
    ready: 0,
    active: 0,
  });

  // Full-bleed routes that render their own distraction-free chrome
  const isBareRoute =
    pathname === '/login' || /^\/recipes\/[^/]+\/cook$/.test(pathname);

  const refreshQueueCounts = useCallback(async () => {
    if (isBareRoute) return;
    try {
      const res = await fetch('/api/extract/jobs', { cache: 'no-store' });
      if (!res.ok) return;
      const data = (await res.json()) as {
        jobs?: Array<{ status: string }>;
      };
      const jobs = data.jobs ?? [];
      let ready = 0;
      let active = 0;
      for (const job of jobs) {
        if (job.status === 'completed') ready += 1;
        else if (job.status === 'running' || job.status === 'queued') active += 1;
      }
      setQueueCounts({ ready, active });
    } catch {
      // ignore offline / transient errors
    }
  }, [isBareRoute]);

  useHouseholdSync(['extract_job_updated'], () => {
    void refreshQueueCounts();
  });

  useEffect(() => {
    const updateOnline = () => setOffline(!navigator.onLine);
    updateOnline();
    window.addEventListener('online', updateOnline);
    window.addEventListener('offline', updateOnline);

    if ('serviceWorker' in navigator) {
      navigator.serviceWorker.register('/sw.js').catch(() => {
        // SW registration may be unavailable in non-HTTPS LAN dev; degrade gracefully
      });
    }

    return () => {
      window.removeEventListener('online', updateOnline);
      window.removeEventListener('offline', updateOnline);
    };
  }, []);

  useEffect(() => {
    if (isBareRoute) return;

    const timer = window.setTimeout(() => {
      void refreshQueueCounts();
    }, 0);

    const onVisibility = () => {
      if (document.visibilityState === 'visible') {
        void refreshQueueCounts();
      }
    };
    document.addEventListener('visibilitychange', onVisibility);

    return () => {
      window.clearTimeout(timer);
      document.removeEventListener('visibilitychange', onVisibility);
    };
  }, [isBareRoute, pathname, refreshQueueCounts]);

  if (isBareRoute) {
    return (
      <div className="min-h-screen cp-canvas cp-ink">
        {offline ? (
          <div className="sticky top-0 z-40 bg-amber-600 text-white text-sm font-semibold py-2 px-4 flex items-center justify-center gap-2">
            <WifiOff className="w-4 h-4" />
            Offline — showing cached data
          </div>
        ) : null}
        {children}
      </div>
    );
  }

  return (
    <div className="min-h-screen cp-canvas cp-ink flex flex-col md:flex-row">
      {/* Desktop Left Sidebar (>= 768px) */}
      <aside className="hidden md:flex md:flex-col md:w-60 md:fixed md:inset-y-0 cp-surface border-r cp-border z-30">
        <div className="flex items-center gap-2.5 px-5 h-16 border-b cp-border">
          <div className="w-9 h-9 rounded-xl cp-accent-bg flex items-center justify-center shrink-0">
            <UtensilsCrossed className="w-5 h-5" />
          </div>
          <span className="text-xl font-extrabold tracking-tight cp-ink">
            CleanPlate
          </span>
        </div>

        <nav className="flex-1 p-3 space-y-1" aria-label="Main navigation">
          {NAV_ITEMS.map((item) => {
            const Icon = item.icon;
            const active =
              item.href === '/'
                ? pathname === '/' || pathname.startsWith('/recipes')
                : pathname.startsWith(item.href);
            const isImport = item.href === '/import';
            return (
              <Link
                key={item.href}
                href={item.href}
                className={`flex items-center justify-between gap-3 px-3.5 min-h-[48px] rounded-xl text-base font-semibold transition-colors ${
                  active
                    ? 'cp-accent-soft'
                    : 'cp-ink hover:bg-[var(--cp-surface-muted)]'
                }`}
              >
                <span className="flex items-center gap-3 min-w-0">
                  <Icon className="w-5 h-5 shrink-0" />
                  <span className="truncate">{item.label}</span>
                </span>
                {isImport && queueCounts.ready > 0 ? (
                  <span
                    aria-label={`${queueCounts.ready} recipe${queueCounts.ready === 1 ? '' : 's'} ready to review`}
                    className="min-w-[22px] h-[22px] px-1.5 rounded-full cp-accent-bg text-xs font-bold flex items-center justify-center tabular-nums shrink-0"
                  >
                    {queueCounts.ready}
                  </span>
                ) : isImport && queueCounts.active > 0 ? (
                  <span
                    aria-label={`${queueCounts.active} import${queueCounts.active === 1 ? '' : 's'} in progress`}
                    className="w-2.5 h-2.5 rounded-full bg-[var(--cp-accent)] animate-pulse shrink-0"
                  />
                ) : null}
              </Link>
            );
          })}
        </nav>

        <div className="p-4 border-t cp-border text-xs cp-ink-muted">
          Self-Hosted Household Kitchen
        </div>
      </aside>

      {/* Mobile Top Header (< 768px) */}
      <header className="md:hidden sticky top-0 z-30 cp-surface border-b cp-border px-4 h-14 flex items-center justify-between">
        <Link href="/" className="flex items-center gap-2">
          <div className="w-8 h-8 rounded-lg cp-accent-bg flex items-center justify-center">
            <UtensilsCrossed className="w-4 h-4" />
          </div>
          <span className="text-lg font-extrabold tracking-tight">CleanPlate</span>
        </Link>
        <div className="flex items-center gap-1">
          <Link
            href="/import"
            aria-label="Import recipe link"
            className="relative min-w-[44px] min-h-[44px] flex items-center justify-center rounded-xl cp-accent-soft"
          >
            <Link2 className="w-5 h-5" />
            {queueCounts.ready > 0 ? (
              <span
                aria-label={`${queueCounts.ready} ready to review`}
                className="absolute -top-0.5 -right-0.5 min-w-[18px] h-[18px] px-1 rounded-full cp-accent-bg text-[10px] font-bold flex items-center justify-center tabular-nums shadow-sm"
              >
                {queueCounts.ready}
              </span>
            ) : queueCounts.active > 0 ? (
              <span
                aria-label={`${queueCounts.active} running`}
                className="absolute top-1.5 right-1.5 w-2.5 h-2.5 rounded-full bg-[var(--cp-accent)] animate-pulse"
              />
            ) : null}
          </Link>
          <Link
            href="/settings"
            aria-label="Settings"
            className="min-w-[44px] min-h-[44px] flex items-center justify-center rounded-xl hover:bg-[var(--cp-surface-muted)] cp-ink"
          >
            <Settings className="w-5 h-5" />
          </Link>
        </div>
      </header>

      {/* Main Content Area */}
      <div className="flex-1 md:pl-60 flex flex-col min-h-screen">
        {offline ? (
          <div className="sticky top-14 md:top-0 z-20 bg-amber-600 text-white text-sm font-semibold py-2 px-4 flex items-center justify-center gap-2">
            <WifiOff className="w-4 h-4" />
            Offline — showing cached data
          </div>
        ) : null}

        <main className="flex-1 w-full max-w-6xl mx-auto px-4 sm:px-6 lg:px-8 py-5 sm:py-7 pb-24 md:pb-10">
          {children}
        </main>
      </div>

      {/* Mobile Bottom Tab Bar (< 768px) */}
      <nav
        aria-label="Mobile navigation"
        className="md:hidden fixed bottom-0 inset-x-0 z-30 cp-surface border-t cp-border pb-safe"
      >
        <div className="grid grid-cols-5 h-16">
          {NAV_ITEMS.filter((i) => i.mobile).map((item) => {
            const Icon = item.icon;
            const active =
              item.href === '/'
                ? pathname === '/' || pathname.startsWith('/recipes')
                : pathname.startsWith(item.href);
            return (
              <Link
                key={item.href}
                href={item.href}
                className={`flex flex-col items-center justify-center gap-0.5 min-h-[44px] px-0.5 text-[11px] leading-tight font-semibold whitespace-nowrap ${
                  active ? 'cp-accent-text' : 'cp-ink-muted'
                }`}
              >
                <Icon className="w-5 h-5 shrink-0" />
                <span className="truncate max-w-full">{item.label}</span>
              </Link>
            );
          })}
        </div>
      </nav>
    </div>
  );
}
