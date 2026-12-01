import { useEffect, useRef, useState } from 'react';
import type { PlaceBounds } from '../types/api';

type Coordinate = [number, number];
type MapLabel = [name: string, longitude: number, latitude: number, rank: number];
interface CulturalGeography {
  borders: Path2D;
  disputed: Path2D;
  regions: Path2D;
  countries: MapLabel[];
  cities: MapLabel[];
}
export interface MapCamera { longitude: number; latitude: number; zoom: number }
export interface MapSize { width: number; height: number }
let coastline: Promise<Path2D> | undefined;
let geography: Promise<{ land: Path2D; lakes: Path2D; rivers: Path2D }> | undefined;
let culture: Promise<CulturalGeography> | undefined;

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

function getCulture() {
  culture ??= import('../assets/natural-earth-cultural.json').then(({ default: data }) => ({
    borders: mapPath(data.borders as Coordinate[][], false),
    disputed: mapPath(data.disputed as Coordinate[][], false),
    regions: mapPath(data.regions as Coordinate[][], false),
    countries: data.countries as MapLabel[],
    cities: data.cities as MapLabel[],
  }));
  return culture;
}

const oceans: MapLabel[] = [
  ['太平洋', -149, 4, 0], ['大西洋', -40, 18, 0], ['印度洋', 76, -23, 0], ['北冰洋', 65, 78, 0],
];

function drawLabels(ctx: CanvasRenderingContext2D, size: MapSize, camera: MapCamera, data?: CulturalGeography) {
  const occupied: Array<{ left: number; right: number; top: number; bottom: number }> = [];
  const draw = (labels: MapLabel[], maxRank: number, fontSize: number, kind: 'country' | 'city' | 'water') => {
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.font = `${kind === 'country' ? 700 : 500} ${fontSize}px "Microsoft YaHei UI", sans-serif`;
    for (const [name, longitude, latitude, rank] of labels) {
      if (rank > maxRank) continue;
      const { x, y } = projectMap(size, camera, longitude, latitude);
      if (x < 12 || x > size.width - 12 || y < 18 || y > size.height - 18) continue;
      const half = ctx.measureText(name).width / 2 + 7;
      const labelY = kind === 'city' ? y + 9 : y;
      const rect = { left: x - half, right: x + half, top: labelY - fontSize, bottom: labelY + fontSize };
      if (rect.left < 0 || rect.right > size.width || occupied.some((prior) => rect.left < prior.right
        && rect.right > prior.left && rect.top < prior.bottom && rect.bottom > prior.top)) continue;
      occupied.push(rect);
      if (kind === 'city') {
        ctx.beginPath();
        ctx.arc(x, y - 3, 2.3, 0, Math.PI * 2);
        ctx.fillStyle = '#4e6971';
        ctx.fill();
      }
      ctx.lineJoin = 'round';
      ctx.lineWidth = kind === 'water' ? 2 : 3;
      ctx.strokeStyle = kind === 'water' ? '#d2edf3' : '#fffff3';
      ctx.strokeText(name, x, labelY);
      ctx.fillStyle = kind === 'water' ? '#215c73' : kind === 'country' ? '#2e4444' : '#334448';
      ctx.fillText(name, x, labelY);
    }
  };
  const zoom = camera.zoom;
  if (data) {
    if (zoom >= 12) draw(data.cities, zoom >= 26 ? 10 : 4, 12, 'city');
    draw(data.countries, zoom >= 4 ? 8 : zoom >= 2 ? 4 : 3, zoom >= 4 ? 15 : 13, 'country');
    if (zoom >= 3 && zoom < 12) draw(data.cities, zoom >= 7 ? 2 : 0, 11, 'city');
  }
  if (zoom <= 4) draw(oceans, 0, 12, 'water');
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

export function fitMapBounds(size: MapSize, bounds?: PlaceBounds, maxZoom = 32): MapCamera {
  if (!bounds || size.width <= 0 || size.height <= 0) return { longitude: 0, latitude: 0, zoom: 1 };
  const base = Math.min(size.width / 360, size.height / 180);
  const width = Math.max(bounds.east - bounds.west, 4);
  const height = Math.max(bounds.north - bounds.south, 3);
  const availableWidth = Math.max(size.width * 0.58, size.width - 165);
  const availableHeight = Math.max(size.height * 0.58, size.height - 125);
  return clampCamera({ longitude: (bounds.east + bounds.west) / 2, latitude: (bounds.north + bounds.south) / 2,
    zoom: Math.min(maxZoom, availableWidth / (width * base), availableHeight / (height * base)) });
}

export function OfflineMap({ camera, size, point }: { camera: MapCamera; size: MapSize; point?: Coordinate }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const [land, setLand] = useState<Path2D>();
  const [detail, setDetail] = useState<{ land: Path2D; lakes: Path2D; rivers: Path2D }>();
  const [labels, setLabels] = useState<CulturalGeography>();
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    let current = true;
    void getCoastline().then((value) => { if (current) setLand(value); })
      .catch(() => { if (current) setFailed(true); });
    return () => { current = false; };
  }, []);
  const regional = camera.zoom >= 3;
  const showCulture = !point || regional;
  useEffect(() => {
    if (!showCulture) return;
    let current = true;
    void getCulture().then((value) => { if (current) setLabels(value); }).catch(() => {});
    return () => { current = false; };
  }, [showCulture]);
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
    ctx.fillStyle = '#bbdeeb';
    ctx.fillRect(0, 0, size.width, size.height);
    const origin = projectMap(size, camera, 0, 0);
    const ratio = mapPixelsPerDegree(size, camera);
    const visibleLand = regional && detail ? detail.land : land;
    if (visibleLand) {
      ctx.save();
      ctx.translate(origin.x, origin.y);
      ctx.scale(ratio, -ratio);
      ctx.fillStyle = '#f2f2e4';
      ctx.fill(visibleLand, 'evenodd');
      ctx.lineWidth = 0.9 / ratio;
      ctx.strokeStyle = '#779e9d';
      ctx.stroke(visibleLand);
      if (regional && detail) {
        ctx.fillStyle = '#bbdeeb';
        ctx.fill(detail.lakes, 'evenodd');
        ctx.strokeStyle = '#80b6cb';
        ctx.lineWidth = 0.8 / ratio;
        if (camera.zoom >= 5) ctx.stroke(detail.rivers);
      }
      if (labels) {
        if (camera.zoom >= 5) {
          ctx.strokeStyle = '#b0b6a7';
          ctx.lineWidth = 0.65 / ratio;
          ctx.stroke(labels.regions);
        }
        ctx.strokeStyle = '#7a8e8a';
        ctx.lineWidth = 1 / ratio;
        ctx.stroke(labels.borders);
        ctx.setLineDash([3 / ratio, 3 / ratio]);
        ctx.stroke(labels.disputed);
      }
      ctx.restore();
    }
    if (!point) drawLabels(ctx, size, camera, labels);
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
  }, [camera, size, point, land, detail, labels, regional]);

  return <>
    <canvas ref={canvas} className="offline-map-canvas" aria-hidden="true" />
    {failed && <span className="offline-map-fallback" role="status">离线底图读取失败，仍可通过地点列表浏览。</span>}
  </>;
}
