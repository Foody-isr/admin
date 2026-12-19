'use client';

import Link from 'next/link';
import { FeatureDeniedNotice, FeatureUpgrade } from '@/components/billing/Entitlements';
import { allowsModulePath } from '@/lib/module-navigation';

import { useEffect, useState, useCallback } from 'react';
import { useParams, useRouter, usePathname } from 'next/navigation';
import { AuthProvider, useAuth } from '@/lib/auth-context';
import { RestaurantTimezone, RestaurantWeekStart } from '@/lib/restaurant-timezone-context';
import { PermissionsProvider, usePermissions } from '@/lib/permissions-context';
import { WsProvider } from '@/lib/ws-context';
import { useI18n } from '@/lib/i18n';
import { SidebarProvider, useSidebar } from '@/lib/sidebar-context';
import Sidebar from '@/components/Sidebar';
import { SettingsBreadcrumb } from '@/components/settings/SettingsBreadcrumb';
import TopBar from '@/components/TopBar';
import { SupportWorkspace } from '@/components/SupportWorkspace';
import { SupportPresence } from '@/components/SupportPresence';
import { useDesktopNavigation } from '@/components/common/NavigationFrame';
import PermissionRouteGuard from '@/components/PermissionRouteGuard';
import { PushResync } from '@/components/common/PushResync';
import AiDrawer from '@/components/ai/AiDrawer';
import { AiChatProvider } from '@/lib/ai-context';
import { SearchShortcutProvider } from '@/lib/search-shortcut';
import SearchModal from '@/components/search/SearchModal';
import { getRestaurant, Restaurant } from '@/lib/api';
import { isCourierRoleName } from '@/lib/courier-access';
import { DeliveryNavigation } from '@/components/delivery/DeliveryNavigation';
import { CourierShell } from '@/components/delivery/CourierShell';

// Slugs that map to an existing translation key in i18n.tsx. Anything not listed
// here falls back to a title-cased version of the slug.
const PAGE_SLUGS = [
  'dashboard',
  'menu',
  'kitchen',
  'orders',
  'transactions',
  'deliveries',
  'courierMode',
  'staff',
  'roles',
  'customers',
  'analytics',
  'settings',
  'billing',
  'marketing',
] as const;

function RestaurantGuard({ children, support = false }: { children: React.ReactNode; support?: boolean }) {
  const { isLoggedIn, loading, restaurantIds, user } = useAuth();
  const router = useRouter();
  const pathname = usePathname();
  const params = useParams();
  const { direction, t, setCurrency } = useI18n();
  const restaurantId = Number(params.restaurantId);
  const isFullscreen =
    pathname.endsWith('/website-v3') ||
    pathname.endsWith('/table-qr/print');

  const [restaurant, setRestaurant] = useState<Restaurant | null>(null);
  const [restaurantLoading, setRestaurantLoading] = useState(true);
  const [restaurantError, setRestaurantError] = useState(false);
  const [retryCount, setRetryCount] = useState(0);
  const [sidebarOpen, setSidebarOpen] = useState(false);

  const isRtl = direction === 'rtl';

  // Derive current page name from pathname
  const segments = pathname.split('/');
  const pageSlug = pathname.startsWith(`/${restaurantId}/orders/deliveries`)
    ? 'deliveries'
    : pathname.startsWith(`/${restaurantId}/orders/courier-mode`)
      ? 'courierMode'
      : segments[2] || 'dashboard';
  const loyaltyTitle = segments[4] === 'wallet' ? 'walletStudioTitle' : segments[3] === 'program' ? 'loyaltyProgramTitle' : 'loyaltyCheckoutNav';
  const pageName = pageSlug === 'loyalty' ? t(loyaltyTitle) : (PAGE_SLUGS as readonly string[]).includes(pageSlug)
    ? t(pageSlug)
    : pageSlug.charAt(0).toUpperCase() + pageSlug.slice(1);

  const toggleSidebar = useCallback(() => setSidebarOpen((prev) => !prev), []);
  const closeSidebar = useCallback(() => setSidebarOpen(false), []);

  useEffect(() => {
    if (loading) return;
    if (!isLoggedIn) {
      router.push('/login');
      return;
    }
    if (!Number.isSafeInteger(restaurantId) || restaurantId <= 0 || (user?.role === 'superadmin' ? !support : !restaurantIds.includes(restaurantId))) {
      router.push('/select-restaurant');
      return;
    }
    let active = true;
    setRestaurantLoading(true);
    setRestaurantError(false);
    getRestaurant(restaurantId)
      .then((r) => { if (active) { setRestaurant(r); setCurrency(r.currency); setRestaurantError(false); } })
      .catch(() => { if (active) setRestaurantError(true); })
      .finally(() => { if (active) setRestaurantLoading(false); });
    return () => { active = false; };
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [loading, isLoggedIn, restaurantId, restaurantIds, user?.role, support, retryCount]);

  if (loading || restaurantLoading) {
    return (
      <div className="min-h-dvh flex items-center justify-center">
        <div className="animate-spin w-8 h-8 border-4 border-brand-500 border-t-transparent rounded-full" />
      </div>
    );
  }

  if (restaurantError) {
    return (
      <div className="min-h-dvh flex flex-col items-center justify-center gap-4 px-6 text-center">
        <p className="text-fg-secondary">{t('workspaceLoadError')}</p>
        <button
          className="text-sm text-brand-500 underline"
          onClick={() => setRetryCount((c) => c + 1)}
        >
          {t('retry')}
        </button>
      </div>
    );
  }

  if (!isLoggedIn || !restaurant) return null;

  if (restaurant.module_access && !restaurant.module_access.modules.length) {
    return <main className="min-h-dvh px-4 py-8 sm:px-8">
      {pageSlug === 'billing' ? children : <div className="mx-auto max-w-lg space-y-4">
        <h1 className="text-2xl font-semibold">{t('foodyModuleStatus_' + restaurant.module_access.status)}</h1>
        <p>{t('foodyModulePaymentAccess')}</p>
        <Link className="btn-primary" href={`/${restaurantId}/billing`}>{t('billing')}</Link>
      </div>}
    </main>;
  }

  if (!allowsModulePath(restaurant.module_access, pathname)) {
    return <PermissionsProvider restaurantId={restaurantId}><FeatureUpgrade rid={restaurantId} access={restaurant.module_access!} path={pathname} /></PermissionsProvider>;
  }

  if (isFullscreen) {
    return (
      <PermissionsProvider restaurantId={restaurantId}>
        <WsProvider restaurantId={restaurantId}>
          <FeatureDeniedNotice rid={restaurantId} access={restaurant.module_access} />
          {!support && <PushResync restaurantId={restaurantId} />}
          {/* Fullscreen routes render their own chrome, so they still have to
              absorb the status-bar inset themselves (viewport-fit=cover). */}
          <div className="min-h-dvh pt-safe-t">
            <RestaurantWeekStart.Provider value={restaurant.week_start_day ?? 1}>
              <PermissionRouteGuard>{children}</PermissionRouteGuard>
            </RestaurantWeekStart.Provider>
          </div>
        </WsProvider>
      </PermissionsProvider>
    );
  }

  return (
    <PermissionsProvider restaurantId={restaurantId}>
      <WsProvider restaurantId={restaurantId}>
          <FeatureDeniedNotice rid={restaurantId} access={restaurant.module_access} />
        {!support && <PushResync restaurantId={restaurantId} />}
        <RestaurantExperience
          restaurant={restaurant}
          restaurantId={restaurantId}
          sidebarOpen={sidebarOpen}
          toggleSidebar={toggleSidebar}
          closeSidebar={closeSidebar}
          isRtl={isRtl}
          pageName={pageName}
        >
          <RestaurantTimezone.Provider value={restaurant.timezone || 'Asia/Jerusalem'}>
            <RestaurantWeekStart.Provider value={restaurant.week_start_day ?? 1}>
              <PermissionRouteGuard>{children}</PermissionRouteGuard>
            </RestaurantWeekStart.Provider>
          </RestaurantTimezone.Provider>
        </RestaurantExperience>
      </WsProvider>
    </PermissionsProvider>
  );
}

function RestaurantExperience({
  children,
  restaurant,
  restaurantId,
  sidebarOpen,
  toggleSidebar,
  closeSidebar,
  isRtl,
  pageName,
}: {
  children: React.ReactNode;
  restaurant: Restaurant;
  restaurantId: number;
  sidebarOpen: boolean;
  toggleSidebar: () => void;
  closeSidebar: () => void;
  isRtl: boolean;
  pageName: string;
}) {
  const { roleName, loading } = usePermissions();
  const { user } = useAuth();

  if (loading) {
    return (
      <div className="flex min-h-dvh items-center justify-center bg-[var(--bg)]">
        <div className="h-8 w-8 animate-spin rounded-full border-4 border-[var(--brand-500)] border-t-transparent" />
      </div>
    );
  }

  if (isCourierRoleName(roleName)) {
    return <CourierShell restaurant={restaurant}>{children}</CourierShell>;
  }

  return (
    <AiChatProvider key={`${user?.id}-${restaurantId}`} restaurantId={restaurantId}>
      <SearchShortcutProvider>
        <SidebarProvider>
          <RestaurantShell
            restaurant={restaurant}
            restaurantId={restaurantId}
            sidebarOpen={sidebarOpen}
            toggleSidebar={toggleSidebar}
            closeSidebar={closeSidebar}
            isRtl={isRtl}
              pageName={pageName}
          >
            {children}
          </RestaurantShell>
          <AiDrawer />
          <SearchModal />
        </SidebarProvider>
      </SearchShortcutProvider>
    </AiChatProvider>
  );
}

function RestaurantShell({
  children,
  restaurant,
  restaurantId,
  sidebarOpen,
  toggleSidebar,
  closeSidebar,
  isRtl,
  pageName,
}: {
  children: React.ReactNode;
  restaurant: Restaurant;
  restaurantId: number;
  sidebarOpen: boolean;
  toggleSidebar: () => void;
  closeSidebar: () => void;
  isRtl: boolean;
  pageName: string;
}) {
  const pathname = usePathname();
  const showMerchantPresence = useAuth().user?.role !== 'superadmin';
  const courierPreview = pathname === `/${restaurantId}/orders/courier-mode`;
  const { collapsed } = useSidebar();
  const desktop = useDesktopNavigation();
  const { t } = useI18n();
  // Sidebar widths come from tokens (260 / 72) — keep these arbitrary classes
  // in sync with --sidebar-w / --sidebar-w-collapsed in globals.css.
  const marginClass = collapsed
    ? isRtl
      ? 'lg:mr-[var(--sidebar-w-collapsed)]'
      : 'lg:ml-[var(--sidebar-w-collapsed)]'
    : isRtl
      ? 'lg:mr-[var(--sidebar-w)]'
      : 'lg:ml-[var(--sidebar-w)]';
  return (
    <div className="h-dvh flex">
      <a href="#workspace-content" className="sr-only focus:not-sr-only focus:fixed focus:top-3 focus:start-3 focus:z-[100] focus:bg-[var(--surface)] focus:p-3">{t('skipToContent')}</a>
      <div className="flex flex-1 min-w-0">
        <Sidebar
          restaurantId={restaurantId}
          restaurantName={restaurant.name}
          moduleAccess={restaurant.module_access}
          isOpen={sidebarOpen}
          onClose={closeSidebar}
        />
        <main data-workspace-shell
          className={`flex-1 min-w-0 overflow-y-auto overflow-x-hidden transition-[margin] duration-200 ${marginClass}`}
        >
          {!desktop && <TopBar
            restaurantId={restaurantId}
            restaurantName={restaurant.name}
            pageName={pageName}
            onToggleSidebar={toggleSidebar}
          />}
          <div id="workspace-content" tabIndex={-1}
            className={`min-w-0 px-4 pt-6 pb-[max(var(--s-6),var(--safe-bottom))] sm:px-6 lg:px-8 lg:pt-8 ${courierPreview ? "flex h-[calc(100dvh-var(--topbar-total-h))] flex-col lg:h-dvh" : ""}`}
          >
            {showMerchantPresence && <SupportPresence key={restaurantId} restaurantId={restaurantId} />}
            <SettingsBreadcrumb restaurantId={restaurantId} />
            <DeliveryNavigation rid={restaurantId} pathname={pathname} access={restaurant.module_access} />
            {courierPreview ? <div className="min-h-0 flex-1 [--courier-height:100%]">{children}</div> : children}
          </div>
        </main>
      </div>
    </div>
  );
}

function RestaurantEntry({ children }: { children: React.ReactNode }) {
  const { restaurantId } = useParams();
  const { user, loading } = useAuth();
  if (loading) return null;
  const rid = Number(restaurantId);
  if (user?.role === 'superadmin') {
    return <SupportWorkspace key={rid} restaurantId={rid}>
      <RestaurantGuard support>{children}</RestaurantGuard>
    </SupportWorkspace>;
  }
  return <RestaurantGuard key={rid}>{children}</RestaurantGuard>;
}

export default function RestaurantLayout({ children }: { children: React.ReactNode }) {
  return <AuthProvider><RestaurantEntry>{children}</RestaurantEntry></AuthProvider>;
}
