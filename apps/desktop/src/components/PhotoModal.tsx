import { FolderSearch, X } from 'lucide-react';
import { buildOriginalUrl } from '../api/client';
import type { AssetItem, TaxonomyNode } from '../types/api';

interface PhotoModalProps {
  asset: AssetItem | null;
  nodes: TaxonomyNode[];
  onClose: () => void;
  onAssignNode: (assetId: string, nodeId: string) => Promise<void>;
}

function flattenNodes(roots: TaxonomyNode[]): Array<{ id: string; label: string }> {
  const result: Array<{ id: string; label: string }> = [];
  function walk(node: TaxonomyNode, prefix: string) {
    const label = prefix ? `${prefix} / ${node.name}` : node.name;
    result.push({ id: node.id, label });
    for (const child of node.children) {
      walk(child, label);
    }
  }
  for (const r of roots) walk(r, '');
  return result;
}

export function PhotoModal({ asset, nodes, onClose, onAssignNode }: PhotoModalProps) {
  if (!asset) return null;
  const flatOptions = flattenNodes(nodes);

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="modal-card" onClick={(e) => e.stopPropagation()}>
        <div className="modal-preview">
          <img src={buildOriginalUrl(asset.id)} alt={asset.file_name} />
        </div>

        <div className="modal-meta">
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
            <strong style={{ fontSize: 15, wordBreak: 'break-all' }}>{asset.file_name}</strong>
            <button
              type="button"
              onClick={onClose}
              style={{ border: 'none', background: 'transparent', cursor: 'pointer' }}
            >
              <X size={18} />
            </button>
          </div>

          <div style={{ fontSize: 12, color: '#475569', display: 'grid', gap: 6 }}>
            <div>
              <b>拍摄时间：</b>
              {asset.captured_at ? asset.captured_at.replace('T', ' ').slice(0, 19) : '未知'}
            </div>
            <div>
              <b>尺寸大小：</b>
              {asset.width && asset.height ? `${asset.width} × ${asset.height}` : '未知'} ·{' '}
              {(asset.file_size / 1024).toFixed(1)} KB
            </div>
            <div>
              <b>拍摄设备：</b>
              {asset.camera_model || '未记录相机型号'}
            </div>
            <div>
              <b>拍摄定位：</b>
              {asset.latitude !== null && asset.longitude !== null
                ? `${asset.latitude}, ${asset.longitude}`
                : '无定位信息'}
            </div>
            <div>
              <b>当前路径：</b>
              <span style={{ wordBreak: 'break-all', color: '#64748b' }}>
                {asset.current_path}
              </span>
            </div>
            <div>
              <b>归类说明：</b>
              {asset.classification_reason || '暂未分类'}
            </div>
            {(asset.face_count ?? 0) > 0 && (
              <div>
                <b>检测到人脸：</b>
                {asset.face_count} 张
              </div>
            )}
            {asset.ocr_text && (
              <div>
                <b>图内文字识别：</b>
                <span style={{ color: '#475569', wordBreak: 'break-all' }}>
                  {asset.ocr_text}
                </span>
              </div>
            )}
          </div>

          <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
            <label style={{ fontSize: 12, fontWeight: 600 }}>手动调整所属分类节点</label>
            <select
              value={asset.primary_node_id || ''}
              onChange={(e) => {
                if (e.target.value) {
                  void onAssignNode(asset.id, e.target.value);
                }
              }}
              style={{
                height: 36,
                borderRadius: 8,
                border: '1px solid #cbd5e1',
                padding: '0 8px',
                fontSize: 13,
              }}
            >
              <option value="">-- 选择目标节点 --</option>
              {flatOptions.map((opt) => (
                <option key={opt.id} value={opt.id}>
                  {opt.label}
                </option>
              ))}
            </select>
          </div>

          <button
            type="button"
            className="btn"
            onClick={() => {
              if (window.organizerBridge) {
                void window.organizerBridge.revealInExplorer(asset.current_path);
              }
            }}
          >
            <FolderSearch size={15} />
            在资源管理器中定位文件
          </button>
        </div>
      </div>
    </div>
  );
}
