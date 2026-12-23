/**
 * Display label for a content tag. User-entered tags stay as written, but
 * system tags (seeded by services, e.g. deliverable handoff) and raw
 * status-like values are localized so programmatic codes never show raw.
 */
const SYSTEM_LABEL_KEYS: Record<string, string> = {
  'deliverable-handoff': 'content.label.deliverableHandoff',
  visible: 'status.enum.VISIBLE',
  hidden: 'status.enum.HIDDEN',
  blocked: 'status.enum.BLOCKED',
  scheduled: 'status.enum.SCHEDULED',
  failed: 'status.enum.FAILED',
};

export function contentLabel(t: (key: string) => string, label: string): string {
  const key = SYSTEM_LABEL_KEYS[label.trim().toLowerCase()];
  if (!key) return label;
  const value = t(key);
  return value && value !== key ? value : label;
}
