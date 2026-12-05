'use client';

import dynamic from 'next/dynamic';
import type { DatePicker as AntDatePicker } from '@oma/ui/date-controls';

/** Same footprint as a small Ant Design picker while its code loads. */
function PickerPlaceholder() {
  return (
    <span
      className="ant-picker oma-picker-placeholder"
      aria-hidden="true"
      style={{ display: 'inline-block', minWidth: 160, minHeight: 32 }}
    />
  );
}

/**
 * Ant Design DatePicker, loaded on first render of a picker instead of with the page
 * (rc-picker + dayjs plugins are ~100 KB gzip). Client-only: pickers are interactive inputs.
 */
// Typed as the real picker so value/onChange keep their Dayjs types. Static members such as
// `DatePicker.RangePicker` are not available on the lazy wrapper; import them from
// `@oma/ui/date-controls` directly if a screen ever needs one.
export const DatePicker = dynamic(
  () => import('@oma/ui/date-controls').then((m) => m.DatePicker as never),
  { ssr: false, loading: PickerPlaceholder },
) as unknown as typeof AntDatePicker;
