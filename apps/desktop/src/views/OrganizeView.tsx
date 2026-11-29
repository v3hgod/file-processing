import { useCallback, useEffect, useState } from 'react';
import {
  CheckCheck,
  CopyCheck,
  FolderOutput,
  History,
  Play,
  RotateCcw,
  Sparkles,
} from 'lucide-react';
import { api, buildThumbUrl } from '../api/client';
import type {
  DuplicateGroup,
  ExecutionBatchItem,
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

export function OrganizeView({ treeRoots, onRefreshLibrary }: OrganizeViewProps) {
  const [subTab, setSubTab] = useState<'proposals' | 'dedup' | 'batches'>('proposals');
  const [targetRoot, setTargetRoot] = useState('');
  const [mode, setMode] = useState<'move' | 'copy'>('move');
  const [materializeAlbums, setMaterializeAlbums] = useState(true);
  const [junkStrategy, setJunkStrategy] = useState<'quarantine' | 'receipts'>('quarantine');

  const [proposals, setProposals] = useState<ProposalItem[]>([]);
  const [summary, setSummary] = useState<Record<string, number>>({});
  const [batches, setBatches] = useState<ExecutionBatchItem[]>([]);
  const [dedup, setDedup] = useState<{
    exact_count: number;
    similar_count: number;
    exact_groups: DuplicateGroup[];
    similar_groups: DuplicateGroup[];
  } | null>(null);

  const [busyMessage, setBusyMessage] = useState<string | null>(null);
  const flatNodes = flattenNodes(treeRoots);

  const loadData = useCallback(async () => {
    const [cfg, propRes, batchRes, dedupRes] = await Promise.all([
      api.getOrganizeSettings(),
      api.listProposals('all'),
      api.listBatches(),
      api.getDedupGroups(),
    ]);
    if (cfg.target_root && !targetRoot) {
      setTargetRoot(cfg.target_root);
    }
    if (cfg.mode) setMode(cfg.mode);
    setProposals(propRes.items);
    setSummary(propRes.summary);
    setBatches(batchRes.items);
    setDedup(dedupRes);
  }, [targetRoot]);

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
    if (!targetRoot.trim()) return;
    setBusyMessage('正在生成整理预览方案...');
    try {
      await api.generateProposals({
        target_root: targetRoot.trim(),
        mode,
        materialize_event_albums: materializeAlbums,
        junk_strategy: junkStrategy,
        force_regenerate: true,
      });
      await loadData();
    } finally {
      setBusyMessage(null);
    }
  };

  const handleApproveAll = async () => {
    await api.batchProposalAction('approve_all');
    await loadData();
  };

  const handleExecute = async () => {
    setBusyMessage('正在安全执行整理并写入撤销日志...');
    try {
      const res = await api.executeBatch(mode);
      setBusyMessage(
        `完成：成功 ${res.success_count} 项，失败 ${res.failed_count} 项（批号 ${res.batch_id}）`,
      );
      await Promise.all([loadData(), onRefreshLibrary()]);
    } catch (err) {
      setBusyMessage(String(err));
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

  const approvedCount = (summary.approved ?? 0) + (summary.modified ?? 0);
  const pendingCount = summary.pending ?? 0;

  return (
    <div className="scroll-view" style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 10 }}>
        <div>
          <h2 style={{ margin: 0, fontSize: 18 }}>整理提案审核与安全落地</h2>
          <div style={{ fontSize: 12.5, color: '#64748b', marginTop: 4 }}>
            先预览审核再执行：生成目标路径预览 → 确认/微调分类 → 安全落盘（遇重名自动加序号）→ 支持整批一键撤销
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
                placeholder="输入或选择整理输出目标根目录，例如 D:\整理后照片库"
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
                  disabled={!targetRoot.trim()}
                  onClick={() => void handleGenerate()}
                >
                  <Sparkles size={15} />
                  生成预览提案
                </button>
                <button
                  type="button"
                  className="btn"
                  disabled={pendingCount === 0}
                  onClick={() => void handleApproveAll()}
                >
                  <CheckCheck size={15} />
                  全部批准 ({pendingCount})
                </button>
                <button
                  type="button"
                  className="btn btn-primary"
                  disabled={approvedCount === 0}
                  onClick={() => void handleExecute()}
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
        <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
          {batches.length === 0 ? (
            <div className="empty-state" style={{ background: '#fff', borderRadius: 12, border: '1px solid #e2e8f0' }}>
              <History size={34} color="#94a3b8" />
              <div style={{ fontWeight: 600 }}>暂无执行记录</div>
            </div>
          ) : (
            batches.map((b) => (
              <div
                key={b.id}
                style={{
                  background: '#fff',
                  border: '1px solid #e2e8f0',
                  borderRadius: 10,
                  padding: 14,
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  gap: 12,
                }}
              >
                <div>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                    <strong>批号 {b.id}</strong>
                    <span className="pill-count">{formatBatchMode(b.mode)}</span>
                    <span className="pill-count">{formatBatchStatus(b.status)}</span>
                  </div>
                  <div style={{ fontSize: 12, color: '#64748b', marginTop: 4 }}>
                    输出目录：{b.target_root || '原目录'} · 成功 {b.success_count} / 总计 {b.total_count}
                  </div>
                  <div style={{ fontSize: 11, color: '#94a3b8', marginTop: 2 }}>
                    执行时间：{b.created_at.replace('T', ' ').slice(0, 19)}
                    {b.rolled_back_at ? ` · 撤销时间：${b.rolled_back_at.replace('T', ' ').slice(0, 19)}` : ''}
                  </div>
                </div>

                {b.status === 'completed' && b.mode !== 'dedup' && b.success_count > 0 && (
                  <button
                    type="button"
                    className="btn"
                    style={{ color: '#c2410c', borderColor: '#fdba74' }}
                    onClick={() => void handleRollback(b.id)}
                  >
                    <RotateCcw size={15} />
                    一键撤销还原
                  </button>
                )}
              </div>
            ))
          )}
        </div>
      )}
    </div>
  );
}
