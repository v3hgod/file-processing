import { CheckCheck, EyeOff, FolderInput, Sparkles, Trash2, X } from 'lucide-react';

interface HelpTriageModalProps {
  open: boolean;
  onClose: () => void;
  onJumpToTriage: () => void;
}

export function HelpTriageModal({ open, onClose, onJumpToTriage }: HelpTriageModalProps) {
  if (!open) return null;

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="modal-dialog" onClick={(e) => e.stopPropagation()}>
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            marginBottom: 14,
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
            <div
              style={{
                width: 34,
                height: 34,
                borderRadius: 10,
                background: 'linear-gradient(135deg, #f59e0b, #ea580c)',
                color: '#fff',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
              }}
            >
              <Sparkles size={17} />
            </div>
            <div>
              <h3 style={{ margin: 0, fontSize: 16.5, fontWeight: 700, color: '#1d1d1f' }}>
                杂图预审 · 使用与快捷批量清理指南
              </h3>
              <div style={{ fontSize: 12, color: '#6e6e73', marginTop: 2 }}>
                已内置 4 重启发式 + AI 大模型预审，安全隔离低价值截图、缓存图与糊片
              </div>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            style={{
              border: 'none',
              background: '#f2f2f7',
              borderRadius: '50%',
              width: 30,
              height: 30,
              cursor: 'pointer',
              display: 'inline-flex',
              alignItems: 'center',
              justifyContent: 'center',
            }}
          >
            <X size={16} />
          </button>
        </div>

        <div style={{ display: 'flex', flexDirection: 'column', gap: 12, fontSize: 13, lineHeight: 1.65 }}>
          <div style={{ padding: '10px 14px', borderRadius: 12, background: '#f5f5f7' }}>
            <strong style={{ color: '#1d1d1f' }}>1. 自动识别范围</strong>
            <div style={{ color: '#6e6e73', marginTop: 3 }}>
              扫描与 AI 识别阶段会自动标记：手机截图（Screenshot / 截屏）、微信/QQ 缓存小图、表情包贴纸、无拍摄参数的小文件及严重模糊废片（可在顶部切换「杂图预审」集中查看）。
            </div>
          </div>

          <div style={{ padding: '10px 14px', borderRadius: 12, background: '#f5f5f7' }}>
            <strong style={{ color: '#1d1d1f' }}>2. 如何 2 步快捷批量处理？</strong>
            <ul style={{ margin: '6px 0 0', paddingLeft: 18, color: '#6e6e73' }}>
              <li>
                进入 <strong>时间线</strong> 或 <strong>分类脑图</strong>，点击顶部状态栏的{' '}
                <strong>「杂图预审」</strong>（注意：人像墙/地点足迹/去重/审核台已自动隐藏此无关选项）。
              </li>
              <li>
                <CheckCheck size={13} style={{ verticalAlign: 'text-bottom' }} /> 点击黄橙色{' '}
                <strong>「杂图预审工作台」</strong> 上的 <strong>「全选本页杂图」</strong>。
              </li>
              <li>
                误判的值得保留照片点 <strong>「恢复为正常」</strong>；确认无用的截图糊片点{' '}
                <Trash2 size={13} style={{ verticalAlign: 'text-bottom' }} />{' '}
                <strong>「移入回收站」</strong>（安全送入 Windows 回收站）；暂不清理可点{' '}
                <EyeOff size={13} style={{ verticalAlign: 'text-bottom' }} />{' '}
                <strong>「忽略」</strong> 或通过{' '}
                <FolderInput size={13} style={{ verticalAlign: 'text-bottom' }} />{' '}
                一键整理统一隔离。
              </li>
            </ul>
          </div>
        </div>

        <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8, marginTop: 18 }}>
          <button type="button" className="btn" onClick={onClose}>
            知道了
          </button>
          <button
            type="button"
            className="btn btn-primary"
            onClick={() => {
              onClose();
              onJumpToTriage();
            }}
          >
            立即前往杂图预审
          </button>
        </div>
      </div>
    </div>
  );
}
