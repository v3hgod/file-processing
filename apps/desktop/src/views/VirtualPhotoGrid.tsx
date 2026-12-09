import { useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { RefObject } from 'react';
import { ChevronRight } from 'lucide-react';
import { PhotoCard } from '../components/PhotoCard';
import type { AssetItem, TimelineGroup } from '../types/api';

const HEADER = 59;
const GROUP_GAP = 24;
const OVERSCAN = 440;

interface Props {
  groups: TimelineGroup[];
  thumbSize: number;
  gap: number;
  originalRatio: boolean;
  showHeadings: boolean;
  onOpenGroup?: (key: string) => void;
  scrollRoot: RefObject<HTMLDivElement | null>;
  selecting: boolean;
  selected: ReadonlySet<string>;
  onToggle: (id: string) => void;
  onOpen: (asset: AssetItem) => void;
}

export function VirtualPhotoGrid({
  groups, thumbSize, gap, originalRatio, showHeadings, onOpenGroup, scrollRoot, selecting, selected, onToggle, onOpen,
}: Props) {
  const grid = useRef<HTMLDivElement>(null);
  const [viewport, setViewport] = useState({ width: 0, top: 0, bottom: 0 });

  useLayoutEffect(() => {
    const root = scrollRoot.current;
    const element = grid.current;
    if (!root || !element) return;
    let frame = 0;
    const measure = () => {
      frame = 0;
      const bounds = element.getBoundingClientRect();
      const top = root.getBoundingClientRect().top + root.clientTop - bounds.top;
      const next = { width: bounds.width, top, bottom: top + root.clientHeight };
      setViewport((old) => old.width === next.width && old.top === next.top && old.bottom === next.bottom ? old : next);
    };
    const schedule = () => {
      if (!frame) frame = requestAnimationFrame(measure);
    };
    const observer = new ResizeObserver(schedule);
    observer.observe(root);
    observer.observe(element);
    root.addEventListener('scroll', schedule, { passive: true });
    measure();
    return () => {
      observer.disconnect();
      root.removeEventListener('scroll', schedule);
      cancelAnimationFrame(frame);
    };
  }, [scrollRoot, selecting]);

  const columns = Math.max(1, Math.floor((viewport.width + gap) / (thumbSize + gap)));
  const pitch = originalRatio ? thumbSize + gap : (viewport.width + gap) / columns;
  const headingHeight = showHeadings ? HEADER : 0;
  const layout = useMemo(() => {
    let height = 0;
    const sections = groups.map((group) => {
      const top = height;
      const rows: Array<Array<{ asset: AssetItem; width: number }>> = [];
      let row: Array<{ asset: AssetItem; width: number }> = [];
      let occupied = 0;
      for (const asset of group.items) {
        const aspect = (asset.width ?? 1) / (asset.height || 1);
        const width = originalRatio ? Math.min(viewport.width, Math.max(24, thumbSize * aspect)) : pitch - gap;
        if (row.length && (originalRatio ? occupied + gap + width > viewport.width : row.length >= columns)) {
          rows.push(row);
          row = [];
          occupied = 0;
        }
        occupied += width + (row.length ? gap : 0);
        row.push({ asset, width });
      }
      if (row.length) rows.push(row);
      height += headingHeight + rows.length * pitch - gap + GROUP_GAP;
      return { group, top, bottom: height, rows };
    });
    return { sections, height };
  }, [groups, columns, pitch, viewport.width, thumbSize, originalRatio, headingHeight, gap]);

  const start = viewport.top - OVERSCAN;
  const end = viewport.bottom + OVERSCAN;
  return (
    <div ref={grid} className="virtual-photo-grid" data-selecting={selecting}
      style={{ height: viewport.width ? layout.height : 0 }}
      onKeyDown={(event) => {
        const moves: Record<string, [number, number]> = {
          ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1],
        };
        const direction = moves[event.key];
        const origin = event.target;
        if (!direction || !(origin instanceof HTMLElement) || !origin.matches('.photo-card')) return;
        const current = origin.getBoundingClientRect();
        const [horizontal, vertical] = direction;
        let distance = Infinity;
        let next: HTMLElement | undefined;
        for (const card of event.currentTarget.querySelectorAll<HTMLElement>('.photo-card')) {
          const rect = card.getBoundingClientRect();
          const dx = rect.left + rect.width / 2 - current.left - current.width / 2;
          const dy = rect.top + rect.height / 2 - current.top - current.height / 2;
          const forward = dx * horizontal + dy * vertical;
          const sideways = Math.abs(dx * vertical + dy * horizontal);
          if (forward < 4 || (horizontal && sideways > 4)) continue;
          const score = forward + sideways * 2;
          if (score < distance) { distance = score; next = card; }
        }
        if (next) { event.preventDefault(); next.focus(); }
      }}>
      {viewport.width > 0 && layout.sections.map(({ group, top, bottom, rows }) => {
        if (bottom <= start || top >= end) return null;
        const rowTop = top + headingHeight;
        const first = Math.max(0, Math.floor((start - rowTop) / pitch));
        const last = Math.min(rows.length, Math.ceil((end - rowTop) / pitch));
        return (
          <section key={group.year_month} aria-label={group.label} className="virtual-photo-section"
            style={{ top, height: bottom - top }}>
            {showHeadings && (
              <h3 className="timeline-group-title library-sticky-date">
                <button type="button" className="timeline-date-badge" disabled={!/^\d{4}-\d{2}-\d{2}$/.test(group.year_month)}
                  onClick={() => onOpenGroup?.(group.year_month)}>
                  {group.label}<ChevronRight size={14} aria-hidden="true" />
                </button>
                <span>{group.count.toLocaleString('zh-CN')} {group.items.some(({ media_type }) => media_type === 'video') ? '项' : '张'}</span>
              </h3>
            )}
            {Array.from({ length: Math.max(0, last - first) }, (_, i) => {
              const row = first + i;
              const rowItems = rows[row];
              return (
                <div
                  key={row}
                  className={`photo-grid virtual-photo-row ${originalRatio ? 'original-ratio-row' : ''}`}
                  style={{ gap, top: headingHeight + row * pitch, gridTemplateColumns: rowItems.map(({ width }) => `${width}px`).join(' '), height: pitch - gap }}
                >
                  {rowItems.map(({ asset }) => (
                    <PhotoCard
                      key={asset.id}
                      asset={asset}
                      selectable={selecting}
                      selectOnClick={selecting}
                      quickLook
                      checked={selected.has(asset.id)}
                      onToggleCheck={onToggle}
                      onSelect={onOpen}
                    />
                  ))}
                </div>
              );
            })}
          </section>
        );
      })}
    </div>
  );
}
