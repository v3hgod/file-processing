export const QUICK_LOOK_DURATION = 245;

export interface PhotoOrigin {
  rect: DOMRect;
  visible: DOMRect;
  fit: string;
  radius: string;
}

export function findPhotoOrigin(assetId: string): PhotoOrigin | undefined {
  const media = document.querySelector<HTMLImageElement>(
    `[data-asset-id="${CSS.escape(assetId)}"] img`,
  );
  if (!media || !media.naturalWidth) return undefined;
  const rect = media.getBoundingClientRect();
  const container = media.closest('.scroll-view')?.getBoundingClientRect();
  const left = Math.max(rect.left, container?.left ?? 0, 0);
  const top = Math.max(rect.top, container?.top ?? 0, 0);
  const right = Math.min(rect.right, container?.right ?? window.innerWidth, window.innerWidth);
  const bottom = Math.min(rect.bottom, container?.bottom ?? window.innerHeight, window.innerHeight);
  const visible = new DOMRect(left, top, right - left, bottom - top);
  if (visible.width < 12 || visible.height < 12) return undefined;
  const card = media.closest<HTMLElement>('[data-asset-id]');
  return { rect, visible, fit: getComputedStyle(media).objectFit,
    radius: card ? getComputedStyle(card).borderRadius : '4px' };
}

export function thumbnailFrame(frame: DOMRect, origin: PhotoOrigin): Keyframe {
  const { rect: source, visible } = origin;
  const widthScale = source.width / frame.width;
  const heightScale = source.height / frame.height;
  const scale = origin.fit === 'contain' ? Math.min(widthScale, heightScale) : Math.max(widthScale, heightScale);
  const x = source.left + source.width / 2 - (frame.left + frame.width / 2);
  const y = source.top + source.height / 2 - (frame.top + frame.height / 2);
  const left = source.left + (source.width - frame.width * scale) / 2;
  const top = source.top + (source.height - frame.height * scale) / 2;
  const crop = [visible.top - top, left + frame.width * scale - visible.right,
    top + frame.height * scale - visible.bottom, visible.left - left];
  const inset = crop.map((side) => `${Math.max(0, side / scale)}px`).join(' ');
  return {
    transform: `translate(${x}px, ${y}px) scale(${scale})`,
    clipPath: `inset(${inset} round ${origin.radius})`,
    opacity: 1,
  };
}
