'use client';
import { Button, Input } from '@oma/ui/controls';

import Link from 'next/link';
import { useEffect, useMemo, useRef, useState } from 'react';
import { usePathname, useRouter } from 'next/navigation';
import { Dialog } from '../ui/dialog';
import { useLocale, useT } from '../../lib/use-locale';
import {
  GLOBAL_SEARCH_TYPE_ORDER,
  globalSearch,
  type GlobalSearchResult,
} from '../../lib/search-api';
import { SHELL_NAV_SECTIONS } from './nav-config';
import { useCapabilities } from '../../lib/use-capabilities';

function navTestId(href: string) {
  return `demo-command-nav${href.split('/').join('-')}`;
}

type PaletteItem = {
  key: string;
  href: string;
  label: string;
  hint: string;
  testId?: string;
};

/**
 * Command palette (OMA-025): Ctrl/Cmd+K or the header search button opens a
 * single search across workspace entities (brands, posts, campaigns,
 * requests, tasks, media) plus the navigation entries. Arrow keys move,
 * Enter opens, Esc closes (handled by the dialog).
 */
export function CommandSearch({
  compact = false,
  hotkey = false,
  trigger = 'button',
}: {
  compact?: boolean;
  hotkey?: boolean;
  /** 'none' mounts a hotkey-only palette (workspaces without a header search button). */
  trigger?: 'button' | 'none';
}) {
  const t = useT();
  const caps = useCapabilities();
  const locale = useLocale();
  const router = useRouter();
  const pathname = usePathname();
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [results, setResults] = useState<GlobalSearchResult[]>([]);
  const [searching, setSearching] = useState(false);
  const [searchError, setSearchError] = useState(false);
  const [activeIndex, setActiveIndex] = useState(0);
  const requestRef = useRef(0);

  useEffect(() => {
    if (!hotkey) return;
    function onKey(e: KeyboardEvent) {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        setOpen((value) => !value);
      }
    }
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [hotkey]);

  // Debounced entity search; stale responses are dropped by request id.
  useEffect(() => {
    const q = query.trim();
    if (!open || q.length < 2) {
      setResults([]);
      setSearching(false);
      setSearchError(false);
      return;
    }
    const id = ++requestRef.current;
    setSearching(true);
    const timer = window.setTimeout(() => {
      globalSearch(q, locale)
        .then((data) => {
          if (requestRef.current !== id) return;
          setResults(GLOBAL_SEARCH_TYPE_ORDER.flatMap((type) => data.groups[type] ?? []));
          setSearchError(false);
        })
        .catch(() => {
          if (requestRef.current !== id) return;
          setResults([]);
          setSearchError(true);
        })
        .finally(() => {
          if (requestRef.current === id) setSearching(false);
        });
    }, 250);
    return () => window.clearTimeout(timer);
  }, [open, query, locale]);

  const navEntries = useMemo<PaletteItem[]>(() => {
    const flat = SHELL_NAV_SECTIONS.flatMap((section) =>
      section.items
        .filter(
          (item) =>
            !item.requiresCapability ||
            caps.capabilities.includes(item.requiresCapability) ||
            caps.capabilities.includes('tenant.manage'),
        )
        .map((item) => ({
          key: `nav:${item.href}`,
          href: item.href,
          label: t(item.labelKey),
          hint: t(section.labelKey),
          keywords: item.href === '/app/tasks' ? 'kanban board tasks board overdue production' : '',
        })),
    );
    const q = query.trim().toLowerCase();
    const filtered = !q
      ? flat
      : flat.filter(
          (item) =>
            item.label.toLowerCase().includes(q) ||
            item.hint.toLowerCase().includes(q) ||
            item.keywords.toLowerCase().includes(q),
        );
    return filtered.map(({ keywords: _keywords, ...item }) => ({
      ...item,
      testId: navTestId(item.href),
    }));
  }, [query, t, caps.capabilities]);

  const sections = useMemo<Array<{ key: string; label: string; items: PaletteItem[] }>>(() => {
    const grouped: Array<{ key: string; label: string; items: PaletteItem[] }> =
      GLOBAL_SEARCH_TYPE_ORDER.flatMap((type) => {
        const group = results.filter((result) => result.type === type);
        if (group.length === 0) return [];
        return [
          {
            key: type,
            label: t(`search.type.${type}`),
            items: group.map((result) => ({
              key: `${result.type}:${result.id}`,
              href: result.href,
              label: result.title || t(`search.type.${result.type}`),
              hint: [result.brand_name, result.subtitle].filter(Boolean).join(' · '),
              testId: `command-search-${result.type}`,
            })),
          },
        ];
      });
    if (navEntries.length > 0) {
      grouped.push({ key: 'pages', label: t('search.pages'), items: navEntries });
    }
    return grouped;
  }, [results, navEntries, t]);

  const items = useMemo(() => sections.flatMap((section) => section.items), [sections]);
  const entityCount = results.length;

  useEffect(() => {
    setActiveIndex(0);
  }, [query, entityCount]);

  function closePalette() {
    setOpen(false);
    setQuery('');
    setResults([]);
    setSearchError(false);
  }

  function goTo(href: string) {
    // Navigate first — Modal destroyOnHidden must not race ahead of routing.
    router.push(href);
    closePalette();
  }

  function onInputKeyDown(e: React.KeyboardEvent) {
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      if (items.length === 0) return;
      const delta = e.key === 'ArrowDown' ? 1 : -1;
      setActiveIndex((index) => (index + delta + items.length) % items.length);
    } else if (e.key === 'Enter' && items[activeIndex]) {
      e.preventDefault();
      goTo(items[activeIndex].href);
    }
  }

  const showHint = query.trim().length < 2;
  const showEmpty = !showHint && !searching && !searchError && items.length === 0;

  return (
    <>
      {trigger === 'button' ? (
        <Button
          type="text"
          className={compact ? 'oma-rail-search' : 'oma-command-trigger'}
          onClick={() => setOpen(true)}
          aria-haspopup="dialog"
          aria-expanded={open}
          aria-label={t('shell.search')}
          data-testid="command-search-trigger"
        >
          <span className="oma-command-trigger-label">{t('shell.search')}</span>
          {compact ? null : <kbd className="oma-command-kbd">⌘K</kbd>}
        </Button>
      ) : null}
      <Dialog open={open} onClose={closePalette} title={t('shell.searchTitle')}>
        <label className="oma-sr-only" htmlFor="oma-command-input">
          {t('shell.search')}
        </label>
        <Input
          id="oma-command-input"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder={t('search.placeholder')}
          autoFocus
          role="combobox"
          aria-expanded={items.length > 0}
          aria-controls="oma-command-results"
          aria-activedescendant={
            items[activeIndex] ? `oma-command-option-${activeIndex}` : undefined
          }
          data-testid="command-search-input"
          onKeyDown={onInputKeyDown}
        />
        {searching ? (
          <p className="oma-muted" role="status">
            {t('search.searching')}
          </p>
        ) : null}
        {searchError ? (
          <p className="oma-muted" role="alert">
            {t('search.failed')}
          </p>
        ) : null}
        {showHint ? <p className="oma-muted">{t('search.hint')}</p> : null}
        <ul className="oma-command-results" role="listbox" id="oma-command-results">
          {showEmpty ? (
            <li className="oma-muted">{t('search.empty')}</li>
          ) : (
            sections.map((section) => (
              <li key={section.key} role="presentation">
                <p className="oma-command-group">{section.label}</p>
                <ul className="oma-command-group-items">
                  {section.items.map((item) => {
                    const index = items.indexOf(item);
                    return (
                      <li
                        key={item.key}
                        id={`oma-command-option-${index}`}
                        role="option"
                        aria-selected={index === activeIndex || pathname === item.href}
                      >
                        {/* Real link navigation — Ant Button onClick inside Modal was failing to route in CI. */}
                        <Link
                          href={item.href}
                          className={`oma-menu-item${index === activeIndex ? ' is-active' : ''}`}
                          data-testid={item.testId}
                          onMouseEnter={() => setActiveIndex(index)}
                          onClick={(e) => {
                            e.preventDefault();
                            goTo(item.href);
                          }}
                        >
                          <span>{item.label}</span>
                          <span className="oma-muted">{item.hint}</span>
                        </Link>
                      </li>
                    );
                  })}
                </ul>
              </li>
            ))
          )}
        </ul>
      </Dialog>
    </>
  );
}
