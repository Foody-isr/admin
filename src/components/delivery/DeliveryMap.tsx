'use client';

import { Fragment, useEffect, useMemo, useRef, useState } from 'react';
import { Marker, Polyline, Tooltip, useMap } from 'react-leaflet';
import { DeliveryTiles } from '@/components/delivery/DeliveryTiles';
import { LeafletSurface } from '@/components/delivery/LeafletSurface';
import L from 'leaflet';
import { LocateFixedIcon, PlusIcon, MinusIcon } from 'lucide-react';
import 'leaflet/dist/leaflet.css';
import type { RoadLeg, RouteStop } from '@/lib/delivery';
import { useI18n } from '@/lib/i18n';
import { validZoneCoordinate } from '@/lib/delivery-zone-state';
import { cn } from '@/lib/utils';

export interface RouteLayer {
  pinsOnly?: boolean;
  geometry?: RoadLeg[];
  routingProvider?: string;
  routeId?: number;
  label?: string;
  courierId: number;
  color: string;
  stops: RouteStop[];
  start?: { lat: number; lng: number };
  end?: { lat: number; lng: number };
}

export interface CourierMarker {
  courierId: number;
  color: string;
  lat: number;
  lng: number;
  stale?: boolean;
}

/** A point on one dispatch route, identified independently of its current position in the list. */
export type RouteMapPoint = number | 'start' | 'end';

export interface DeliveryMapProps {
  restaurantId: number;
  geometry?: RoadLeg[];
  routingProvider?: string;
  /** Single-route convenience (courier view). Ignored if `routes` is provided. */
  stops?: RouteStop[];
  /** Optional endpoints for the single courier route. */
  start?: { lat: number; lng: number };
  end?: { lat: number; lng: number };
  /** Multi-route (dispatcher view), each colored per courier. */
  routes?: RouteLayer[];
  /** Last received courier positions, updated without reloading the map. */
  couriers?: CourierMarker[];
  selectedQueueOrderId?: number;
  queueOrders?: { id: number; lat: number; lng: number }[];
  onQueueClick?: (orderId: number) => void;
  onPointCountChange?: (count: number) => void;
  restaurant?: { lat: number; lng: number };
  highlightCourierId?: number | null;
  highlightRouteId?: number | null;
  onRouteSelect?: (id: number | null) => void;
  onStopClick?: (stop: RouteStop) => void;
  /** Courier-only presentation; dispatcher maps keep their existing markers and controls. */
  variant?: 'default' | 'courier';
  selectedStopId?: number | null;
  focusedPoint?: RouteMapPoint;
  onFitRoute?: () => void;
  onEndpointClick?: (point: 'start' | 'end') => void;
  className?: string;
}

const BRAND = '#525252';
const RESTAURANT_GREEN = '#5BBF84';

function isLocatedStop(stop: RouteStop): stop is RouteStop & { lat: number; lng: number } {
  return !stop.needs_geocode && stop.lat != null && stop.lng != null && validZoneCoordinate({ lat: stop.lat, lng: stop.lng }) && (stop.lat !== 0 || stop.lng !== 0);
}

const HOME_ICON = L.divIcon({
  className: 'foody-home-pin',
  html: `<div style="background:${RESTAURANT_GREEN};color:#10271a;width:26px;height:26px;border-radius:7px;display:flex;align-items:center;justify-content:center;font-weight:700;box-shadow:0 2px 6px rgba(0,0,0,.4);border:2px solid #fff">★</div>`,
  iconSize: [26, 26],
  iconAnchor: [13, 13],
});

const START_ICON = L.divIcon({
  className: 'foody-route-start-pin',
  html: `<div style="background:${RESTAURANT_GREEN};color:#10271a;width:26px;height:26px;border-radius:50%;display:flex;align-items:center;justify-content:center;font-weight:800;box-shadow:0 2px 6px rgba(0,0,0,.4);border:2px solid #fff">▶</div>`,
  iconSize: [26, 26],
  iconAnchor: [13, 13],
});

const END_ICON = L.divIcon({
  className: 'foody-route-end-pin',
  html: `<div style="background:#252525;color:#fff;width:26px;height:26px;border-radius:7px;display:flex;align-items:center;justify-content:center;font-weight:800;box-shadow:0 2px 6px rgba(0,0,0,.4);border:2px solid #fff">⚑</div>`,
  iconSize: [26, 26],
  iconAnchor: [13, 13],
});

const SELECTED_START_ICON = L.divIcon({ ...START_ICON.options, className: 'foody-route-start-pin foody-selected-endpoint' });
const SELECTED_END_ICON = L.divIcon({ ...END_ICON.options, className: 'foody-route-end-pin foody-selected-endpoint' });

const numberedIconCache = new Map<string, L.DivIcon>();
function numberedIcon(label: string, color: string, selected = false): L.DivIcon {
  const key = `${label}|${color}|${selected}`;
  let icon = numberedIconCache.get(key);
  if (!icon) {
    icon = L.divIcon({
      className: selected ? 'foody-stop-pin foody-selected-pin' : 'foody-stop-pin',
      html: `<div style="background:${color};color:#fff;margin:3px;width:22px;height:22px;border-radius:50%;display:flex;align-items:center;justify-content:center;font-weight:600;font-size:12px;box-shadow:${selected ? '0 0 0 4px #fff,0 0 0 7px var(--brand-ink)' : '0 1px 4px #0004'};border:2px solid #fff">${label}</div>`,
      iconSize: [28, 28],
      iconAnchor: [14, 14],
    });
    numberedIconCache.set(key, icon);
  }
  return icon;
}

const courierStopIconCache = new Map<string, L.DivIcon>();
function courierStopIcon(sequence: number, selected: boolean): L.DivIcon {
  const key = `${sequence}|${selected}`;
  let icon = courierStopIconCache.get(key);
  if (!icon) {
    icon = L.divIcon({
      className: 'foody-courier-stop-pin',
      html: `<div class="foody-courier-stop-label" data-selected="${selected}" style="width:34px;height:34px;border-radius:var(--courier-pin-radius,10px 10px 10px 2px);display:grid;place-items:center;border:2px solid var(--courier-pin-edge,#245b8c);box-shadow:0 2px 6px #0003;background:${selected ? 'var(--courier-pin-current,#245b8c)' : 'var(--courier-pin-surface,#fff)'};color:${selected ? 'var(--courier-pin-current-text,#fff)' : 'var(--courier-pin-edge,#245b8c)'};font-size:14px;font-weight:700">${sequence}</div>`,
      iconSize: [34, 34], iconAnchor: [17, 34],
    });
    courierStopIconCache.set(key, icon);
  }
  return icon;
}

function CourierMapControls({ points, onFit }: { points: [number, number][]; onFit: () => void }) {
  const map = useMap();
  const { t } = useI18n();
  const buttonClass = 'grid h-11 w-11 place-items-center rounded-full border border-[var(--line)] bg-[var(--surface)] text-[var(--fg)] shadow-2 focus-visible:outline focus-visible:outline-2 focus-visible:outline-[var(--info-500)]';
  return <div className="foody-courier-map-controls absolute bottom-16 end-3 z-[500] flex flex-col gap-2">
    <button type="button" className={buttonClass} aria-label={t('courierFitRoute')} disabled={points.length === 0} onClick={onFit}><LocateFixedIcon className="h-5 w-5" /></button>
    <button type="button" className={buttonClass} aria-label={t('deliveryZoneZoomIn')} onClick={() => map.zoomIn()}><PlusIcon className="h-5 w-5" /></button>
    <button type="button" className={buttonClass} aria-label={t('deliveryZoneZoomOut')} onClick={() => map.zoomOut()}><MinusIcon className="h-5 w-5" /></button>
  </div>;
}

const courierIconCache = new Map<string, L.DivIcon>();
function courierIcon(color: string, stale: boolean): L.DivIcon {
  const key = `${color}|${stale}`;
  let icon = courierIconCache.get(key);
  if (!icon) {
    const op = stale ? 0.78 : 1;
    icon = L.divIcon({
      className: 'foody-courier-pin',
      html: `<div style="opacity:${op};width:44px;height:44px;box-sizing:border-box;border-radius:50%;display:grid;place-items:center;background:${color};color:#fff;border:3px solid #fff;box-shadow:0 0 0 4px ${color}33,0 3px 10px rgba(0,0,0,.45)"><svg aria-hidden="true" width="28" height="28" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="8" r="4"/><path d="M4 21v-2a8 8 0 0 1 16 0v2"/></svg></div>`,
      iconSize: [44, 44],
      iconAnchor: [22, 22],
    });
    courierIconCache.set(key, icon);
  }
  return icon;
}

/** Fit all geocodes once the responsive map has a real, stable visible size. */
function FitBounds({ points, couriers = [], request = 0, courier = false, focus, focusedPoint }: {
  points: [number, number][]; couriers?: CourierMarker[]; request?: number; courier?: boolean; focus?: [number, number]; focusedPoint?: RouteMapPoint;
}) {
  const map = useMap();
  const [focusLat, focusLng] = focus ?? [];
  const key = points.map((p) => `${p[0]},${p[1]}`).join('|');
  const courierKey = couriers.map(c => c.courierId).sort((a, b) => a - b).join('|');
  const courierPositions = useRef(couriers);
  courierPositions.current = couriers;

  useEffect(() => {
    const container = map.getContainer();
    let settleTimer: ReturnType<typeof setTimeout> | undefined;

    const fitToPoints = () => {
      const { width, height } = container.getBoundingClientRect();
      // A queued resize can run after navigation has removed this map.
      if (width < 2 || height < 2 || !map.getPane('mapPane')) return;

      map.invalidateSize({ animate: false });
      if (focusLat != null && focusLng != null) {
        map.setView([focusLat, focusLng], Math.max(map.getZoom(), 16), { animate: false });
        return;
      }
      // Include the latest GPS when fitting, without snapping back on each update.
      const positions: [number, number][] = [...points, ...courierPositions.current.map((c): [number, number] => [c.lat, c.lng])];
      if (positions.length === 0) return;
      if (positions.length === 1) {
        map.setView(positions[0], 14, { animate: false });
        return;
      }
      map.fitBounds(L.latLngBounds(positions), {
        animate: false,
        maxZoom: 15,
        paddingTopLeft: courierPositions.current.length ? (courier ? [100, 90] : [100, 70]) : (courier ? [42, 82] : [32, 32]),
        paddingBottomRight: courierPositions.current.length ? (courier ? [100, 52] : [100, 40]) : (courier ? [52, 42] : [32, 32]),
      });
    };

    const onResize = () => {
      if (settleTimer) clearTimeout(settleTimer);
      // The mobile map opens with a height transition. Fit after it settles so
      // Leaflet measures the final viewport instead of the initial 0px box.
      settleTimer = setTimeout(fitToPoints, 100);
    };

    fitToPoints();
    const observer = new ResizeObserver(onResize);
    observer.observe(container);

    return () => {
      observer.disconnect();
      if (settleTimer) clearTimeout(settleTimer);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [map, key, courierKey, request, courier, focusLat, focusLng, focusedPoint]);
  return null;
}

export default function DeliveryMap({
  restaurantId, geometry, routingProvider, stops, start, end, routes, couriers, queueOrders, selectedQueueOrderId, onQueueClick, onPointCountChange, restaurant, highlightCourierId, highlightRouteId, onRouteSelect, onStopClick, variant = 'default', selectedStopId, focusedPoint, onFitRoute, onEndpointClick, className,
}: DeliveryMapProps) {
  const { t } = useI18n();
  const [provider, setProvider] = useState('unavailable');
  const [fitRequest, setFitRequest] = useState(0);
  const layers: RouteLayer[] = useMemo(() => {
    if (routes && routes.length) return routes.map(layer => ({ ...layer, start: layer.routingProvider === 'google' && provider !== 'google' ? undefined : layer.start, end: layer.routingProvider === 'google' && provider !== 'google' ? undefined : layer.end, geometry: layer.routingProvider === 'google' && provider !== 'google' ? undefined : layer.geometry, stops: layer.stops.filter(stop => stop.coordinate_provider !== 'google' || provider === 'google') }));
    if (stops && stops.length) return [{ courierId: 0, color: variant === 'courier' ? '#245b8c' : BRAND, stops: stops.filter(stop => stop.coordinate_provider !== 'google' || provider === 'google'), start: routingProvider === 'google' && provider !== 'google' ? undefined : start, end: routingProvider === 'google' && provider !== 'google' ? undefined : end, geometry: routingProvider === 'google' && provider !== 'google' ? undefined : geometry, routingProvider }];
    return [];
  }, [end, routes, start, stops, geometry, routingProvider, provider, variant]);

  // Orders without coordinate provenance can be displayed on Google's base map only.
  const queue = useMemo(() => provider === 'google' ? (queueOrders ?? []).filter(point =>
    validZoneCoordinate(point) && (point.lat !== 0 || point.lng !== 0)) : [], [provider, queueOrders]);
  const pointCount = queue.length + layers.reduce((total, layer) => total + layer.stops.filter(isLocatedStop).length, 0);
  useEffect(() => { onPointCountChange?.(pointCount); }, [pointCount, onPointCountChange]);
  const points = useMemo<[number, number][]>(() => {
    const pts: [number, number][] = queue.map(point => [point.lat, point.lng]);
    if (restaurant) pts.push([restaurant.lat, restaurant.lng]);
    for (const layer of layers) {
      if (layer.start) pts.push([layer.start.lat, layer.start.lng]);
      for (const s of layer.stops.filter(isLocatedStop)) pts.push([s.lat, s.lng]);
      for (const leg of layer.geometry ?? []) {
        if (leg.order_id === 0 ? !!layer.end : layer.stops.some(stop => stop.order_id === leg.order_id)) pts.push(...leg.path);
      }
      if (layer.end) pts.push([layer.end.lat, layer.end.lng]);
    }
    return pts;
  // eslint-disable-next-line react-hooks/exhaustive-deps -- intentional: compare by primitive values to avoid re-snapping on object identity change
  }, [layers, queue, restaurant?.lat, restaurant?.lng]);

  const center: [number, number] = points[0] ?? [32.0853, 34.7818]; // Tel Aviv fallback
  // Resolve focus against the same provider-approved layer that supplies the markers.
  const sourceStop = typeof focusedPoint === 'number' ? (routes?.[0]?.stops ?? stops)?.find(stop => stop.id === focusedPoint) : undefined;
  const locatedStop = sourceStop && isLocatedStop(sourceStop) ? sourceStop : undefined;
  const target = focusedPoint === 'start' || focusedPoint === 'end' ? layers[0]?.[focusedPoint]
    : locatedStop && layers[0]?.stops.includes(locatedStop) ? locatedStop : undefined;
  const focus: [number, number] | undefined = target ? [target.lat, target.lng] : undefined;

  return (
    <div className={cn('relative isolate', className)}>
      <LeafletSurface center={{ lat: center[0], lng: center[1] }} options={{ zoomControl: variant !== 'courier' }}>
        <DeliveryTiles restaurantId={restaurantId} onProviderChange={setProvider} />
        {restaurant && <Marker position={[restaurant.lat, restaurant.lng]} icon={HOME_ICON} />}
        {queue.map(point => <Marker key={point.id} position={[point.lat, point.lng]} title={`#${point.id}`}
          icon={numberedIcon('+', BRAND, point.id === selectedQueueOrderId)} zIndexOffset={point.id === selectedQueueOrderId ? 1000 : 0}
          eventHandlers={{ click: () => onQueueClick?.(point.id) }} />)}
        {layers.map((layer) => {
          const dim = highlightRouteId != null ? layer.routeId !== highlightRouteId : highlightCourierId != null && layer.courierId !== highlightCourierId;
          const seq = layer.stops.filter(isLocatedStop).sort((a, b) => a.sequence - b.sequence);
          const line: [number, number][] = [];
          if (layer.start) line.push([layer.start.lat, layer.start.lng]);
          else if (restaurant) line.push([restaurant.lat, restaurant.lng]);
          seq.forEach((s) => line.push([s.lat, s.lng]));
          if (layer.end) line.push([layer.end.lat, layer.end.lng]);
          const pathClass = variant === 'courier' ? 'foody-courier-path' : undefined;
          return (
            <Fragment key={layer.routeId ?? layer.courierId}>
              {layer.geometry?.length ? layer.geometry.filter(leg => leg.order_id === 0 ? !!layer.end : seq.some(stop => stop.order_id === leg.order_id)).map((leg, index) => (
                <Polyline key={`${leg.order_id}-${index}`} positions={leg.path} className={pathClass} eventHandlers={onRouteSelect && layer.routeId ? { click: () => onRouteSelect(layer.routeId!) } : undefined} pathOptions={{ color: layer.color, opacity: dim ? 0.15 : 0.9, weight: dim ? 3 : 5 }} />
              )) : !layer.pinsOnly && (!layer.routingProvider || layer.routingProvider === 'approximate') && line.length > 1 && (
                <Polyline positions={line} className={pathClass} pathOptions={{ color: layer.color, opacity: dim ? 0.2 : 0.7, dashArray: '6 8' }} />
              )}
              {layer.start && <Marker position={[layer.start.lat, layer.start.lng]} icon={focusedPoint === 'start' ? SELECTED_START_ICON : START_ICON}
                zIndexOffset={focusedPoint === 'start' ? 1000 : 0} eventHandlers={onEndpointClick ? { click: () => onEndpointClick('start') } : undefined} />}
              {seq.map((s) => (
                <Marker
                  key={s.id}
                  position={[s.lat, s.lng]}
                  icon={variant === 'courier' ? courierStopIcon(s.sequence, s.id === selectedStopId) : numberedIcon(String(s.sequence), dim ? '#767c80' : layer.color, s.id === selectedStopId)}
                  title={`${s.sequence}: ${s.address}${s.estimated_position ? ' · ' + t('deliveryEstimatedEntrance') : ''}`}
                  zIndexOffset={s.id === selectedStopId ? 1000 : 0}
                  eventHandlers={onStopClick ? {
                    click: () => onStopClick(s),
                    keydown: (event: L.LeafletKeyboardEvent) => {
                      if (variant === 'courier' && ['Enter', ' '].includes(event.originalEvent.key)) {
                        event.originalEvent.preventDefault();
                        onStopClick(s);
                      }
                    },
                  } : undefined}
                />
              ))}
              {layer.end && <Marker position={[layer.end.lat, layer.end.lng]} icon={focusedPoint === 'end' ? SELECTED_END_ICON : END_ICON}
                zIndexOffset={focusedPoint === 'end' ? 1000 : 0} eventHandlers={onEndpointClick ? { click: () => onEndpointClick('end') } : undefined} />}
            </Fragment>
          );
        })}
        {(couriers ?? []).map((c) => (
          <Marker key={`courier-${c.courierId}-${t(c.stale ? 'courierLocationOldMarker' : 'courierLocationMarker')}`} position={[c.lat, c.lng]} icon={courierIcon(c.color, !!c.stale)} title={t(c.stale ? 'courierLocationOldMarker' : 'courierLocationMarker')} zIndexOffset={3000}>
            <Tooltip permanent direction="top" offset={[0, -28]} opacity={1} className="foody-courier-label !rounded-lg !border-[var(--line)] !bg-[var(--surface)] !text-[var(--fg)] !shadow-md">
              {t(c.stale ? 'courierLocationOldMarker' : 'courierLocationMarker')}
            </Tooltip>
          </Marker>
        ))}
        <FitBounds points={points} couriers={couriers} request={fitRequest} courier={variant === 'courier'} focus={focus} focusedPoint={focusedPoint} />
        {variant === 'courier' && <CourierMapControls points={points} onFit={() => {
          onFitRoute?.();
          setFitRequest(value => value + 1);
        }} />}
      </LeafletSurface>
      {sourceStop && !locatedStop && <p role="status" className="pointer-events-none absolute inset-x-16 top-4 z-[500] mx-auto w-fit rounded-r-md bg-[var(--surface)] px-4 py-2 text-center text-fs-sm text-[var(--warning-500)] shadow-1">{t('dispatchPointUnlocated')}</p>}
      {variant === 'default' && focusedPoint === undefined && provider === 'google' && routes && pointCount === 0 && <p role="status" className="pointer-events-none absolute inset-x-3 bottom-10 z-[500] rounded-r-md bg-[var(--surface)] px-3 py-2 text-center text-fs-xs text-[var(--fg-muted)] shadow-1">{t('dispatchNoPins')}</p>}
      {routes && routes.length > 1 && onRouteSelect && <div aria-label={t('mapsLegend')} className="absolute end-3 top-3 z-[500] max-h-48 max-w-[240px] overflow-auto rounded-r-md border border-[var(--line)] bg-[var(--surface)] p-2 shadow-sm">
        <p className="px-2 py-1 text-fs-xs font-semibold">{t('mapsLegend')}</p>
        <button type="button" aria-pressed={highlightRouteId == null && highlightCourierId == null} onClick={() => onRouteSelect(null)} className="w-full rounded px-2 py-2 text-start text-fs-xs focus-visible:outline focus-visible:outline-2">{t('mapsAllRoutes')}</button>
        {routes.map((layer, index) => <button key={layer.routeId} type="button" aria-pressed={highlightRouteId === layer.routeId} onClick={() => onRouteSelect(highlightRouteId === layer.routeId ? null : layer.routeId ?? null)} className="flex w-full items-center gap-2 rounded px-2 py-2 text-start text-fs-xs hover:bg-[var(--surface-2)] focus-visible:outline focus-visible:outline-2" style={{ background: highlightRouteId === layer.routeId ? 'var(--surface-2)' : undefined }}><span aria-hidden="true" className="h-1 w-5 shrink-0 rounded" style={{ background: layer.color }} /><span>{layer.label ?? `${t('mapsRoute')} ${index + 1}`}</span></button>)}
      </div>}
    </div>
  );
}
