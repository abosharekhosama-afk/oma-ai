import { describe, expect, it } from 'vitest';
import { normalizeManualHandle, parseManualHandles, withManualHandle } from './manual-handles';

describe('manual social handles (OMA-018)', () => {
  it('normalizes @ prefix and whitespace; empty clears', () => {
    expect(normalizeManualHandle('  @darna.coffee ')).toBe('darna.coffee');
    expect(normalizeManualHandle('')).toBeNull();
    expect(normalizeManualHandle(null)).toBeNull();
    expect(() => normalizeManualHandle('two words')).toThrow();
    expect(() => normalizeManualHandle('x'.repeat(101))).toThrow();
  });

  it('sets, keeps other channels, and clears per channel incl. LinkedIn', () => {
    const first = withManualHandle(null, 'linkedin', '@imkan');
    expect(first.handles).toEqual({ linkedin: 'imkan' });
    const second = withManualHandle(first.json, 'instagram', 'imkan.ig');
    expect(second.handles).toEqual({ linkedin: 'imkan', instagram: 'imkan.ig' });
    const cleared = withManualHandle(second.json, 'linkedin', '');
    expect(cleared.handles).toEqual({ instagram: 'imkan.ig' });
    expect(withManualHandle(cleared.json, 'instagram', null).json).toBeNull();
  });

  it('rejects product-disabled networks and drops junk when parsing', () => {
    expect(() => withManualHandle(null, 'x', 'handle')).toThrow();
    expect(parseManualHandles('{"linkedin":"imkan","x":"no","bogus":"no"}')).toEqual({
      linkedin: 'imkan',
    });
    expect(parseManualHandles('not json')).toEqual({});
    expect(parseManualHandles(null)).toEqual({});
  });
});
