'use client';

import { useCallback, useEffect, useState } from 'react';

export interface UsePushNotificationsResult {
  supported: boolean;
  needsIosHomeScreen: boolean;
  permission: NotificationPermission;
  subscribed: boolean;
  busy: boolean;
  error: string | null;
  enablePush: () => Promise<boolean>;
  disablePush: () => Promise<boolean>;
}

function urlBase64ToUint8Array(base64String: string): Uint8Array<ArrayBuffer> {
  const padding = '='.repeat((4 - (base64String.length % 4)) % 4);
  const base64 = (base64String + padding).replace(/-/g, '+').replace(/_/g, '/');
  const rawData = window.atob(base64);
  const buffer = new ArrayBuffer(rawData.length);
  const outputArray = new Uint8Array(buffer);
  for (let i = 0; i < rawData.length; i += 1) {
    outputArray[i] = rawData.charCodeAt(i);
  }
  return outputArray;
}

function detectIosNonStandalone(): boolean {
  if (typeof window === 'undefined' || typeof navigator === 'undefined') {
    return false;
  }
  const ua = navigator.userAgent || '';
  const isIOS =
    /iPad|iPhone|iPod/.test(ua) ||
    (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
  if (!isIOS) return false;

  const isStandalone =
    window.matchMedia('(display-mode: standalone)').matches ||
    (navigator as Navigator & { standalone?: boolean }).standalone === true;
  return !isStandalone;
}

export function usePushNotifications(): UsePushNotificationsResult {
  const [supported, setSupported] = useState(false);
  const [needsIosHomeScreen, setNeedsIosHomeScreen] = useState(false);
  const [permission, setPermission] = useState<NotificationPermission>('default');
  const [subscribed, setSubscribed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (typeof window === 'undefined') return;

    let active = true;

    const init = async () => {
      const iosNonStandalone = detectIosNonStandalone();
      const isSupported =
        'serviceWorker' in navigator &&
        'PushManager' in window &&
        'Notification' in window;

      if (!active) return;
      setNeedsIosHomeScreen(iosNonStandalone);
      setSupported(isSupported);

      if (!isSupported) return;

      setPermission(Notification.permission);

      try {
        const reg = await navigator.serviceWorker.getRegistration('/sw.js');
        const sub = await (reg?.pushManager.getSubscription() ??
          Promise.resolve(null));
        if (active) {
          setSubscribed(Boolean(sub));
        }
      } catch {
        // ignore SW lookup errors on non-HTTPS dev origins
      }
    };

    const timer = window.setTimeout(() => {
      void init();
    }, 0);

    return () => {
      active = false;
      window.clearTimeout(timer);
    };
  }, []);

  const enablePush = useCallback(async (): Promise<boolean> => {
    if (!supported) return false;
    setBusy(true);
    setError(null);

    try {
      const reg = await navigator.serviceWorker.register('/sw.js');
      await navigator.serviceWorker.ready;

      const nextPermission = await Notification.requestPermission();
      setPermission(nextPermission);
      if (nextPermission !== 'granted') {
        if (nextPermission === 'denied') {
          setError(
            'Notifications are blocked in your browser settings. Enable them in site settings to receive alerts.',
          );
        }
        return false;
      }

      const keyRes = await fetch('/api/push/vapid-public-key', {
        cache: 'no-store',
      });
      if (!keyRes.ok) {
        throw new Error('Could not load push notification key from server.');
      }
      const { publicKey } = (await keyRes.json()) as { publicKey?: string };
      if (!publicKey) {
        throw new Error('Server returned an empty VAPID public key.');
      }

      let subscription = await reg.pushManager.getSubscription();
      if (!subscription) {
        subscription = await reg.pushManager.subscribe({
          userVisibleOnly: true,
          applicationServerKey: urlBase64ToUint8Array(publicKey),
        });
      }

      const json = subscription.toJSON();
      if (!json.endpoint || !json.keys?.p256dh || !json.keys?.auth) {
        throw new Error('Browser push subscription was missing required keys.');
      }

      const saveRes = await fetch('/api/push/subscribe', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          endpoint: json.endpoint,
          keys: {
            p256dh: json.keys.p256dh,
            auth: json.keys.auth,
          },
        }),
      });
      if (!saveRes.ok) {
        throw new Error('Failed to save push subscription on CleanPlate server.');
      }

      setSubscribed(true);
      return true;
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : 'Could not enable push notifications on this device.',
      );
      return false;
    } finally {
      setBusy(false);
    }
  }, [supported]);

  const disablePush = useCallback(async (): Promise<boolean> => {
    if (!supported) return false;
    setBusy(true);
    setError(null);

    try {
      const reg = await navigator.serviceWorker.getRegistration('/sw.js');
      const subscription = await reg?.pushManager.getSubscription();
      if (subscription) {
        await fetch('/api/push/subscribe', {
          method: 'DELETE',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ endpoint: subscription.endpoint }),
        }).catch(() => undefined);
        await subscription.unsubscribe();
      }
      setSubscribed(false);
      return true;
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : 'Could not disable push notifications.',
      );
      return false;
    } finally {
      setBusy(false);
    }
  }, [supported]);

  return {
    supported,
    needsIosHomeScreen,
    permission,
    subscribed,
    busy,
    error,
    enablePush,
    disablePush,
  };
}
