import { describe, expect, it } from 'vitest';
import { matchRequirements } from '../../apps/api/src/common/guards/capabilities.guard';
import {
  flaggedSources,
  type ListeningSourceHealthItem,
} from '../../apps/web/src/lib/listening-api';
import en from '../../packages/i18n/messages/en.json';
import ar from '../../packages/i18n/messages/ar.json';

describe('capability map (deny-by-default guard)', () => {
  it('maps the three new listening routes', () => {
    for (const path of ['competitor-content', 'source-health', 'trends']) {
      expect(matchRequirements('GET', '/api/v1/listening/' + path)).toEqual(['content.read']);
    }
  });
});

describe('source health UI helper', () => {
  const item = (status: ListeningSourceHealthItem['status']) =>
    ({ id: status, status }) as ListeningSourceHealthItem;
  it('flags only NO_RESULTS and ERRORING (not OK / NOT_CONFIGURED)', () => {
    const out = flaggedSources([
      item('OK'),
      item('NO_RESULTS'),
      item('ERRORING'),
      item('NOT_CONFIGURED'),
    ]);
    expect(out.map((i) => i.status)).toEqual(['NO_RESULTS', 'ERRORING']);
  });
});

describe('i18n parity for the new strings', () => {
  const keys = [
    'listening.sourceHealth.title',
    'listening.trends.title',
    'listening.competitorContent.title',
    'listening.competitorContent.unavailable.no_accounts',
    'listening.competitorContent.unavailable.platform_unsupported',
    'listening.competitorContent.unavailable.no_posts',
    'listening.format.REEL',
    'listening.sov.engagementShare',
    'listening.unavailable',
    'shell.notification.listening.source_unhealthy',
    'shell.notificationBody.listening.source_unhealthy',
    'brand.weeklyPicks.trendRisingOn',
  ];
  it.each(keys)('has %s in English and Arabic', (key) => {
    expect((en as Record<string, string>)[key]).toBeTruthy();
    expect((ar as Record<string, string>)[key]).toBeTruthy();
  });
});
