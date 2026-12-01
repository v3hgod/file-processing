import { useEffect, useRef, useState } from 'react';
import { ChevronLeft, ChevronRight, LocateFixed, MapPin, Maximize, Minus, Plus, X } from 'lucide-react';
import { api, buildThumbUrl } from '../api/client';
import { clampCamera, fitMapBounds, mapPixelsPerDegree, OfflineMap, projectMap } from '../components/OfflineMap';
import type { MapCamera, MapSize } from '../components/OfflineMap';
import type { AssetItem, PlaceBounds, PlaceCluster } from '../types/api';

const world: MapCamera = { longitude: 0, latitude: 0, zoom: 1 };
const pageSize = 36;

type Pin = PlaceCluster & { step: number };
interface Drawer { label: string; pin?: Pin; count?: number }
interface Props {
  city: string;
  country: string;
  search: string;
  bounds?: PlaceBounds;
  startAtWorld: boolean;
  onWorld: () => void;
  onOpen: (asset: AssetItem, neighbors: AssetItem[]) => void;
}

function zoomAt(size: MapSize, current: MapCamera, factor: number, x = size.width / 2, y = size.height / 2) {
  const ratio = mapPixelsPerDegree(size, current);
  if (!ratio) return current;
  const zoom = clampCamera({ ...current, zoom: current.zoom * factor }).zoom;
  const scale = (1 - current.zoom / zoom) / ratio;
  return clampCamera({ longitude: current.longitude + (x - size.width / 2) * scale,
    latitude: current.latitude - (y - size.height / 2) * scale, zoom });
}

function mapScale(size: MapSize, camera: MapCamera) {
  const ratio = mapPixelsPerDegree(size, camera);
  const kmPerPixel = 111.32 * Math.max(0.1, Math.cos(camera.latitude * Math.PI / 180)) / ratio;
  const rough = kmPerPixel * 76;
  const unit = 10 ** Math.floor(Math.log10(rough));
  const value = (rough >= unit * 5 ? 5 : rough >= unit * 2 ? 2 : 1) * unit;
  return { pixels: value / kmPerPixel, label: value >= 1 ? value + ' km' : Math.round(value * 1000) + ' m' };
}

export function PlacesMap({ city, country, search, bounds, startAtWorld, onWorld, onOpen }: Props) {
  const surface = useRef<HTMLDivElement>(null);
  const initialFit = useRef(false);
  const drag = useRef<{ x: number; y: number; camera: MapCamera } | null>(null);
  const [size, setSize] = useState({ width: 0, height: 0 });
  const [camera, setCamera] = useState(world);
  const [clusters, setClusters] = useState<Pin[]>([]);
  const [mapStatus, setMapStatus] = useState('');
  const [drawer, setDrawer] = useState<Drawer | null>(() => city ? { label: city } : null);
  const [photos, setPhotos] = useState<AssetItem[]>([]);
  const [total, setTotal] = useState(0);
  const [page, setPage] = useState(0);
  const [drawerStatus, setDrawerStatus] = useState('');

  useEffect(() => {
    const element = surface.current;
    if (!element) return;
    const observer = new ResizeObserver(() => {
      const next = { width: element.clientWidth, height: element.clientHeight };
      setSize(next);
      if (!initialFit.current && next.width && next.height) {
        initialFit.current = true;
        setCamera(startAtWorld ? world : fitMapBounds(next, bounds, city ? 32 : 13));
      }
    });
    observer.observe(element);
    return () => observer.disconnect();
  }, [bounds, city, startAtWorld]);

  useEffect(() => {
    const element = surface.current;
    if (!element) return;
    const wheel = (event: WheelEvent) => {
      event.preventDefault();
      const rect = element.getBoundingClientRect();
      setCamera((current) => zoomAt(size, current, event.deltaY < 0 ? 1.25 : 0.8,
        event.clientX - rect.left, event.clientY - rect.top));
    };
    element.addEventListener('wheel', wheel, { passive: false });
    return () => element.removeEventListener('wheel', wheel);
  }, [size]);

  useEffect(() => {
    const ratio = mapPixelsPerDegree(size, camera);
    if (!ratio) return;
    const controller = new AbortController();
    const step = Math.max(0.025, Math.min(90, 103 / ratio));
    const lower = (value: number, min: number) => Math.max(min, Math.floor(value / step) * step);
    const upper = (value: number, max: number) => Math.min(max, Math.ceil(value / step) * step);
    const query = new URLSearchParams({
      step: String(step),
      west: String(lower(camera.longitude - size.width / 2 / ratio, -180)),
      east: String(upper(camera.longitude + size.width / 2 / ratio, 180)),
      south: String(lower(camera.latitude - size.height / 2 / ratio, -90)),
      north: String(upper(camera.latitude + size.height / 2 / ratio, 90)),
    });
    if (city) query.set('city', city);
    if (country) query.set('country', country);
    if (search && !city) query.set('q', search);
    const timer = setTimeout(() => {
      void api.getPlaceClusters(query, controller.signal).then(({ clusters: next }) => {
        if (controller.signal.aborted) return;
        setMapStatus(next.length ? '' : '当前范围暂无照片');
        setClusters(next.map((cluster) => ({ ...cluster, step })));
      }).catch(() => {
        if (!controller.signal.aborted) setMapStatus('地点读取失败');
      });
    }, 100);
    return () => { clearTimeout(timer); controller.abort(); };
  }, [camera, size, city, country, search]);

  useEffect(() => {
    if (!drawer) return;
    const controller = new AbortController();
    setPhotos([]);
    setDrawerStatus('正在读取照片…');
    const query = new URLSearchParams({ offset: String(page * pageSize), limit: String(pageSize) });
    if (drawer.pin) {
      query.set('row', String(drawer.pin.row));
      query.set('column', String(drawer.pin.column));
      query.set('step', String(drawer.pin.step));
    }
    if (city) query.set('city', city);
    if (country) query.set('country', country);
    if (search && !city) query.set('q', search);
    void api.getPlacePhotos(query, controller.signal).then((response) => {
      if (controller.signal.aborted) return;
      setPhotos(response.items);
      setTotal(response.total);
      setDrawerStatus(response.items.length ? '' : '这个区域暂无照片');
    }).catch(() => {
      if (!controller.signal.aborted) setDrawerStatus('照片读取失败，请重新选择地点。');
    });
    return () => controller.abort();
  }, [drawer, page, city, country, search]);

  const openPin = (pin: Pin) => {
    setTotal(pin.count);
    setPage(0);
    setDrawer({ pin, label: pin.label || city || '这一带的照片', count: pin.count });
  };
  const locate = () => setCamera(fitMapBounds(size, bounds, city ? 32 : 13));
  const scale = size.width && size.height ? mapScale(size, camera) : null;

  return (
    <div className="photo-map-stack" data-drawer={Boolean(drawer)}>
      <div className="places-map atlas-map" ref={surface} tabIndex={0} aria-label="照片地点地图" data-country={country}
        onKeyDown={(event) => {
          if (event.currentTarget !== event.target) return;
          const movement: Record<string, [number, number]> = {
            ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, 1], ArrowDown: [0, -1],
          };
          const shift = movement[event.key];
          if (event.key === '+' || event.key === '=' || event.key === '-') {
            event.preventDefault();
            setCamera((old) => zoomAt(size, old, event.key === '-' ? 0.625 : 1.6));
          } else if (shift) {
            event.preventDefault();
            setCamera((old) => {
              const distance = 72 / mapPixelsPerDegree(size, old);
              return clampCamera({ ...old, longitude: old.longitude + shift[0] * distance,
                latitude: old.latitude + shift[1] * distance });
            });
          }
        }}
        onPointerDown={(event) => {
          if (event.button !== 0 || (event.target as HTMLElement).closest('button, a, select')) return;
          event.currentTarget.setPointerCapture(event.pointerId);
          drag.current = { x: event.clientX, y: event.clientY, camera };
        }}
        onPointerMove={(event) => {
          const start = drag.current;
          if (!start) return;
          const ratio = mapPixelsPerDegree(size, start.camera);
          if (ratio) setCamera(clampCamera({ ...start.camera,
            longitude: start.camera.longitude - (event.clientX - start.x) / ratio,
            latitude: start.camera.latitude + (event.clientY - start.y) / ratio }));
        }}
        onLostPointerCapture={() => { drag.current = null; }}
      >
        <OfflineMap camera={camera} size={size} />
        {clusters.map((pin) => {
          const { x, y } = projectMap(size, camera, pin.longitude, pin.latitude);
          if (x < 0 || x > size.width || y < 0 || y > size.height) return null;
          const chosen = drawer?.pin;
          const active = Boolean(chosen && chosen.step === pin.step && chosen.row === pin.row && chosen.column === pin.column);
          return <button type="button" className="place-pin atlas-pin" key={pin.row + '/' + pin.column}
            aria-label={(pin.label || '所选区域') + ' · ' + pin.count + ' 张照片'}
            aria-pressed={active} style={{ left: x, top: y }} onClick={() => openPin(pin)}
            onDoubleClick={() => setCamera((old) => clampCamera({ longitude: pin.longitude,
              latitude: pin.latitude, zoom: old.zoom * 1.9 }))}>
            <img src={buildThumbUrl(pin.cover_id)} alt="" loading="lazy" />
            <span>{pin.count.toLocaleString('zh-CN')}</span>
            {pin.label && (camera.zoom >= 2 || active) && <small>{pin.label}</small>}
          </button>;
        })}
        {!city && country && <div className="atlas-region"><MapPin size={14} />{country}</div>}
        <div className="places-map-controls atlas-controls">
          <button type="button" className="btn command-icon" aria-label="放大地图" title="放大地图"
            disabled={camera.zoom >= 256} onClick={() => setCamera((old) => zoomAt(size, old, 1.6))}><Plus size={17} /></button>
          <button type="button" className="btn command-icon" aria-label="缩小地图" title="缩小地图"
            disabled={camera.zoom <= 1} onClick={() => setCamera((old) => zoomAt(size, old, 0.625))}><Minus size={17} /></button>
          <button type="button" className="btn command-icon" aria-label="定位到照片" title="定位到照片" onClick={locate}><LocateFixed size={17} /></button>
          <button type="button" className="btn command-icon" aria-label="世界地图" title="世界地图"
            onClick={() => { setCamera(world); setDrawer(null); onWorld(); }}><Maximize size={16} /></button>
        </div>
        {scale && <div className="atlas-scale" aria-label={'地图比例尺 ' + scale.label}>
          <span style={{ width: scale.pixels }} />{scale.label}
        </div>}
        <small className="places-map-credit">Natural Earth · 离线底图</small>
        {mapStatus && <div className="atlas-status" role="status">{mapStatus}</div>}
      </div>
      {drawer && (
        <section className="places-drawer atlas-drawer" aria-label="地点照片">
          <header>
            <div className="atlas-drawer-caption"><MapPin size={17} /><strong>{drawer.label}</strong>
              {(total || drawer.count) && <small>{total || drawer.count} 张照片</small>}</div>
            <div className="atlas-drawer-actions">
              {total > pageSize && <>
                <button className="btn command-icon" type="button" aria-label="上一页地点照片" disabled={page === 0}
                  onClick={() => setPage(page - 1)}><ChevronLeft size={16} /></button>
                <span>{page + 1} / {Math.ceil(total / pageSize)}</span>
                <button className="btn command-icon" type="button" aria-label="下一页地点照片"
                  disabled={(page + 1) * pageSize >= total} onClick={() => setPage(page + 1)}><ChevronRight size={16} /></button>
              </>}
              <button className="btn command-icon" type="button" aria-label="收起地点照片" onClick={() => setDrawer(null)}><X size={15} /></button>
            </div>
          </header>
          {drawerStatus && <p role="status">{drawerStatus}</p>}
          <div className="places-drawer-photos">
            {photos.map((asset) => <button type="button" key={asset.id} data-asset-id={asset.id}
              title={asset.file_name} onClick={() => onOpen(asset, photos)}>
              <img src={buildThumbUrl(asset.id)} alt={asset.file_name} loading="lazy" />
            </button>)}
          </div>
        </section>
      )}
    </div>
  );
}
