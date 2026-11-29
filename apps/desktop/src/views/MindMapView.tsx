import { useEffect, useMemo, useState } from 'react';
import {
  Background,
  Controls,
  Handle,
  Position,
  ReactFlow,
  ReactFlowProvider,
  useReactFlow,
  type Edge,
  type Node,
  type NodeProps,
} from '@xyflow/react';
import {
  AlertTriangle,
  Crosshair,
  Edit3,
  FolderInput,
  Maximize2,
  Minimize2,
  Plus,
  Tag,
  Trash2,
} from 'lucide-react';
import { buildThumbUrl } from '../api/client';
import type { AssetItem, TaxonomyNode } from '../types/api';
import { PhotoCard } from '../components/PhotoCard';

interface MindMapViewProps {
  roots: TaxonomyNode[];
  selectedNodeId: string | null;
  onSelectNode: (nodeId: string) => void;
  assets: AssetItem[];
  onCreateChildNode: (parentId: string, name: string) => Promise<void>;
  onRenameNode: (nodeId: string, name: string) => Promise<void>;
  onDeleteNode: (nodeId: string, migrateTo?: string) => Promise<void>;
  onDropAssetToNode: (assetId: string, nodeId: string) => Promise<void>;
  onBatchAssignNode: (assetIds: string[], nodeId: string) => Promise<void>;
  onOpenRenameForAssets: (assetIds: string[], nodeId: string | null, scopeLabel: string) => void;
  onOpenAsset: (asset: AssetItem) => void;
}

type BranchTheme = 'root' | 'theme-rose' | 'theme-sky' | 'theme-emerald' | 'theme-amber';

function detectBranchTheme(node: TaxonomyNode, inherited?: BranchTheme): { theme: BranchTheme; edgeColor: string } {
  if (node.level === 0) {
    return { theme: 'root', edgeColor: '#3b82f6' };
  }
  const active =
    inherited && inherited !== 'root'
      ? inherited
      : (() => {
          const s = `${node.name} ${node.slug} ${node.node_kind}`.toLowerCase();
          if (s.includes('人') || s.includes('people') || s.includes('portrait') || s.includes('宝宝')) {
            return 'theme-rose' as const;
          }
          if (s.includes('地') || s.includes('城') || s.includes('旅') || s.includes('place') || s.includes('travel')) {
            return 'theme-sky' as const;
          }
          if (s.includes('风') || s.includes('景') || s.includes('山') || s.includes('海') || s.includes('nature') || s.includes('scenery')) {
            return 'theme-emerald' as const;
          }
          return 'theme-amber' as const;
        })();

  const colorMap: Record<BranchTheme, string> = {
    root: '#3b82f6',
    'theme-rose': '#f43f5e',
    'theme-sky': '#0ea5e9',
    'theme-emerald': '#10b981',
    'theme-amber': '#f59e0b',
  };
  return { theme: active, edgeColor: colorMap[active] };
}

interface TaxonomyFlowData extends Record<string, unknown> {
  taxNode: TaxonomyNode;
  theme: BranchTheme;
  edgeColor: string;
  isSelected: boolean;
  onSelect: (id: string) => void;
  onOpenAdd: (node: TaxonomyNode) => void;
  onOpenRename: (node: TaxonomyNode) => void;
  onOpenDelete: (node: TaxonomyNode) => void;
  onDropAsset: (assetId: string, nodeId: string) => Promise<void>;
}

function TaxonomyFlowCard({ data }: NodeProps<Node<TaxonomyFlowData>>) {
  const [dragOver, setDragOver] = useState(false);
  const {
    taxNode,
    theme,
    edgeColor,
    isSelected,
    onSelect,
    onOpenAdd,
    onOpenRename,
    onOpenDelete,
    onDropAsset,
  } = data;
  const isRoot = taxNode.level === 0;

  return (
    <div
      className={`flow-node-card ${theme} ${isSelected ? 'selected' : ''} ${
        dragOver ? 'drag-over' : ''
      }`}
      onClick={() => onSelect(taxNode.id)}
      onDragOver={(e) => {
        e.preventDefault();
        e.dataTransfer.dropEffect = 'move';
        if (!dragOver) setDragOver(true);
      }}
      onDragLeave={() => setDragOver(false)}
      onDrop={(e) => {
        e.preventDefault();
        setDragOver(false);
        const assetId = e.dataTransfer.getData('application/x-asset-id');
        if (assetId) {
          void onDropAsset(assetId, taxNode.id);
        }
      }}
    >
      {!isRoot && <Handle type="target" position={Position.Left} style={{ background: edgeColor }} />}
      <Handle type="source" position={Position.Right} style={{ background: edgeColor }} />

      <div className="flow-node-head">
        <span className="flow-node-name">{taxNode.name}</span>
        <span className="flow-node-badge">{taxNode.asset_count}</span>
      </div>

      {taxNode.cover_asset_ids.length > 0 && (
        <div className="flow-node-thumbs">
          {taxNode.cover_asset_ids.slice(0, 3).map((aid) => (
            <img key={aid} className="flow-node-thumb" src={buildThumbUrl(aid)} alt="" />
          ))}
        </div>
      )}

      <div className="flow-node-actions">
        <button
          type="button"
          className="mini-node-btn"
          onClick={(e) => {
            e.stopPropagation();
            onOpenAdd(taxNode);
          }}
        >
          + 子类
        </button>

        {!isRoot && (
          <>
            <button
              type="button"
              className="mini-node-btn"
              onClick={(e) => {
                e.stopPropagation();
                onOpenRename(taxNode);
              }}
              title="修改分类名称"
            >
              <Edit3 size={10} />
              改名
            </button>
            <button
              type="button"
              className="mini-node-btn del"
              onClick={(e) => {
                e.stopPropagation();
                onOpenDelete(taxNode);
              }}
              title="安全删除此分类"
            >
              <Trash2 size={10} />
              删除
            </button>
          </>
        )}
      </div>
    </div>
  );
}

const nodeTypes = { taxonomyCard: TaxonomyFlowCard };

function layoutTree(
  roots: TaxonomyNode[],
  maxDepth: number,
  selectedNodeId: string | null,
  onSelect: (id: string) => void,
  onOpenAdd: (node: TaxonomyNode) => void,
  onOpenRename: (node: TaxonomyNode) => void,
  onOpenDelete: (node: TaxonomyNode) => void,
  onDropAsset: (assetId: string, nodeId: string) => Promise<void>,
): { nodes: Node<TaxonomyFlowData>[]; edges: Edge[] } {
  const flowNodes: Node<TaxonomyFlowData>[] = [];
  const flowEdges: Edge[] = [];
  const xStep = 296;
  const yUnit = 148;
  let nextLeafY = 0;

  function place(node: TaxonomyNode, depth: number, inheritedTheme?: BranchTheme): number {
    const { theme, edgeColor } = detectBranchTheme(node, inheritedTheme);
    const visibleChildren = depth < maxDepth ? node.children : [];

    let centerY: number;
    if (visibleChildren.length === 0) {
      centerY = nextLeafY;
      nextLeafY += yUnit;
    } else {
      const childYs = visibleChildren.map((child) => place(child, depth + 1, theme));
      centerY = (childYs[0] + childYs[childYs.length - 1]) / 2;
    }

    flowNodes.push({
      id: node.id,
      type: 'taxonomyCard',
      position: { x: depth * xStep + 36, y: centerY + 64 },
      data: {
        taxNode: node,
        theme,
        edgeColor,
        isSelected: node.id === selectedNodeId,
        onSelect,
        onOpenAdd,
        onOpenRename,
        onOpenDelete,
        onDropAsset,
      },
    });

    for (const child of visibleChildren) {
      const childStyle = detectBranchTheme(child, theme);
      flowEdges.push({
        id: `${node.id}->${child.id}`,
        source: node.id,
        target: child.id,
        type: 'smoothstep',
        style: { stroke: childStyle.edgeColor, strokeWidth: 2, opacity: 0.78 },
      });
    }
    return centerY;
  }

  for (const root of roots) {
    place(root, 0);
  }
  return { nodes: flowNodes, edges: flowEdges };
}

function findNode(roots: TaxonomyNode[], id: string | null): TaxonomyNode | null {
  if (!id) return roots[0] ?? null;
  for (const r of roots) {
    if (r.id === id) return r;
    const found = findNode(r.children, id);
    if (found) return found;
  }
  return null;
}

function flattenNodes(roots: TaxonomyNode[], excludeSubtreeId?: string): Array<{ id: string; label: string }> {
  const out: Array<{ id: string; label: string }> = [];
  function walk(node: TaxonomyNode, prefix: string) {
    if (node.id === excludeSubtreeId) return;
    out.push({ id: node.id, label: prefix ? `${prefix} / ${node.name}` : node.name });
    for (const c of node.children) {
      walk(c, prefix ? `${prefix} / ${node.name}` : node.name);
    }
  }
  for (const r of roots) walk(r, '');
  return out;
}

function countDescendants(node: TaxonomyNode): number {
  let cnt = 0;
  for (const c of node.children) {
    cnt += 1 + countDescendants(c);
  }
  return cnt;
}

function MindMapInner({
  roots,
  selectedNodeId,
  onSelectNode,
  assets,
  onCreateChildNode,
  onRenameNode,
  onDeleteNode,
  onDropAssetToNode,
  onBatchAssignNode,
  onOpenRenameForAssets,
  onOpenAsset,
}: MindMapViewProps) {
  const { fitView } = useReactFlow();
  const [maxDepth, setMaxDepth] = useState(99);
  const [addingParent, setAddingParent] = useState<TaxonomyNode | null>(null);
  const [newNodeName, setNewNodeName] = useState('');
  const [renamingNode, setRenamingNode] = useState<TaxonomyNode | null>(null);
  const [renameText, setRenameText] = useState('');
  const [deletingNode, setDeletingNode] = useState<TaxonomyNode | null>(null);
  const [migrateToId, setMigrateToId] = useState<string>('');
  const [busyAction, setBusyAction] = useState(false);

  const [selectedAssetIds, setSelectedAssetIds] = useState<string[]>([]);
  const [batchTargetNodeId, setBatchTargetNodeId] = useState<string>('');

  const activeNode = useMemo(() => findNode(roots, selectedNodeId), [roots, selectedNodeId]);
  const allFlatNodes = useMemo(() => flattenNodes(roots), [roots]);

  useEffect(() => {
    setSelectedAssetIds([]);
  }, [selectedNodeId]);

  useEffect(() => {
    if (!batchTargetNodeId && allFlatNodes.length > 0) {
      setBatchTargetNodeId(allFlatNodes[0].id);
    }
  }, [allFlatNodes, batchTargetNodeId]);

  const handleOpenRename = (node: TaxonomyNode) => {
    setRenamingNode(node);
    setRenameText(node.name);
  };

  const handleOpenDelete = (node: TaxonomyNode) => {
    setDeletingNode(node);
    setMigrateToId(node.parent_id || roots[0]?.id || '');
  };

  const { nodes, edges } = useMemo(
    () =>
      layoutTree(
        roots,
        maxDepth,
        selectedNodeId,
        onSelectNode,
        setAddingParent,
        handleOpenRename,
        handleOpenDelete,
        onDropAssetToNode,
      ),
    [roots, maxDepth, selectedNodeId, onSelectNode, onDropAssetToNode],
  );

  const handleSubmitAdd = async () => {
    if (!addingParent || !newNodeName.trim()) return;
    setBusyAction(true);
    try {
      await onCreateChildNode(addingParent.id, newNodeName.trim());
      setNewNodeName('');
      setAddingParent(null);
    } finally {
      setBusyAction(false);
    }
  };

  const handleSubmitRename = async () => {
    if (!renamingNode || !renameText.trim()) return;
    setBusyAction(true);
    try {
      await onRenameNode(renamingNode.id, renameText.trim());
      setRenamingNode(null);
    } finally {
      setBusyAction(false);
    }
  };

  const handleConfirmDelete = async () => {
    if (!deletingNode) return;
    setBusyAction(true);
    try {
      const deletedId = deletingNode.id;
      const target = migrateToId || deletingNode.parent_id || roots[0]?.id;
      await onDeleteNode(deletedId, target);
      if (selectedNodeId === deletedId && target) {
        onSelectNode(target);
      }
      setDeletingNode(null);
    } finally {
      setBusyAction(false);
    }
  };

  const toggleAssetCheck = (assetId: string) => {
    setSelectedAssetIds((prev) =>
      prev.includes(assetId) ? prev.filter((id) => id !== assetId) : [...prev, assetId],
    );
  };

  const toggleSelectAll = () => {
    if (selectedAssetIds.length === assets.length) {
      setSelectedAssetIds([]);
    } else {
      setSelectedAssetIds(assets.map((a) => a.id));
    }
  };

  const selectedSet = useMemo(() => new Set(selectedAssetIds), [selectedAssetIds]);
  const validMigrateTargets = useMemo(
    () => (deletingNode ? flattenNodes(roots, deletingNode.id) : []),
    [roots, deletingNode],
  );

  return (
    <div className="mindmap-split">
      <div className="mindmap-canvas-wrap">
        <div className="mindmap-toolbar">
          <div className="mindmap-toolbar-group">
            <button
              type="button"
              className="btn"
              style={{ height: 30, fontSize: 12 }}
              onClick={() => void fitView({ padding: 0.16, duration: 250 })}
            >
              <Crosshair size={13} />
              自动居中
            </button>
            <button
              type="button"
              className="btn"
              style={{ height: 30, fontSize: 12 }}
              onClick={() => {
                setMaxDepth(99);
                setTimeout(() => void fitView({ padding: 0.16, duration: 250 }), 60);
              }}
            >
              <Maximize2 size={13} />
              展开全部
            </button>
            <button
              type="button"
              className="btn"
              style={{ height: 30, fontSize: 12 }}
              onClick={() => {
                setMaxDepth(1);
                setTimeout(() => void fitView({ padding: 0.22, duration: 250 }), 60);
              }}
            >
              <Minimize2 size={13} />
              折叠到二级
            </button>
            {roots[0] && (
              <button
                type="button"
                className="btn btn-primary"
                style={{ height: 30, fontSize: 12 }}
                onClick={() => setAddingParent(roots[0])}
              >
                <Plus size={13} />
                新增大类
              </button>
            )}
          </div>

          <div className="mindmap-tip">
            拖拽右侧照片卡片到任意脑图节点可快速改类 · 支持直接改名与安全删除分类
          </div>
        </div>

        <ReactFlow
          nodes={nodes}
          edges={edges}
          nodeTypes={nodeTypes}
          fitView
          fitViewOptions={{ padding: 0.16 }}
          nodesDraggable={false}
          proOptions={{ hideAttribution: true }}
        >
          <Background gap={22} size={1} color="#e2e8f0" />
          <Controls showInteractive={false} />
        </ReactFlow>

        {/* 新增子类弹窗 */}
        {addingParent && (
          <div
            className="modal-backdrop"
            style={{ position: 'absolute', background: 'rgba(15,23,42,0.38)' }}
            onClick={() => setAddingParent(null)}
          >
            <div
              onClick={(e) => e.stopPropagation()}
              style={{
                background: '#fff',
                borderRadius: 12,
                padding: 18,
                width: 350,
                boxShadow: '0 16px 40px rgba(0,0,0,0.22)',
                display: 'flex',
                flexDirection: 'column',
                gap: 10,
              }}
            >
              <strong style={{ fontSize: 14.5 }}>在「{addingParent.name}」下新建子分类</strong>
              <input
                autoFocus
                value={newNodeName}
                onChange={(e) => setNewNodeName(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') void handleSubmitAdd();
                }}
                placeholder="例如：西湖、宠物猫、毕业合影..."
                style={{
                  height: 36,
                  borderRadius: 8,
                  border: '1px solid #cbd5e1',
                  padding: '0 10px',
                }}
              />
              <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8 }}>
                <button type="button" className="btn" onClick={() => setAddingParent(null)}>
                  取消
                </button>
                <button
                  type="button"
                  className="btn btn-primary"
                  disabled={busyAction || !newNodeName.trim()}
                  onClick={() => void handleSubmitAdd()}
                >
                  <Plus size={14} />
                  创建节点
                </button>
              </div>
            </div>
          </div>
        )}

        {/* 重命名分类弹窗 */}
        {renamingNode && (
          <div
            className="modal-backdrop"
            style={{ position: 'absolute', background: 'rgba(15,23,42,0.38)' }}
            onClick={() => setRenamingNode(null)}
          >
            <div
              onClick={(e) => e.stopPropagation()}
              style={{
                background: '#fff',
                borderRadius: 12,
                padding: 18,
                width: 350,
                boxShadow: '0 16px 40px rgba(0,0,0,0.22)',
                display: 'flex',
                flexDirection: 'column',
                gap: 10,
              }}
            >
              <strong style={{ fontSize: 14.5 }}>修改分类名称：「{renamingNode.name}」</strong>
              <input
                autoFocus
                value={renameText}
                onChange={(e) => setRenameText(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') void handleSubmitRename();
                }}
                style={{
                  height: 36,
                  borderRadius: 8,
                  border: '1px solid #cbd5e1',
                  padding: '0 10px',
                }}
              />
              <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8 }}>
                <button type="button" className="btn" onClick={() => setRenamingNode(null)}>
                  取消
                </button>
                <button
                  type="button"
                  className="btn btn-primary"
                  disabled={busyAction || !renameText.trim()}
                  onClick={() => void handleSubmitRename()}
                >
                  保存修改
                </button>
              </div>
            </div>
          </div>
        )}

        {/* 安全删除分类弹窗 */}
        {deletingNode && (
          <div
            className="modal-backdrop"
            style={{ position: 'absolute', background: 'rgba(15,23,42,0.42)' }}
            onClick={() => setDeletingNode(null)}
          >
            <div
              onClick={(e) => e.stopPropagation()}
              style={{
                background: '#fff',
                borderRadius: 14,
                padding: 20,
                width: 400,
                boxShadow: '0 18px 44px rgba(0,0,0,0.25)',
                display: 'flex',
                flexDirection: 'column',
                gap: 12,
              }}
            >
              <div style={{ display: 'flex', alignItems: 'center', gap: 8, color: '#dc2626' }}>
                <AlertTriangle size={18} />
                <strong style={{ fontSize: 15 }}>确认删除分类「{deletingNode.name}」？</strong>
              </div>

              <div style={{ fontSize: 12.5, color: '#475569', lineHeight: 1.55 }}>
                删除分类节点不会删除硬盘里的任何原始照片。
                {deletingNode.asset_count > 0 || deletingNode.children.length > 0 ? (
                  <>
                    {' '}
                    当前该分类及 {countDescendants(deletingNode)} 个子分类共包含{' '}
                    <strong>{deletingNode.asset_count}</strong> 张照片，删除后将自动迁移到以下分类：
                  </>
                ) : (
                  ' 该分类下暂无照片，可直接清理此分类节点。'
                )}
              </div>

              <label style={{ display: 'flex', flexDirection: 'column', gap: 6, fontSize: 12 }}>
                <span style={{ color: '#475569', fontWeight: 600 }}>照片归属迁移至：</span>
                <select
                  value={migrateToId}
                  onChange={(e) => setMigrateToId(e.target.value)}
                  style={{
                    height: 36,
                    borderRadius: 8,
                    border: '1px solid #cbd5e1',
                    padding: '0 10px',
                    fontSize: 12.5,
                  }}
                >
                  {validMigrateTargets.map((item) => (
                    <option key={item.id} value={item.id}>
                      {item.label}
                    </option>
                  ))}
                </select>
              </label>

              <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8, marginTop: 4 }}>
                <button type="button" className="btn" onClick={() => setDeletingNode(null)}>
                  取消
                </button>
                <button
                  type="button"
                  className="btn btn-danger"
                  disabled={busyAction}
                  onClick={() => void handleConfirmDelete()}
                >
                  <Trash2 size={14} />
                  {busyAction ? '删除中...' : '确认删除并迁移'}
                </button>
              </div>
            </div>
          </div>
        )}
      </div>

      {/* 右侧检查器：照片预览 + 多选批量重命名 / 批量改类 */}
      <section className="mindmap-inspector">
        <div className="inspector-header">
          <div className="inspector-title-row">
            <div>
              <div style={{ fontSize: 15, fontWeight: 800 }}>
                {activeNode ? activeNode.name : '全部照片'}
              </div>
              <div style={{ fontSize: 12, color: '#64748b', marginTop: 2 }}>
                共 {assets.length} 张 · 拖拽卡片到左侧节点可改类
              </div>
            </div>
            <div style={{ display: 'flex', gap: 6 }}>
              {assets.length > 0 && (
                <button
                  type="button"
                  className="btn btn-primary"
                  style={{ height: 30, fontSize: 11.5, padding: '0 10px' }}
                  onClick={() =>
                    onOpenRenameForAssets(
                      selectedAssetIds,
                      activeNode?.id ?? null,
                      selectedAssetIds.length > 0
                        ? `已勾选项 (${selectedAssetIds.length} 张)`
                        : `「${activeNode?.name || '全部照片'}」(${assets.length} 张)`,
                    )
                  }
                >
                  <Tag size={13} />
                  {selectedAssetIds.length > 0
                    ? `重命名选中 (${selectedAssetIds.length})`
                    : '本类按规则重命名'}
                </button>
              )}
              {activeNode && (
                <button
                  type="button"
                  className="btn"
                  style={{ height: 30, fontSize: 11.5, padding: '0 10px' }}
                  onClick={() => setAddingParent(activeNode)}
                >
                  <Plus size={13} />
                  加小类
                </button>
              )}
            </div>
          </div>

          {assets.length > 0 && (
            <div
              style={{
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                gap: 8,
                paddingTop: 4,
              }}
            >
              <label style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 12, cursor: 'pointer' }}>
                <input
                  type="checkbox"
                  checked={selectedAssetIds.length > 0 && selectedAssetIds.length === assets.length}
                  onChange={toggleSelectAll}
                />
                <span>
                  {selectedAssetIds.length > 0
                    ? `已选 ${selectedAssetIds.length} 张`
                    : '全选用于批量操作'}
                </span>
              </label>

              {selectedAssetIds.length > 0 && (
                <div style={{ display: 'flex', alignItems: 'center', gap: 5 }}>
                  <select
                    value={batchTargetNodeId}
                    onChange={(e) => setBatchTargetNodeId(e.target.value)}
                    style={{
                      height: 28,
                      borderRadius: 7,
                      border: '1px solid #cbd5e1',
                      fontSize: 11.5,
                      maxWidth: 140,
                    }}
                  >
                    {allFlatNodes.map((n) => (
                      <option key={n.id} value={n.id}>
                        {n.label}
                      </option>
                    ))}
                  </select>
                  <button
                    type="button"
                    className="btn"
                    style={{ height: 28, fontSize: 11.5, padding: '0 8px' }}
                    disabled={!batchTargetNodeId}
                    onClick={async () => {
                      if (!batchTargetNodeId) return;
                      await onBatchAssignNode(selectedAssetIds, batchTargetNodeId);
                      setSelectedAssetIds([]);
                    }}
                  >
                    <FolderInput size={12} />
                    移入
                  </button>
                </div>
              )}
            </div>
          )}
        </div>

        <div className="inspector-scroll">
          {assets.length === 0 ? (
            <div className="empty-state">
              <div style={{ fontWeight: 600 }}>该分类节点下暂无照片</div>
              <div style={{ fontSize: 12 }}>
                可点击右上角「添加文件夹」扫描照片，或从其他节点把照片拖拽到左侧分类卡片中。
              </div>
            </div>
          ) : (
            <div className="photo-grid">
              {assets.map((asset) => (
                <PhotoCard
                  key={asset.id}
                  asset={asset}
                  selectable
                  checked={selectedSet.has(asset.id)}
                  onToggleCheck={toggleAssetCheck}
                  onSelect={onOpenAsset}
                />
              ))}
            </div>
          )}
        </div>
      </section>
    </div>
  );
}

export function MindMapView(props: MindMapViewProps) {
  return (
    <ReactFlowProvider>
      <MindMapInner {...props} />
    </ReactFlowProvider>
  );
}
