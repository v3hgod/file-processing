import { useEffect, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import { FolderSearch, ImageOff } from 'lucide-react';
import { api, buildPreviewUrl, buildThumbUrl } from '../api/client';
import type { AssetItem, OcrResult } from '../types/api';

type ImageStatus = 'loading' | 'ready' | 'failed';

function revealAfterDecode(image: HTMLImageElement, setStatus: (status: ImageStatus) => void,
  setSize: (size: { width: number; height: number }) => void) {
  void image.decode().then(
    () => { setSize({ width: image.naturalWidth, height: image.naturalHeight }); setStatus('ready'); },
    () => setStatus('failed'),
  );
}

export function PhotoPreview({ asset, children, interactive = false, hasFilmstrip = false }: {
  asset: AssetItem; children?: ReactNode; interactive?: boolean; hasFilmstrip?: boolean;
}) {
  const [thumbnail, setThumbnail] = useState<ImageStatus>('loading');
  const [preview, setPreview] = useState<ImageStatus>('loading');
  const surface = useRef<HTMLDivElement>(null);
  const drag = useRef<{ x: number; y: number; left: number; top: number } | null>(null);
  const [viewport, setViewport] = useState({ width: 0, height: 0 });
  const [thumbSize, setThumbSize] = useState<{ width: number; height: number }>();
  const [previewSize, setPreviewSize] = useState<{ width: number; height: number }>();
  const [transform, setTransform] = useState({ zoom: 1, x: 0, y: 0 });
  const [showText, setShowText] = useState(false);
  const [ocr, setOcr] = useState<OcrResult | null>(null);
  const [feedback, setFeedback] = useState('');
  const imageSize = previewSize ?? thumbSize ?? { width: asset.width || 4, height: asset.height || 3 };
  const reserved = interactive ? (hasFilmstrip ? 160 : 96) : 0;
  const fit = Math.min(viewport.width / imageSize.width, Math.max(0, viewport.height - reserved) / imageSize.height);
  const width = fit * imageSize.width;
  const height = fit * imageSize.height;
  const bothFailed = thumbnail === 'failed' && preview === 'failed';
  const isLoading = thumbnail !== 'ready' && preview !== 'ready' && !bothFailed;

  useEffect(() => {
    const element = surface.current;
    if (!element) return;
    const observer = new ResizeObserver(() => setViewport({ width: element.clientWidth, height: element.clientHeight }));
    observer.observe(element);
    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    if (!showText) return;
    const controller = new AbortController();
    setOcr(null);
    setFeedback('');
    void api.getAssetOcr(asset.id, controller.signal).then(setOcr).catch(() => {
      if (!controller.signal.aborted) setFeedback('暂时无法读取图中文字。');
    });
    return () => controller.abort();
  }, [asset.id, showText]);

  function zoomAt(x: number, y: number, factor: number) {
    setTransform((old) => {
      const zoom = Math.max(1, Math.min(6, old.zoom * factor));
      if (zoom === 1) return { zoom, x: 0, y: 0 };
      const fraction = zoom / old.zoom;
      return { zoom, x: x - fraction * (x - old.x), y: y - fraction * (y - old.y) };
    });
  }

  useEffect(() => {
    const element = surface.current;
    if (!element || !interactive) return;
    const wheel = (event: WheelEvent) => {
      event.preventDefault();
      const bounds = element.getBoundingClientRect();
      zoomAt(event.clientX - bounds.left - bounds.width / 2, event.clientY - bounds.top - bounds.height / 2,
        event.deltaY < 0 ? 1.18 : 1 / 1.18);
    };
    element.addEventListener('wheel', wheel, { passive: false });
    return () => element.removeEventListener('wheel', wheel);
  }, [interactive]);

  function copyText() {
    const text = window.getSelection()?.toString().trim() || ocr?.text;
    if (text) void navigator.clipboard.writeText(text).then(
      () => setFeedback('已复制文字。'), () => setFeedback('可选中文字后按 Ctrl+C 复制。'),
    );
  }

  return (
    <div className="modal-preview" data-filmstrip={hasFilmstrip} ref={surface}
      onPointerDown={(event) => {
        if (!interactive || transform.zoom === 1 || event.button !== 0 ||
          (event.target as HTMLElement).closest('button, [data-ocr-line]')) return;
        event.currentTarget.setPointerCapture(event.pointerId);
        drag.current = { x: event.clientX, y: event.clientY, left: transform.x, top: transform.y };
      }}
      onPointerMove={(event) => {
        const start = drag.current;
        if (start) setTransform((old) => ({ ...old,
          x: start.left + event.clientX - start.x, y: start.top + event.clientY - start.y }));
      }}
      onLostPointerCapture={() => { drag.current = null; }}
      onDoubleClick={(event) => {
        if (!interactive || (event.target as HTMLElement).closest('button, [data-ocr-line]')) return;
        if (transform.zoom > 1) setTransform({ zoom: 1, x: 0, y: 0 });
        else {
          const bounds = event.currentTarget.getBoundingClientRect();
          zoomAt(event.clientX - bounds.left - bounds.width / 2, event.clientY - bounds.top - bounds.height / 2, 2.2);
        }
      }}
    >
      <div className="photo-preview-plane" style={{ width, height,
        transform: `translate(${transform.x}px, ${transform.y}px) scale(${transform.zoom})` }}>
      {preview !== 'ready' && thumbnail !== 'failed' && (
        <img
          className="modal-preview-image"
          src={buildThumbUrl(asset.id)}
          alt={asset.file_name}
          data-ready={thumbnail === 'ready'}
          fetchPriority="high"
          decoding="async"
          draggable={false}
          onLoad={(event) => revealAfterDecode(event.currentTarget, setThumbnail, setThumbSize)}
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
          draggable={false}
          onLoad={(event) => revealAfterDecode(event.currentTarget, setPreview, setPreviewSize)}
          onError={() => setPreview('failed')}
        />
      )}
      {showText && (preview === 'ready' || thumbnail === 'ready') && ocr?.lines.map(({ text, quad }, index) => {
        if (quad.length !== 4) return null;
        const xs = quad.map(([x]) => x);
        const ys = quad.map(([, y]) => y);
        const left = Math.min(...xs), top = Math.min(...ys);
        const boxWidth = Math.max(0.001, Math.max(...xs) - left);
        const boxHeight = Math.max(0.001, Math.max(...ys) - top);
        const polygon = quad.map(([x, y]) => `${(x - left) / boxWidth * 100}% ${(y - top) / boxHeight * 100}%`).join(',');
        return <span className="photo-ocr-box" data-ocr-line key={index}
          style={{ left: `${left * 100}%`, top: `${top * 100}%`, width: `${boxWidth * 100}%`,
            height: `${boxHeight * 100}%`, fontSize: Math.min(boxHeight * height * 0.88,
              boxWidth * width / Math.max(1, Array.from(text).length)) }}>
          <span aria-hidden="true" style={{ clipPath: `polygon(${polygon})` }} />
          {text}
        </span>;
      })}
      </div>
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
      {interactive && !bothFailed && <div className="quicklook-tools">
        <button type="button" className="btn" onClick={() => zoomAt(0, 0, 1 / 1.25)} aria-label="缩小照片">−</button>
        <button type="button" className="btn" onClick={() => setTransform({ zoom: 1, x: 0, y: 0 })}>{Math.round(transform.zoom * 100)}%</button>
        <button type="button" className="btn" onClick={() => zoomAt(0, 0, 1.25)} aria-label="放大照片">＋</button>
        <button type="button" className="btn" aria-pressed={showText} onClick={() => setShowText(!showText)}>图中文字</button>
        {showText && ocr?.text && <button type="button" className="btn" onMouseDown={(event) => event.preventDefault()} onClick={copyText}>复制文字</button>}
        {showText && <span role="status">{feedback || (!ocr ? '正在读取文字…' :
          ocr.lines.length ? '拖选照片上的文字后复制' : ocr.text ? '可复制已有文字' : '暂无可选文字，请先运行文字识别')}</span>}
      </div>}
      {children}
    </div>
  );
}
