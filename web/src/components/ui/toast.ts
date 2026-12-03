export type ToastTone = 'success' | 'error';

export interface ToastPayload {
  message: string;
  tone: ToastTone;
}

const recentNotifications = new Map<string, number>();

/** Notify the app-wide toast viewport without coupling features to its state. */
export function showToast(message: string, tone: ToastTone): void {
  if (typeof window === 'undefined' || !message.trim()) return;
  const normalized = message.trim();
  const key = tone + ':' + normalized;
  const now = Date.now();
  if (now - (recentNotifications.get(key) || 0) < 500) return;
  recentNotifications.set(key, now);
  window.dispatchEvent(new CustomEvent<ToastPayload>('aa-toast', {
    detail: { message: normalized, tone },
  }));
}
