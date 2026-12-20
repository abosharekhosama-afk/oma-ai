'use client';

import { useEffect, useState } from 'react';
import { listAiSuggestions, type AiSuggestion } from '../../lib/ads-ai-api';
import { formatAdsNumber } from '../../lib/ads-api';
import { useLocale, useT } from '../../lib/use-locale';

/**
 * Non-blocking fetch of AI promotion suggestions keyed by post id, for the
 * "worth promoting" badge on content cards. Only fetches when `enabled`
 * (ads.manage members); any failure resolves to an empty map so content
 * surfaces never break or wait on the AI backend.
 */
export function useAiSuggestionMap(
  enabled: boolean,
  brandId?: string | null,
): Map<string, AiSuggestion> {
  const locale = useLocale();
  const [map, setMap] = useState<Map<string, AiSuggestion>>(new Map());
  useEffect(() => {
    if (!enabled) {
      setMap(new Map());
      return;
    }
    let cancelled = false;
    listAiSuggestions(brandId ?? undefined, locale)
      .then((suggestions) => {
        if (cancelled) return;
        const next = new Map<string, AiSuggestion>();
        for (const suggestion of suggestions) {
          if (suggestion.postId && !next.has(suggestion.postId)) {
            next.set(suggestion.postId, suggestion);
          }
        }
        setMap(next);
      })
      .catch(() => {
        if (!cancelled) setMap(new Map());
      });
    return () => {
      cancelled = true;
    };
  }, [enabled, brandId, locale]);
  return map;
}

export function AdsAiPromoteBadge({
  suggestion,
  onPromote,
  variant = 'button',
}: {
  suggestion: AiSuggestion;
  onPromote?: (suggestion: AiSuggestion) => void;
  /** 'static' for cards that are themselves buttons (calendar) — no nested interactive element. */
  variant?: 'button' | 'static';
}) {
  const t = useT();
  const locale = useLocale();
  const score =
    suggestion.score === null ? '—' : formatAdsNumber(Math.round(suggestion.score), locale);
  const label = t('ads.ai.badge.worthPromoting').replace('{score}', score);
  const title = t('ads.ai.badge.title').replace('{score}', score);
  if (variant === 'static' || !onPromote) {
    return (
      <span className="oma-ads-ai-badge" data-testid="ads-ai-promote-badge" title={title}>
        {label}
      </span>
    );
  }
  return (
    <button
      type="button"
      className="oma-ads-ai-badge"
      data-testid="ads-ai-promote-badge"
      title={title}
      onClick={(event) => {
        event.stopPropagation();
        onPromote(suggestion);
      }}
    >
      {label}
    </button>
  );
}
