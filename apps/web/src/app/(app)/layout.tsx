'use client';
import { usePathname } from 'next/navigation';
import { AppShell } from '../../components/shell/app-shell';
import { ToastProvider } from '../../components/ui/toast';

export default function AppLayout({ children }: { children: React.ReactNode }) {
  const pathname = usePathname();
  if (pathname?.startsWith('/app/select-company') || pathname?.startsWith('/app/admin')) {
    // These screens have no shell, but a page opened from them (the layout's pathname lags one
    // render behind a soft navigation) still calls useToast(). Without a provider that threw and
    // the whole app showed the 500 page, e.g. "Billing" from the workspace picker.
    return <ToastProvider>{children}</ToastProvider>;
  }
  return <AppShell>{children}</AppShell>;
}
