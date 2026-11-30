import { useMemo, useState } from 'react';
import { Check, Edit3, Plus, Search, Tag, Trash2, X } from 'lucide-react';
import { api } from '../api/client';
import type { TagDefinition } from '../types/api';

interface TagsViewProps {
  categories: string[];
  tags: TagDefinition[];
  query?: string;
  onSelectTagForFilter: (tagName: string) => void;
  onRefreshLibrary: () => Promise<void>;
}

export function TagsView({
  categories,
  tags,
  query = '',
  onSelectTagForFilter,
  onRefreshLibrary,
}: TagsViewProps) {
  const [statusFilter, setStatusFilter] = useState<'all' | 'used' | 'unused'>('all');
  const [adding, setAdding] = useState(false);
  const [newName, setNewName] = useState('');
  const [newCat, setNewCat] = useState('人生大事与仪式');
  const [newEmoji, setNewEmoji] = useState('🏷️');

  const [editingId, setEditingId] = useState<string | null>(null);
  const [editName, setEditName] = useState('');
  const [editCat, setEditCat] = useState('');
  const [editEmoji, setEditEmoji] = useState('');
  const [feedback, setFeedback] = useState<string | null>(null);

  const cleanQ = query.trim().toLowerCase();

  const filtered = useMemo(() => {
    return tags.filter((t) => {
      if (statusFilter === 'used' && t.asset_count === 0) return false;
      if (statusFilter === 'unused' && t.asset_count > 0) return false;
      if (cleanQ) {
        return `${t.name} ${t.category}`.toLowerCase().includes(cleanQ);
      }
      return true;
    });
  }, [tags, statusFilter, cleanQ]);

  const grouped = useMemo(() => {
    const map = new Map<string, TagDefinition[]>();
    for (const c of categories) map.set(c, []);
    for (const t of filtered) {
      const list = map.get(t.category) || [];
      list.push(t);
      map.set(t.category, list);
    }
    return Array.from(map.entries()).filter(([, list]) => list.length > 0);
  }, [categories, filtered]);

  const usedCount = tags.filter((t) => t.asset_count > 0).length;
  const unusedCount = tags.filter((t) => t.asset_count === 0).length;

  const handleCreate = async () => {
    if (!newName.trim()) return;
    await api.createTagDefinition({
      name: newName.trim(),
      category: newCat.trim() || '自定义',
      emoji: newEmoji.trim() || '🏷️',
    });
    setNewName('');
    setAdding(false);
    setFeedback(`已新增标签「${newName.trim()}」，现在可在全部图库或单张照片详情页随时贴标。`);
    await onRefreshLibrary();
  };

  const handleSaveEdit = async (tag: TagDefinition) => {
    if (!editName.trim()) return;
    if (tag.id.startsWith('auto_')) {
      await api.createTagDefinition({
        name: editName.trim(),
        category: editCat.trim() || '自定义',
        emoji: editEmoji.trim() || '🏷️',
      });
    } else {
      const res = await api.updateTagDefinition(tag.id, {
        name: editName.trim(),
        category: editCat.trim() || tag.category,
        emoji: editEmoji.trim() || tag.emoji,
      });
      setFeedback(
        `标签已更新为「${res.name}」${res.skipped_locked ? `（已锁定照片 ${res.skipped_locked} 张受保护未改）` : ''}`,
      );
    }
    setEditingId(null);
    await onRefreshLibrary();
  };

  return (
    <div className="scroll-view" style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
      <div
        style={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          flexWrap: 'wrap',
          gap: 10,
        }}
      >
        <div>
          <h2 style={{ margin: 0, fontSize: 19, fontWeight: 800, display: 'flex', alignItems: 'center', gap: 8 }}>
            <Tag size={19} color="#0071e3" />
            <span>照片标签体系 ({tags.length} 个标签)</span>
          </h2>
          <div style={{ fontSize: 12.5, color: '#6e6e73', marginTop: 3 }}>
            内置完整生活/仪式/旅行/影像标签体系（含暂未出现照片的预置标签），支持新增、重命名与跨库检索。
          </div>
        </div>

        <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
          <div className="date-segmented-bar">
            <button
              type="button"
              className={`date-seg-btn ${statusFilter === 'all' ? 'active' : ''}`}
              onClick={() => setStatusFilter('all')}
            >
              全部 ({tags.length})
            </button>
            <button
              type="button"
              className={`date-seg-btn ${statusFilter === 'used' ? 'active' : ''}`}
              onClick={() => setStatusFilter('used')}
            >
              已有关联 ({usedCount})
            </button>
            <button
              type="button"
              className={`date-seg-btn ${statusFilter === 'unused' ? 'active' : ''}`}
              onClick={() => setStatusFilter('unused')}
            >
              未出现标签 ({unusedCount})
            </button>
          </div>

          <button type="button" className="btn btn-primary" onClick={() => setAdding((v) => !v)}>
            <Plus size={15} />
            新增自定义标签
          </button>
        </div>
      </div>

      {adding && (
        <div
          style={{
            background: '#fff',
            border: '1px solid rgba(0,113,227,0.28)',
            borderRadius: 14,
            padding: 14,
            display: 'flex',
            gap: 8,
            flexWrap: 'wrap',
            alignItems: 'center',
          }}
        >
          <input
            value={newEmoji}
            onChange={(e) => setNewEmoji(e.target.value)}
            placeholder="图标"
            style={{ width: 52, height: 34, borderRadius: 8, border: '1px solid #cbd5e1', textAlign: 'center' }}
          />
          <input
            autoFocus
            value={newName}
            onChange={(e) => setNewName(e.target.value)}
            placeholder="输入标签名，例如：毕业旅拍、装修记录、美食打卡..."
            style={{ flex: 1, minWidth: 200, height: 34, borderRadius: 8, border: '1px solid #cbd5e1', padding: '0 10px' }}
          />
          <select
            value={newCat}
            onChange={(e) => setNewCat(e.target.value)}
            style={{ height: 34, borderRadius: 8, border: '1px solid #cbd5e1', padding: '0 8px' }}
          >
            {Array.from(
              new Set([
                '人物与关系',
                '人生大事与仪式',
                '旅行与地理',
                '生活与兴趣',
                '影像属性与凭证',
                '自定义',
                ...categories,
              ]),
            ).map((c) => (
              <option key={c} value={c}>
                {c}
              </option>
            ))}
          </select>
          <button type="button" className="btn" onClick={() => setAdding(false)}>
            取消
          </button>
          <button type="button" className="btn btn-primary" onClick={() => void handleCreate()}>
            保存标签
          </button>
        </div>
      )}

      {feedback && (
        <div
          style={{
            background: '#ecfdf5',
            border: '1px solid #a7f3d0',
            borderRadius: 12,
            padding: '8px 14px',
            fontSize: 12.5,
            color: '#065f46',
            display: 'flex',
            justifyContent: 'space-between',
          }}
        >
          <span>{feedback}</span>
          <button type="button" className="btn" style={{ height: 24, fontSize: 11 }} onClick={() => setFeedback(null)}>
            关闭
          </button>
        </div>
      )}

      {grouped.length === 0 ? (
        <div className="empty-state" style={{ background: '#fff', borderRadius: 14 }}>
          <Search size={30} color="#94a3b8" />
          <div>暂无匹配的标签</div>
        </div>
      ) : (
        grouped.map(([categoryName, list]) => (
          <section
            key={categoryName}
            style={{
              background: '#fff',
              borderRadius: 16,
              border: '1px solid rgba(0,0,0,0.06)',
              padding: '16px 18px',
              display: 'flex',
              flexDirection: 'column',
              gap: 12,
              boxShadow: 'var(--shadow-sm)',
            }}
          >
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
              <strong style={{ fontSize: 14.5, color: '#1d1d1f' }}>
                {categoryName}
              </strong>
              <span style={{ fontSize: 11.5, color: '#6e6e73' }}>共 {list.length} 项</span>
            </div>

            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 10 }}>
              {list.map((tag) => {
                const isEditing = editingId === tag.id;
                const isUnused = tag.asset_count === 0;
                return (
                  <div
                    key={tag.id}
                    style={{
                      display: 'inline-flex',
                      alignItems: 'center',
                      gap: 7,
                      padding: '6px 11px',
                      borderRadius: 999,
                      border: isUnused
                        ? '1px dashed rgba(0,0,0,0.18)'
                        : '1px solid rgba(0,113,227,0.22)',
                      background: isUnused ? '#fafafa' : '#eef6ff',
                      color: isUnused ? '#6e6e73' : '#1d1d1f',
                      fontSize: 12.5,
                    }}
                  >
                    {isEditing ? (
                      <>
                        <input
                          value={editEmoji}
                          onChange={(e) => setEditEmoji(e.target.value)}
                          style={{ width: 32, height: 24, textAlign: 'center', borderRadius: 6, border: '1px solid #cbd5e1' }}
                        />
                        <input
                          autoFocus
                          value={editName}
                          onChange={(e) => setEditName(e.target.value)}
                          style={{ width: 96, height: 24, borderRadius: 6, border: '1px solid #cbd5e1', padding: '0 6px', fontSize: 12 }}
                        />
                        <button
                          type="button"
                          onClick={() => void handleSaveEdit(tag)}
                          style={{ border: 'none', background: '#0071e3', color: '#fff', borderRadius: 6, padding: '2px 5px', cursor: 'pointer' }}
                        >
                          <Check size={12} />
                        </button>
                        <button
                          type="button"
                          onClick={() => setEditingId(null)}
                          style={{ border: 'none', background: 'transparent', cursor: 'pointer', color: '#6e6e73' }}
                        >
                          <X size={12} />
                        </button>
                      </>
                    ) : (
                      <>
                        <button
                          type="button"
                          onClick={() => onSelectTagForFilter(tag.name)}
                          style={{
                            border: 'none',
                            background: 'transparent',
                            cursor: 'pointer',
                            padding: 0,
                            display: 'inline-flex',
                            alignItems: 'center',
                            gap: 5,
                            fontWeight: 600,
                            color: 'inherit',
                          }}
                          title="点击前往全部图库筛选该标签照片"
                        >
                          <span>{tag.emoji}</span>
                          <span>{tag.name}</span>
                          <span
                            style={{
                              fontSize: 10.5,
                              padding: '1px 6px',
                              borderRadius: 999,
                              background: isUnused ? '#e5e7eb' : '#0071e3',
                              color: isUnused ? '#6e6e73' : '#fff',
                              fontWeight: 700,
                            }}
                          >
                            {tag.asset_count}
                          </span>
                        </button>

                        <button
                          type="button"
                          onClick={() => {
                            setEditingId(tag.id);
                            setEditName(tag.name);
                            setEditCat(tag.category);
                            setEditEmoji(tag.emoji);
                          }}
                          title="重命名/修改此标签"
                          style={{ border: 'none', background: 'transparent', cursor: 'pointer', padding: 2, color: '#6e6e73' }}
                        >
                          <Edit3 size={12} />
                        </button>

                        {!tag.is_system && !tag.id.startsWith('auto_') && (
                          <button
                            type="button"
                            onClick={async () => {
                              await api.deleteTagDefinition(tag.id);
                              await onRefreshLibrary();
                            }}
                            title="删除自定义标签"
                            style={{ border: 'none', background: 'transparent', cursor: 'pointer', padding: 2, color: '#94a3b8' }}
                          >
                            <Trash2 size={12} />
                          </button>
                        )}
                      </>
                    )}
                  </div>
                );
              })}
            </div>
          </section>
        ))
      )}
    </div>
  );
}
