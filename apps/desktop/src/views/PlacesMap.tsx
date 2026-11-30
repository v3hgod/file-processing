import { useEffect, useRef, useState } from 'react';
import { api, buildThumbUrl } from '../api/client';
import { clampCamera, mapPixelsPerDegree, OfflineMap, projectMap } from '../components/OfflineMap';
import type { MapCamera } from '../components/OfflineMap';
import type { AssetItem, PlaceCluster } from '../types/api';

const world: MapCamera = { longitude: 0, latitude: 0, zoom: 1 };
const pageSize = 60;
type Cell = PlaceCluster & { step: number; city: string };

export function PlacesMap({ city, onOpen }: { city: string; onOpen: (asset: AssetItem) => void }) {
  const surface = useRef<HTMLDivElement>(null);
  const drag = useRef<{ x: number; y: number; camera: MapCamera } | null>(null);
  const cameraRef = useRef(world);
  const [size, setSize] = useState({ width: 0, height: 0 });
  const [camera, setCamera] = useState(world);
  const [clusters, setClusters] = useState<Array<PlaceCluster & { step: number }>>([]);
  const [mapError, setMapError] = useState('');
  const [cell, setCell] = useState<Cell | null>(null);
  const [photos, setPhotos] = useState<AssetItem[]>([]);
  const [total, setTotal] = useState(0);
  const [page, setPage] = useState(0);
  const [drawerStatus, setDrawerStatus] = useState('');
  cameraRef.current = camera;

  const zoomAt = (current: MapCamera, nextZoom: number, x = size.width / 2, y = size.height / 2) => {
    const ratio = mapPixelsPerDegree(size, current);
    if (!ratio) return current;
    const zoom = clampCamera({ ...current, zoom: nextZoom }).zoom;
    const multiplier = (1 - current.zoom / zoom) / ratio;
    return clampCamera({ longitude: current.longitude + (x - size.width / 2) * multiplier,
      latitude: current.latitude - (y - size.height / 2) * multiplier, zoom });
  };

  useEffect(() => {
    const element = surface.current;
    if (!element) return;
    const observer = new ResizeObserver(() => setSize({ width: element.clientWidth, height: element.clientHeight }));
    observer.observe(element);
    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    const element = surface.current;
    if (!element) return;
    const wheel = (event: WheelEvent) => {
      event.preventDefault();
      const bounds = element.getBoundingClientRect();
      setCamera((current) => zoomAt(current, current.zoom * (event.deltaY < 0 ? 1.25 : 0.8),
        event.clientX - bounds.left, event.clientY - bounds.top));
    };
    element.addEventListener('wheel', wheel, { passive: false });
    return () => element.removeEventListener('wheel', wheel);
  }, [size]);

  useEffect(() => {
    const ratio = mapPixelsPerDegree(size, camera);
    if (!ratio) return;
    const controller = new AbortController();
    const step = Math.max(0.025, Math.min(90, 88 / ratio));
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
    const timer = setTimeout(() => {
      void api.getPlaceClusters(query, controller.signal).then(({ clusters: next }) => {
        setMapError('');
        setClusters(next.map((cluster) => ({ ...cluster, step })));
      }).catch(() => {
        if (!controller.signal.aborted) setMapError('地点暂时无法加载，可切换到地点列表。');
      });
    }, 90);
    return () => { clearTimeout(timer); controller.abort(); };
  }, [camera, size, city]);

  useEffect(() => {
    if (!cell) return;
    const controller = new AbortController();
    setDrawerStatus('正在加载照片…');
    const query = new URLSearchParams({ row: String(cell.row), column: String(cell.column), step: String(cell.step),
      offset: String(page * pageSize), limit: String(pageSize) });
    if (cell.city) query.set('city', cell.city);
    void api.getPlacePhotos(query, controller.signal).then((response) => {
      setPhotos(response.items);
      setTotal(response.total);
      setDrawerStatus(response.items.length ? '' : '该区域暂无照片。');
    }).catch(() => {
      if (!controller.signal.aborted) setDrawerStatus('照片加载失败，请重新选择图钉。');
    });
    return () => controller.abort();
  }, [cell, page]);

  const openCell = (cluster: PlaceCluster & { step: number }) => {
    setPhotos([]);
    setTotal(0);
    setPage(0);
    setCell({ ...cluster, city });
  };

  return (
    <>
      <div className="places-map" ref={surface}
        onPointerDown={(event) => {
          if (event.button !== 0 || (event.target as HTMLElement).closest('button, a')) return;
          event.currentTarget.setPointerCapture(event.pointerId);
          drag.current = { x: event.clientX, y: event.clientY, camera: cameraRef.current };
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
        {clusters.map((cluster) => {
          const { x, y } = projectMap(size, camera, cluster.longitude, cluster.latitude);
          if (x < 0 || x > size.width || y < 0 || y > size.height) return null;
          return <button type="button" className="place-pin" key={`${cluster.row}/${cluster.column}`}
            aria-label={`查看此区域的 ${cluster.count} 张照片`} style={{ left: x, top: y }}
            onClick={() => openCell(cluster)}>
            <img src={buildThumbUrl(cluster.cover_id)} alt="" loading="lazy" />
            <span>{cluster.count}</span>
          </button>;
        })}
        <div className="places-map-controls">
          <button type="button" className="btn" aria-label="放大地图" onClick={() => setCamera((old) => zoomAt(old, old.zoom * 1.6))}>＋</button>
          <button type="button" className="btn" aria-label="缩小地图" onClick={() => setCamera((old) => zoomAt(old, old.zoom / 1.6))}>−</button>
          <button type="button" className="btn" onClick={() => setCamera(world)}>全图</button>
        </div>
        <small className="places-map-credit">Natural Earth · 离线底图</small>
        {mapError && <div className="offline-map-fallback" role="status">{mapError}</div>}
      </div>
      {cell && (
        <section className="places-drawer" aria-label="区域照片">
          <header>
            <strong>{cell.city || '所选区域'} · {total || cell.count} 张照片</strong>
            <button className="btn" type="button" onClick={() => setCell(null)}>收起照片</button>
          </header>
          {drawerStatus && <p role="status">{drawerStatus}</p>}
          <div className="places-drawer-photos">
            {photos.map((asset) => <button type="button" key={asset.id} title={asset.file_name} onClick={() => onOpen(asset)}>
              <img src={buildThumbUrl(asset.id)} alt={asset.file_name} loading="lazy" />
            </button>)}
          </div>
          {total > pageSize && <div className="places-map-pages">
            <button className="btn" type="button" disabled={page === 0} onClick={() => setPage(page - 1)}>上一页</button>
            <span>{page + 1} / {Math.ceil(total / pageSize)}</span>
            <button className="btn" type="button" disabled={(page + 1) * pageSize >= total} onClick={() => setPage(page + 1)}>下一页</button>
          </div>}
        </section>
      )}
    </>
  );
}
