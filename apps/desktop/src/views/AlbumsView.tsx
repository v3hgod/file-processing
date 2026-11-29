import { useState } from 'react';
import { ArrowLeft, Images, Plus, Sparkles } from 'lucide-react';
import { buildThumbUrl } from '../api/client';
import { PhotoCard } from '../components/PhotoCard';
import type { AlbumItem, AssetItem } from '../types/api';

interface AlbumsViewProps {
  albums: AlbumItem[];
  selectedAlbumId: string | null;
  albumAssets: AssetItem[];
  onSelectAlbum: (albumId: string | null) => void;
  onCreateAlbum: (title: string) => Promise<void>;
  onReclusterAlbums: () => Promise<void>;
  onOpenRenameAlbum?: (albumId: string, title: string) => void;
  onOpenAsset: (asset: AssetItem) => void;
}

const ALBUM_TYPE_LABELS: Record<string, string> = {
  event_auto: '智能事件聚类',
  folder_inherited: '原文件夹继承',
  virtual_curated: '虚拟精选图集',
};

export function AlbumsView({
  albums,
  selectedAlbumId,
  albumAssets,
  onSelectAlbum,
  onCreateAlbum,
  onReclusterAlbums,
  onOpenRenameAlbum,
  onOpenAsset,
}: AlbumsViewProps) {
  const [creating, setCreating] = useState(false);
  const [title, setTitle] = useState('');

  const activeAlbum = albums.find((a) => a.id === selectedAlbumId) ?? null;

  if (activeAlbum) {
    return (
      <div className="scroll-view">
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: 12,
            marginBottom: 16,
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
            <button type="button" className="btn" onClick={() => onSelectAlbum(null)}>
              <ArrowLeft size={15} />
              返回全部图集
            </button>
            <div>
              <div style={{ fontSize: 16, fontWeight: 700 }}>{activeAlbum.title}</div>
              <div style={{ fontSize: 12, color: '#64748b' }}>
                {ALBUM_TYPE_LABELS[activeAlbum.album_type] || activeAlbum.album_type} ·{' '}
                {albumAssets.length} 张照片
              </div>
            </div>
          </div>
          {onOpenRenameAlbum && albumAssets.length > 0 && (
            <button
              type="button"
              className="btn btn-primary"
              onClick={() => onOpenRenameAlbum(activeAlbum.id, activeAlbum.title)}
            >
              按规则重命名本图集
            </button>
          )}
        </div>
        <div className="photo-grid">
          {albumAssets.map((item) => (
            <PhotoCard key={item.id} asset={item} onSelect={onOpenAsset} />
          ))}
        </div>
      </div>
    );
  }

  return (
    <div className="scroll-view">
      <div
        style={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          marginBottom: 16,
        }}
      >
        <div>
          <h2 style={{ margin: 0, fontSize: 18 }}>图集分类 ({albums.length})</h2>
          <div style={{ fontSize: 12.5, color: '#64748b', marginTop: 4 }}>
            支持时空事件自动聚类图集、原文件夹继承图集与跨目录虚拟精选图集。
          </div>
        </div>
        <div style={{ display: 'flex', gap: 8 }}>
          <button type="button" className="btn" onClick={() => void onReclusterAlbums()}>
            <Sparkles size={15} />
            时空重聚类
          </button>
          <button type="button" className="btn btn-primary" onClick={() => setCreating(true)}>
            <Plus size={15} />
            新建虚拟图集
          </button>
        </div>
      </div>

      {creating && (
        <div
          style={{
            background: '#fff',
            border: '1px solid #cbd5e1',
            borderRadius: 10,
            padding: 14,
            marginBottom: 16,
            display: 'flex',
            gap: 10,
            alignItems: 'center',
          }}
        >
          <input
            autoFocus
            value={title}
            onChange={(e) => setTitle(e.target.value)}
            placeholder="输入图集标题，例如：2026 年度精选"
            style={{
              flex: 1,
              height: 36,
              borderRadius: 8,
              border: '1px solid #cbd5e1',
              padding: '0 10px',
            }}
          />
          <button type="button" className="btn" onClick={() => setCreating(false)}>
            取消
          </button>
          <button
            type="button"
            className="btn btn-primary"
            onClick={async () => {
              if (!title.trim()) return;
              await onCreateAlbum(title.trim());
              setTitle('');
              setCreating(false);
            }}
          >
            保存
          </button>
        </div>
      )}

      {albums.length === 0 ? (
        <div className="empty-state">
          <Images size={36} color="#94a3b8" />
          <div style={{ fontWeight: 600 }}>暂无图集</div>
          <div style={{ fontSize: 13 }}>扫描包含子文件夹的照片目录后会自动继承图集，也可以手动创建。</div>
        </div>
      ) : (
        <div className="cards-grid">
          {albums.map((album) => (
            <div key={album.id} className="album-card" onClick={() => onSelectAlbum(album.id)}>
              {album.cover_asset_id ? (
                <img
                  className="album-cover"
                  src={buildThumbUrl(album.cover_asset_id)}
                  alt={album.title}
                />
              ) : (
                <div
                  className="album-cover"
                  style={{ display: 'flex', alignItems: 'center', justifyContent: 'center' }}
                >
                  <Images size={32} color="#94a3b8" />
                </div>
              )}
              <div className="album-body">
                <div style={{ fontWeight: 700, fontSize: 14 }}>{album.title}</div>
                <div style={{ fontSize: 12, color: '#64748b', marginTop: 4 }}>
                  {ALBUM_TYPE_LABELS[album.album_type] || album.album_type} · {album.asset_count} 张
                </div>
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
