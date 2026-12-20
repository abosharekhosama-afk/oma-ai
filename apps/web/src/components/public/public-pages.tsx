'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type ReactNode,
} from 'react';
import { PLAN_CATALOG, PLAN_CODES } from '@oma/domain/browser';
import { PlxLogo } from '../ui/plx-icons';
import { useLocale } from '../../lib/use-locale';
import { setLocaleCookie, updateProfile } from '../../lib/account-api';
import { useInView } from '../landing/use-inview';
import { PUBLIC_COPY, type PublicCopy } from './public-copy';
import '../landing/landing.css';
import './public.css';

export type PublicPageId = 'solutions' | 'services' | 'about' | 'docs';

function Reveal({ children, className = '' }: { children: ReactNode; className?: string }) {
  const { ref, inView } = useInView<HTMLDivElement>();
  return (
    <div ref={ref} className={`oma-pl-reveal${inView ? ' is-in' : ''} ${className}`.trim()}>
      {children}
    </div>
  );
}

/** Lightweight CSS 3D hero: layered product cards tilting with the pointer.
 *  No library; disabled by prefers-reduced-motion in CSS and by pointer check. */
function Hero3D({ c }: { c: PublicCopy }) {
  const ref = useRef<HTMLDivElement>(null);
  const [tilt, setTilt] = useState({ x: 0, y: 0 });
  const onMove = useCallback((e: React.PointerEvent) => {
    if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    const r = ref.current?.getBoundingClientRect();
    if (!r) return;
    setTilt({
      x: -((e.clientY - r.top) / r.height - 0.5) * 10,
      y: ((e.clientX - r.left) / r.width - 0.5) * 14,
    });
  }, []);
  const style = {
    '--tilt-x': `${tilt.x}deg`,
    '--tilt-y': `${tilt.y}deg`,
  } as CSSProperties;
  return (
    <div
      ref={ref}
      className="oma-pub-3d"
      style={style}
      onPointerMove={onMove}
      onPointerLeave={() => setTilt({ x: 0, y: 0 })}
      aria-hidden="true"
    >
      <span className="oma-pub-3d__glow" />
      <div className="oma-pub-3d__scene">
        <div className="oma-pub-card oma-pub-card--main">
          <strong>{c.heroCards.calendar}</strong>
          <span className="oma-pub-bars">
            <i />
            <i />
            <i />
            <i />
          </span>
          <span className="oma-pl-chip oma-pl-chip--green">{c.heroCards.approved}</span>
        </div>
        <div className="oma-pub-card oma-pub-card--a">
          <strong>{c.heroCards.approvals}</strong>
          <span className="oma-pl-chip oma-pl-chip--amber">{c.heroCards.inReview}</span>
        </div>
        <div className="oma-pub-card oma-pub-card--b">
          <strong>{c.heroCards.ads}</strong>
          <span className="oma-pub-spark">✦</span>
        </div>
        <div className="oma-pub-card oma-pub-card--c">
          <strong>{c.heroCards.listening}</strong>
          <span className="oma-pl-chip oma-pl-chip--gray">{c.heroCards.draft}</span>
        </div>
      </div>
    </div>
  );
}

function Shell({
  page,
  eyebrow,
  title,
  sub,
  children,
}: {
  page: PublicPageId;
  eyebrow: string;
  title: string;
  sub: string;
  children: ReactNode;
}) {
  const locale = useLocale() === 'ar' ? 'ar' : 'en';
  const c = PUBLIC_COPY[locale];
  const router = useRouter();
  const [stuck, setStuck] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);
  const year = new Date().getFullYear();

  useEffect(() => {
    const onScroll = () => setStuck(window.scrollY > 8);
    onScroll();
    window.addEventListener('scroll', onScroll, { passive: true });
    return () => window.removeEventListener('scroll', onScroll);
  }, []);
  useEffect(() => {
    document.body.style.overflow = menuOpen ? 'hidden' : '';
    return () => {
      document.body.style.overflow = '';
    };
  }, [menuOpen]);

  const switchLocale = useCallback(() => {
    const next = locale === 'ar' ? 'en' : 'ar';
    setLocaleCookie(next);
    void updateProfile({ preferredLocale: next }).catch(() => undefined);
    router.refresh();
  }, [locale, router]);

  const navLinks = [
    ['/solutions', c.nav.solutions],
    ['/services', c.nav.services],
    ['/docs', c.nav.docs],
    ['/about', c.nav.about],
    ['/#pricing', c.nav.pricing],
  ] as const;

  return (
    <div
      className="oma-pl-root oma-pub-root"
      dir={locale === 'ar' ? 'rtl' : 'ltr'}
      lang={locale}
      data-testid={`public-${page}`}
    >
      <header className={`oma-pl-nav${stuck ? ' is-stuck' : ''}`}>
        <div className="oma-pl-wrap oma-pl-nav__in">
          <Link href="/" className="oma-pl-logo" aria-label="OMA">
            <PlxLogo sub="by IMKAN" />
          </Link>
          <nav className="oma-pl-nav__links" aria-label={c.nav.menu}>
            {navLinks.map(([href, label]) => (
              <Link key={href} href={href} aria-current={href === `/${page}` ? 'page' : undefined}>
                {label}
              </Link>
            ))}
          </nav>
          <div className="oma-pl-nav__end">
            <button type="button" className="oma-pl-nav__lang" onClick={switchLocale}>
              {c.nav.lang}
            </button>
            <span className="oma-pl-nav__sep" aria-hidden="true" />
            <Link href="/login" className="oma-pl-nav__login">
              {c.nav.login}
            </Link>
            <Link href="/register" className="oma-pl-btn oma-pl-btn--dark">
              {c.nav.start}
            </Link>
          </div>
          <button
            type="button"
            className="oma-pl-burger"
            aria-label={menuOpen ? c.nav.close : c.nav.menu}
            aria-expanded={menuOpen}
            onClick={() => setMenuOpen((v) => !v)}
          >
            <span />
            <span />
          </button>
        </div>
        {menuOpen ? (
          <div className="oma-pl-sheet">
            {navLinks.map(([href, label]) => (
              <Link key={href} href={href} onClick={() => setMenuOpen(false)}>
                {label}
              </Link>
            ))}
            <button type="button" onClick={switchLocale}>
              {c.nav.lang}
            </button>
            <Link href="/login" className="oma-pl-btn oma-pl-btn--outline">
              {c.nav.login}
            </Link>
            <Link href="/register" className="oma-pl-btn oma-pl-btn--green">
              {c.nav.start}
            </Link>
          </div>
        ) : null}
      </header>

      <main>
        <section className="oma-pub-hero">
          <div className="oma-pl-wrap oma-pub-hero__in">
            <div className="oma-pub-hero__copy">
              <span className="oma-pub-eyebrow">{eyebrow}</span>
              <h1>{title}</h1>
              <p>{sub}</p>
              <div className="oma-pl-hero__ctas">
                <Link href="/register" className="oma-pl-btn oma-pl-btn--green oma-pl-btn--lg">
                  {c.final.primary}
                </Link>
                <Link href="/docs" className="oma-pl-btn oma-pl-btn--outline oma-pl-btn--lg">
                  {c.final.secondary}
                </Link>
              </div>
            </div>
            <Hero3D c={c} />
          </div>
        </section>
        {children}
      </main>

      <footer className="oma-pl-dark">
        <div className="oma-pl-wrap oma-pl-final">
          <h2>{c.final.title}</h2>
          <p>{c.final.sub}</p>
          <div className="oma-pl-hero__ctas oma-pl-center-row">
            <Link href="/register" className="oma-pl-btn oma-pl-btn--mint oma-pl-btn--lg">
              {c.final.primary}
            </Link>
            <Link href="/docs" className="oma-pl-btn oma-pl-btn--ghost oma-pl-btn--lg">
              {c.final.secondary}
            </Link>
          </div>
        </div>
        <div className="oma-pl-wrap oma-pl-foot">
          <div className="oma-pl-foot__top">
            <PlxLogo sub="by IMKAN" />
            <span>{c.footer.tagline}</span>
          </div>
          <div className="oma-pl-foot__cols oma-pub-foot__cols">
            <div>
              <h4>{c.footer.product}</h4>
              <Link href="/solutions">{c.nav.solutions}</Link>
              <Link href="/services">{c.nav.services}</Link>
              <Link href="/#pricing">{c.nav.pricing}</Link>
              <Link href="/docs">{c.nav.docs}</Link>
            </div>
            <div>
              <h4>{c.footer.company}</h4>
              <Link href="/about">{c.nav.about}</Link>
              <Link href="/privacy">{c.footer.privacy}</Link>
              <Link href="/terms">{c.footer.terms}</Link>
              <Link href="/login?next=/app/help">{c.footer.support}</Link>
            </div>
            <div>
              <h4>{c.footer.account}</h4>
              <Link href="/login">{c.nav.login}</Link>
              <Link href="/register">{c.footer.signup}</Link>
              <Link href="/forgot-password">{c.footer.reset}</Link>
            </div>
            <div>
              <h4>{c.footer.language}</h4>
              <button type="button" onClick={switchLocale}>
                {c.nav.lang}
              </button>
            </div>
          </div>
          <p className="oma-pl-foot__copy">
            © {year} OMA by IMKAN. {c.footer.rights}
          </p>
        </div>
      </footer>
    </div>
  );
}

function useCopy() {
  const locale = useLocale() === 'ar' ? 'ar' : 'en';
  return { locale, c: PUBLIC_COPY[locale] };
}

export function SolutionsPage() {
  const { c } = useCopy();
  const s = c.solutions;
  return (
    <Shell page="solutions" eyebrow={s.eyebrow} title={s.title} sub={s.sub}>
      <section className="oma-pl-sec">
        <div className="oma-pl-wrap oma-pub-grid">
          {s.audiences.map((a) => (
            <Reveal key={a.id}>
              <article className={`oma-pub-tile oma-pub-tile--${a.tone}`}>
                <h2>{a.title}</h2>
                <p className="oma-pub-tile__who">{a.who}</p>
                <p>{a.pain}</p>
                <ol className="oma-pub-steps">
                  {a.flow.map((f) => (
                    <li key={f}>{f}</li>
                  ))}
                </ol>
                <div className="oma-pub-tags">
                  {a.features.map((f) => (
                    <span key={f}>{f}</span>
                  ))}
                </div>
              </article>
            </Reveal>
          ))}
        </div>
      </section>
      <section className="oma-pl-sec">
        <div className="oma-pl-wrap">
          <Reveal>
            <h2 className="oma-pl-h2 oma-pl-center">{s.flowTitle}</h2>
          </Reveal>
          <ol className="oma-pl-steps oma-pub-flow">
            {s.flow.map(([h, p], i) => (
              <li key={h}>
                <span className="oma-pl-steps__n">{i + 1}</span>
                <h3>{h}</h3>
                <p>{p}</p>
              </li>
            ))}
          </ol>
          <Reveal>
            <div className="oma-pub-note">
              <h3>{s.honestyTitle}</h3>
              <p>{s.honesty}</p>
            </div>
          </Reveal>
        </div>
      </section>
    </Shell>
  );
}

export function ServicesPage() {
  const { locale, c } = useCopy();
  const s = c.services;
  const fmt = (n: number) => new Intl.NumberFormat(locale === 'ar' ? 'ar' : 'en').format(n);
  return (
    <Shell page="services" eyebrow={s.eyebrow} title={s.title} sub={s.sub}>
      <section className="oma-pl-sec">
        <div className="oma-pl-wrap oma-pub-grid oma-pub-grid--2">
          {s.items.map((item) => (
            <Reveal key={item.id}>
              <article className={`oma-pub-tile oma-pub-tile--${item.tone}`} id={item.id}>
                <h2>{item.title}</h2>
                <p>{item.what}</p>
                <p className="oma-pub-tile__who">{item.who}</p>
                <ol className="oma-pub-steps">
                  {item.steps.map((step) => (
                    <li key={step}>{step}</li>
                  ))}
                </ol>
                {item.note ? <p className="oma-pub-tile__note">{item.note}</p> : null}
              </article>
            </Reveal>
          ))}
        </div>
      </section>
      <section className="oma-pl-sec">
        <div className="oma-pl-wrap">
          <Reveal>
            <h2 className="oma-pl-h2 oma-pl-center">{s.pricingTitle}</h2>
            <p className="oma-pl-lede oma-pl-center">{s.pricingSub}</p>
          </Reveal>
          <div className="oma-pl-plans">
            {PLAN_CODES.map((code) => {
              const p = PLAN_CATALOG[code];
              const L = p.limits;
              return (
                <div key={code} className={`oma-pl-plan${code === 'pro' ? ' is-featured' : ''}`}>
                  <h3>{locale === 'ar' ? p.nameAr : p.nameEn}</h3>
                  <p className="oma-pl-plan__desc">
                    {locale === 'ar' ? p.descriptionAr : p.descriptionEn}
                  </p>
                  <p className="oma-pl-plan__price">
                    <b dir="ltr">${fmt(p.priceMonthlyUsd)}</b>
                    <span>{s.perMonth}</span>
                  </p>
                  <ul>
                    <li>
                      {fmt(L.brands ?? 0)} {s.brands}
                    </li>
                    <li>
                      {fmt(L.seats ?? 0)} {s.seats}
                    </li>
                    <li>
                      {fmt(L.scheduled_posts_per_month ?? 0)} {s.posts}
                    </li>
                    <li>
                      {fmt(L.ai_credits_per_month ?? 0)} {s.credits}
                    </li>
                    <li>
                      {fmt(L.listening_keywords ?? 0)} {s.keywords}
                    </li>
                    <li>{p.features.analytics ? s.analyticsYes : s.analyticsNo}</li>
                    {p.features.sso ? <li>{s.ssoYes}</li> : null}
                    {p.features.ads_promotion ? <li>{s.adsYes}</li> : null}
                  </ul>
                  <Link href="/register" className="oma-pl-btn oma-pl-btn--outline">
                    {c.final.primary}
                  </Link>
                </div>
              );
            })}
          </div>
        </div>
      </section>
    </Shell>
  );
}

export function AboutPage() {
  const { c } = useCopy();
  const a = c.about;
  return (
    <Shell page="about" eyebrow={a.eyebrow} title={a.title} sub={a.sub}>
      <section className="oma-pl-sec">
        <div className="oma-pl-wrap oma-pub-grid oma-pub-grid--2">
          {a.blocks.map((b, i) => (
            <Reveal key={b.title}>
              <article
                className={`oma-pub-tile oma-pub-tile--${['mint', 'lavender', 'peach', 'blue'][i % 4]}`}
              >
                <h2>{b.title}</h2>
                <p>{b.body}</p>
              </article>
            </Reveal>
          ))}
        </div>
      </section>
      <section className="oma-pl-sec">
        <div className="oma-pl-wrap">
          <Reveal>
            <h2 className="oma-pl-h2 oma-pl-center">{a.principlesTitle}</h2>
            <ul className="oma-pub-principles">
              {a.principles.map((p) => (
                <li key={p}>{p}</li>
              ))}
            </ul>
          </Reveal>
        </div>
      </section>
    </Shell>
  );
}

export function DocsPage() {
  const { c } = useCopy();
  const d = c.docs;
  const [query, setQuery] = useState('');
  const sections = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return d.sections;
    return d.sections.filter((s) =>
      [s.title, s.intro, s.group, ...s.bullets, ...s.steps].join(' ').toLowerCase().includes(q),
    );
  }, [d.sections, query]);
  return (
    <Shell page="docs" eyebrow={d.eyebrow} title={d.title} sub={d.sub}>
      <section className="oma-pl-sec">
        <div className="oma-pl-wrap oma-pub-docs">
          <aside className="oma-pub-docs__side">
            <label className="oma-pub-search">
              <span aria-hidden="true">⌕</span>
              <input
                type="search"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder={d.searchPlaceholder}
                aria-label={d.searchPlaceholder}
              />
            </label>
            <nav aria-label={d.contents}>
              <h2>{d.contents}</h2>
              {sections.map((s) => (
                <a key={s.id} href={`#${s.id}`}>
                  <small>{s.group}</small>
                  {s.title}
                </a>
              ))}
            </nav>
          </aside>
          <div className="oma-pub-docs__main">
            {sections.length === 0 ? <p className="oma-pub-note">{d.noResults}</p> : null}
            {sections.map((s) => (
              <Reveal key={s.id}>
                <article className="oma-pub-doc" id={s.id}>
                  <small>{s.group}</small>
                  <h2>{s.title}</h2>
                  <p>{s.intro}</p>
                  {s.bullets.length ? (
                    <ul>
                      {s.bullets.map((b) => (
                        <li key={b}>{b}</li>
                      ))}
                    </ul>
                  ) : null}
                  {s.steps.length ? (
                    <ol className="oma-pub-steps">
                      {s.steps.map((step) => (
                        <li key={step}>{step}</li>
                      ))}
                    </ol>
                  ) : null}
                </article>
              </Reveal>
            ))}
          </div>
        </div>
      </section>
    </Shell>
  );
}
