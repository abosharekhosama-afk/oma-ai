/**
 * Stable key for a toast notification. Passing it as the antd
 * notification `key` makes an identical repeat replace the visible toast
 * instead of stacking another copy the user must close one by one.
 */
export function toastDedupeKey(message: string, tone: string): string {
  return `oma-toast:${tone}:${message}`;
}
