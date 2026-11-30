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
  scrollRoot: RefObject<HTMLDivElement | null>;
  selected: ReadonlySet<string>;
  onToggle: (id: string) => void;
  onOpen: (asset: AssetItem) => void;
}

export function VirtualPhotoGrid({ groups, thumbSize, scrollRoot, selected, onToggle, onOpen }: Props) {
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
  const pitch = (viewport.width + GAP) / columns;
  const layout = useMemo(() => {
    let height = 0;
    const sections = groups.map((group) => {
      const top = height;
      const rows = Math.ceil(group.items.length / columns);
      height += HEADER + rows * pitch - GAP + GROUP_GAP;
      return { group, top, bottom: height, rows };
    });
    return { sections, height };
  }, [groups, columns, pitch]);

  const start = viewport.top - OVERSCAN;
  const end = viewport.bottom + OVERSCAN;
  return (
    <div ref={grid} className="virtual-photo-grid" style={{ height: viewport.width ? layout.height : 0 }}>
      {viewport.width > 0 && layout.sections.map(({ group, top, bottom, rows }) => {
        if (bottom <= start || top >= end) return null;
        const rowTop = top + HEADER;
        const first = Math.max(0, Math.floor((start - rowTop) / pitch));
        const last = Math.min(rows, Math.ceil((end - rowTop) / pitch));
        return (
          <section key={group.year_month} aria-label={group.label}>
            {rowTop > start && (
              <h3 className="timeline-group-title virtual-photo-row" style={{ top }}>
                <span className="timeline-date-badge">{group.label}</span>
                <span className="pill-count">{group.count} 张</span>
              </h3>
            )}
            {Array.from({ length: Math.max(0, last - first) }, (_, i) => {
              const row = first + i;
              const offset = row * columns;
              return (
                <div
                  key={row}
                  className="photo-grid virtual-photo-row"
                  style={{ top: rowTop + row * pitch, gridTemplateColumns: `repeat(${columns}, minmax(0, 1fr))` }}
                >
                  {group.items.slice(offset, offset + columns).map((asset) => (
                    <PhotoCard
                      key={asset.id}
                      asset={asset}
                      selectable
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
