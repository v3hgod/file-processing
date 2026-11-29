import { useState } from 'react';
import { Check, Copy, Heart, X } from 'lucide-react';
import authorAvatar from '../assets/author-avatar.png';
import wechatQr from '../assets/wechat-qr.png';

interface DonateModalProps {
  open: boolean;
  onClose: () => void;
}

export const AUTHOR_WECHAT_NICKNAME = '好运连连';
export const AUTHOR_WECHAT_ID = 'fhzyk34995';

export function DonateModal({ open, onClose }: DonateModalProps) {
  const [copied, setCopied] = useState(false);

  if (!open) return null;

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(AUTHOR_WECHAT_ID);
      setCopied(true);
      setTimeout(() => setCopied(false), 2500);
    } catch {
      setCopied(false);
    }
  };

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div
        onClick={(e) => e.stopPropagation()}
        style={{
          background: '#fff',
          borderRadius: 16,
          padding: 24,
          width: 420,
          maxWidth: '94vw',
          boxShadow: '0 24px 60px rgba(15,23,42,0.28)',
          display: 'flex',
          flexDirection: 'column',
          alignItems: 'center',
          textAlign: 'center',
          gap: 14,
          position: 'relative',
        }}
      >
        <button
          type="button"
          onClick={onClose}
          style={{
            position: 'absolute',
            top: 14,
            right: 14,
            border: 'none',
            background: 'transparent',
            cursor: 'pointer',
            color: '#64748b',
          }}
        >
          <X size={18} />
        </button>

        <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
          <img
            src={authorAvatar}
            alt={AUTHOR_WECHAT_NICKNAME}
            style={{
              width: 52,
              height: 52,
              borderRadius: 14,
              objectFit: 'cover',
              border: '2px solid #fdba74',
            }}
          />
          <div style={{ textAlign: 'left' }}>
            <div style={{ fontSize: 16, fontWeight: 800, color: '#0f172a', display: 'flex', alignItems: 'center', gap: 6 }}>
              <span>{AUTHOR_WECHAT_NICKNAME}</span>
              <Heart size={15} color="#ef4444" fill="#ef4444" />
            </div>
            <div style={{ fontSize: 12.5, color: '#64748b', marginTop: 2 }}>
              「文件处理」软件作者
            </div>
          </div>
        </div>

        <div
          style={{
            background: '#f0fdf4',
            border: '1px solid #bbf7d0',
            borderRadius: 14,
            padding: 12,
          }}
        >
          <img
            src={wechatQr}
            alt="微信二维码"
            style={{ width: 210, height: 210, borderRadius: 8, display: 'block' }}
          />
        </div>

        <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
          <span
            style={{
              fontSize: 13.5,
              fontWeight: 700,
              color: '#15803d',
              background: '#f0fdf4',
              border: '1px solid #86efac',
              padding: '6px 12px',
              borderRadius: 999,
            }}
          >
            微信号：{AUTHOR_WECHAT_ID}
          </span>
          <button type="button" className="btn btn-primary" onClick={() => void handleCopy()}>
            {copied ? <Check size={14} /> : <Copy size={14} />}
            {copied ? '已复制' : '一键复制'}
          </button>
        </div>

        <div style={{ fontSize: 12.5, color: '#64748b', lineHeight: 1.6 }}>
          本软件所有核心整理、去重与本地智能识别功能均免费且纯本地运行。
          <br />
          打赏完全自愿，感谢你请作者喝杯咖啡，支持持续更新！
        </div>
      </div>
    </div>
  );
}
