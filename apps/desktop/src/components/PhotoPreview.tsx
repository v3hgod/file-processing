import { useState } from 'react';
import type { ReactNode } from 'react';
import { FolderSearch, ImageOff } from 'lucide-react';
import { buildPreviewUrl, buildThumbUrl } from '../api/client';
import type { AssetItem } from '../types/api';

type ImageStatus = 'loading' | 'ready' | 'failed';

function revealAfterDecode(image: HTMLImageElement, setStatus: (status: ImageStatus) => void) {
  void image.decode().then(
    () => setStatus('ready'),
    () => setStatus('failed'),
  );
}

export function PhotoPreview({ asset, children }: { asset: AssetItem; children?: ReactNode }) {
  const [thumbnail, setThumbnail] = useState<ImageStatus>('loading');
  const [preview, setPreview] = useState<ImageStatus>('loading');
  const bothFailed = thumbnail === 'failed' && preview === 'failed';
  const isLoading = thumbnail !== 'ready' && preview !== 'ready' && !bothFailed;

  return (
    <div className="modal-preview">
      {preview !== 'ready' && thumbnail !== 'failed' && (
        <img
          className="modal-preview-image"
          src={buildThumbUrl(asset.id)}
          alt={asset.file_name}
          data-ready={thumbnail === 'ready'}
          fetchPriority="high"
          decoding="async"
          onLoad={(event) => revealAfterDecode(event.currentTarget, setThumbnail)}
          onError={() => setThumbnail('failed')}
        />
      )}
      {preview !== 'failed' && (
        <img
          className="modal-preview-image"
          src={buildPreviewUrl(asset.id)}
          alt={asset.file_name}
          data-ready={preview === 'ready'}
          decoding="async"
          onLoad={(event) => revealAfterDecode(event.currentTarget, setPreview)}
          onError={() => setPreview('failed')}
        />
      )}
      {isLoading && <p className="modal-preview-status" role="status">正在加载照片…</p>}
      {preview === 'failed' && thumbnail === 'ready' && (
        <span className="modal-preview-badge" role="status">正在显示缩略图</span>
      )}
      {bothFailed && (
        <div className="modal-preview-status">
          <ImageOff size={40} aria-hidden="true" />
          <strong role="status">暂无法加载该图片预览</strong>
          <span>{asset.current_path}</span>
          {window.organizerBridge && (
            <button
              type="button"
              className="btn"
              onClick={() => void window.organizerBridge?.revealInExplorer(asset.current_path)}
            >
              <FolderSearch size={14} />
              在资源管理器中查看原文件
            </button>
          )}
        </div>
      )}
      {children}
    </div>
  );
}
