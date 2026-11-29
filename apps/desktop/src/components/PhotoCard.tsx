import { buildThumbUrl } from '../api/client';
import type { AssetItem } from '../types/api';

interface PhotoCardProps {
  asset: AssetItem;
  onSelect: (asset: AssetItem) => void;
  selectable?: boolean;
  checked?: boolean;
  onToggleCheck?: (assetId: string) => void;
}

export function PhotoCard({
  asset,
  onSelect,
  selectable = false,
  checked = false,
  onToggleCheck,
}: PhotoCardProps) {
  const isJunk = asset.triage_status === 'junk_suspected' || asset.triage_status === 'junk_confirmed';

  return (
    <div
      className={`photo-card ${checked ? 'checked' : ''}`}
      draggable
      onDragStart={(e) => {
        e.dataTransfer.setData('application/x-asset-id', asset.id);
        e.dataTransfer.effectAllowed = 'move';
      }}
      onClick={() => {
        if (selectable && onToggleCheck && checked) {
          onToggleCheck(asset.id);
          return;
        }
        onSelect(asset);
      }}
      title={`${asset.file_name}\n${asset.current_path}\n提示：可拖拽到左侧脑图节点修改分类`}
    >
      <img src={buildThumbUrl(asset.id)} alt={asset.file_name} loading="lazy" />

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
            background: checked ? '#2563eb' : 'rgba(15, 23, 42, 0.56)',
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
              accentColor: '#2563eb',
              cursor: 'pointer',
            }}
          />
        </label>
      )}

      {isJunk ? (
        <span className="photo-badge-top photo-badge-junk">
          疑似废片 · {asset.junk_reason || '待确认'}
        </span>
      ) : asset.node_name ? (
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
}
