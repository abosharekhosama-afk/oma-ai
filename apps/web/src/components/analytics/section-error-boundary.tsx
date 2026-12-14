'use client';

import { Component, type ReactNode } from 'react';
import { useT } from '../../lib/use-locale';

/**
 * Isolates one analytics section: a render failure inside it shows an
 * in-card error with retry instead of crashing the whole page (OMA-001).
 */
export class SectionErrorBoundary extends Component<
  { children: ReactNode; testId?: string },
  { failed: boolean }
> {
  state = { failed: false };

  static getDerivedStateFromError() {
    return { failed: true };
  }

  componentDidCatch(error: Error) {
    // Keep the failure visible in the console for diagnosis; the UI stays up.
    console.error('Analytics section failed to render', error);
  }

  render() {
    if (!this.state.failed) return this.props.children;
    return (
      <SectionErrorCard
        testId={this.props.testId}
        onRetry={() => this.setState({ failed: false })}
      />
    );
  }
}

function SectionErrorCard({ testId, onRetry }: { testId?: string; onRetry: () => void }) {
  const t = useT();
  return (
    <section className="oma-pa-card" data-testid={testId ?? 'analytics-section-error'}>
      <p className="oma-pa-empty">{t('analytics.sectionError')}</p>
      <button type="button" className="oma-pa-btn" onClick={onRetry}>
        {t('common.retry')}
      </button>
    </section>
  );
}
