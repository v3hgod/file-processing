import { useEffect, useState } from 'react';
import { Check, Sparkles, X } from 'lucide-react';
import { api } from '../api/client';
import type { RenamePreset, RenamePreviewItem, RenameVariable } from '../types/api';

interface RenameModalProps {
  open: boolean;
  onClose: () => void;
  assetIds?: string[];
  nodeId?: string | null;
  albumId?: string | null;
  scopeLabel: string;
  onCompleted: () => Promise<void>;
}

export function RenameModal({
  open,
  onClose,
  assetIds,
  nodeId,
  albumId,
  scopeLabel,
  onCompleted,
}: RenameModalProps) {
  const [presets, setPresets] = useState<RenamePreset[]>([]);
  const [variables, setVariables] = useState<RenameVariable[]>([]);
  const [template, setTemplate] = useState('{YYYYMMDD}_{地点}_{小类}_{序号}');
  const [items, setItems] = useState<RenamePreviewItem[]>([]);
  const [loading, setLoading] = useState(false);
  const [executing, setExecuting] = useState(false);
  const [resultMsg, setResultMsg] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    setResultMsg(null);
    void api.getRenamePresets().then((res) => {
      setPresets(res.presets);
      setVariables(res.variables);
    });
  }, [open]);

  const runPreview = async (tpl: string) => {
    if (!tpl.trim()) return;
    setLoading(true);
    try {
      const res = await api.previewRename({
        template: tpl,
        asset_ids: assetIds && assetIds.length > 0 ? assetIds : undefined,
        node_id: !assetIds?.length && !albumId ? nodeId ?? undefined : undefined,
        album_id: !assetIds?.length ? albumId ?? undefined : undefined,
      });
      setItems(res.items);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    if (!open) return;
    const t = setTimeout(() => {
      void runPreview(template);
    }, 180);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, template, nodeId, albumId, assetIds?.length]);

  if (!open) return null;

  const changedItems = items.filter((it) => it.changed);

  const handleExecute = async () => {
    if (changedItems.length === 0) return;
    setExecuting(true);
    try {
      const res = await api.executeRename(
        changedItems.map((it) => ({ asset_id: it.asset_id, new_name: it.new_name })),
      );
      setResultMsg(
        `已完成重命名：成功 ${res.success_count} 项，失败 ${res.failed_count} 项（批号 ${res.batch_id}，可在审核台或首页一键撤销）`,
      );
      await onCompleted();
      await runPreview(template);
    } finally {
      setExecuting(false);
    }
  };

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div
        onClick={(e) => e.stopPropagation()}
        style={{
          background: '#fff',
          borderRadius: 16,
          padding: 22,
          width: 780,
          maxWidth: '95vw',
          maxHeight: '88vh',
          display: 'flex',
          flexDirection: 'column',
          gap: 14,
          boxShadow: '0 24px 60px rgba(15,23,42,0.3)',
        }}
      >
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
          <div>
            <div style={{ fontSize: 16, fontWeight: 800 }}>✨ 按场景、属性与类型一键规则命名</div>
            <div style={{ fontSize: 12, color: '#64748b', marginTop: 2 }}>
              当前作用域：{scopeLabel}（共 {items.length} 张照片，重名自动编号且支持一键撤销还原）
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            style={{ border: 'none', background: 'transparent', cursor: 'pointer', color: '#64748b' }}
          >
            <X size={18} />
          </button>
        </div>

        <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
          {presets.map((p) => (
            <button
              key={p.id}
              type="button"
              className={`btn ${template === p.template ? 'btn-primary' : ''}`}
              style={{ height: 30, fontSize: 12 }}
              onClick={() => setTemplate(p.template)}
            >
              {p.name}
            </button>
          ))}
        </div>

        <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
          <input
            value={template}
            onChange={(e) => setTemplate(e.target.value)}
            placeholder="自定义命名规则模板，例如 {YYYYMMDD}_{地点}_{小类}_{序号}"
            style={{
              flex: 1,
              height: 38,
              borderRadius: 9,
              border: '1px solid #cbd5e1',
              padding: '0 12px',
              fontSize: 13.5,
            }}
          />
          <button
            type="button"
            className="btn"
            onClick={() => void runPreview(template)}
            disabled={loading}
          >
            刷新预览
          </button>
        </div>

        <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', alignItems: 'center' }}>
          <span style={{ fontSize: 12, color: '#64748b' }}>点击插入变量：</span>
          {variables.map((v) => (
            <button
              key={v.token}
              type="button"
              className="btn"
              style={{ height: 26, fontSize: 11.5, padding: '0 8px', background: '#f8fafc' }}
              onClick={() =>
                setTemplate((prev) =>
                  prev.endsWith('_') || prev.length === 0 ? `${prev}${v.token}` : `${prev}_${v.token}`,
                )
              }
            >
              ＋ {v.label} {v.token}
            </button>
          ))}
        </div>

        {resultMsg && <div className="scan-banner">{resultMsg}</div>}

        <div
          style={{
            flex: 1,
            minHeight: 200,
            overflowY: 'auto',
            border: '1px solid #e2e8f0',
            borderRadius: 10,
            background: '#f8fafc',
          }}
        >
          {items.length === 0 ? (
            <div className="empty-state" style={{ minHeight: 180 }}>
              当前范围内没有可重命名的照片
            </div>
          ) : (
            <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 12.5 }}>
              <thead>
                <tr style={{ background: '#eef2f7', textAlign: 'left', color: '#475569' }}>
                  <th style={{ padding: '8px 12px' }}>当前场景</th>
                  <th style={{ padding: '8px 12px' }}>原文件名</th>
                  <th style={{ padding: '8px 12px' }}>新文件名预览</th>
                </tr>
              </thead>
              <tbody>
                {items.slice(0, 150).map((it) => (
                  <tr key={it.asset_id} style={{ borderTop: '1px solid #e2e8f0', background: '#fff' }}>
                    <td style={{ padding: '7px 12px', color: '#64748b' }}>{it.scene_label}</td>
                    <td style={{ padding: '7px 12px', color: '#475569' }}>{it.old_name}</td>
                    <td style={{ padding: '7px 12px', fontWeight: 600, color: it.changed ? '#2563eb' : '#94a3b8' }}>
                      {it.new_name}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>

        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
          <span style={{ fontSize: 12, color: '#64748b' }}>
            即将原地重命名 {changedItems.length} 个文件（自动保留扩展名与避让同名冲突）
          </span>
          <div style={{ display: 'flex', gap: 8 }}>
            <button type="button" className="btn" onClick={onClose}>
              关闭
            </button>
            <button
              type="button"
              className="btn btn-primary"
              disabled={executing || changedItems.length === 0}
              onClick={() => void handleExecute()}
            >
              {executing ? <Sparkles size={14} /> : <Check size={14} />}
              {executing ? '重命名中...' : `一键执行重命名 (${changedItems.length})`}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
