import { useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { RefObject } from 'react';
import { PhotoCard } from '../components/PhotoCard';
import type { AssetItem, TimelineGroup } from '../types/api';

const GAP = 12;
const HEADER = 36;
const GROUP_GAP = 24;
const OVERSCAN = 440;

interface Props {
  groups: TimelineGroup[];
  thumbSize: number;
  originalRatio: boolean;
  showHeadings: boolean;
  onOpenGroup?: (key: string) => void;
  scrollRoot: RefObject<HTMLDivElement | null>;
  selected: ReadonlySet<string>;
  onToggle: (id: string) => void;
  onOpen: (asset: AssetItem) => void;
}

export function VirtualPhotoGrid({
  groups, thumbSize, originalRatio, showHeadings, onOpenGroup, scrollRoot, selected, onToggle, onOpen,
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
  }, [scrollRoot]);

  const columns = Math.max(1, Math.floor((viewport.width + GAP) / (thumbSize + GAP)));
  const pitch = originalRatio ? thumbSize + GAP : (viewport.width + GAP) / columns;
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
        const width = originalRatio ? Math.min(viewport.width, Math.max(24, thumbSize * aspect)) : pitch - GAP;
        if (row.length && (originalRatio ? occupied + GAP + width > viewport.width : row.length >= columns)) {
          rows.push(row);
          row = [];
          occupied = 0;
        }
        occupied += width + (row.length ? GAP : 0);
        row.push({ asset, width });
      }
      if (row.length) rows.push(row);
      height += headingHeight + rows.length * pitch - GAP + GROUP_GAP;
      return { group, top, bottom: height, rows };
    });
    return { sections, height };
  }, [groups, columns, pitch, viewport.width, thumbSize, originalRatio, headingHeight]);

  const start = viewport.top - OVERSCAN;
  const end = viewport.bottom + OVERSCAN;
  return (
    <div ref={grid} className="virtual-photo-grid" style={{ height: viewport.width ? layout.height : 0 }}>
      {viewport.width > 0 && layout.sections.map(({ group, top, bottom, rows }) => {
        if (bottom <= start || top >= end) return null;
        const rowTop = top + headingHeight;
        const first = Math.max(0, Math.floor((start - rowTop) / pitch));
        const last = Math.min(rows.length, Math.ceil((end - rowTop) / pitch));
        return (
          <section key={group.year_month} aria-label={group.label}>
            {showHeadings && rowTop > start && (
              <h3 className="timeline-group-title virtual-photo-row" style={{ top }}>
                <button type="button" className="timeline-date-badge" onClick={() => onOpenGroup?.(group.year_month)}>
                  {group.label}
                </button>
                <span className="pill-count">{group.count} 张</span>
              </h3>
            )}
            {Array.from({ length: Math.max(0, last - first) }, (_, i) => {
              const row = first + i;
              const rowItems = rows[row];
              return (
                <div
                  key={row}
                  className={`photo-grid virtual-photo-row ${originalRatio ? 'original-ratio-row' : ''}`}
                  style={{ top: rowTop + row * pitch, gridTemplateColumns: rowItems.map(({ width }) => `${width}px`).join(' '), height: pitch - GAP }}
                >
                  {rowItems.map(({ asset }) => (
                    <PhotoCard
                      key={asset.id}
                      asset={asset}
                      selectable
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
