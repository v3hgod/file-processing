import { useEffect, useRef, useState } from 'react';

type Coordinate = [number, number];
export interface MapCamera { longitude: number; latitude: number; zoom: number }
interface MapSize { width: number; height: number }
let coastline: Promise<Coordinate[][]> | undefined;

function getCoastline() {
  coastline ??= import('../assets/natural-earth-land.json').then((module) =>
    module.default.features.flatMap(({ geometry }) => {
      const coordinates = geometry.coordinates as unknown;
      return geometry.type === 'MultiPolygon' ? (coordinates as Coordinate[][][]).flat() : coordinates as Coordinate[][];
    }));
  return coastline;
}

export function mapPixelsPerDegree(size: MapSize, camera: MapCamera) {
  return Math.min(size.width / 360, size.height / 180) * camera.zoom;
}

export function projectMap(size: MapSize, camera: MapCamera, longitude: number, latitude: number) {
  const ratio = mapPixelsPerDegree(size, camera);
  return { x: size.width / 2 + (longitude - camera.longitude) * ratio,
    y: size.height / 2 - (latitude - camera.latitude) * ratio };
}

export function clampCamera(camera: MapCamera): MapCamera {
  return { ...camera, longitude: Math.max(-180, Math.min(180, camera.longitude)),
    latitude: Math.max(-90, Math.min(90, camera.latitude)), zoom: Math.max(1, Math.min(256, camera.zoom)) };
}

export function OfflineMap({ camera, size, point }: { camera: MapCamera; size: MapSize; point?: Coordinate }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const [rings, setRings] = useState<Coordinate[][]>([]);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    let current = true;
    void getCoastline().then((value) => { if (current) setRings(value); })
      .catch(() => { if (current) setFailed(true); });
    return () => { current = false; };
  }, []);

  useEffect(() => {
    const element = canvas.current;
    const ctx = element?.getContext('2d');
    if (!element || !ctx || !size.width || !size.height) return;
    const dpi = window.devicePixelRatio || 1;
    element.width = size.width * dpi;
    element.height = size.height * dpi;
    ctx.scale(dpi, dpi);
    ctx.fillStyle = '#d7eaf1';
    ctx.fillRect(0, 0, size.width, size.height);
    ctx.beginPath();
    for (const ring of rings) {
      for (let i = 0; i < ring.length; i += 1) {
        const { x, y } = projectMap(size, camera, ring[i][0], ring[i][1]);
        if (i === 0) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      }
      ctx.closePath();
    }
    ctx.fillStyle = '#eef2df';
    ctx.fill('evenodd');
    ctx.lineWidth = 0.65;
    ctx.strokeStyle = '#a8bdab';
    ctx.stroke();
    if (point) {
      const { x, y } = projectMap(size, camera, ...point);
      ctx.beginPath();
      ctx.arc(x, y, 5, 0, Math.PI * 2);
      ctx.fillStyle = '#005fcc';
      ctx.fill();
      ctx.lineWidth = 2;
      ctx.strokeStyle = '#fff';
      ctx.stroke();
    }
  }, [camera, size, point, rings]);

  return <>
    <canvas ref={canvas} className="offline-map-canvas" aria-hidden="true" />
    {failed && <span className="offline-map-fallback" role="status">离线底图读取失败，仍可通过地点列表浏览。</span>}
  </>;
}
