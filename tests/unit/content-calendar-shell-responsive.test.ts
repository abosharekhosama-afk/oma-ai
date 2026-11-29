import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

describe('content calendar shell responsiveness', () => {
  const client = readFileSync(
    resolve('apps/web/src/app/(app)/app/content/content-client.tsx'),
    'utf8',
  );
  const styles = readFileSync(resolve('apps/web/src/app/globals.css'), 'utf8');

  it('anchors the view menu to the visible breadcrumb and tracks rail, viewport, scroll, and RTL', () => {
    expect(client).toContain("document.getElementById('oma-content-view-slot')");
    expect(client).toContain('anchor.getBoundingClientRect()');
    expect(client).toContain("window.addEventListener('scroll', reposition, true)");
    expect(client).toContain('new ResizeObserver(reposition)');
    expect(client).toContain("attributeFilter: ['data-rail', 'dir']");
    expect(client).toContain('getComputedStyle(anchor).direction');
    expect(client).toContain('window.visualViewport?.addEventListener');
    expect(client).toContain("style={viewMenuPosition ?? { visibility: 'hidden' }}");
  });

  it('keeps the laptop breadcrumb within the header and anchors the view menu to it', () => {
    const polish = readFileSync(resolve('apps/web/src/styles/ui-polish.css'), 'utf8');
    expect(polish).toContain(".oma-top[data-content-workspace='true'] .oma-top-context");
    expect(polish).toContain('width: auto !important');
    expect(polish).toContain('text-overflow: ellipsis !important');
    expect(polish).toContain('top: var(--oma-view-menu-top, 52px) !important');
    expect(polish).toContain('left: var(--oma-view-menu-left, auto) !important');
    expect(client).toContain('className="oma-plx-content-header-view-toggle"');
    expect(polish).toMatch(
      /@media \(min-width: 768px\)[\s\S]*?\.oma-plx-content-header-view-toggle\s*\{\s*display: none !important;/,
    );
    expect(polish).toMatch(
      /@media \(max-width: 767px\)[\s\S]*?\.oma-plx-content-header-view-toggle\s*\{\s*display: inline-flex !important;/,
    );
  });

  it('scrolls only the content calendar grid and leaves the calendar toolbar stationary', () => {
    const polish = readFileSync(resolve('apps/web/src/styles/ui-polish.css'), 'utf8');
    expect(polish).toMatch(/\.oma-cal-toolbar\s*\{[^}]*overflow:\s*visible !important/s);
    expect(polish).toMatch(/\.oma-cal-hscroll\s*\{[^}]*overflow-x:\s*auto !important/s);
    expect(polish).toMatch(/\.oma-cal-hscroll\s*\{[^}]*overflow-y:\s*hidden !important/s);
    expect(polish).toMatch(/\.oma-cal-hscroll\s*\{[^}]*padding-inline:\s*0 !important/s);
    expect(polish).toMatch(/\.oma-cal-toolbar\s*\{[^}]*margin-inline:\s*0 !important/s);
    expect(polish).toContain('--oma-cal-day-col: calc((100vw - 24px) / 3) !important');
  });

  it('keeps the calendar toolbar in content flow and reserves room for two month cards', () => {
    expect(styles).toMatch(/\.oma-cal-toolbar\s*\{[^}]*position:\s*relative !important/s);
    expect(styles).toMatch(/\.oma-cal-toolbar\s*\{[^}]*width:\s*100% !important/s);
    expect(styles).toContain('grid-auto-rows: minmax(260px, auto) !important');
    expect(styles).toContain('grid-auto-rows: minmax(220px, auto) !important');
    expect(styles).toContain(".oma-cal-grid[data-span='week'] > .oma-cal-cell");
    expect(styles).toContain('min-block-size: 220px !important');
    expect(styles).toContain('min-block-size: 200px !important');
    expect(styles).toContain(".oma-cal-grid[data-span='month'] > .oma-cal-cell");
  });

  it('keeps the breadcrumb on one shrinkable line and gives filter sections safe gutters', () => {
    expect(styles).toContain('flex-wrap: nowrap !important');
    expect(styles).toContain('text-overflow: ellipsis !important');
    expect(styles).toContain('.oma-plx-content-filter-drawer .oma-filter-sidepanel__body');
    expect(styles).toContain('padding: 8px 16px 16px !important');
    expect(styles).toContain('.oma-plx-content-filter-drawer .oma-content-filter-eyebrow');
  });
});
