import { useEffect, useRef, useState } from 'react';
import type { PlaceBounds } from '../types/api';

type Coordinate = [number, number];
export interface MapCamera { longitude: number; latitude: number; zoom: number }
export interface MapSize { width: number; height: number }
let coastline: Promise<Path2D> | undefined;
let geography: Promise<{ land: Path2D; lakes: Path2D; rivers: Path2D }> | undefined;

function mapPath(lines: Coordinate[][], closed: boolean) {
  const path = new Path2D();
  for (const line of lines) {
    if (!line.length) continue;
    path.moveTo(...line[0]);
    for (let index = 1; index < line.length; index += 1) path.lineTo(...line[index]);
    if (closed) path.closePath();
  }
  return path;
}

function getCoastline() {
  coastline ??= import('../assets/natural-earth-land.json').then((module) =>
    mapPath(module.default.features.flatMap(({ geometry }) => {
      const coordinates = geometry.coordinates as unknown;
      return geometry.type === 'MultiPolygon' ? (coordinates as Coordinate[][][]).flat() : coordinates as Coordinate[][];
    }), true));
  return coastline;
}

function getGeography() {
  geography ??= import('../assets/natural-earth-detail.json').then(({ default: detail }) => ({
    land: mapPath(detail.land as Coordinate[][], true),
    lakes: mapPath(detail.lakes as Coordinate[][], true),
    rivers: mapPath(detail.rivers as Coordinate[][], false),
  }));
  return geography;
}

const worldLabels: Array<[string, number, number, boolean?]> = [
  ['北美洲', -119, 49], ['南美洲', -61, -16], ['非洲', 19, 9], ['欧洲', 16, 54],
  ['亚洲', 85, 53], ['大洋洲', 134, -25], ['太平洋', -149, 4, true],
  ['大西洋', -40, 18, true], ['印度洋', 76, -23, true], ['北冰洋', 65, 78, true],
];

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

export function fitMapBounds(size: MapSize, bounds?: PlaceBounds): MapCamera {
  if (!bounds || size.width <= 0 || size.height <= 0) return { longitude: 0, latitude: 0, zoom: 1 };
  const base = Math.min(size.width / 360, size.height / 180);
  const width = Math.max(bounds.east - bounds.west, 4);
  const height = Math.max(bounds.north - bounds.south, 3);
  const availableWidth = Math.max(size.width * 0.58, size.width - 165);
  const availableHeight = Math.max(size.height * 0.58, size.height - 125);
  return clampCamera({ longitude: (bounds.east + bounds.west) / 2, latitude: (bounds.north + bounds.south) / 2,
    zoom: Math.min(32, availableWidth / (width * base), availableHeight / (height * base)) });
}

export function OfflineMap({ camera, size, point }: { camera: MapCamera; size: MapSize; point?: Coordinate }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const [land, setLand] = useState<Path2D>();
  const [detail, setDetail] = useState<{ land: Path2D; lakes: Path2D; rivers: Path2D }>();
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    let current = true;
    void getCoastline().then((value) => { if (current) setLand(value); })
      .catch(() => { if (current) setFailed(true); });
    return () => { current = false; };
  }, []);
  const regional = camera.zoom >= 3;
  useEffect(() => {
    if (!regional) return;
    let current = true;
    void getGeography().then((value) => { if (current) setDetail(value); }).catch(() => {});
    return () => { current = false; };
  }, [regional]);

  useEffect(() => {
    const element = canvas.current;
    const ctx = element?.getContext('2d');
    if (!element || !ctx || !size.width || !size.height) return;
    const dpi = Math.min(2, window.devicePixelRatio || 1);
    const w = Math.round(size.width * dpi), h = Math.round(size.height * dpi);
    if (element.width !== w || element.height !== h) {
      element.width = w;
      element.height = h;
    }
    ctx.setTransform(dpi, 0, 0, dpi, 0, 0);
    ctx.fillStyle = '#d6e6eb';
    ctx.fillRect(0, 0, size.width, size.height);
    const origin = projectMap(size, camera, 0, 0);
    const ratio = mapPixelsPerDegree(size, camera);
    const line = [0.25, 0.5, 1, 2, 5, 10, 15, 30, 45, 60].find((step) => step * ratio > 44) || 60;
    ctx.beginPath();
    for (let x = origin.x % (line * ratio); x < size.width; x += line * ratio) {
      ctx.moveTo(x, 0); ctx.lineTo(x, size.height);
    }
    for (let y = origin.y % (line * ratio); y < size.height; y += line * ratio) {
      ctx.moveTo(0, y); ctx.lineTo(size.width, y);
    }
    ctx.lineWidth = 0.6;
    ctx.strokeStyle = '#a6c1cb77';
    ctx.stroke();
    const visibleLand = regional && detail ? detail.land : land;
    if (visibleLand) {
      ctx.save();
      ctx.translate(origin.x, origin.y);
      ctx.scale(ratio, -ratio);
      ctx.fillStyle = '#e9eadb';
      ctx.fill(visibleLand, 'evenodd');
      ctx.lineWidth = 0.8 / ratio;
      ctx.strokeStyle = '#a9b5a0';
      ctx.stroke(visibleLand);
      if (regional && detail) {
        ctx.fillStyle = '#c0dbe4';
        ctx.fill(detail.lakes, 'evenodd');
        ctx.strokeStyle = '#98bdcb';
        ctx.lineWidth = 0.55 / ratio;
        if (camera.zoom >= 5) ctx.stroke(detail.rivers);
      }
      ctx.restore();
    }
    if (camera.zoom <= 3 && !point && size.width > 500) {
      ctx.textAlign = 'center';
      for (const [name, longitude, latitude, water] of worldLabels) {
        const { x, y } = projectMap(size, camera, longitude, latitude);
        ctx.fillStyle = water ? '#496e7d' : '#576d57';
        ctx.font = `${water ? 400 : 600} 12px "Microsoft YaHei UI", sans-serif`;
        ctx.fillText(name, x, y);
      }
    }
    if (point) {
      const { x, y } = projectMap(size, camera, ...point);
      ctx.beginPath();
      ctx.arc(x, y, 6, 0, Math.PI * 2);
      ctx.fillStyle = '#186768';
      ctx.fill();
      ctx.lineWidth = 2;
      ctx.strokeStyle = '#fff';
      ctx.stroke();
    }
  }, [camera, size, point, land, detail, regional]);

  return <>
    <canvas ref={canvas} className="offline-map-canvas" aria-hidden="true" />
    {failed && <span className="offline-map-fallback" role="status">离线底图读取失败，仍可通过地点列表浏览。</span>}
  </>;
}
