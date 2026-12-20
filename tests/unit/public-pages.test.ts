import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { PUBLIC_COPY } from '../../apps/web/src/components/public/public-copy';
import { PUBLIC_INDEXABLE_PATHS } from '../../apps/web/src/lib/public-site';

const root = join(__dirname, '..', '..');

describe('public pages + docs', () => {
  it('routes exist and are in the sitemap set', () => {
    for (const page of ['solutions', 'services', 'about', 'docs']) {
      expect(existsSync(join(root, 'apps/web/src/app', page, 'page.tsx')), page).toBe(true);
      expect(PUBLIC_INDEXABLE_PATHS).toContain(`/${page}`);
    }
  });

  it('EN/AR copy parity: same sections, services and audiences', () => {
    const { en, ar } = PUBLIC_COPY;
    expect(ar.docs.sections.map((s) => s.id)).toEqual(en.docs.sections.map((s) => s.id));
    expect(ar.services.items.map((s) => s.id)).toEqual(en.services.items.map((s) => s.id));
    expect(ar.solutions.audiences.map((a) => a.id)).toEqual(
      en.solutions.audiences.map((a) => a.id),
    );
    expect(en.docs.sections.length).toBeGreaterThanOrEqual(12);
    for (const locale of [en, ar]) {
      for (const s of locale.docs.sections) {
        expect(s.title.length, s.id).toBeGreaterThan(2);
        expect(s.intro.length, s.id).toBeGreaterThan(20);
      }
    }
  });

  it('honest limits are stated, no invented proof', () => {
    const all = JSON.stringify(PUBLIC_COPY).toLowerCase();
    expect(all).toContain('simulated');
    expect(all).toContain('محاكاة');
    expect(all).not.toMatch(/testimonial|شهادة عميل يقول/);
    // ads permission exclusion is documented
    expect(all).toContain('approvers, reviewers and editors do not');
  });

  it('landing nav/footer link the public pages', () => {
    const landing = readFileSync(
      join(root, 'apps/web/src/components/landing/landing-page.tsx'),
      'utf8',
    );
    for (const href of ['/solutions', '/services', '/docs', '/about']) {
      expect(landing).toContain(`'${href}'`);
    }
  });

  it('3D hero respects reduced motion', () => {
    const css = readFileSync(join(root, 'apps/web/src/components/public/public.css'), 'utf8');
    expect(css).toContain('prefers-reduced-motion');
    expect(css).toContain('preserve-3d');
  });
});
