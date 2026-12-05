'use client';

import dynamic from 'next/dynamic';
import { useEffect, useState, type ComponentProps } from 'react';
import type { MediaPickerDialog as MediaPickerDialogType } from './media-picker';

const MediaPickerDialog = dynamic(() => import('./media-picker').then((m) => m.MediaPickerDialog), {
  ssr: false,
});

/**
 * The media library picker (~80 KB raw), loaded the first time it opens instead of with the
 * page. After that it stays mounted so closing/reopening keeps its state and animations.
 */
export function LazyMediaPickerDialog(props: ComponentProps<typeof MediaPickerDialogType>) {
  const [used, setUsed] = useState(props.open);
  useEffect(() => {
    if (props.open) setUsed(true);
  }, [props.open]);
  if (!used && !props.open) return null;
  return <MediaPickerDialog {...props} />;
}
