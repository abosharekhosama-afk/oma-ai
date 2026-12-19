'use client';
import { usePathname } from 'next/navigation';
import { AppShell } from '../../components/shell/app-shell';
import { ToastProvider } from '../../components/ui/toast';
import { OmaAntdProvider } from '../../components/ui/oma-antd-provider';
import { useLocale } from '../../lib/locale-context';
import './app-styles.css';

/**
 * Ant Design provider + feature CSS live here, not in the root layout, so
 * landing/auth routes ship neither antd/dayjs nor the app style bundle.
 */
export default function AppLayout({ children }: { children: React.ReactNode }) {
  const pathname = usePathname();
  const locale = useLocale();
  const inner =
    pathname?.startsWith('/app/select-company') || pathname?.startsWith('/app/admin') ? (
      // These screens have no shell, but a page opened from them (the layout's pathname lags one
      // render behind a soft navigation) still calls useToast(). Without a provider that threw and
      // the whole app showed the 500 page, e.g. "Billing" from the workspace picker.
      <ToastProvider>{children}</ToastProvider>
    ) : (
      <AppShell>{children}</AppShell>
    );
  return <OmaAntdProvider locale={locale}>{inner}</OmaAntdProvider>;
}
