import type { Metadata, Viewport } from 'next';
import { AppShell } from '@/components/AppShell';
import './globals.css';

export const metadata: Metadata = {
  title: 'CleanPlate — Self-Hosted Kitchen & Recipe Manager',
  description:
    'Distraction-free household recipe library, pantry tracker, cook mode, weekly meal plan, and live grocery list.',
  manifest: '/manifest.webmanifest',
  appleWebApp: {
    capable: true,
    statusBarStyle: 'default',
    title: 'CleanPlate',
  },
};

export const viewport: Viewport = {
  themeColor: '#D95D39',
  width: 'device-width',
  initialScale: 1,
};

const THEME_INIT_SCRIPT = `
(function() {
  try {
    var raw = localStorage.getItem('cleanplate_preferences_v1');
    var theme = raw ? (JSON.parse(raw).theme || 'system') : 'system';
    var isDark = theme === 'dark' || (theme === 'system' && window.matchMedia('(prefers-color-scheme: dark)').matches);
    if (isDark) document.documentElement.classList.add('dark');
  } catch (e) {}
})();
`;

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="en" suppressHydrationWarning>
      <head>
        <link rel="apple-touch-icon" href="/icons/apple-touch-icon.png" />
        <script dangerouslySetInnerHTML={{ __html: THEME_INIT_SCRIPT }} />
      </head>
      <body className="min-h-screen antialiased">
        <AppShell>{children}</AppShell>
      </body>
    </html>
  );
}
