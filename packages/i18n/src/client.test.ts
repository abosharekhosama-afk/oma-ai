import { describe, expect, it } from 'vitest';
import * as client from './client';
import * as server from './index';

describe('browser i18n build', () => {
  it('translates only from the registered catalog', () => {
    expect(client.t('ar', 'auth.login')).toBe('auth.login');
    client.registerCatalog('ar', server.getCatalog('ar'));
    expect(client.t('ar', 'auth.login')).toBe(server.t('ar', 'auth.login'));
    expect(client.t('ar', 'missing.key.x')).toBe('missing.key.x');
  });

  it('server catalog for a locale covers every English key', () => {
    const en = server.getCatalog('en');
    const ar = server.getCatalog('ar');
    for (const key of Object.keys(en)) expect(ar[key]).toBeTypeOf('string');
    expect(server.getCatalog('ar')).toBe(ar);
  });

  it('exposes the same API as the server build', () => {
    expect(Object.keys(client).sort()).toEqual(Object.keys(server).sort());
  });
});
