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
    const mobile = readFileSync(
      resolve('apps/web/src/styles/oma-content-calendar-mobile.css'),
      'utf8',
    );
    expect(polish).toContain(".oma-top[data-content-workspace='true'] .oma-top-context");
    expect(polish).toContain('width: auto !important');
    expect(polish).toContain('text-overflow: ellipsis !important');
    expect(polish).toContain('top: var(--oma-view-menu-top, 52px) !important');
    expect(polish).toContain('left: var(--oma-view-menu-left, auto) !important');
    expect(client).toContain('className="oma-plx-content-header-view-toggle"');
    expect(mobile).toMatch(
      /@media \(min-width: 768px\)[\s\S]*?\.oma-plx-content-header-view-toggle[^{}]*\{\s*display: none !important;/,
    );
    expect(mobile).toMatch(
      /@media \(max-width: 767px\)[\s\S]*?\.oma-plx-content-header-view-toggle[^{}]*\{[\s\S]*?border: 0 !important;[\s\S]*?background: transparent !important;/,
    );
  });

  it('keeps the content grid from expanding its implicit auto track and makes only the grid viewport scroll', () => {
    const mobile = readFileSync(
      resolve('apps/web/src/styles/oma-content-calendar-mobile.css'),
      'utf8',
    );
    const layout = readFileSync(resolve('apps/web/src/app/layout.tsx'), 'utf8');
    expect(mobile).toContain('grid-template-columns: minmax(0, 1fr) !important');
    expect(mobile).toContain('> .oma-plx-ml-split');
    expect(mobile).toContain('> .oma-plx-ml-split__main');
    expect(mobile).toMatch(/\.oma-cal-toolbar\s*\{[^}]*overflow:\s*visible !important/s);
    expect(mobile).toMatch(/\.oma-cal-toolbar\s*\{[^}]*flex-wrap:\s*nowrap !important/s);
    expect(mobile).toMatch(/\.oma-cal-toolbar\s*\{[^}]*touch-action:\s*pan-y !important/s);
    expect(mobile).toMatch(/\.oma-cal-hscroll\s*\{[^}]*overflow-x:\s*auto !important/s);
    expect(mobile).toMatch(/\.oma-cal-hscroll\s*\{[^}]*touch-action:\s*pan-x pan-y !important/s);
    expect(mobile).toContain('width: max-content !important');
    expect(mobile).toContain('min-width: max-content !important');
    expect(mobile).toContain('grid-template-columns: repeat(7, var(--oma-cal-day-col)) !important');
    expect(mobile).toContain(
      'scrollbar-color: rgb(79 91 108 / 58%) rgb(229 233 239 / 70%) !important',
    );
    expect(mobile).toContain('--oma-cal-day-col: clamp(112px, 31vw, 144px) !important');
    expect(layout.indexOf("import '../styles/oma-content-calendar-mobile.css'")).toBeGreaterThan(
      layout.indexOf("import '../styles/oma-mobile-feed-surfaces.css'"),
    );
  });

  it('keeps every mobile toolbar control on one line and compacts its labels and date', () => {
    const mobile = readFileSync(
      resolve('apps/web/src/styles/oma-content-calendar-mobile.css'),
      'utf8',
    );
    expect(mobile).toMatch(/\.oma-cal-toolbar__start,[\s\S]*?flex-wrap:\s*nowrap !important/s);
    expect(mobile).toContain('font-size: 10px !important');
    expect(mobile).toContain('max-width: 78px !important');
    expect(mobile).toContain('.oma-cal-request-approvals__label');
    expect(mobile).toContain('.oma-cal-ext-label');
    expect(mobile).toContain('.oma-cal-saved-toggle__label');
    expect(mobile).toContain('display: none !important');
  });

  it('uses the full available width on large screens and centers an icon-only Today control in navigation', () => {
    const mobile = readFileSync(
      resolve('apps/web/src/styles/oma-content-calendar-mobile.css'),
      'utf8',
    );
    expect(mobile).toMatch(
      /@media \(min-width: 768px\)[\s\S]*?\.oma-cal-grid\s*\{[\s\S]*?width: 100% !important;[\s\S]*?grid-template-columns: repeat\(7, minmax\(0, 1fr\)\) !important;/,
    );
    expect(mobile).toMatch(/max-width: none !important/);
    const navigation = client.match(/<div className="oma-cal-nav">([\s\S]*?)<\/div>/)?.[1];
    expect(navigation).toBeDefined();
    const previous = navigation!.indexOf('data-testid="demo-content-cal-prev"');
    const today = navigation!.indexOf('data-testid="content-cal-today"');
    const next = navigation!.indexOf('data-testid="demo-content-cal-next"');
    expect(previous).toBeGreaterThanOrEqual(0);
    expect(today).toBeGreaterThan(previous);
    expect(next).toBeGreaterThan(today);
    expect(navigation).toContain("aria-label={t('views.today')}");
    expect(navigation).toContain('<CalendarOutlined aria-hidden />');
    expect(navigation).not.toContain('className="oma-pv-today"');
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

  it('fills the viewport in week view and scrolls each day column internally without side gutters', () => {
    const mobile = readFileSync(
      resolve('apps/web/src/styles/oma-content-calendar-mobile.css'),
      'utf8',
    );
    expect(mobile).toContain("[data-cal-span='week'] .oma-cal-hscroll");
    expect(mobile).toContain('height: calc(100dvh - 88px) !important');
    expect(mobile).toContain('height: calc(100dvh - 94px) !important');
    expect(mobile).toContain('grid-template-rows: auto minmax(0, 1fr) !important');
    expect(mobile).toContain("[data-cal-span='week'] .oma-cal-cell__scroll");
    expect(mobile).toContain('overflow-y: auto !important');
    expect(mobile).toContain('padding-inline: 0 !important');
    expect(mobile).toContain('margin-inline: 0 !important');
  });

  it('uses a matching 18px outlined calendar glyph in the header view toggle', () => {
    expect(client).toContain('function IconCalendar({ size = 18 }');
    expect(client).toContain('<IconCalendar />');
    expect(client).toContain('<svg width={size} height={size} viewBox="0 0 24 24"');
  });
});
