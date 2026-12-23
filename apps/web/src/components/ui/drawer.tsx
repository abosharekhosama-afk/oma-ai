'use client';

import { Drawer as AntDrawer } from '@oma/ui/controls';
import type { ReactNode } from 'react';
import { useCallback } from 'react';
import { useLocale, useT } from '../../lib/use-locale';

export function Drawer({
  open,
  onClose,
  children,
  label,
  nav = false,
  wide = false,
  id,
  className,
}: {
  open: boolean;
  onClose: () => void;
  children: ReactNode;
  label: string;
  nav?: boolean;
  wide?: boolean;
  id?: string;
  className?: string;
}) {
  const close = useCallback(() => onClose(), [onClose]);
  const rtl = useLocale().toLowerCase().startsWith('ar');
  const t = useT();
  // Nav drawer opens from the inline-start edge (left in LTR, right in RTL).
  // Detail drawers open from the inline-end edge (right in LTR, left in RTL).
  const placement = nav ? (rtl ? 'right' : 'left') : rtl ? 'left' : 'right';
  return (
    <AntDrawer
      open={open}
      onClose={close}
      title={label}
      placement={placement}
      id={id}
      rootClassName={[nav ? 'oma-drawer oma-drawer--nav' : 'oma-drawer', className]
        .filter(Boolean)
        .join(' ')}
      size={wide ? 'large' : nav ? 256 : 'default'}
      destroyOnHidden
      closable={{ 'aria-label': t('common.dismiss') }}
      mask={{ closable: true }}
      aria-label={label}
    >
      {children}
    </AntDrawer>
  );
}
