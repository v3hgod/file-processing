import { useEffect, useMemo, useState } from 'react';
import {
  Brain,
  CheckCircle2,
  FolderOpen,
  FolderOutput,
  Images,
  ShieldCheck,
  Sparkles,
  Wand2,
  X,
} from 'lucide-react';
import { api, buildThumbUrl } from '../api/client';
import type {
  AlbumItem,
  AlbumThemeItem,
  AssetItem,
  MediaSource,
  TaxonomyNode,
} from '../types/api';

interface OneClickOrganizeModalProps {
  open: boolean;
  onClose: () => void;
  sources: MediaSource[];
  albums: AlbumItem[];
  albumThemes: AlbumThemeItem[];
  treeRoots: TaxonomyNode[];
  totalPhotos: number;
  junkCount: number;
  initialTab?: 'organize' | 'smart';
  initialScopeType?: 'all' | 'source' | 'album' | 'node';
  initialScopeId?: string;
  onCompleted: () => Promise<void>;
}

function flattenNodes(roots: TaxonomyNode[]): Array<{ id: string; label: string }> {
  const out: Array<{ id: string; label: string }> = [];
  function walk(node: TaxonomyNode, prefix: string) {
    if (node.level >= 1) {
      out.push({ id: node.id, label: prefix ? `${prefix} / ${node.name}` : node.name });
    }
    for (const c of node.children) walk(c, prefix ? `${prefix} / ${node.name}` : node.name);
  }
  for (const r of roots) walk(r, '');
  return out;
}

export function OneClickOrganizeModal({
  open,
  onClose,
  sources,
  albums,
  albumThemes,
  treeRoots,
  totalPhotos,
  junkCount,
  initialTab = 'organize',
  initialScopeType = 'all',
  initialScopeId = '',
  onCompleted,
}: OneClickOrganizeModalProps) {
  const [tab, setTab] = useState<'organize' | 'smart'>(initialTab);
  const [scopeType, setScopeType] = useState<'all' | 'source' | 'album' | 'node'>(initialScopeType);
  const [scopeId, setScopeId] = useState(initialScopeId);

  const [inPlace, setInPlace] = useState(true);
  const [targetRoot, setTargetRoot] = useState('');
  const [mode, setMode] = useState<'copy' | 'move'>('move');
  const [materializeAlbums, setMaterializeAlbums] = useState(true);
  const [includeJunk, setIncludeJunk] = useState(true);
  const [junkStrategy, setJunkStrategy] = useState<'quarantine' | 'receipts'>('quarantine');

  const [running, setRunning] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<{
    successCount: number;
    failedCount: number;
    skippedLocked: number;
    targetRoot: string;
    inPlace: boolean;
  } | null>(null);

  const [targetAlbumId, setTargetAlbumId] = useState('');
  const [newAlbumTitle, setNewAlbumTitle] = useState('');
  const [newAlbumTheme, setNewAlbumTheme] = useState('事件主题');
  const [promptKeywords, setPromptKeywords] = useState('');
  const [autoTagName, setAutoTagName] = useState('');
  const [candidates, setCandidates] = useState<AssetItem[]>([]);
  const [checkedIds, setCheckedIds] = useState<string[]>([]);
  const [curateMsg, setCurateMsg] = useState<string | null>(null);

  const flatNodes = useMemo(() => flattenNodes(treeRoots), [treeRoots]);

  useEffect(() => {
    if (!open) return;
    setTab(initialTab);
    setScopeType(initialScopeType);
    setScopeId(initialScopeId);
    setError(null);
    setResult(null);
    setCurateMsg(null);
    setCandidates([]);
    setCheckedIds([]);
    setTargetAlbumId(initialScopeType === 'album' && initialScopeId ? initialScopeId : '');

    void api.getOrganizeSettings().then((cfg) => {
      if (cfg.target_root) {
        setTargetRoot(cfg.target_root);
      } else if (sources[0]?.path) {
        setTargetRoot(`${sources[0].path.replace(/[\\/]+$/, '')}_已整理`);
      }
      if (typeof cfg.in_place === 'boolean') {
        setInPlace(cfg.in_place);
      } else if (!cfg.target_root) {
        setInPlace(true);
      }
      if (cfg.mode === 'copy' || cfg.mode === 'move') setMode(cfg.mode);
      if (typeof cfg.materialize_event_albums === 'boolean') {
        setMaterializeAlbums(cfg.materialize_event_albums);
      }
      if (cfg.junk_strategy === 'quarantine' || cfg.junk_strategy === 'receipts') {
        setJunkStrategy(cfg.junk_strategy);
      }
    });
  }, [open, initialTab, initialScopeType, initialScopeId, sources]);

  useEffect(() => {
    if (scopeType === 'source' && !scopeId && sources[0]?.id) setScopeId(sources[0].id);
    if (scopeType === 'album' && !scopeId && albums[0]?.id) setScopeId(albums[0].id);
    if (scopeType === 'node' && !scopeId && flatNodes[0]?.id) setScopeId(flatNodes[0].id);
  }, [scopeType, scopeId, sources, albums, flatNodes]);

  if (!open) return null;

  const pickFolder = async () => {
    if (window.organizerBridge?.pickTargetRoot) {
      const picked = await window.organizerBridge.pickTargetRoot();
      if (picked) setTargetRoot(picked);
    }
  };

  const handleExecute = async () => {
    if (scopeType !== 'all' && !scopeId) {
      setError('请先选择具体的目标目录、图集或分类。');
      return;
    }
    const cleanRoot = targetRoot.trim();
    if (!inPlace && !cleanRoot) {
      setError('请选择输出根目录，或直接切换为「原目录就地整理」。');
      return;
    }
    setRunning(true);
    setError(null);
    try {
      const res = await api.quickOrganize({
        target_root: inPlace ? '' : cleanRoot,
        in_place: inPlace,
        mode: inPlace ? 'move' : mode,
        materialize_event_albums: materializeAlbums,
        junk_strategy: junkStrategy,
        include_junk: includeJunk,
        scope_type: scopeType,
        scope_id: scopeType === 'all' ? undefined : scopeId || undefined,
      });
      setResult({
        successCount: res.batch.success_count,
        failedCount: res.batch.failed_count,
        skippedLocked: res.generated.skipped_locked ?? 0,
        targetRoot: res.target_root,
        inPlace: Boolean(res.in_place ?? inPlace),
      });
      await onCompleted();
    } catch (err) {
      setError(err instanceof Error ? err.message : '整理执行失败');
    } finally {
      setRunning(false);
    }
  };

  const handleScopedReanalyze = async () => {
    if (scopeType !== 'all' && !scopeId) {
      setError('请先选择具体范围。');
      return;
    }
    setRunning(true);
    setError(null);
    setCurateMsg(null);
    try {
      await api.triggerAiAnalysis(
        true,
        scopeType,
        scopeType === 'all' ? undefined : scopeId || undefined,
      );
      setCurateMsg('已启动所选范围 AI 重新识别（已锁定项目会自动跳过）。');
      await onCompleted();
    } catch (err) {
      setError(err instanceof Error ? err.message : '启动重识别失败');
    } finally {
      setRunning(false);
    }
  };

  const handleSearchCandidates = async () => {
    if (!promptKeywords.trim()) {
      setError('请输入场景关键词（例如：家庭旅行、海边日落、猫咪宠物）');
      return;
    }
    if ((scopeType === 'source' || scopeType === 'node') && !scopeId) {
      setError('请先选择有效的作用域。');
      return;
    }
    setRunning(true);
    setError(null);
    setCurateMsg(null);
    try {
      const res = await api.smartCurateAlbum({
        prompt_keywords: promptKeywords.trim(),
        scope_type: scopeType === 'album' ? 'all' : scopeType,
        scope_id: scopeType === 'album' || scopeType === 'all' ? undefined : scopeId || undefined,
        dry_run: true,
      });
      const list = res.items ?? [];
      setCandidates(list);
      setCheckedIds(list.map((c) => c.id));
      if (list.length === 0) {
        setCurateMsg('未匹配到符合关键词的照片，建议更换关键词或先运行智能识别。');
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : '智能检索失败');
    } finally {
      setRunning(false);
    }
  };

  const handleConfirmCurate = async () => {
    if (checkedIds.length === 0) {
      setError('请至少勾选 1 张照片。');
      return;
    }
    if (!targetAlbumId && !newAlbumTitle.trim()) {
      setError('请选择已有图集或输入新图集名称。');
      return;
    }
    setRunning(true);
    setError(null);
    try {
      const res = await api.smartCurateAlbum({
        album_id: targetAlbumId || undefined,
        title: newAlbumTitle.trim() || undefined,
        theme_category: newAlbumTheme,
        prompt_keywords: promptKeywords.trim() || newAlbumTitle.trim() || '主题精选',
        tag_name: autoTagName.trim() || undefined,
        asset_ids: checkedIds,
        dry_run: false,
      });
      setCurateMsg(`已将 ${res.matched_total ?? checkedIds.length} 张照片放入图集，可随时查看或归档。`);
      if (res.album_id) {
        setTargetAlbumId(res.album_id);
        setScopeType('album');
        setScopeId(res.album_id);
      }
      await onCompleted();
    } catch (err) {
      setError(err instanceof Error ? err.message : '入集失败');
    } finally {
      setRunning(false);
    }
  };

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div
        className="modal-dialog"
        style={{
          width: 'min(680px, 94vw)',
          maxHeight: '88vh',
          overflowY: 'auto',
          display: 'flex',
          flexDirection: 'column',
          gap: 14,
        }}
        onClick={(e) => e.stopPropagation()}
      >
        {/* 极简头部 */}
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12 }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
            <div
              style={{
                width: 34,
                height: 34,
                borderRadius: 10,
                background: 'linear-gradient(135deg, #0b1c30, var(--accent))',
                color: '#fff',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                flexShrink: 0,
              }}
            >
              <Wand2 size={17} />
            </div>
            <div>
              <h3 style={{ margin: 0, fontSize: 16.5, fontWeight: 700, color: 'var(--text-primary)' }}>
                一键智能整理
              </h3>
              <div style={{ fontSize: 12, color: 'var(--text-muted)', marginTop: 2 }}>
                无需另设输出根目录，直接在原目录归类文件 · 支持一键撤销（共 {totalPhotos} 项 · 杂图 {junkCount}）
              </div>
            </div>
          </div>

          <button
            type="button"
            onClick={onClose}
            style={{
              border: 'none',
              background: 'var(--bg-muted)',
              borderRadius: '50%',
              width: 30,
              height: 30,
              cursor: 'pointer',
              display: 'inline-flex',
              alignItems: 'center',
              justifyContent: 'center',
              color: 'var(--text-secondary)',
            }}
          >
            <X size={16} />
          </button>
        </div>

        {/* 双模式页签 */}
        <div className="date-segmented-bar" style={{ width: 'fit-content' }}>
          <button
            type="button"
            className={`date-seg-btn ${tab === 'organize' ? 'active' : ''}`}
            onClick={() => setTab('organize')}
          >
            <Wand2 size={13} style={{ verticalAlign: 'text-bottom', marginRight: 4 }} />
            快速归档整理
          </button>
          <button
            type="button"
            className={`date-seg-btn ${tab === 'smart' ? 'active' : ''}`}
            onClick={() => setTab('smart')}
          >
            <Brain size={13} style={{ verticalAlign: 'text-bottom', marginRight: 4 }} />
            重识别与按主题入集
          </button>
        </div>

        {/* 精简范围选择条 */}
        <div
          style={{
            padding: '10px 12px',
            borderRadius: 11,
            background: 'var(--bg-surface-low)',
            border: '1px solid var(--border-subtle)',
            display: 'flex',
            gap: 8,
            flexWrap: 'wrap',
            alignItems: 'center',
          }}
        >
          <span style={{ fontSize: 12.5, fontWeight: 700, color: 'var(--text-primary)' }}>范围：</span>
          <select
            value={scopeType}
            onChange={(e) => {
              setScopeType(e.target.value as 'all' | 'source' | 'album' | 'node');
              setScopeId('');
            }}
            style={{
              height: 33,
              borderRadius: 8,
              border: '1px solid var(--border-strong)',
              padding: '0 10px',
              fontSize: 12.5,
              background: '#fff',
            }}
          >
            <option value="all">全部未锁定照片</option>
            <option value="source">单个导入目录</option>
            <option value="album">单个图集</option>
            <option value="node">单个分类节点</option>
          </select>

          {scopeType === 'source' && (
            <select
              value={scopeId}
              onChange={(e) => setScopeId(e.target.value)}
              style={{ flex: 1, minWidth: 180, height: 33, borderRadius: 8, border: '1px solid var(--border-strong)', padding: '0 8px', fontSize: 12.5 }}
            >
              {sources.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.is_locked ? '🔒 ' : ''}{s.label} ({s.asset_count}张)
                </option>
              ))}
            </select>
          )}

          {scopeType === 'album' && (
            <select
              value={scopeId}
              onChange={(e) => setScopeId(e.target.value)}
              style={{ flex: 1, minWidth: 180, height: 33, borderRadius: 8, border: '1px solid var(--border-strong)', padding: '0 8px', fontSize: 12.5 }}
            >
              {albums.map((a) => (
                <option key={a.id} value={a.id}>
                  [{a.theme_category || '事件主题'}] {a.title} ({a.asset_count}张)
                </option>
              ))}
            </select>
          )}

          {scopeType === 'node' && (
            <select
              value={scopeId}
              onChange={(e) => setScopeId(e.target.value)}
              style={{ flex: 1, minWidth: 180, height: 33, borderRadius: 8, border: '1px solid var(--border-strong)', padding: '0 8px', fontSize: 12.5 }}
            >
              {flatNodes.map((n) => (
                <option key={n.id} value={n.id}>
                  {n.label}
                </option>
              ))}
            </select>
          )}
        </div>

        {tab === 'organize' ? (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
            {/* 极简两项归档方式：默认就地整理，无需输出根目录 */}
            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10 }}>
              <button
                type="button"
                onClick={() => setInPlace(true)}
                style={{
                  textAlign: 'left',
                  padding: '12px 14px',
                  borderRadius: 12,
                  border: inPlace ? '2px solid var(--accent)' : '1px solid var(--border-subtle)',
                  background: inPlace ? 'var(--accent-soft)' : '#fff',
                  cursor: 'pointer',
                }}
              >
                <div style={{ fontWeight: 700, fontSize: 13.5, color: 'var(--text-primary)' }}>
                  ✨ 原目录就地整理（推荐）
                </div>
                <div style={{ fontSize: 11.5, color: 'var(--text-muted)', marginTop: 4 }}>
                  无需新建输出根目录，直接在原导入目录内归类整理源文件
                </div>
              </button>

              <button
                type="button"
                onClick={() => setInPlace(false)}
                style={{
                  textAlign: 'left',
                  padding: '12px 14px',
                  borderRadius: 12,
                  border: !inPlace ? '2px solid var(--accent)' : '1px solid var(--border-subtle)',
                  background: !inPlace ? 'var(--accent-soft)' : '#fff',
                  cursor: 'pointer',
                }}
              >
                <div style={{ fontWeight: 700, fontSize: 13.5, color: 'var(--text-primary)' }}>
                  📁 另存到指定目录
                </div>
                <div style={{ fontSize: 11.5, color: 'var(--text-muted)', marginTop: 4 }}>
                  手动选择外部文件夹，支持安全复制备份或迁移过去
                </div>
              </button>
            </div>

            {!inPlace && (
              <div
                style={{
                  padding: '10px 12px',
                  borderRadius: 11,
                  border: '1px solid var(--border-subtle)',
                  background: 'var(--bg-surface-low)',
                  display: 'flex',
                  flexDirection: 'column',
                  gap: 8,
                }}
              >
                <div style={{ display: 'flex', gap: 8 }}>
                  <input
                    value={targetRoot}
                    onChange={(e) => setTargetRoot(e.target.value)}
                    placeholder="选择或输入输出目录，如：D:\已整理照片"
                    style={{
                      flex: 1,
                      height: 34,
                      borderRadius: 8,
                      border: '1px solid var(--border-strong)',
                      padding: '0 10px',
                      fontSize: 12.5,
                      background: '#fff',
                    }}
                  />
                  {window.organizerBridge?.pickTargetRoot && (
                    <button type="button" className="btn" onClick={() => void pickFolder()}>
                      <FolderOpen size={14} />
                      选择
                    </button>
                  )}
                </div>
                <div style={{ display: 'flex', gap: 12, fontSize: 12 }}>
                  <label style={{ display: 'inline-flex', alignItems: 'center', gap: 5, cursor: 'pointer' }}>
                    <input type="radio" checked={mode === 'copy'} onChange={() => setMode('copy')} />
                    安全复制（保留原件）
                  </label>
                  <label style={{ display: 'inline-flex', alignItems: 'center', gap: 5, cursor: 'pointer' }}>
                    <input type="radio" checked={mode === 'move'} onChange={() => setMode('move')} />
                    移动文件
                  </label>
                </div>
              </div>
            )}

            {/* 精简附加开关 */}
            <div style={{ display: 'flex', gap: 16, alignItems: 'center', flexWrap: 'wrap', fontSize: 12.5 }}>
              <label style={{ display: 'inline-flex', alignItems: 'center', gap: 6, cursor: 'pointer' }}>
                <input
                  type="checkbox"
                  checked={materializeAlbums}
                  onChange={(e) => setMaterializeAlbums(e.target.checked)}
                />
                <span>按图集名称建子目录</span>
              </label>

              <label style={{ display: 'inline-flex', alignItems: 'center', gap: 6, cursor: 'pointer' }}>
                <input
                  type="checkbox"
                  checked={includeJunk}
                  onChange={(e) => setIncludeJunk(e.target.checked)}
                />
                <span>同步分流杂图</span>
              </label>

              {includeJunk && (
                <select
                  value={junkStrategy}
                  onChange={(e) => setJunkStrategy(e.target.value as 'quarantine' | 'receipts')}
                  style={{
                    height: 28,
                    borderRadius: 7,
                    border: '1px solid var(--border-strong)',
                    padding: '0 8px',
                    fontSize: 12,
                  }}
                >
                  <option value="quarantine">归入 _待清理杂图</option>
                  <option value="receipts">归入 截图与票据</option>
                </select>
              )}
            </div>
          </div>
        ) : (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
            <div
              style={{
                padding: '10px 14px',
                borderRadius: 11,
                border: '1px solid var(--border-subtle)',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                gap: 10,
              }}
            >
              <span style={{ fontSize: 12.5, color: 'var(--text-secondary)' }}>
                对所选范围照片重新运行人脸、地点与场景识别（已锁定项目自动跳过）
              </span>
              <button
                type="button"
                className="btn"
                disabled={running}
                onClick={() => void handleScopedReanalyze()}
              >
                <Brain size={14} />
                运行范围重识别
              </button>
            </div>

            <div
              style={{
                padding: '12px 14px',
                borderRadius: 11,
                border: '1px solid var(--border-subtle)',
                display: 'flex',
                flexDirection: 'column',
                gap: 10,
              }}
            >
              <div style={{ fontWeight: 700, fontSize: 13, color: 'var(--text-primary)' }}>
                <Sparkles size={13} style={{ verticalAlign: 'text-bottom', marginRight: 5, color: 'var(--accent)' }} />
                按关键词智能检索照片并收入图集
              </div>

              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8 }}>
                <select
                  value={targetAlbumId}
                  onChange={(e) => setTargetAlbumId(e.target.value)}
                  style={{ height: 33, borderRadius: 8, border: '1px solid var(--border-strong)', padding: '0 8px', fontSize: 12.5 }}
                >
                  <option value="">＋ 新建主题图集...</option>
                  {albums.map((a) => (
                    <option key={a.id} value={a.id}>
                      并入：{a.title} ({a.asset_count}张)
                    </option>
                  ))}
                </select>

                {!targetAlbumId ? (
                  <input
                    value={newAlbumTitle}
                    onChange={(e) => setNewAlbumTitle(e.target.value)}
                    placeholder="新图集名称（如：家庭旅行、春日野餐）"
                    style={{ height: 33, borderRadius: 8, border: '1px solid var(--border-strong)', padding: '0 10px', fontSize: 12.5 }}
                  />
                ) : (
                  <select
                    value={newAlbumTheme}
                    onChange={(e) => setNewAlbumTheme(e.target.value)}
                    style={{ height: 33, borderRadius: 8, border: '1px solid var(--border-strong)', padding: '0 8px', fontSize: 12.5 }}
                  >
                    {albumThemes.map((t) => (
                      <option key={t.id} value={t.name}>
                        {t.icon} {t.name}
                      </option>
                    ))}
                  </select>
                )}
              </div>

              <div style={{ display: 'flex', gap: 8 }}>
                <input
                  value={promptKeywords}
                  onChange={(e) => setPromptKeywords(e.target.value)}
                  placeholder="输入关键词，如：海边 日落、生日 蛋糕、猫咪 宠物..."
                  style={{ flex: 1, height: 33, borderRadius: 8, border: '1px solid var(--border-strong)', padding: '0 10px', fontSize: 12.5 }}
                />
                <input
                  value={autoTagName}
                  onChange={(e) => setAutoTagName(e.target.value)}
                  placeholder="同步打标签（可选）"
                  style={{ width: 135, height: 33, borderRadius: 8, border: '1px solid var(--border-strong)', padding: '0 10px', fontSize: 12.5 }}
                />
                <button
                  type="button"
                  className="btn btn-primary"
                  disabled={running}
                  onClick={() => void handleSearchCandidates()}
                >
                  检索匹配
                </button>
              </div>

              {candidates.length > 0 && (
                <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                  <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 12 }}>
                    <span>
                      找到 {candidates.length} 张匹配图（已选 {checkedIds.length} 张）
                    </span>
                    <button
                      type="button"
                      className="btn"
                      style={{ height: 24, fontSize: 11, padding: '0 8px' }}
                      onClick={() =>
                        setCheckedIds(checkedIds.length === candidates.length ? [] : candidates.map((c) => c.id))
                      }
                    >
                      {checkedIds.length === candidates.length ? '取消全选' : '全选'}
                    </button>
                  </div>
                  <div
                    style={{
                      display: 'grid',
                      gridTemplateColumns: 'repeat(auto-fill, minmax(76px, 1fr))',
                      gap: 6,
                      maxHeight: 170,
                      overflowY: 'auto',
                    }}
                  >
                    {candidates.map((c) => {
                      const checked = checkedIds.includes(c.id);
                      return (
                        <div
                          key={c.id}
                          onClick={() =>
                            setCheckedIds((prev) =>
                              prev.includes(c.id) ? prev.filter((x) => x !== c.id) : [...prev, c.id],
                            )
                          }
                          style={{
                            position: 'relative',
                            borderRadius: 8,
                            overflow: 'hidden',
                            aspectRatio: '1/1',
                            cursor: 'pointer',
                            border: checked ? '2px solid var(--accent)' : '1px solid var(--border-subtle)',
                          }}
                        >
                          <img
                            src={buildThumbUrl(c.id)}
                            alt={c.file_name}
                            style={{ width: '100%', height: '100%', objectFit: 'cover' }}
                          />
                        </div>
                      );
                    })}
                  </div>
                  <div style={{ display: 'flex', justifyContent: 'flex-end' }}>
                    <button
                      type="button"
                      className="btn btn-primary"
                      disabled={running || checkedIds.length === 0}
                      onClick={() => void handleConfirmCurate()}
                    >
                      <Images size={14} />
                      放入图集 ({checkedIds.length})
                    </button>
                  </div>
                </div>
              )}
            </div>
          </div>
        )}

        {error && (
          <div style={{ fontSize: 12.5, color: '#dc2626', background: '#fef2f2', padding: '8px 12px', borderRadius: 9 }}>
            {error}
          </div>
        )}

        {curateMsg && (
          <div style={{ fontSize: 12.5, color: '#047857', background: '#ecfdf5', padding: '8px 12px', borderRadius: 9 }}>
            {curateMsg}
          </div>
        )}

        {result && (
          <div style={{ background: '#ecfdf5', borderRadius: 10, padding: '10px 14px', display: 'flex', alignItems: 'center', gap: 10, color: '#065f46' }}>
            <CheckCircle2 size={18} />
            <div style={{ fontSize: 12.5 }}>
              <strong>整理完成：</strong>成功处理 {result.successCount} 个文件
              {result.skippedLocked > 0 ? `，自动跳过 ${result.skippedLocked} 项锁定项目` : ''}
              （{result.inPlace ? '已直接整理原文件所在目录' : result.targetRoot}）
            </div>
          </div>
        )}

        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', paddingTop: 2 }}>
          <span style={{ fontSize: 11.5, color: 'var(--text-muted)', display: 'flex', alignItems: 'center', gap: 4 }}>
            <ShieldCheck size={13} color="var(--accent)" />
            遇重名自动编号不覆盖 · 可随时在「整理审核台」一键还原
          </span>
          <div style={{ display: 'flex', gap: 8 }}>
            <button type="button" className="btn" onClick={onClose}>
              关闭
            </button>
            {tab === 'organize' && (
              <button
                type="button"
                className="btn btn-primary"
                disabled={running}
                onClick={() => void handleExecute()}
              >
                <FolderOutput size={14} />
                {running ? '正在整理...' : '立即执行整理'}
              </button>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
