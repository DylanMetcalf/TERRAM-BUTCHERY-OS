import { useEffect } from 'react';
import { api } from './api';

/**
 * Anonymous visit counting for the public pages. No cookies and nothing personal: the server keeps one
 * daily-changing anonymous key per visitor. Skipped for signed-in staff (their browser is flagged when they
 * use the portal), for "Do Not Track", and when the visitor blocks it.
 */
const STAFF_FLAG = 'terram:staff';
export function flagStaffBrowser() {
  try {
    localStorage.setItem(STAFF_FLAG, '1');
  } catch {
    /* ignore */
  }
}
function skip(): boolean {
  try {
    if (localStorage.getItem(STAFF_FLAG) === '1') return true;
  } catch {
    /* ignore */
  }
  return typeof navigator !== 'undefined' && (navigator.doNotTrack === '1' || (navigator as any).globalPrivacyControl === true);
}
export type TrackedPage = 'home' | 'order' | 'about' | 'faq' | 'account' | 'privacy' | 'order_page' | 'pay';
export function track(page: TrackedPage, started = false) {
  if (skip()) return;
  api.post('/api/public/hit', { page, started: started || undefined }).catch(() => undefined);
}
export function useTrackPage(page: TrackedPage) {
  useEffect(() => {
    track(page);
  }, [page]);
}
