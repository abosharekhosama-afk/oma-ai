import { describe, expect, it } from 'vitest';
import {
  acceptedTypeLabel,
  isAcceptedMediaFile,
} from '../../apps/web/src/components/content/media-picker';

describe('media upload accepted types (OMA-017)', () => {
  it('names the accepted types per kind', () => {
    expect(acceptedTypeLabel('posts')).toBe('PNG, JPG, WEBP, GIF, MP4, MOV, WEBM');
    expect(acceptedTypeLabel('deliverables')).toContain('PDF');
    expect(acceptedTypeLabel('logos')).toBe('PNG, JPG, WEBP, GIF');
  });

  it('rejects .txt before upload so the error can name accepted types', () => {
    expect(isAcceptedMediaFile('deliverables', { type: 'text/plain' })).toBe(false);
    expect(isAcceptedMediaFile('deliverables', { type: 'application/pdf' })).toBe(true);
    expect(isAcceptedMediaFile('posts', { type: 'application/pdf' })).toBe(false);
  });
});
