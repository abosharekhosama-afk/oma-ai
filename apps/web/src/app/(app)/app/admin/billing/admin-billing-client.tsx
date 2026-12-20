'use client';

import { useCallback, useEffect, useMemo, useState } from 'react';
import { Button } from '@oma/ui/controls';
import { useLocale } from '../../../../../lib/use-locale';
import { useToast } from '../../../../../components/ui/toast';
import { useCapabilities } from '../../../../../lib/use-capabilities';
import {
  adminActivateWorkspace,
  adminBillingSettings,
  adminCancelWorkspace,
  adminExtendWorkspace,
  adminListOrders,
  adminListWorkspaces,
  adminOrderReceipt,
  adminReviewOrder,
  adminUpdateSettings,
  planErrorFromUnknown,
  type ManualOrderDto,
} from '../../../../../lib/billing-api';
import '../../billing/billing.css';

const STATUS_FILTERS = [
  'all',
  'awaiting_payment',
  'proof_uploaded',
  'approved',
  'rejected',
] as const;

type StatusFilter = (typeof STATUS_FILTERS)[number];

type WorkspaceRow = Record<string, unknown>;

const WORKSPACE_STATUSES = ['all', 'active', 'trialing', 'canceled', 'past_due'] as const;
const WORKSPACE_PLANS = [
  'all',
  'free',
  'starter',
  'pro',
  'agency',
  'business',
  'enterprise',
] as const;
const WORKSPACE_PROVIDERS = ['all', 'manual', 'stripe', 'lahza', '—'] as const;

function textValue(value: unknown, fallback = '—') {
  return value == null || value === '' ? fallback : String(value);
}

function dateValue(value: unknown, isAr: boolean) {
  if (!value) return '—';
  const date = new Date(String(value));
  if (Number.isNaN(date.getTime())) return String(value);
  return new Intl.DateTimeFormat(isAr ? 'ar' : 'en', {
    dateStyle: 'medium',
  }).format(date);
}

function formatUsd(cents?: number | null) {
  if (cents == null) return '—';
  return `$${(cents / 100).toFixed(2)}`;
}

export default function AdminBillingClient() {
  const isAr = useLocale() === 'ar';
  const toast = useToast();
  const caps = useCapabilities();
  const [allowed, setAllowed] = useState<boolean | null>(
    caps.can('platform.support.access') ? true : null,
  );
  const [q, setQ] = useState('');
  const [workspaces, setWorkspaces] = useState<WorkspaceRow[]>([]);
  const [orders, setOrders] = useState<ManualOrderDto[]>([]);
  const [settings, setSettings] = useState<Record<string, unknown>>({});
  const [selected, setSelected] = useState('');
  const [plan, setPlan] = useState('pro');
  const [note, setNote] = useState('');
  const [reference, setReference] = useState('');
  const [days, setDays] = useState('30');
  const [vat, setVat] = useState('');
  const [bankAccount, setBankAccount] = useState('');
  const [bankEn, setBankEn] = useState('');
  const [bankAr, setBankAr] = useState('');
  const [statusFilter, setStatusFilter] = useState<StatusFilter>('all');
  const [workspaceStatusFilter, setWorkspaceStatusFilter] =
    useState<(typeof WORKSPACE_STATUSES)[number]>('all');
  const [planFilter, setPlanFilter] = useState<(typeof WORKSPACE_PLANS)[number]>('all');
  const [providerFilter, setProviderFilter] = useState<(typeof WORKSPACE_PROVIDERS)[number]>('all');
  const [addonFilter, setAddonFilter] = useState<'all' | 'enabled' | 'disabled'>('all');
  const [reviewNotes, setReviewNotes] = useState<Record<string, string>>({});
  const [receipts, setReceipts] = useState<Record<string, string>>({});
  const [previewId, setPreviewId] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    try {
      const [w, o, s] = await Promise.all([
        adminListWorkspaces(q || undefined),
        adminListOrders(),
        adminBillingSettings(),
      ]);
      setAllowed(true);
      setWorkspaces(w.data ?? []);
      setOrders(o.data ?? []);
      setSettings(s.data ?? {});
      if (s.data?.vatRateBps != null) setVat(String(Number(s.data.vatRateBps) / 100));
      setBankAccount(String(s.data?.bankTransferAccountNumber ?? ''));
      setBankEn(String(s.data?.bankInstructionsEn ?? ''));
      setBankAr(String(s.data?.bankInstructionsAr ?? ''));
    } catch (err) {
      const denied =
        (err as { status?: number; code?: string } | null)?.status === 403 ||
        (err as { code?: string } | null)?.code === 'PERMISSION_DENIED';
      setAllowed((prev) => (denied ? false : (prev ?? false)));
      if (!denied) {
        toast.push(
          planErrorFromUnknown(err, isAr) ||
            (err instanceof Error ? err.message : null) ||
            (isAr ? 'تعذر تحميل إدارة الفوترة' : 'Could not load admin billing'),
          'danger',
        );
      } else {
        setAllowed(false);
      }
    }
  }, [isAr, q, toast]);

  useEffect(() => {
    void load();
  }, [load]);

  const filteredOrders = useMemo(() => {
    if (statusFilter === 'all') return orders;
    return orders.filter((order) => order.status === statusFilter);
  }, [orders, statusFilter]);

  const filteredWorkspaces = useMemo(() => {
    const needle = q.trim().toLowerCase();
    return workspaces.filter((workspace) => {
      const searchable = [
        workspace.name,
        workspace.slug,
        workspace.id,
        workspace.plan_code,
        workspace.status,
        workspace.provider,
      ]
        .map((value) => textValue(value, '').toLowerCase())
        .join(' ');
      const matchesSearch = !needle || searchable.includes(needle);
      const matchesStatus =
        workspaceStatusFilter === 'all' ||
        textValue(workspace.status, '') === workspaceStatusFilter;
      const matchesPlan = planFilter === 'all' || textValue(workspace.plan_code, '') === planFilter;
      const matchesProvider =
        providerFilter === 'all' || textValue(workspace.provider, '—') === providerFilter;
      const hasAddon = Boolean(workspace.x_api_addon);
      const matchesAddon =
        addonFilter === 'all' || (addonFilter === 'enabled' ? hasAddon : !hasAddon);
      return matchesSearch && matchesStatus && matchesPlan && matchesProvider && matchesAddon;
    });
  }, [addonFilter, planFilter, providerFilter, q, workspaceStatusFilter, workspaces]);

  const selectedWorkspace = useMemo(
    () => workspaces.find((workspace) => String(workspace.id) === selected) ?? null,
    [selected, workspaces],
  );

  const workspaceLabelById = useMemo(() => {
    const map = new Map<string, string>();
    for (const workspace of workspaces) {
      const id = String(workspace.id);
      const name = textValue(workspace.name);
      const slug = textValue(workspace.slug, '');
      map.set(id, slug && name !== '—' ? `${name} (${slug})` : name);
    }
    return map;
  }, [workspaces]);

  const workspaceCounts = useMemo(
    () => ({
      total: workspaces.length,
      active: workspaces.filter((workspace) => textValue(workspace.status, '') === 'active').length,
      pending: workspaces.filter((workspace) =>
        ['trialing', 'past_due'].includes(textValue(workspace.status, '')),
      ).length,
      addons: workspaces.filter((workspace) => Boolean(workspace.x_api_addon)).length,
    }),
    [workspaces],
  );

  const statusLabel = (status: string) => {
    const map: Record<string, { en: string; ar: string }> = {
      all: { en: 'All', ar: 'الكل' },
      awaiting_payment: { en: 'Awaiting payment', ar: 'بانتظار الدفع' },
      proof_uploaded: { en: 'Proof uploaded', ar: 'تم رفع الإشعار' },
      approved: { en: 'Approved', ar: 'موافق عليه' },
      rejected: { en: 'Rejected', ar: 'مرفوض' },
      cancelled: { en: 'Cancelled', ar: 'ملغى' },
      active: { en: 'Active', ar: 'نشط' },
      trialing: { en: 'Trialing', ar: 'تجريبي' },
      past_due: { en: 'Past due', ar: 'متأخر الدفع' },
      canceled: { en: 'Canceled', ar: 'ملغى' },
    };
    return isAr ? (map[status]?.ar ?? status) : (map[status]?.en ?? status);
  };

  async function run(fn: () => Promise<unknown>, ok: string) {
    setBusy(true);
    try {
      await fn();
      toast.push(ok, 'success');
      await load();
    } catch (err) {
      toast.push(
        planErrorFromUnknown(err, isAr) ||
          (err instanceof Error ? err.message : null) ||
          (isAr ? 'تعذر تنفيذ الإجراء' : 'Could not complete that action'),
        'danger',
      );
    } finally {
      setBusy(false);
    }
  }

  async function previewReceipt(id: string) {
    if (receipts[id]) {
      setPreviewId(id);
      return;
    }
    setBusy(true);
    try {
      const res = await adminOrderReceipt(id);
      setReceipts((prev) => ({ ...prev, [id]: res.data.image_data_url }));
      setPreviewId(id);
    } catch (err) {
      toast.push(
        planErrorFromUnknown(err, isAr) ||
          (err instanceof Error ? err.message : null) ||
          (isAr ? 'تعذر عرض الإشعار' : 'Could not open the receipt'),
        'danger',
      );
    } finally {
      setBusy(false);
    }
  }

  if (allowed === null || caps.loading) {
    return (
      <main className="oma-planable-page oma-billing" dir={isAr ? 'rtl' : 'ltr'}>
        <p>{isAr ? 'جاري التحميل…' : 'Loading…'}</p>
      </main>
    );
  }

  if (!allowed) {
    return (
      <main className="oma-planable-page oma-billing" dir={isAr ? 'rtl' : 'ltr'}>
        <h1>{isAr ? 'غير مصرح' : 'Not authorized'}</h1>
        <p>{isAr ? 'هذه الصفحة لمالك المنصة فقط.' : 'This page is only for the platform owner.'}</p>
      </main>
    );
  }

  return (
    <main className="oma-planable-page oma-billing" dir={isAr ? 'rtl' : 'ltr'}>
      <header className="oma-planable-page__header oma-billing__header">
        <div>
          <h1 className="oma-planable-page__title">{isAr ? 'فوترة المنصة' : 'Platform billing'}</h1>
          <p className="oma-planable-page__sub">
            {isAr
              ? 'تفعيل الاشتراكات يدوياً، مراجعة إشعارات التحويل، وتعديل نسبة الضريبة.'
              : 'Manually activate subscriptions, review transfer receipts, and edit the VAT rate.'}
          </p>
        </div>
      </header>

      <section className="oma-billing__card oma-billing__admin-panel">
        <h2>{isAr ? 'إعدادات الضريبة' : 'VAT settings'}</h2>
        <p className="oma-billing__desc">
          {isAr
            ? 'تُحسب الأسعار في واجهة الخطط وعند الدفع من هذه النسبة، وليست ثابتة في الواجهة.'
            : 'Plan prices and checkout totals use this rate. It is not hard-coded in the UI.'}
        </p>
        <label className="oma-billing__field">
          <span>{isAr ? 'نسبة الضريبة %' : 'VAT %'}</span>
          <input
            value={vat}
            onChange={(e) => setVat(e.target.value)}
            inputMode="decimal"
            placeholder={isAr ? 'من الإعدادات' : 'From settings'}
          />
        </label>
        <Button
          type="primary"
          disabled={busy || vat.trim() === '' || !Number.isFinite(Number(vat))}
          onClick={() =>
            void run(
              () => adminUpdateSettings({ vat_rate_bps: Math.round(Number(vat) * 100) }),
              isAr ? 'تم حفظ الضريبة' : 'VAT saved',
            )
          }
        >
          {isAr ? 'حفظ الضريبة' : 'Save VAT'}
        </Button>
        <p className="oma-billing__desc">
          {isAr ? 'المهلة الحالية' : 'Current grace'}: {String(settings.gracePeriodDays ?? 7)}{' '}
          {isAr ? 'يوماً' : 'days'}
        </p>
      </section>

      <section className="oma-billing__card oma-billing__admin-panel">
        <h2>{isAr ? 'التحويل البنكي' : 'Bank transfer'}</h2>
        <p className="oma-billing__desc">
          {isAr
            ? 'يظهر رقم الحساب والتعليمات عند طلب اشتراك بالتحويل اليدوي وتفعيل الطلبات المعلّقة.'
            : 'Account number and instructions appear on manual transfer checkout and pending activation.'}
        </p>
        <label className="oma-billing__field">
          <span>{isAr ? 'رقم الحساب / IBAN' : 'Account / IBAN'}</span>
          <input value={bankAccount} onChange={(e) => setBankAccount(e.target.value)} />
        </label>
        <label className="oma-billing__field">
          <span>{isAr ? 'تعليمات (EN)' : 'Instructions (EN)'}</span>
          <textarea rows={3} value={bankEn} onChange={(e) => setBankEn(e.target.value)} />
        </label>
        <label className="oma-billing__field">
          <span>{isAr ? 'تعليمات (AR)' : 'Instructions (AR)'}</span>
          <textarea rows={3} value={bankAr} onChange={(e) => setBankAr(e.target.value)} />
        </label>
        <Button
          type="primary"
          disabled={busy}
          onClick={() =>
            void run(
              () =>
                adminUpdateSettings({
                  bank_transfer_account_number: bankAccount.trim() || null,
                  bank_instructions_en: bankEn.trim() || null,
                  bank_instructions_ar: bankAr.trim() || null,
                }),
              isAr ? 'تم حفظ بيانات التحويل' : 'Transfer details saved',
            )
          }
        >
          {isAr ? 'حفظ التحويل' : 'Save transfer details'}
        </Button>
      </section>

      <section className="oma-billing__admin-panel oma-billing__subscribers-panel">
        <div className="oma-billing__section-head">
          <div>
            <p className="oma-billing__eyebrow">{isAr ? 'إدارة العملاء' : 'CUSTOMER MANAGEMENT'}</p>
            <h2>{isAr ? 'المشتركون' : 'Subscribers'}</h2>
            <p className="oma-billing__desc">
              {isAr
                ? 'ابحث وفلتر الاشتراكات ثم اختر مشتركاً لإدارة خطته وإجراءات حسابه.'
                : 'Search and filter subscriptions, then select a subscriber to manage their plan and account.'}
            </p>
          </div>
          <span className="oma-billing__result-count">
            {filteredWorkspaces.length} / {workspaceCounts.total}
          </span>
        </div>

        <div
          className="oma-billing__stats"
          aria-label={isAr ? 'ملخص المشتركين' : 'Subscriber summary'}
        >
          <div>
            <strong>{workspaceCounts.total}</strong>
            <span>{isAr ? 'الإجمالي' : 'Total'}</span>
          </div>
          <div>
            <strong>{workspaceCounts.active}</strong>
            <span>{isAr ? 'نشط' : 'Active'}</span>
          </div>
          <div>
            <strong>{workspaceCounts.pending}</strong>
            <span>{isAr ? 'قيد المتابعة' : 'Needs attention'}</span>
          </div>
          <div>
            <strong>{workspaceCounts.addons}</strong>
            <span>{isAr ? 'إضافة X API' : 'X API add-on'}</span>
          </div>
        </div>

        <div className="oma-billing__subscriber-toolbar">
          <label className="oma-billing__search">
            <span>{isAr ? 'بحث في المشتركين' : 'Search subscribers'}</span>
            <input
              value={q}
              onChange={(e) => setQ(e.target.value)}
              placeholder={
                isAr
                  ? 'الاسم، المعرف، الخطة، الحالة أو المزوّد'
                  : 'Name, ID, plan, status, or provider'
              }
              aria-label={isAr ? 'بحث في المشتركين' : 'Search subscribers'}
            />
          </label>
          <div className="oma-billing__filter-grid">
            <label className="oma-billing__field">
              <span>{isAr ? 'الحالة' : 'Status'}</span>
              <select
                value={workspaceStatusFilter}
                onChange={(e) =>
                  setWorkspaceStatusFilter(e.target.value as (typeof WORKSPACE_STATUSES)[number])
                }
              >
                {WORKSPACE_STATUSES.map((value) => (
                  <option key={value} value={value}>
                    {value === 'all'
                      ? isAr
                        ? 'كل الحالات'
                        : 'All statuses'
                      : value === 'active'
                        ? isAr
                          ? 'نشط'
                          : 'Active'
                        : value === 'trialing'
                          ? isAr
                            ? 'تجريبي'
                            : 'Trialing'
                          : value === 'past_due'
                            ? isAr
                              ? 'متأخر الدفع'
                              : 'Past due'
                            : isAr
                              ? 'ملغى'
                              : 'Canceled'}
                  </option>
                ))}
              </select>
            </label>
            <label className="oma-billing__field">
              <span>{isAr ? 'الخطة' : 'Plan'}</span>
              <select
                value={planFilter}
                onChange={(e) => setPlanFilter(e.target.value as (typeof WORKSPACE_PLANS)[number])}
              >
                {WORKSPACE_PLANS.map((value) => (
                  <option key={value} value={value}>
                    {value === 'all' ? (isAr ? 'كل الخطط' : 'All plans') : value}
                  </option>
                ))}
              </select>
            </label>
            <label className="oma-billing__field">
              <span>{isAr ? 'المزوّد' : 'Provider'}</span>
              <select
                value={providerFilter}
                onChange={(e) =>
                  setProviderFilter(e.target.value as (typeof WORKSPACE_PROVIDERS)[number])
                }
              >
                {WORKSPACE_PROVIDERS.map((value) => (
                  <option key={value} value={value}>
                    {value === 'all' ? (isAr ? 'كل المزوّدين' : 'All providers') : value}
                  </option>
                ))}
              </select>
            </label>
            <label className="oma-billing__field">
              <span>{isAr ? 'إضافة X API' : 'X API add-on'}</span>
              <select
                value={addonFilter}
                onChange={(e) => setAddonFilter(e.target.value as 'all' | 'enabled' | 'disabled')}
              >
                <option value="all">{isAr ? 'الكل' : 'All'}</option>
                <option value="enabled">{isAr ? 'مفعّلة' : 'Enabled'}</option>
                <option value="disabled">{isAr ? 'غير مفعّلة' : 'Disabled'}</option>
              </select>
            </label>
          </div>
          <button
            type="button"
            className="oma-billing__reset"
            onClick={() => {
              setQ('');
              setWorkspaceStatusFilter('all');
              setPlanFilter('all');
              setProviderFilter('all');
              setAddonFilter('all');
            }}
          >
            {isAr ? 'مسح الفلاتر' : 'Clear filters'}
          </button>
        </div>

        {selectedWorkspace ? (
          <section
            className="oma-billing__plan-card"
            aria-label={isAr ? 'إدارة خطة المشترك' : 'Subscriber plan management'}
          >
            <div className="oma-billing__plan-card-head">
              <div>
                <p className="oma-billing__eyebrow">{isAr ? 'الخطة المحددة' : 'SELECTED PLAN'}</p>
                <h3>{textValue(selectedWorkspace.name)}</h3>
                <span>
                  {textValue(selectedWorkspace.slug)} · {textValue(selectedWorkspace.id)}
                </span>
              </div>
              <span
                className={`oma-billing__status-pill is-${textValue(selectedWorkspace.status, 'unknown')}`}
              >
                {statusLabel(textValue(selectedWorkspace.status))}
              </span>
            </div>
            <div className="oma-billing__current-fields">
              <div>
                <span>{isAr ? 'الخطة الحالية' : 'Current plan'}</span>
                <strong>{textValue(selectedWorkspace.plan_code)}</strong>
              </div>
              <div>
                <span>{isAr ? 'المزوّد الحالي' : 'Current provider'}</span>
                <strong>{textValue(selectedWorkspace.provider)}</strong>
              </div>
              <div>
                <span>{isAr ? 'نهاية الفترة الحالية' : 'Current period ends'}</span>
                <strong>{dateValue(selectedWorkspace.period_end, isAr)}</strong>
              </div>
              <div>
                <span>{isAr ? 'إضافة X API' : 'X API add-on'}</span>
                <strong>
                  {selectedWorkspace.x_api_addon
                    ? isAr
                      ? 'مفعّلة'
                      : 'Enabled'
                    : isAr
                      ? 'غير مفعّلة'
                      : 'Disabled'}
                </strong>
              </div>
            </div>
            <div className="oma-billing__plan-editor">
              <label className="oma-billing__field">
                <span>{isAr ? 'الخطة الجديدة' : 'New plan'}</span>
                <select value={plan} onChange={(e) => setPlan(e.target.value)}>
                  <option value="starter">{isAr ? 'البداية' : 'Starter'}</option>
                  <option value="pro">{isAr ? 'الاحترافية' : 'Pro'}</option>
                  <option value="agency">{isAr ? 'الوكالة' : 'Agency'}</option>
                </select>
              </label>
              <label className="oma-billing__field">
                <span>{isAr ? 'المرجع / الإيصال' : 'Reference / receipt'}</span>
                <input value={reference} onChange={(e) => setReference(e.target.value)} />
              </label>
              <label className="oma-billing__field">
                <span>{isAr ? 'أيام التمديد' : 'Extend days'}</span>
                <input value={days} onChange={(e) => setDays(e.target.value)} />
              </label>
              <label className="oma-billing__field oma-billing__field--wide">
                <span>{isAr ? 'ملاحظة' : 'Note'}</span>
                <textarea value={note} onChange={(e) => setNote(e.target.value)} />
              </label>
            </div>
            <div className="oma-billing__admin-row">
              <Button
                type="primary"
                disabled={busy}
                onClick={() =>
                  void run(
                    () =>
                      adminActivateWorkspace(selected, {
                        plan_code: plan,
                        reference,
                        note,
                        days: days ? Number(days) : undefined,
                      }),
                    isAr ? 'تم تفعيل الخطة' : 'Plan activated',
                  )
                }
              >
                {isAr ? 'تفعيل الخطة' : 'Activate plan'}
              </Button>
              <Button
                disabled={busy}
                onClick={() =>
                  void run(
                    () => adminExtendWorkspace(selected, { days: Number(days || 0), note }),
                    isAr ? 'تم التمديد' : 'Extended',
                  )
                }
              >
                {isAr ? 'تمديد' : 'Extend'}
              </Button>
              <Button
                disabled={busy}
                onClick={() =>
                  void run(
                    () => adminCancelWorkspace(selected, { note }),
                    isAr ? 'تم الإلغاء' : 'Canceled',
                  )
                }
              >
                {isAr ? 'إلغاء الاشتراك' : 'Cancel subscription'}
              </Button>
            </div>
          </section>
        ) : (
          <div className="oma-billing__selection-hint">
            {isAr
              ? 'اختر مشتركاً من الجدول لعرض الخطة الحالية وإجراءات الإدارة.'
              : 'Select a subscriber from the table to view the current plan and management actions.'}
          </div>
        )}

        <div className="oma-billing__table-wrap">
          <table className="oma-billing__subscribers-table">
            <thead>
              <tr>
                <th>{isAr ? 'المشترك' : 'Subscriber'}</th>
                <th>{isAr ? 'الخطة' : 'Plan'}</th>
                <th>{isAr ? 'الحالة' : 'Status'}</th>
                <th>{isAr ? 'المزوّد' : 'Provider'}</th>
                <th>{isAr ? 'نهاية الفترة' : 'Period end'}</th>
                <th>{isAr ? 'الإضافة' : 'Add-on'}</th>
              </tr>
            </thead>
            <tbody>
              {filteredWorkspaces.map((workspace) => {
                const id = String(workspace.id);
                return (
                  <tr
                    key={id}
                    className={selected === id ? 'is-selected' : ''}
                    onClick={() => setSelected(id)}
                  >
                    <td>
                      <button
                        type="button"
                        className="oma-billing__subscriber-name"
                        onClick={() => setSelected(id)}
                      >
                        <strong>{textValue(workspace.name)}</strong>
                        <span>
                          {textValue(workspace.slug)} · {id.slice(0, 12)}
                        </span>
                      </button>
                    </td>
                    <td>
                      <span className="oma-billing__plan-chip">
                        {textValue(workspace.plan_code)}
                      </span>
                    </td>
                    <td>
                      <span
                        className={`oma-billing__status-pill is-${textValue(workspace.status, 'unknown')}`}
                      >
                        {statusLabel(textValue(workspace.status))}
                      </span>
                    </td>
                    <td>{textValue(workspace.provider)}</td>
                    <td>{dateValue(workspace.period_end, isAr)}</td>
                    <td>{workspace.x_api_addon ? (isAr ? 'مفعّلة' : 'Enabled') : '—'}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
          {!filteredWorkspaces.length ? (
            <p className="oma-billing__empty">
              {isAr
                ? 'لا توجد نتائج مطابقة للفلاتر الحالية.'
                : 'No subscribers match the current filters.'}
            </p>
          ) : null}
        </div>
      </section>

      <section className="oma-billing__admin-panel">
        <h2>{isAr ? 'طلبات التحويل اليدوي' : 'Manual payment orders'}</h2>
        <div
          className="oma-billing__filters"
          role="tablist"
          aria-label={isAr ? 'تصفية الحالة' : 'Filter by status'}
        >
          {STATUS_FILTERS.map((status) => (
            <button
              key={status}
              type="button"
              role="tab"
              aria-selected={statusFilter === status}
              className={statusFilter === status ? 'is-active' : ''}
              onClick={() => setStatusFilter(status)}
            >
              {statusLabel(status)}
            </button>
          ))}
        </div>
        <div className="oma-billing__orders">
          {filteredOrders.length ? (
            filteredOrders.map((order) => (
              <article key={order.id} className={`oma-billing__order is-${order.status}`}>
                <header className="oma-billing__order-head">
                  <div>
                    <strong>{order.reference}</strong>
                    <p>
                      {order.provider} · {order.plan_code} · {statusLabel(order.status)}
                    </p>
                  </div>
                  <span>{formatUsd(order.amount_inc_vat_cents)}</span>
                </header>
                <dl className="oma-billing__order-meta">
                  <div>
                    <dt>{isAr ? 'المحوِّل' : 'Sender'}</dt>
                    <dd>{order.transfer_sender_name || '—'}</dd>
                  </div>
                  <div>
                    <dt>{isAr ? 'الهاتف / الحساب' : 'Phone / account'}</dt>
                    <dd>{order.transfer_contact || '—'}</dd>
                  </div>
                  <div>
                    <dt>{isAr ? 'المبلغ المحوَّل' : 'Transferred'}</dt>
                    <dd>{formatUsd(order.transfer_amount_cents)}</dd>
                  </div>
                  <div>
                    <dt>{isAr ? 'التاريخ' : 'Date'}</dt>
                    <dd>{order.transfer_at ? order.transfer_at.slice(0, 10) : '—'}</dd>
                  </div>
                  <div>
                    <dt>{isAr ? 'مرجع المعاملة' : 'Transaction ref'}</dt>
                    <dd>{order.transfer_txn_ref || '—'}</dd>
                  </div>
                  <div>
                    <dt>{isAr ? 'مساحة العمل' : 'Workspace'}</dt>
                    <dd>
                      {order.tenant_id
                        ? (workspaceLabelById.get(order.tenant_id) ?? order.tenant_id)
                        : '—'}
                    </dd>
                  </div>
                </dl>
                {order.proof_note ? <p className="oma-billing__desc">{order.proof_note}</p> : null}
                <div className="oma-billing__admin-row">
                  {order.has_proof_image ? (
                    <Button disabled={busy} onClick={() => void previewReceipt(order.id)}>
                      {isAr ? 'عرض الإشعار' : 'View receipt'}
                    </Button>
                  ) : (
                    <span className="oma-billing__desc">
                      {isAr ? 'لا توجد صورة إشعار' : 'No receipt image'}
                    </span>
                  )}
                </div>
                {previewId === order.id && receipts[order.id] ? (
                  <figure className="oma-billing__receipt-preview">
                    <img
                      loading="lazy"
                      decoding="async"
                      src={receipts[order.id]}
                      alt={isAr ? 'صورة إشعار التحويل' : 'Transfer receipt'}
                    />
                  </figure>
                ) : null}
                {order.status === 'awaiting_payment' || order.status === 'proof_uploaded' ? (
                  <>
                    <label className="oma-billing__field">
                      <span>{isAr ? 'ملاحظة الموافقة أو الرفض' : 'Approve or reject note'}</span>
                      <textarea
                        value={reviewNotes[order.id] ?? ''}
                        onChange={(e) =>
                          setReviewNotes((prev) => ({ ...prev, [order.id]: e.target.value }))
                        }
                      />
                    </label>
                    <div className="oma-billing__admin-row">
                      <Button
                        type="primary"
                        disabled={busy}
                        onClick={() =>
                          void run(
                            () => adminReviewOrder(order.id, 'approve', reviewNotes[order.id]),
                            isAr ? 'تمت الموافقة' : 'Approved',
                          )
                        }
                      >
                        {isAr ? 'موافقة' : 'Approve'}
                      </Button>
                      <Button
                        disabled={busy}
                        onClick={() =>
                          void run(
                            () => adminReviewOrder(order.id, 'reject', reviewNotes[order.id]),
                            isAr ? 'تم الرفض' : 'Rejected',
                          )
                        }
                      >
                        {isAr ? 'رفض' : 'Reject'}
                      </Button>
                    </div>
                  </>
                ) : null}
              </article>
            ))
          ) : (
            <p className="oma-billing__desc">
              {isAr ? 'لا توجد طلبات في هذا التصفية.' : 'No orders match this filter.'}
            </p>
          )}
        </div>
      </section>
    </main>
  );
}
