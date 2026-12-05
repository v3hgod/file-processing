import { memo } from 'react';
import { CircleDot, Film, Lock } from 'lucide-react';
import { buildThumbUrl } from '../api/client';
import type { AssetItem } from '../types/api';

interface PhotoCardProps {
  asset: AssetItem;
  onSelect: (asset: AssetItem) => void;
  selectable?: boolean;
  checked?: boolean;
  onToggleCheck?: (assetId: string) => void;
  quickLook?: boolean;
  selectOnClick?: boolean;
}

export const PhotoCard = memo(function PhotoCard({
  asset,
  onSelect,
  selectable = false,
  checked = false,
  onToggleCheck,
  quickLook = false,
  selectOnClick = false,
}: PhotoCardProps) {
  const isJunk = asset.triage_status === 'junk_suspected' || asset.triage_status === 'junk_confirmed';
  const isLocked = Boolean(asset.is_locked || asset.source_locked);
  const seconds = Math.floor((asset.duration_ms ?? 0) / 1000);

  return (
    <div
      className={`photo-card ${checked ? 'checked' : ''}`}
      tabIndex={quickLook ? 0 : undefined}
      data-asset-id={asset.id}
      draggable
      onDragStart={(e) => {
        e.dataTransfer.setData('application/x-asset-id', asset.id);
        e.dataTransfer.effectAllowed = 'move';
      }}
      onClick={(event) => {
        if (selectOnClick) {
          onToggleCheck?.(asset.id);
          return;
        }
        if (quickLook) {
          event.currentTarget.focus({ preventScroll: true });
          return;
        }
        if (selectable && onToggleCheck && checked) {
          onToggleCheck(asset.id);
          return;
        }
        onSelect(asset);
      }}
      onDoubleClick={(event) => {
        if (quickLook && !selectOnClick && !(event.target as HTMLElement).closest('label, input')) onSelect(asset);
      }}
      onKeyDown={(event) => {
        if (quickLook && event.target === event.currentTarget && (event.key === ' ' || event.key === 'Enter')) {
          event.preventDefault();
          if (event.repeat) return;
          if (selectOnClick && event.key === ' ') onToggleCheck?.(asset.id);
          else onSelect(asset);
        }
      }}
      title={`${asset.file_name}\n${asset.current_path}${isLocked ? '\n🔒 已锁定保护：只新增不删减、不调整' : '\n提示：可拖拽到左侧脑图节点修改分类'}`}
    >
      <img src={buildThumbUrl(asset.id)} alt={asset.file_name} loading="lazy" decoding="async" />
      {asset.live_video && <span className="photo-media-badge"><CircleDot size={13} />实况</span>}
      {asset.media_type === 'video' && <span className="photo-media-badge"><Film size={13} />
        {seconds ? `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}` : '视频'}</span>}

      {isLocked && (
        <span
          className="photo-lock-badge"
          style={{
            position: 'absolute',
            top: 6,
            left: 6,
            zIndex: 3,
            background: 'rgba(29, 29, 31, 0.82)',
            color: '#fbbf24',
            borderRadius: 999,
            padding: '2px 6px',
            fontSize: 10,
            fontWeight: 700,
            display: 'inline-flex',
            alignItems: 'center',
            gap: 3,
          }}
          title={asset.source_locked ? '所属图库源已锁定' : '照片已锁定'}
        >
          <Lock size={10} />
          已锁
        </span>
      )}

      {selectable && onToggleCheck && (
        <label
          onClick={(e) => e.stopPropagation()}
          style={{
            position: 'absolute',
            top: 6,
            right: 6,
            width: 22,
            height: 22,
            borderRadius: 6,
            background: checked ? 'var(--accent)' : 'rgba(11, 28, 48, 0.56)',
            border: '1.5px solid #fff',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            cursor: 'pointer',
            zIndex: 3,
          }}
          title="勾选用于批量操作"
        >
          <input
            type="checkbox"
            checked={checked}
            onChange={() => onToggleCheck(asset.id)}
            style={{
              width: 14,
              height: 14,
              margin: 0,
              accentColor: 'var(--accent)',
              cursor: 'pointer',
            }}
          />
        </label>
      )}

      {!isLocked && isJunk ? (
        <span className="photo-badge-top photo-badge-junk">
          疑似废片 · {asset.junk_reason || '待确认'}
        </span>
      ) : !isLocked && asset.node_name ? (
        <span className="photo-badge-top">{asset.node_name}</span>
      ) : null}

      <div className="photo-card-overlay">
        <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
          {asset.file_name}
        </span>
        {asset.captured_at && (
          <span style={{ opacity: 0.85, fontSize: 10 }}>{asset.captured_at.slice(0, 10)}</span>
        )}
      </div>
    </div>
  );
});
