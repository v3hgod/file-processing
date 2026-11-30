import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowRight,
  CheckCheck,
  CopyCheck,
  Eraser,
  FolderOutput,
  History,
  Play,
  RotateCcw,
  ShieldCheck,
  Sparkles,
  Tag,
} from 'lucide-react';
import { api, buildThumbUrl } from '../api/client';
import type {
  DuplicateGroup,
  ExecutionBatchItem,
  ExecutionBatchesResponse,
  ProposalItem,
  TaxonomyNode,
} from '../types/api';

function formatActionType(actionType: string): string {
  const map: Record<string, string> = {
    move: '移动整理',
    copy: '安全复制',
    quarantine: '废片隔离',
    skip: '跳过处理',
  };
  return map[actionType] || actionType;
}

function formatProposalStatus(status: string): string {
  const map: Record<string, string> = {
    pending: '待审核',
    approved: '已批准',
    modified: '已调整',
    rejected: '已跳过',
    executed: '已执行',
  };
  return map[status] || status;
}

function formatBatchMode(mode: string): string {
  const map: Record<string, string> = {
    move: '移动整理',
    copy: '安全复制',
    rename: '批量重命名',
    dedup: '去重清理',
  };
  return map[mode] || mode;
}

function formatBatchStatus(status: string): string {
  const map: Record<string, string> = {
    running: '执行中',
    completed: '已完成',
    partial_failed: '部分成功',
    rolled_back: '已撤销',
  };
  return map[status] || status;
}

interface OrganizeViewProps {
  onOpenClassification: () => void;
  onOpenRename: () => void;
  onOpenDedup: () => void;
  onOpenScopedOrganize: () => void;
  treeRoots: TaxonomyNode[];
  onRefreshLibrary: () => Promise<void>;
}

function flattenNodes(roots: TaxonomyNode[]): Array<{ id: string; label: string }> {
  const result: Array<{ id: string; label: string }> = [];
  function walk(node: TaxonomyNode, prefix: string) {
    const label = prefix ? `${prefix} / ${node.name}` : node.name;
    if (node.level >= 1) {
      result.push({ id: node.id, label });
    }
    for (const child of node.children) {
      walk(child, label);
    }
  }
  for (const r of roots) walk(r, '');
  return result;
}

function getBatchTypeTheme(mode: string): {
  label: string;
  bg: string;
  color: string;
  border: string;
} {
  if (mode === 'move') {
    return { label: '移动归档', bg: '#eef4ff', color: '#0050cb', border: 'rgba(0, 102, 255, 0.24)' };
  }
  if (mode === 'copy') {
    return { label: '复制归档', bg: '#f5f3ff', color: '#6d28d9', border: 'rgba(109, 40, 217, 0.24)' };
  }
  if (mode === 'rename') {
    return { label: '规则重命名', bg: '#ecfeff', color: '#0e7490', border: 'rgba(14, 116, 144, 0.24)' };
  }
  if (mode === 'dedup') {
    return { label: '去重清理', bg: '#ecfdf5', color: '#047857', border: 'rgba(5, 150, 105, 0.24)' };
  }
  return { label: formatBatchMode(mode), bg: 'var(--bg-muted)', color: 'var(--text-secondary)', border: 'var(--border-subtle)' };
}

export function OrganizeView({
  treeRoots, onRefreshLibrary, onOpenClassification, onOpenRename, onOpenDedup, onOpenScopedOrganize,
}: OrganizeViewProps) {
  const [subTab, setSubTab] = useState<'proposals' | 'dedup' | 'batches'>('proposals');
  const [batchCategory, setBatchCategory] = useState<'all' | 'move' | 'copy' | 'rename' | 'dedup'>('all');
  const [batchStatusFilter, setBatchStatusFilter] = useState<'all' | 'completed' | 'rolled_back'>('all');
  const [targetRoot, setTargetRoot] = useState('');
  const [mode, setMode] = useState<'move' | 'copy'>('move');
  const [materializeAlbums, setMaterializeAlbums] = useState(true);
  const [junkStrategy, setJunkStrategy] = useState<'quarantine' | 'receipts'>('quarantine');

  const [proposals, setProposals] = useState<ProposalItem[]>([]);
  const [batches, setBatches] = useState<ExecutionBatchItem[]>([]);
  const [batchMeta, setBatchMeta] = useState<Omit<ExecutionBatchesResponse, 'items'>>({});
  const [dedup, setDedup] = useState<{
    exact_count: number;
    similar_count: number;
    exact_groups: DuplicateGroup[];
    similar_groups: DuplicateGroup[];
  } | null>(null);

  const initialized = useRef(false);
  const [executeReview, setExecuteReview] = useState<string[] | null>(null);
  const [isExecuting, setIsExecuting] = useState(false);
  const [busyMessage, setBusyMessage] = useState<string | null>(null);
  const flatNodes = flattenNodes(treeRoots);

  const loadData = useCallback(async () => {
    const [cfg, propRes, batchRes, dedupRes] = await Promise.all([
      api.getOrganizeSettings(),
      api.listProposals('all'),
      api.listBatches(batchCategory),
      api.getDedupGroups(),
    ]);
    if (!initialized.current) {
      initialized.current = true;
      if (cfg.target_root) setTargetRoot(cfg.target_root);
      if (cfg.mode) setMode(cfg.mode);
    }
    setProposals(propRes.items);
    setBatches(batchRes.items);
    setBatchMeta({ counts: batchRes.counts, summary: batchRes.summary });
    setDedup(dedupRes);
  }, [batchCategory]);

  useEffect(() => {
    void loadData();
  }, [loadData]);

  const handlePickTargetRoot = async () => {
    if (window.organizerBridge?.pickTargetRoot) {
      const picked = await window.organizerBridge.pickTargetRoot();
      if (picked) setTargetRoot(picked);
    }
  };

  const handleGenerate = async () => {
    const cleanRoot = targetRoot.trim();
    setBusyMessage(cleanRoot ? '正在生成整理预览方案...' : '正在基于原文件目录生成就地整理方案...');
    try {
      setExecuteReview(null);
      await api.generateProposals({
        target_root: cleanRoot,
        in_place: !cleanRoot,
        mode: cleanRoot ? mode : 'move',
        materialize_event_albums: materializeAlbums,
        junk_strategy: junkStrategy,
        force_regenerate: true,
      });
      await loadData();
      setBusyMessage('整理预览已生成。');
    } catch (err) {
      setBusyMessage(String(err));
    }
  };

  const handleApproveAll = async () => {
    await api.batchProposalAction('approve_selected', pendingIds);
    await loadData();
  };

  const handleExecute = async () => {
    if (!executeReview?.length || isExecuting) return;
    setIsExecuting(true);
    setBusyMessage('正在执行整理并写入撤销日志…');
    try {
      const res = await api.executeBatch(undefined, executeReview);
      setBusyMessage(
        `完成：成功 ${res.success_count} 项，失败 ${res.failed_count} 项（批号 ${res.batch_id}）`,
      );
      setExecuteReview(null);
      await Promise.all([loadData(), onRefreshLibrary()]);
      setSubTab('batches');
    } catch (err) {
      setBusyMessage(String(err));
    } finally {
      setIsExecuting(false);
    }
  };

  const handleRollback = async (batchId: string) => {
    setBusyMessage('正在撤销整批移动/复制操作...');
    try {
      const res = await api.rollbackBatch(batchId);
      setBusyMessage(`已撤销 ${res.reverted_count} 个文件，全部恢复原状。`);
      await Promise.all([loadData(), onRefreshLibrary()]);
    } finally {
      setTimeout(() => setBusyMessage(null), 3500);
    }
  };

  const reviewed = proposals.filter((proposal) =>
    (proposal.status === 'approved' || proposal.status === 'modified') && proposal.action_type !== 'skip');
  const pendingIds = proposals.filter((proposal) =>
    proposal.status === 'pending' && proposal.action_type !== 'skip').map((proposal) => proposal.id);
  const approvedCount = reviewed.length;
  const pendingCount = pendingIds.length;

  const visibleBatches = useMemo(() => {
    if (batchStatusFilter === 'all') return batches;
    return batches.filter((b) => b.status === batchStatusFilter);
  }, [batches, batchStatusFilter]);

  return (
    <div className="scroll-view" style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 10 }}>
        <div>
          <h2 style={{ margin: 0, fontSize: 18 }}>整理工作台</h2>
          <div style={{ fontSize: 12.5, color: '#64748b', marginTop: 4 }}>
            先审核源路径和目标路径。执行完成后可查看冲突、跳过项和整批撤销记录。
          </div>
        </div>

        <div className="triage-tabs">
          <button
            type="button"
            className={`triage-tab ${subTab === 'proposals' ? 'active' : ''}`}
            onClick={() => setSubTab('proposals')}
          >
            整理提案 ({proposals.length})
          </button>
          <button
            type="button"
            className={`triage-tab ${subTab === 'dedup' ? 'active' : ''}`}
            onClick={() => setSubTab('dedup')}
          >
            去重清理 ({(dedup?.exact_count ?? 0) + (dedup?.similar_count ?? 0)})
          </button>
          <button
            type="button"
            className={`triage-tab ${subTab === 'batches' ? 'active' : ''}`}
            onClick={() => setSubTab('batches')}
          >
            执行历史与撤销 ({batches.length})
          </button>
        </div>
      </div>

      <div className="workbench-actions">
        <button type="button" className="btn" onClick={onOpenClassification}>分类脑图</button>
        <button type="button" className="btn" onClick={onOpenScopedOrganize}>按来源或图集整理</button>
        <button type="button" className="btn" onClick={onOpenRename}>规则重命名预览</button>
        <button type="button" className="btn" onClick={onOpenDedup}>去重与连拍图集</button>
      </div>

      {executeReview && <section className="workbench-review" aria-label="本次整理范围">
        <strong>已选 {executeReview.length} 条已审核提案</strong>
        <span>将按各提案中显示的源文件和目标路径执行。</span>
        <button type="button" className="btn" disabled={isExecuting} onClick={() => setExecuteReview(null)}>返回审核</button>
        <button type="button" className="btn btn-primary" disabled={isExecuting} onClick={() => void handleExecute()}>确认执行</button>
      </section>}

      {busyMessage && <div className="scan-banner">{busyMessage}</div>}

      {subTab === 'proposals' && (
        <>
          <div
            style={{
              background: '#fff',
              border: '1px solid #e2e8f0',
              borderRadius: 12,
              padding: 14,
              display: 'flex',
              flexDirection: 'column',
              gap: 12,
            }}
          >
            <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
              <input
                value={targetRoot}
                onChange={(e) => setTargetRoot(e.target.value)}
                placeholder="留空则直接在原目录内就地归类整理（也可填写新输出目录）"
                style={{
                  flex: 1,
                  minWidth: 260,
                  height: 36,
                  borderRadius: 8,
                  border: '1px solid #cbd5e1',
                  padding: '0 10px',
                  fontSize: 13,
                }}
              />
              {window.organizerBridge?.pickTargetRoot && (
                <button type="button" className="btn" onClick={() => void handlePickTargetRoot()}>
                  <FolderOutput size={15} />
                  选择输出根目录
                </button>
              )}

              <select
                value={mode}
                onChange={(e) => setMode(e.target.value as 'move' | 'copy')}
                style={{ height: 36, borderRadius: 8, border: '1px solid #cbd5e1', padding: '0 8px' }}
              >
                <option value="move">移动整理模式（整理至新目录并清理旧位置）</option>
                <option value="copy">安全复制模式（保留原位置，备份到新目录）</option>
              </select>

              <select
                value={junkStrategy}
                onChange={(e) => setJunkStrategy(e.target.value as 'quarantine' | 'receipts')}
                style={{ height: 36, borderRadius: 8, border: '1px solid #cbd5e1', padding: '0 8px' }}
              >
                <option value="quarantine">疑似废片隔离至「_待清理废片」</option>
                <option value="receipts">疑似废片归入「生活 / 截图与票据」</option>
              </select>
            </div>

            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 10 }}>
              <label style={{ fontSize: 12.5, display: 'flex', alignItems: 'center', gap: 6, color: '#475569' }}>
                <input
                  type="checkbox"
                  checked={materializeAlbums}
                  onChange={(e) => setMaterializeAlbums(e.target.checked)}
                />
                将聚类图集/原文件夹图集落地为末级子文件夹
              </label>

              <div style={{ display: 'flex', gap: 8 }}>
                <button
                  type="button"
                  className="btn"
                  onClick={() => void handleGenerate()}
                >
                  <Sparkles size={15} />
                  {targetRoot.trim() ? '生成预览提案' : '生成就地整理预览'}
                </button>
                <button
                  type="button"
                  className="btn"
                  disabled={pendingCount === 0}
                  onClick={() => void handleApproveAll()}
                >
                  <CheckCheck size={15} />
                  批准已加载提案 ({pendingCount})
                </button>
                <button
                  type="button"
                  className="btn btn-primary"
                  disabled={approvedCount === 0}
                  onClick={() => setExecuteReview(reviewed.map((proposal) => proposal.id))}
                >
                  <Play size={15} />
                  安全执行整理 ({approvedCount})
                </button>
              </div>
            </div>
          </div>

          <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
            {proposals.length === 0 ? (
              <div className="empty-state" style={{ background: '#fff', borderRadius: 12, border: '1px solid #e2e8f0' }}>
                <div style={{ fontWeight: 600 }}>尚未生成整理提案</div>
                <div style={{ fontSize: 12.5 }}>
                  请先在上方填写或选择一个空的目标输出根目录，然后点击「生成预览提案」。磁盘原文件在点击「安全执行整理」前绝对不会被修改。
                </div>
              </div>
            ) : (
              proposals.map((prop) => (
                <div
                  key={prop.id}
                  style={{
                    background: '#fff',
                    border: '1px solid #e2e8f0',
                    borderRadius: 10,
                    padding: 10,
                    display: 'flex',
                    alignItems: 'center',
                    gap: 12,
                  }}
                >
                  <img
                    src={buildThumbUrl(prop.asset_id)}
                    alt={prop.file_name}
                    style={{ width: 56, height: 56, borderRadius: 8, objectFit: 'cover', flexShrink: 0 }}
                  />
                  <div style={{ flex: 1, minWidth: 0 }}>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                      <strong style={{ fontSize: 13 }}>{prop.file_name}</strong>
                      <span className="pill-count">{formatActionType(prop.action_type)}</span>
                      <span className="pill-count">{formatProposalStatus(prop.status)}</span>
                    </div>
                    <div style={{ fontSize: 11.5, color: '#64748b', marginTop: 3, wordBreak: 'break-all' }}>
                      原：{prop.current_path}
                    </div>
                    <div style={{ fontSize: 11.5, color: '#2563eb', marginTop: 2, wordBreak: 'break-all' }}>
                      →：{prop.proposed_target_path}
                    </div>
                    <div style={{ fontSize: 11, color: '#94a3b8', marginTop: 2 }}>{prop.reason}</div>
                  </div>

                  {prop.status !== 'executed' && (
                    <div style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
                      <select
                        value={prop.proposed_node_id || ''}
                        onChange={async (e) => {
                          if (!e.target.value) return;
                          await api.updateProposal(prop.id, { proposed_node_id: e.target.value });
                          await loadData();
                        }}
                        style={{ height: 32, borderRadius: 6, border: '1px solid #cbd5e1', fontSize: 12, maxWidth: 180 }}
                      >
                        {flatNodes.map((n) => (
                          <option key={n.id} value={n.id}>
                            {n.label}
                          </option>
                        ))}
                      </select>
                      <button
                        type="button"
                        className="btn"
                        style={{ height: 32, padding: '0 10px', fontSize: 12 }}
                        onClick={async () => {
                          await api.updateProposal(prop.id, {
                            status: prop.status === 'approved' ? 'rejected' : 'approved',
                          });
                          await loadData();
                        }}
                      >
                        {prop.status === 'approved' ? '跳过' : '批准'}
                      </button>
                    </div>
                  )}
                </div>
              ))
            )}
          </div>
        </>
      )}

      {subTab === 'dedup' && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
          {!dedup || (dedup.exact_groups.length === 0 && dedup.similar_groups.length === 0) ? (
            <div className="empty-state" style={{ background: '#fff', borderRadius: 12, border: '1px solid #e2e8f0' }}>
              <CopyCheck size={34} color="#94a3b8" />
              <div style={{ fontWeight: 600 }}>暂未发现重复或连拍高度相似照片</div>
            </div>
          ) : (
            [...dedup.exact_groups, ...dedup.similar_groups].map((grp) => (
              <div
                key={grp.group_id}
                style={{
                  background: '#fff',
                  border: '1px solid #e2e8f0',
                  borderRadius: 12,
                  padding: 14,
                }}
              >
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 10 }}>
                  <div>
                    <strong>
                      {grp.kind === 'exact_sha256' ? '完全重复照片组' : '连拍 / 画面相似照片组'}
                    </strong>
                    <span style={{ fontSize: 12, color: '#64748b', marginLeft: 8 }}>共 {grp.count} 张</span>
                  </div>
                  <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                    {grp.items.some((i) => i.triage_status !== 'normal') && (
                      <button
                        type="button"
                        className="btn btn-primary"
                        onClick={async () => {
                          await api.triageAssets(
                            grp.items.map((i) => i.id),
                            'normal',
                          );
                          await Promise.all([loadData(), onRefreshLibrary()]);
                        }}
                      >
                        <RotateCcw size={14} />
                        恢复本组全部为正常
                      </button>
                    )}
                    <button
                      type="button"
                      className="btn"
                      onClick={async () => {
                        const extras = grp.items
                          .filter((i) => !i.is_recommended_keep)
                          .map((i) => i.id);
                        if (extras.length > 0) {
                          await api.triageAssets(extras, 'junk_confirmed', 'duplicate');
                          await Promise.all([loadData(), onRefreshLibrary()]);
                        }
                      }}
                    >
                      保留最优主图，其余标为待清理重复
                    </button>
                  </div>
                </div>

                <div className="photo-grid">
                  {grp.items.map((item) => (
                    <div
                      key={item.id}
                      style={{
                        border: item.is_recommended_keep ? '2px solid #16a34a' : '1px solid #e2e8f0',
                        borderRadius: 8,
                        overflow: 'hidden',
                        background: '#f8fafc',
                      }}
                    >
                      <img
                        src={buildThumbUrl(item.id)}
                        alt={item.file_name}
                        style={{ width: '100%', height: 130, objectFit: 'cover', display: 'block' }}
                      />
                      <div style={{ padding: 8, fontSize: 11.5 }}>
                        <div style={{ fontWeight: 600, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                          {item.file_name}
                        </div>
                        <div style={{ color: item.is_recommended_keep ? '#15803d' : '#64748b', marginTop: 2 }}>
                          {item.is_recommended_keep ? '推荐保留 · ' : ''}
                          {item.width}×{item.height} · {(item.file_size / 1024).toFixed(0)}KB
                        </div>
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            ))
          )}
        </div>
      )}

      {subTab === 'batches' && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
          {/* Stitch 审计总览 KPI 条 */}
          <div
            style={{
              display: 'grid',
              gridTemplateColumns: 'repeat(4, minmax(0, 1fr))',
              gap: 12,
            }}
          >
            <div className="kpi-card" style={{ padding: '14px 16px' }}>
              <div className="kpi-card-head">
                <span>累计执行批次</span>
                <span className="pill-count">{batchMeta.counts?.all ?? batches.length}</span>
              </div>
              <div className="kpi-value" style={{ fontSize: 24, marginTop: 4 }}>
                {batchMeta.summary?.total_batches ?? batches.length}
                <span className="kpi-unit">批</span>
              </div>
            </div>
            <div className="kpi-card" style={{ padding: '14px 16px' }}>
              <div className="kpi-card-head">
                <span>累计涉及文件</span>
                <span className="pill-count">校验追踪</span>
              </div>
              <div className="kpi-value" style={{ fontSize: 24, marginTop: 4 }}>
                {batchMeta.summary?.total_files ?? 0}
                <span className="kpi-unit">项</span>
              </div>
            </div>
            <div className="kpi-card" style={{ padding: '14px 16px' }}>
              <div className="kpi-card-head">
                <span>累计执行成功</span>
                <span className="pill-count" style={{ background: '#ecfdf5', color: '#047857' }}>
                  已生效
                </span>
              </div>
              <div className="kpi-value" style={{ fontSize: 24, marginTop: 4, color: '#047857' }}>
                {batchMeta.summary?.total_success ?? 0}
                <span className="kpi-unit">张</span>
              </div>
            </div>
            <div className="kpi-card" style={{ padding: '14px 16px' }}>
              <div className="kpi-card-head">
                <span>可无损撤销批次</span>
                <ShieldCheck size={15} color="var(--accent)" />
              </div>
              <div className="kpi-value" style={{ fontSize: 24, marginTop: 4, color: 'var(--accent)' }}>
                {batchMeta.summary?.rollback_ready_count ?? 0}
                <span className="kpi-unit">组快照</span>
              </div>
            </div>
          </div>

          {/* Stitch 执行历史分类筛选栏 */}
          <div
            style={{
              background: 'var(--bg-surface)',
              border: '1px solid var(--border-subtle)',
              borderRadius: 'var(--radius-lg)',
              padding: '10px 14px',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              flexWrap: 'wrap',
              gap: 10,
              boxShadow: 'var(--shadow-xs)',
            }}
          >
            <div className="date-segmented-bar" style={{ flexWrap: 'wrap' }}>
              {(
                [
                  ['all', `全部记录 (${batchMeta.counts?.all ?? batches.length})`],
                  ['move', `移动归档 (${batchMeta.counts?.move ?? 0})`],
                  ['copy', `复制归档 (${batchMeta.counts?.copy ?? 0})`],
                  ['rename', `规则重命名 (${batchMeta.counts?.rename ?? 0})`],
                  ['dedup', `去重清理 (${batchMeta.counts?.dedup ?? 0})`],
                ] as const
              ).map(([catKey, catLabel]) => (
                <button
                  key={catKey}
                  type="button"
                  className={`date-seg-btn ${batchCategory === catKey ? 'active' : ''}`}
                  onClick={() => setBatchCategory(catKey)}
                >
                  {catLabel}
                </button>
              ))}
            </div>

            <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
              <select
                value={batchStatusFilter}
                onChange={(e) =>
                  setBatchStatusFilter(e.target.value as 'all' | 'completed' | 'rolled_back')
                }
                style={{
                  height: 32,
                  borderRadius: 8,
                  border: '1px solid var(--border-strong)',
                  padding: '0 10px',
                  fontSize: 12,
                  background: '#fff',
                  color: 'var(--text-primary)',
                }}
              >
                <option value="all">全部执行状态</option>
                <option value="completed">仅看生效中 / 已完成</option>
                <option value="rolled_back">仅看已撤销还原</option>
              </select>
            </div>
          </div>

          {visibleBatches.length === 0 ? (
            <div
              className="empty-state"
              style={{
                background: 'var(--bg-surface)',
                borderRadius: 'var(--radius-lg)',
                border: '1px solid var(--border-subtle)',
              }}
            >
              <History size={34} color="var(--text-muted)" />
              <div style={{ fontWeight: 700, color: 'var(--text-primary)' }}>当前分类下暂无执行记录</div>
              <div style={{ fontSize: 12.5, color: 'var(--text-muted)' }}>
                每一次移动归档、复制备份、按规则重命名或安全去重都会在此保留完整类型分类与撤销记录。
              </div>
            </div>
          ) : (
            visibleBatches.map((b) => {
              const typeTheme = getBatchTypeTheme(b.mode);
              const isRolledBack = b.status === 'rolled_back';
              return (
                <div
                  key={b.id}
                  style={{
                    background: 'var(--bg-surface)',
                    border: '1px solid var(--border-subtle)',
                    borderRadius: 'var(--radius-lg)',
                    padding: '15px 18px',
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    gap: 16,
                    boxShadow: 'var(--shadow-sm)',
                    opacity: isRolledBack ? 0.85 : 1,
                  }}
                >
                  <div style={{ minWidth: 0, flex: 1, display: 'flex', flexDirection: 'column', gap: 6 }}>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                      <span
                        style={{
                          fontSize: 11.5,
                          fontWeight: 700,
                          padding: '3px 10px',
                          borderRadius: 999,
                          background: typeTheme.bg,
                          color: typeTheme.color,
                          border: `1px solid ${typeTheme.border}`,
                          display: 'inline-flex',
                          alignItems: 'center',
                          gap: 5,
                        }}
                      >
                        {b.mode === 'rename' ? (
                          <Tag size={12} />
                        ) : b.mode === 'dedup' ? (
                          <Eraser size={12} />
                        ) : (
                          <FolderOutput size={12} />
                        )}
                        {b.category_label || typeTheme.label}
                      </span>

                      <span
                        style={{
                          fontFamily: "'JetBrains Mono', monospace",
                          fontSize: 11.5,
                          fontWeight: 600,
                          color: 'var(--text-secondary)',
                          background: 'var(--bg-muted)',
                          padding: '2px 8px',
                          borderRadius: 6,
                        }}
                      >
                        #{b.id}
                      </span>

                      <span
                        style={{
                          fontSize: 11,
                          fontWeight: 700,
                          padding: '2px 8px',
                          borderRadius: 999,
                          background: isRolledBack ? '#f1f5f9' : '#ecfdf5',
                          color: isRolledBack ? '#475569' : '#047857',
                        }}
                      >
                        {formatBatchStatus(b.status)}
                      </span>

                      <span style={{ fontSize: 12, color: 'var(--text-muted)' }}>
                        {b.type_description || ''}
                      </span>
                    </div>

                    <div style={{ fontSize: 12.5, color: 'var(--text-primary)', fontWeight: 500 }}>
                      目标 / 作用域：
                      <span style={{ color: 'var(--accent)', fontWeight: 600 }}>
                        {b.target_root || '原目录'}
                      </span>
                      <span style={{ marginLeft: 12, color: 'var(--text-secondary)' }}>
                        成功 <strong className="tabular-nums">{b.success_count}</strong> / 总计{' '}
                        <span className="tabular-nums">{b.total_count}</span>
                        {b.failed_count > 0 ? `（失败 ${b.failed_count}）` : ''}
                      </span>
                    </div>

                    {b.sample_items && b.sample_items.length > 0 && (
                      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, marginTop: 2 }}>
                        {b.sample_items.map((sm, idx) => (
                          <span
                            key={`${b.id}-sm-${idx}`}
                            style={{
                              fontSize: 11,
                              color: 'var(--text-secondary)',
                              background: 'var(--bg-surface-low)',
                              border: '1px solid var(--border-subtle)',
                              padding: '2px 8px',
                              borderRadius: 6,
                              display: 'inline-flex',
                              alignItems: 'center',
                              gap: 4,
                              maxWidth: 340,
                              overflow: 'hidden',
                              textOverflow: 'ellipsis',
                              whiteSpace: 'nowrap',
                            }}
                          >
                            <span>{sm.src_name}</span>
                            {sm.dst_name && (
                              <>
                                <ArrowRight size={10} color="var(--accent)" />
                                <strong style={{ color: 'var(--text-primary)' }}>{sm.dst_name}</strong>
                              </>
                            )}
                          </span>
                        ))}
                      </div>
                    )}

                    <div style={{ fontSize: 11.5, color: 'var(--text-muted)' }}>
                      执行时间：{b.created_at.replace('T', ' ').slice(0, 19)}
                      {b.rolled_back_at
                        ? ` · 撤销还原时间：${b.rolled_back_at.replace('T', ' ').slice(0, 19)}`
                        : ''}
                    </div>
                  </div>

                  {b.status === 'completed' && b.mode !== 'dedup' && b.success_count > 0 ? (
                    <button
                      type="button"
                      className="btn"
                      style={{
                        color: '#b45309',
                        borderColor: '#fdba74',
                        background: '#fffbeb',
                        flexShrink: 0,
                      }}
                      onClick={() => void handleRollback(b.id)}
                    >
                      <RotateCcw size={15} />
                      一键撤销还原
                    </button>
                  ) : b.mode === 'dedup' ? (
                    <span
                      style={{
                        fontSize: 11.5,
                        color: '#047857',
                        background: '#ecfdf5',
                        border: '1px solid #a7f3d0',
                        borderRadius: 8,
                        padding: '6px 10px',
                        flexShrink: 0,
                      }}
                    >
                      可在系统回收站恢复副本
                    </span>
                  ) : null}
                </div>
              );
            })
          )}
        </div>
      )}
    </div>
  );
}
