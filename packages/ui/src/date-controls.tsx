'use client';

/**
 * Ant Design date/time pickers (~100 KB gzip with dayjs + rc-picker). Kept out of
 * `@oma/ui/controls` so only screens that show a picker download it; the web app loads it
 * lazily through `components/ui/lazy-date-picker`.
 */
import { DatePicker, TimePicker } from 'antd';
import type { ComponentProps } from 'react';

export { DatePicker, TimePicker };

export function RangePicker(props: ComponentProps<typeof DatePicker.RangePicker>) {
  return <DatePicker.RangePicker {...props} />;
}
