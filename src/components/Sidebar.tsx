'use client';

import type { FoodyModuleAccess } from '@/lib/api';
import { deliveryDestinations, isDeliveryPage } from '@/lib/delivery-navigation';
import { allowsModulePath, hasFoodyBillingPortal } from '@/lib/module-navigation';

import Link from 'next/link';
import { loyaltyCheckoutEnabled } from '@/lib/loyalty-checkout';
import { useAi } from '@/lib/ai-context';
import { Sparkles as AiSparkles } from 'lucide-react';
import SupportLauncher from './help/SupportLauncher';
import { isSettingsDestinationActive, visibleSettingsNavigation } from '@/lib/settings-navigation';
import RestaurantAccountMenu from './RestaurantAccountMenu';
import SearchTriggerButton from './search/SearchTriggerButton';
import { NavigationFrame, useDesktopNavigation } from './common/NavigationFrame';
import { useEffect, useState } from 'react';
import { usePathname } from 'next/navigation';
import { useAuth } from '@/lib/auth-context';
import { usePermissions } from '@/lib/permissions-context';
import { useWs } from '@/lib/ws-context';
import { useI18n } from '@/lib/i18n';
import { useTheme } from '@/lib/theme-context';
import { getFoodyBilling, getLowStockCount, getPrepLowStockCount } from '@/lib/api';
import {
  LockKeyhole,
  Home,
  CalendarDays,
  Menu as MenuIcon,
  ClipboardList,
  ReceiptText,
  Users,
  BarChart3,
  Settings,
  Globe,
  UserCog,
  Building2,
  X,
  ChevronDown,
  ChevronRight,
  ChevronLeft,
  Flame,
  Sun,
  Moon,
  Truck,
  PartyPopper,
  type LucideIcon,
} from 'lucide-react';
import { useSidebar } from '@/lib/sidebar-context';
import { isCourierRoleName } from '@/lib/courier-access';

interface SubItem {
  href: string;
  labelKey: string;
  badge?: number;
  /**
   * Permissions granting access to this entry (any one of them). Needed when a
   * section groups pages with different gates — Clients holds both the customer
   * list and Promotions, which not every role may see.
   */
  perm?: string[];
  /** Hide this entry when the sidebar is shown as the mobile drawer (<lg). */
  desktopOnly?: boolean;
  exact?: boolean;
}

interface SubItemGroup {
  labelKey: string;
  items: SubItem[];
}

interface NavItem {
  href: string;
  labelKey: string;
  icon: LucideIcon;
  perm?: string[];
  subItems?: SubItem[];
  subGroups?: SubItemGroup[];
  /** Override the href used when clicking the main nav item (defaults to first sub-item). */
  clickHref?: string;
  /** Hide this entry when the sidebar is shown as the mobile drawer (<lg). */
  desktopOnly?: boolean;
  /** Start a distinct sales-channel section before this destination. */
  section?: 'channels';
}

interface SidebarProps {
  restaurantId: number;
  restaurantName?: string;
  moduleAccess?: FoodyModuleAccess;
  isOpen: boolean;
  onClose: () => void;
}

/** Restaurant navigation with permission-scoped destinations and account access. */
export default function Sidebar({ restaurantId, restaurantName, moduleAccess, isOpen, onClose }: SidebarProps) {
  const pathname = usePathname();
  const { theme, toggleTheme } = useTheme();
  const userId = useAuth().user?.id;
  const { openDrawer: openAssistant } = useAi();
  const { hasAnyPermission, isOwner, roleName, loading: permissionsLoading } = usePermissions();
  const { status: wsStatus } = useWs();
  const { t, direction } = useI18n();
  const { collapsed: storedCollapsed, toggleCollapsed, setCollapsed } = useSidebar();
  const desktop = useDesktopNavigation();
  const collapsed = desktop && storedCollapsed;

  const [lowStockCount, setLowStockCount] = useState(0);
  const [lowPrepCount, setLowPrepCount] = useState(0);
  const [billingAccessScope, setBillingAccessScope] = useState<string | null>(null);
  const [expansion, setExpansion] = useState<{ pathname: string; overrides: Record<string, boolean> }>({ pathname, overrides: {} });
  const overrides = expansion.pathname === pathname ? expansion.overrides : {};
  const billingScope = !permissionsLoading && isOwner && userId
    ? `${restaurantId}:${userId}`
    : null;
  const settingsGroups = visibleSettingsNavigation(
    restaurantId, hasAnyPermission, billingScope !== null && billingAccessScope === billingScope,
  );

  useEffect(() => {
    if (!billingScope) return;
    const request = new AbortController();
    getFoodyBilling(restaurantId, request.signal)
      .then((view) => {
        if (!request.signal.aborted) setBillingAccessScope(hasFoodyBillingPortal(view) ? billingScope : null);
      })
      .catch(() => {
        if (!request.signal.aborted) setBillingAccessScope(null);
      });
    return () => request.abort();
  }, [billingScope, restaurantId]);

  useEffect(() => {
    if (permissionsLoading || isCourierRoleName(roleName)) return;
    if (!moduleAccess?.enforced || moduleAccess.capabilities?.includes('stock_management')) getLowStockCount(restaurantId).then(setLowStockCount).catch(() => {});
    if (!moduleAccess?.enforced || moduleAccess.capabilities?.includes('preparation')) getPrepLowStockCount(restaurantId).then(setLowPrepCount).catch(() => {});
  }, [permissionsLoading, restaurantId, roleName, moduleAccess]);

  const base = `/${restaurantId}`;
  const deliveryHome = deliveryDestinations(restaurantId, moduleAccess, hasAnyPermission)[0];
  const isRtl = direction === 'rtl';

  function toggleKey(key: string, expanded: boolean) {
    setExpansion(current => ({ pathname, overrides: { ...(current.pathname === pathname ? current.overrides : {}), [key]: !expanded } }));
  }

  const allNav: NavItem[] = [
    { href: `${base}/dashboard`, labelKey: 'dashboardHome', icon: Home },
    { href: `${base}/calendar`, labelKey: 'restaurantCalendar', icon: CalendarDays, perm: ['settings.view', 'settings.edit'] },
    {
      href: `${base}/menu`,
      labelKey: 'menu',
      icon: MenuIcon,
      perm: ['menu.view', 'menu.edit'],
      clickHref: `${base}/menu/items`,
      // Flattened — no "Articles" subtitle/group header in the sidebar.
      // Rotation + AI Import routes removed (not in use).
      subItems: [
        { href: `${base}/menu/items`, labelKey: 'itemLibrary' },
        { href: `${base}/menu/menus`, labelKey: 'menus' },
        { href: `${base}/menu/stock`, labelKey: 'saleStockTitle' },
        { href: `${base}/menu/categories`, labelKey: 'categories' },
        { href: `${base}/menu/modifier-sets`, labelKey: 'modifierSets' },
        { href: `${base}/menu/options`, labelKey: 'options' },
        { href: `${base}/menu/pos-discounts`, labelKey: 'posStaffDiscounts', perm: ['menu.view', 'menu.edit'] },
      ],
    },
    {
      href: `${base}/kitchen`,
      labelKey: 'kitchen',
      icon: Flame,
      perm: ['kitchen.view', 'kitchen.manage'],
      clickHref: `${base}/kitchen/daily-operations`,
      subItems: [
        { href: `${base}/kitchen/daily-operations`, labelKey: 'today' },
        { href: `${base}/kitchen/stock`, labelKey: 'stock', badge: lowStockCount },
        { href: `${base}/kitchen/prep`, labelKey: 'preparations', badge: lowPrepCount },
        { href: `${base}/kitchen/traceability`, labelKey: 'traceTitle' },
        { href: `${base}/kitchen/suppliers`, labelKey: 'purchases' },
        { href: `${base}/kitchen/food-cost`, labelKey: 'costsAndMargins' },
      ],
    },
    {
      href: `${base}/orders/all`,
      labelKey: 'orders',
      icon: ClipboardList,
      perm: ['orders.view', 'orders.manage'],
      clickHref: `${base}/orders/all`,
      subItems: [
        { href: `${base}/orders/all`, labelKey: 'orders' },
        { href: `${base}/orders/production`, labelKey: 'productionTitle' },
      ],
    },
    ...(deliveryHome ? [{ href: base + deliveryHome.path, labelKey: 'deliveries', icon: Truck }] : []),
    { href: `${base}/transactions`, labelKey: 'transactions', icon: ReceiptText, perm: ['payments.view', 'payments.manage'] },
    ...(loyaltyCheckoutEnabled ? [{ href: `${base}/loyalty/checkouts`, labelKey: 'loyaltyCheckoutNav', icon: ClipboardList, perm: ['payments.view', 'payments.manage'] }] : []),
    {
      // Everything aimed at the customer lives here: who they are, and what we
      // offer them. Promotions keep their /marketing/* route, whose permission
      // gate is keyed on that path segment.
      href: `${base}/customers`,
      labelKey: 'customers',
      icon: Users,
      perm: ['customers.view', 'customers.manage', 'settings.view', 'settings.edit', 'discounts.view', 'discounts.edit'],
      subItems: [
        { href: `${base}/customers`, labelKey: 'customers', perm: ['customers.view', 'customers.manage'] },
        { href: `${base}/loyalty/program`, labelKey: 'loyaltyProgramTitle', perm: ['settings.view', 'settings.edit'] },
        { href: `${base}/marketing/discounts`, labelKey: 'discounts', perm: ['discounts.view', 'discounts.edit'] },
      ],
    },
    {
      href: `${base}/analytics`,
      labelKey: 'reports',
      icon: BarChart3,
      perm: ['analytics.view'],
      subItems: [
        { href: `${base}/analytics/overview`, labelKey: 'overview' },
        { href: `${base}/analytics/items`, labelKey: 'salesByItem' },
        { href: `${base}/analytics/customers`, labelKey: 'salesByCustomer' },
      ],
    },
    {
      href: `${base}/staff`,
      labelKey: 'staff',
      icon: UserCog,
      perm: ['staff.view', 'staff.manage', 'roles.manage', 'shifts.view', 'shifts.manage'],
      desktopOnly: true,
      subItems: [
        { href: `${base}/staff`, labelKey: 'staffMembers', perm: ['staff.view', 'staff.manage'] },
        { href: `${base}/roles`, labelKey: 'rolesPermissions', perm: ['roles.manage', 'staff.manage'] },
        { href: `${base}/staff/table-service`, labelKey: 'floorService', perm: ['staff.manage'] },
        { href: `${base}/staff/shifts`, labelKey: 'shiftReports', perm: ['shifts.view', 'shifts.manage'] },
        { href: `${base}/staff/devices`, labelKey: 'posAccess', perm: ['shifts.manage'] },
      ],
    },
    {
      href: `${base}/catering/services`,
      labelKey: 'nav_catering',
      icon: PartyPopper,
      perm: ['catering.view', 'catering.manage'],
      subItems: [
        { href: `${base}/catering/services`, labelKey: 'nav_catering_services', perm: ['catering.view', 'catering.manage'] },
        { href: `${base}/catering/branches`, labelKey: 'nav_catering_branches', perm: ['catering.manage'] },
        { href: `${base}/catering/quotes`, labelKey: 'nav_catering_quotes', perm: ['catering.view', 'catering.manage'] },
        { href: `${base}/catering/events`, labelKey: 'nav_catering_events', perm: ['catering.view', 'catering.manage'] },
        { href: `${base}/catering/routing`, labelKey: 'nav_catering_routing', perm: ['catering.manage'] },
      ],
    },
    { href: `${base}/chain/branches`, labelKey: 'chain_branches', icon: Building2, perm: ['chain.manage'] },
    {
      href: `${base}/settings`,
      labelKey: 'settings',
      icon: Settings,
      subGroups: settingsGroups.map(group => ({ ...group, items: group.items.filter(item => !isDeliveryPage(item.href)) })),
    },
    {
      href: `${base}/website-v3`,
      labelKey: 'foodyOnline',
      icon: Globe,
      section: 'channels',
      perm: ['settings.edit'],
      desktopOnly: true,
    },
  ];
  const courierNav: NavItem[] = [
    {
      href: `${base}/orders/deliveries`,
      labelKey: 'deliveries',
      icon: Truck,
      perm: ['orders.view'],
    },
  ];
  // A section is visible when the user holds any of its permissions; its
  // sub-entries are then filtered on their own gate, so a section that mixes
  // gates (Clients: customer list + Promotions) only ever offers the pages the
  // user can actually open. Dropping a section left with no sub-entry keeps a
  // section from becoming a dead link.
  const nav = (permissionsLoading ? [] : isCourierRoleName(roleName) ? courierNav : allNav)
    .filter((item) => !item.perm || hasAnyPermission(...item.perm))
    // Customers groups independently gated customer, loyalty and discount routes.
    .filter(item => item.labelKey === 'customers' || moduleAccess?.enforced || allowsModulePath(moduleAccess, item.href))
    .map(item => ({
      ...item,
      subItems: item.subItems?.filter(s => (!s.perm || hasAnyPermission(...s.perm)) && (moduleAccess?.enforced || allowsModulePath(moduleAccess, s.href))),
      subGroups: item.subGroups?.map(group => ({ ...group, items: group.items.filter(s => (moduleAccess?.enforced || allowsModulePath(moduleAccess, s.href))) }))
        .filter(group => group.items.length > 0),
    }))
    .filter((item) => (!item.subItems || item.subItems.length > 0) && (!item.subGroups || item.subGroups.length > 0));

  function getSubHrefs(item: NavItem): string[] {
    return [
      ...(item.subItems?.map((s) => s.href) ?? []),
      ...(item.subGroups?.flatMap((g) => g.items.map((s) => s.href)) ?? []),
    ];
  }

  function isPathActive(href: string): boolean {
    return pathname === href || pathname.startsWith(href + '/');
  }

  function isItemActive(item: NavItem): boolean {
    if (isDeliveryPage(pathname)) return item.labelKey === 'deliveries';
    if (isPathActive(item.href)) return true;
    return getSubHrefs(item).some(isPathActive);
  }

  function getNavHref(item: NavItem): string {
    if (item.clickHref) return item.clickHref;
    if (item.subItems) return item.subItems[0].href;
    if (item.subGroups) return item.subGroups[0].items[0].href;
    return item.href;
  }

  function hasChildren(item: NavItem): boolean {
    return !!(item.subItems?.length || item.subGroups?.length);
  }

  const sidebarWidth = collapsed
    ? 'w-[var(--sidebar-w-collapsed)]'
    : 'w-[var(--sidebar-w)]';

  return (
    <>
      <NavigationFrame open={isOpen} onClose={onClose}
        className={`
          restaurant-sidebar fixed top-0 z-30 h-dvh pt-safe-t pb-safe-b flex flex-col overflow-y-auto bg-[var(--sidebar-bg)]
          ${sidebarWidth}
          transition-[width,transform] duration-200 ease-in-out
          lg:translate-x-0
          ${isRtl ? 'right-0 border-l' : 'left-0 border-r'}
          border-[var(--line)]
          ${isOpen ? 'translate-x-0' : isRtl ? 'translate-x-full' : '-translate-x-full'}
        `}
      >
        <div className={collapsed ? 'p-3' : 'space-y-4 p-4'}>
          <RestaurantAccountMenu restaurantId={restaurantId} restaurantName={restaurantName ?? 'Foody'} collapsed={collapsed} onNavigate={onClose} />
          {!collapsed && <SearchTriggerButton placement="sidebar" />}
        </div>

        {/* Mobile close button */}
        <div className="flex items-center justify-between px-4 py-2 lg:hidden">
          <span className="text-xs font-semibold text-[var(--fg-muted)]">
            {t('menu')}
          </span>
          <button onClick={onClose} aria-label={t('close')} className="p-2 rounded hover:bg-[var(--sidebar-hover)]">
            <X className="w-5 h-5 text-[var(--fg-muted)]" />
          </button>
        </div>

        {/* Navigation */}
        <nav aria-label={t('mainNavigation')} data-collapsed={collapsed || undefined} className="restaurant-sidebar-nav flex-1 overflow-y-auto">
          {nav.map((item) => {
            const isActive = isItemActive(item);
            const expanded = overrides[item.labelKey] ?? isActive;
            const children = hasChildren(item);
            const totalBadge =
              (item.subItems?.reduce((a, s) => a + (s.badge ?? 0), 0) ?? 0) +
              (item.subGroups?.reduce(
                (a, g) => a + g.items.reduce((ga, s) => ga + (s.badge ?? 0), 0),
                0,
              ) ?? 0);

            return (
              <div key={item.labelKey} className={item.desktopOnly ? 'max-lg:hidden' : undefined}>
                {item.section === 'channels' && (
                  <hr className="mx-2 my-4 border-0 border-t border-[var(--line)]" />
                )}
                {/* Top-level row */}
                {children ? (
                  // Expanding a section keeps the current workspace visible.
                  <button
                    aria-label={t(item.labelKey)}
                    title={collapsed ? t(item.labelKey) : undefined}
                    aria-expanded={!collapsed && expanded}
                    aria-controls={`nav-${item.labelKey}`}
                    onClick={() => {
                      if (collapsed) {
                        setCollapsed(false);
                        setExpansion(current => ({ pathname, overrides: { ...(current.pathname === pathname ? current.overrides : {}), [item.labelKey]: true } }));
                      } else {
                        toggleKey(item.labelKey, expanded);
                      }
                    }}
                    className="restaurant-nav-row justify-between"
                  >
                    <div className="flex items-center gap-2 min-w-0">
                      <item.icon aria-hidden className="size-5 shrink-0" />
                      {!collapsed && <span className="truncate">{t(item.labelKey)}</span>}
                    </div>
                    {!collapsed && (
                      <div className="flex items-center gap-[var(--s-2)]">
                        {totalBadge > 0 && (
                          <span className="text-[10px] font-semibold px-1.5 py-0.5 rounded-r-full min-w-[18px] text-center bg-[var(--surface-2)] text-[var(--fg-muted)]">
                            {totalBadge}
                          </span>
                        )}
                        <ChevronDown
                          aria-hidden
                          className={`restaurant-nav-chevron ${
                            expanded ? 'rotate-180' : ''
                          }`}
                        />
                      </div>
                    )}
                  </button>
                ) : (
                  <Link
                    href={getNavHref(item)}
                    aria-label={t(item.labelKey)}
                    aria-current={isActive ? 'page' : undefined}
                    title={collapsed ? t(item.labelKey) : undefined}
                    onClick={onClose}
                    className="restaurant-nav-row"
                  >
                    <item.icon aria-hidden className="size-5 shrink-0" />
                    {!collapsed && <span className="flex-1 truncate">{t(item.labelKey)}</span>}
                    {!allowsModulePath(moduleAccess, getNavHref(item)) && <LockKeyhole aria-label={t('foodyUpgradeTitle')} className="size-3.5 shrink-0 text-[var(--fg-muted)]" />}
                    {item.labelKey === 'orders' && !collapsed && (
                      <span
                        className={`w-2 h-2 rounded-full shrink-0 ${
                          wsStatus === 'connected'
                            ? 'bg-[var(--success-500)]'
                            : wsStatus === 'connecting'
                              ? 'bg-[var(--warning-500)] animate-pulse'
                              : 'bg-[var(--danger-500)]'
                        }`}
                        title={`WebSocket: ${wsStatus}`}
                      />
                    )}
                  </Link>
                )}

                {/* Expanded sub-items */}
                {children && expanded && !collapsed && (
                  <div id={`nav-${item.labelKey}`} className="mt-0.5 space-y-0.5 ps-5">
                    {item.subGroups?.map((group) => {
                      const groupKey = `${item.labelKey}-${group.labelKey}`;
                      const groupActive = group.items.some(sub => isSettingsDestinationActive(pathname, sub));
                      const groupExpanded = overrides[groupKey] ?? groupActive;
                      return <div key={groupKey}>
                        <button type="button" aria-expanded={groupExpanded} aria-controls={`nav-${groupKey}`}
                          onClick={() => toggleKey(groupKey, groupExpanded)}
                          className="restaurant-nav-sub justify-between">
                          <span>{t(group.labelKey)}</span>
                          <ChevronDown aria-hidden className={`restaurant-nav-chevron ${groupExpanded ? 'rotate-180' : ''}`} />
                        </button>
                        {groupExpanded && <div id={`nav-${groupKey}`} className="ps-3">
                          {group.items.map(sub => <SubLink key={sub.href} href={sub.href} label={t(sub.labelKey)}
                            locked={!allowsModulePath(moduleAccess, sub.href)} active={isSettingsDestinationActive(pathname, sub)} desktopOnly={sub.desktopOnly} onClick={onClose} />)}
                        </div>}
                      </div>;
                    })}
                    {item.subItems?.map((sub) => {
                      const active = isPathActive(sub.href);
                      return (
                        <SubLink
                          key={sub.href}
                          href={sub.href}
                          label={t(sub.labelKey)}
                          locked={!allowsModulePath(moduleAccess, sub.href)}
                          badge={sub.badge}
                          active={active}
                          desktopOnly={sub.desktopOnly}
                          onClick={onClose}
                        />
                      );
                    })}
                  </div>
                )}
              </div>
            );
            })
          }
        </nav>

        {/* Display controls */}
        <div className="border-t border-[var(--line)]">
          <div className={collapsed ? 'grid grid-cols-1' : 'flex'}>
            {(isOwner || hasAnyPermission('kitchen.view', 'kitchen.manage', 'analytics.view')) && (
              <button
                type="button"
                className="flex-1 h-11 flex items-center justify-center gap-1.5 text-sm font-medium hover:bg-[var(--sidebar-hover)]"
                aria-label={t('aiAssistant')}
                onClick={() => { onClose(); openAssistant(); }}
              >
                <AiSparkles size={18} />{!collapsed && 'AI'}
              </button>
            )}
            <SupportLauncher />
            <button
              onClick={toggleTheme}
              className="flex-1 h-11 flex items-center justify-center text-[var(--fg-muted)] hover:bg-[var(--sidebar-hover)] hover:text-[var(--fg)] transition-colors duration-fast ease-out"
              title={theme === 'dark' ? t('lightMode') : t('darkMode')}
            >
              {theme === 'dark' ? (
                <Sun className="w-4 h-4" />
              ) : (
                <Moon className="w-4 h-4" />
              )}
            </button>
            <button
              onClick={toggleCollapsed}
              className="flex-1 h-11 flex items-center justify-center text-[var(--fg-muted)] hover:bg-[var(--sidebar-hover)] hover:text-[var(--fg)] transition-colors duration-fast ease-out"
              title={collapsed ? t('expandSidebar') : t('collapseSidebar')}
            >
              {collapsed ? (
                isRtl ? (
                  <ChevronLeft className="w-4 h-4" />
                ) : (
                  <ChevronRight className="w-4 h-4" />
                )
              ) : isRtl ? (
                <ChevronRight className="w-4 h-4" />
              ) : (
                <ChevronLeft className="w-4 h-4" />
              )}
            </button>
          </div>
        </div>
      </NavigationFrame>
    </>
  );
}

function SubLink({
  href,
  label,
  badge,
  locked,
  active,
  desktopOnly,
  onClick,
}: {
  href: string;
  label: string;
  badge?: number;
  locked?: boolean;
  active: boolean;
  desktopOnly?: boolean;
  onClick?: () => void;
}) {
  return (
    <Link
      href={href}
      aria-current={active ? 'page' : undefined}
      onClick={onClick}
      className={`restaurant-nav-sub justify-between ${desktopOnly ? 'max-lg:hidden' : ''}`}
    >
      <span className="truncate">{label}</span>
      {locked && <LockKeyhole aria-hidden className="size-3.5 shrink-0 text-[var(--fg-muted)]" />}
      {badge !== undefined && badge > 0 && (
        <span
          className={`text-[10px] font-semibold px-1.5 py-0.5 rounded-r-full min-w-[18px] text-center ${
            active
              ? 'bg-[color-mix(in_oklab,var(--brand-500)_18%,transparent)] text-[var(--brand-500)]'
              : 'bg-[var(--surface-2)] text-[var(--fg-muted)]'
          }`}
        >
          {badge}
        </span>
      )}
    </Link>
  );
}
