import { useState } from 'react';
import { ArrowLeft, Check, Edit3, EyeOff, MapPin, Merge, Users } from 'lucide-react';
import { buildFaceThumbUrl, buildThumbUrl } from '../api/client';
import { PhotoCard } from '../components/PhotoCard';
import type { AssetItem, PersonItem, PlaceStat } from '../types/api';

interface PeopleViewProps {
  people: PersonItem[];
  selectedPersonId: string | null;
  personAssets: AssetItem[];
  onSelectPerson: (personId: string | null) => void;
  onRenamePerson: (personId: string, name: string) => Promise<void>;
  onMergePeople: (sourceIds: string[], targetId: string) => Promise<void>;
  onHidePerson: (personId: string) => Promise<void>;
  onOpenAsset: (asset: AssetItem) => void;
}

export function PeopleView({
  people,
  selectedPersonId,
  personAssets,
  onSelectPerson,
  onRenamePerson,
  onMergePeople,
  onHidePerson,
  onOpenAsset,
}: PeopleViewProps) {
  const [editingId, setEditingId] = useState<string | null>(null);
  const [nameInput, setNameInput] = useState('');
  const [mergeSelected, setMergeSelected] = useState<string[]>([]);

  const activePerson = people.find((p) => p.id === selectedPersonId) ?? null;

  if (activePerson) {
    return (
      <div className="scroll-view">
        <div style={{ display: 'flex', alignItems: 'center', gap: 12, marginBottom: 16 }}>
          <button type="button" className="btn" onClick={() => onSelectPerson(null)}>
            <ArrowLeft size={15} />
            返回人像墙
          </button>
          <div>
            <div style={{ fontSize: 16, fontWeight: 700 }}>
              {activePerson.name || activePerson.display_label}
            </div>
            <div style={{ fontSize: 12, color: '#64748b' }}>{personAssets.length} 张照片</div>
          </div>
        </div>
        <div className="photo-grid">
          {personAssets.map((item) => (
            <PhotoCard key={item.id} asset={item} onSelect={onOpenAsset} />
          ))}
        </div>
      </div>
    );
  }

  if (people.length === 0) {
    return (
      <div className="empty-state">
        <Users size={38} color="#94a3b8" />
        <div style={{ fontSize: 16, fontWeight: 700, color: '#0f172a' }}>暂无已聚类人物</div>
        <div style={{ maxWidth: 460, fontSize: 13, lineHeight: 1.6 }}>
          请先添加并扫描包含人像的照片，然后点击顶部「智能识别」按钮启动本地人脸检测与自动聚类。
        </div>
      </div>
    );
  }

  const toggleSelectForMerge = (id: string) => {
    setMergeSelected((prev) =>
      prev.includes(id) ? prev.filter((item) => item !== id) : [...prev, id],
    );
  };

  return (
    <div className="scroll-view">
      <div
        style={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          marginBottom: 16,
          flexWrap: 'wrap',
          gap: 10,
        }}
      >
        <div>
          <h2 style={{ margin: 0, fontSize: 18 }}>人像墙 ({people.length})</h2>
          <div style={{ fontSize: 12.5, color: '#64748b', marginTop: 4 }}>
            点击头像查看 TA 的全部照片；支持命名人物（命名后可直接在顶部搜名字找图）、勾选合并同一个人、或隐藏路人。
          </div>
        </div>

        {mergeSelected.length >= 2 && (
          <button
            type="button"
            className="btn btn-primary"
            onClick={async () => {
              const [targetId, ...sourceIds] = mergeSelected;
              await onMergePeople(sourceIds, targetId);
              setMergeSelected([]);
            }}
          >
            <Merge size={15} />
            合并选中的 {mergeSelected.length} 个人物簇
          </button>
        )}
      </div>

      <div className="cards-grid">
        {people.map((person) => {
          const isEditing = editingId === person.id;
          const isChecked = mergeSelected.includes(person.id);

          return (
            <div
              key={person.id}
              className="album-card"
              onClick={() => {
                if (!isEditing) onSelectPerson(person.id);
              }}
              style={{
                borderColor: isChecked ? '#2563eb' : undefined,
                boxShadow: isChecked ? '0 0 0 2px rgba(37,99,235,0.2)' : undefined,
              }}
            >
              <div
                style={{
                  position: 'relative',
                  height: 168,
                  background: '#eef2f7',
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                }}
              >
                {person.cover_face_id ? (
                  <img
                    src={buildFaceThumbUrl(person.cover_face_id)}
                    alt={person.name || person.display_label}
                    style={{
                      width: 112,
                      height: 112,
                      borderRadius: '50%',
                      objectFit: 'cover',
                      border: '3px solid #fff',
                      boxShadow: '0 4px 14px rgba(15,23,42,0.12)',
                    }}
                  />
                ) : (
                  <Users size={42} color="#94a3b8" />
                )}

                <input
                  type="checkbox"
                  checked={isChecked}
                  onClick={(e) => e.stopPropagation()}
                  onChange={() => toggleSelectForMerge(person.id)}
                  title="勾选以合并人物簇"
                  style={{ position: 'absolute', top: 10, left: 10, width: 16, height: 16 }}
                />

                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    void onHidePerson(person.id);
                  }}
                  title="隐藏路人"
                  style={{
                    position: 'absolute',
                    top: 8,
                    right: 8,
                    border: 'none',
                    background: 'rgba(255,255,255,0.85)',
                    borderRadius: 6,
                    padding: 4,
                    cursor: 'pointer',
                    color: '#64748b',
                  }}
                >
                  <EyeOff size={14} />
                </button>
              </div>

              <div className="album-body" onClick={(e) => e.stopPropagation()}>
                {isEditing ? (
                  <div style={{ display: 'flex', gap: 6 }}>
                    <input
                      autoFocus
                      value={nameInput}
                      onChange={(e) => setNameInput(e.target.value)}
                      onKeyDown={async (e) => {
                        if (e.key === 'Enter' && nameInput.trim()) {
                          await onRenamePerson(person.id, nameInput.trim());
                          setEditingId(null);
                        }
                      }}
                      placeholder="输入姓名"
                      style={{
                        flex: 1,
                        height: 30,
                        borderRadius: 6,
                        border: '1px solid #cbd5e1',
                        padding: '0 8px',
                        fontSize: 13,
                      }}
                    />
                    <button
                      type="button"
                      className="btn btn-primary"
                      style={{ height: 30, padding: '0 8px' }}
                      onClick={async () => {
                        if (!nameInput.trim()) return;
                        await onRenamePerson(person.id, nameInput.trim());
                        setEditingId(null);
                      }}
                    >
                      <Check size={14} />
                    </button>
                  </div>
                ) : (
                  <div
                    style={{
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'space-between',
                      gap: 6,
                    }}
                  >
                    <div
                      style={{ fontWeight: 700, fontSize: 14, cursor: 'pointer' }}
                      onClick={() => onSelectPerson(person.id)}
                    >
                      {person.name || person.display_label}
                    </div>
                    <button
                      type="button"
                      onClick={() => {
                        setNameInput(person.name || '');
                        setEditingId(person.id);
                      }}
                      title="重命名人物"
                      style={{
                        border: 'none',
                        background: 'transparent',
                        cursor: 'pointer',
                        color: '#64748b',
                      }}
                    >
                      <Edit3 size={14} />
                    </button>
                  </div>
                )}
                <div style={{ fontSize: 12, color: '#64748b', marginTop: 4 }}>
                  {person.asset_count} 张照片
                </div>
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}

interface PlacesViewProps {
  gpsTotal: number;
  places: PlaceStat[];
  onFilterByCity: (city: string) => void;
}

export function PlacesView({ gpsTotal, places, onFilterByCity }: PlacesViewProps) {
  if (places.length === 0) {
    return (
      <div className="empty-state">
        <MapPin size={38} color="#94a3b8" />
        <div style={{ fontSize: 16, fontWeight: 700, color: '#0f172a' }}>暂无含定位信息的照片</div>
        <div style={{ maxWidth: 460, fontSize: 13, lineHeight: 1.6 }}>
          导入包含位置信息的手机原图或相机照片后，这里会汇总各地足迹并自动解析省市名称。
        </div>
      </div>
    );
  }

  return (
    <div className="scroll-view">
      <div style={{ marginBottom: 16 }}>
        <h2 style={{ margin: 0, fontSize: 18 }}>地点足迹（含定位照片共 {gpsTotal} 张）</h2>
        <div style={{ fontSize: 12.5, color: '#64748b', marginTop: 4 }}>
          已支持离线省/市/国家地理解析；点击地点卡片可按该地点筛选照片。
        </div>
      </div>

      <div className="cards-grid">
        {places.map((place) => (
          <div
            key={place.label}
            className="album-card"
            onClick={() => onFilterByCity(place.filter_city || place.label)}
          >
            {place.cover_asset_id ? (
              <img
                className="album-cover"
                src={buildThumbUrl(place.cover_asset_id)}
                alt={place.label}
              />
            ) : (
              <div className="album-cover" />
            )}
            <div className="album-body">
              <div style={{ fontWeight: 700, fontSize: 14 }}>{place.label}</div>
              <div style={{ fontSize: 12, color: '#64748b', marginTop: 4 }}>
                {place.asset_count} 张照片
              </div>
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}
