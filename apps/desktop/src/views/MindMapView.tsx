import { useEffect, useMemo, useRef, useState } from 'react';
import {
  Background,
  BackgroundVariant,
  Controls,
  Handle,
  MiniMap,
  Position,
  ReactFlow,
  ReactFlowProvider,
  useReactFlow,
  type Edge,
  type Node,
  type NodeProps,
  type NodeTypes,
} from '@xyflow/react';
import {
  AlertTriangle,
  Camera,
  CheckCircle2,
  ChevronRight,
  Crosshair,
  Edit3,
  Eye,
  EyeOff,
  FolderInput,
  FolderTree,
  HeartHandshake,
  Layers,
  MapPin,
  Maximize2,
  Minimize2,
  Mountain,
  Network,
  Plus,
  RefreshCw,
  Sparkles,
  Tag,
  Trash2,
  Users,
  BookOpen,
} from 'lucide-react';
import { api, buildFaceThumbUrl, buildThumbUrl } from '../api/client';
import type {
  AssetItem,
  KnowledgeGraphNode,
  KnowledgeGraphResponse,
  TaxonomyNode,
} from '../types/api';
import { PhotoCard } from '../components/PhotoCard';

interface MindMapViewProps {
  roots: TaxonomyNode[];
  selectedNodeId: string | null;
  onSelectNode: (nodeId: string) => void;
  assets: AssetItem[];
  triageFilter?: 'all' | 'normal' | 'junk_suspected';
  onCreateChildNode: (parentId: string, name: string) => Promise<void>;
  onRenameNode: (nodeId: string, name: string) => Promise<void>;
  onDeleteNode: (nodeId: string, migrateTo?: string) => Promise<void>;
  onDropAssetToNode: (assetId: string, nodeId: string) => Promise<void>;
  onBatchAssignNode: (assetIds: string[], nodeId: string) => Promise<void>;
  onBatchTriage?: (assetIds: string[], status: 'normal' | 'ignored') => Promise<void>;
  onBatchTrashJunk?: (assetIds: string[]) => Promise<void>;
  onOpenRenameForAssets: (assetIds: string[], nodeId: string | null, scopeLabel: string) => void;
  onOpenAsset: (asset: AssetItem) => void;
}

type BranchTheme =
  | 'root'
  | 'theme-rose'
  | 'theme-sky'
  | 'theme-emerald'
  | 'theme-amber'
  | 'theme-violet';

function detectBranchTheme(
  node: TaxonomyNode,
  inherited?: BranchTheme,
): { theme: BranchTheme; color: string; bgMini: string } {
  if (node.level === 0) {
    return { theme: 'root', color: '#1d1d1f', bgMini: '#1d1d1f' };
  }
  const active: BranchTheme =
    inherited && inherited !== 'root'
      ? inherited
      : (() => {
          const s = `${node.name} ${node.slug} ${node.node_kind}`.toLowerCase();
          if (s.includes('人') || s.includes('people') || s.includes('portrait') || s.includes('宝宝')) {
            return 'theme-rose';
          }
          if (s.includes('地') || s.includes('城') || s.includes('旅') || s.includes('place') || s.includes('location')) {
            return 'theme-sky';
          }
          if (s.includes('风') || s.includes('景') || s.includes('山') || s.includes('海') || s.includes('scenery') || s.includes('landscape')) {
            return 'theme-emerald';
          }
          if (!node.is_system && node.level === 1) {
            return 'theme-violet';
          }
          return 'theme-amber';
        })();

  const palette: Record<BranchTheme, { color: string; bgMini: string }> = {
    root: { color: '#2563eb', bgMini: '#2563eb' },
    'theme-rose': { color: '#f43f5e', bgMini: '#fda4af' },
    'theme-sky': { color: '#0ea5e9', bgMini: '#7dd3fc' },
    'theme-emerald': { color: '#10b981', bgMini: '#6ee7b7' },
    'theme-amber': { color: '#f59e0b', bgMini: '#fcd34d' },
    'theme-violet': { color: '#8b5cf6', bgMini: '#c4b5fd' },
  };
  return { theme: active, ...palette[active] };
}

function renderNodeIcon(node: TaxonomyNode, theme: BranchTheme, color: string) {
  if (node.level === 0) return <Camera size={17} color="#fff" />;
  if (node.level >= 2 && node.cover_asset_ids.length > 0) {
    return <img src={buildThumbUrl(node.cover_asset_ids[0])} alt="" />;
  }
  if (theme === 'theme-rose') return <HeartHandshake size={16} color={color} />;
  if (theme === 'theme-sky') return <MapPin size={16} color={color} />;
  if (theme === 'theme-emerald') return <Mountain size={16} color={color} />;
  if (theme === 'theme-violet') return <Layers size={16} color={color} />;
  return <Sparkles size={16} color={color} />;
}

interface TaxonomyFlowData extends Record<string, unknown> {
  taxNode: TaxonomyNode;
  theme: BranchTheme;
  edgeColor: string;
  bgMini: string;
  isSelected: boolean;
  isCollapsed: boolean;
  visibleChildrenCount: number;
  hiddenDescendantCount: number;
  isNewlyEmerged: boolean;
  onSelect: (id: string) => void;
  onToggleCollapse: (id: string) => void;
  onOpenAdd: (node: TaxonomyNode) => void;
  onOpenRename: (node: TaxonomyNode) => void;
  onOpenDelete: (node: TaxonomyNode) => void;
  onDropAsset: (assetId: string, nodeId: string) => Promise<void>;
}

function TaxonomyMindCard({ data }: NodeProps<Node<TaxonomyFlowData>>) {
  const [dragOver, setDragOver] = useState(false);
  const {
    taxNode,
    theme,
    edgeColor,
    isSelected,
    isCollapsed,
    visibleChildrenCount,
    hiddenDescendantCount,
    isNewlyEmerged,
    onSelect,
    onToggleCollapse,
    onOpenAdd,
    onOpenRename,
    onOpenDelete,
    onDropAsset,
  } = data;

  const isRoot = taxNode.level === 0;
  const isLevel1 = taxNode.level === 1;

  return (
    <div
      className={`mm-node ${theme} ${isSelected ? 'selected' : ''} ${dragOver ? 'drag-over' : ''}`}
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
      {!isRoot && (
        <Handle
          type="target"
          position={Position.Left}
          style={{ background: edgeColor, width: 7, height: 7, border: 'none' }}
        />
      )}
      <Handle
        type="source"
        position={Position.Right}
        style={{ background: edgeColor, width: 7, height: 7, border: 'none', opacity: 0.7 }}
      />

      <div className="mm-node-main">
        <div className="mm-node-icon">{renderNodeIcon(taxNode, theme, edgeColor)}</div>

        <div className="mm-node-info">
          <div className="mm-node-title-row">
            <span className="mm-node-title" title={taxNode.name}>
              {isRoot ? '照片资料库' : taxNode.name}
            </span>
            <span className="mm-count-pill">{taxNode.asset_count}</span>
          </div>

          <div className="mm-sub-row">
            {isRoot ? (
              <span>已识别 {visibleChildrenCount} 个主分类分支</span>
            ) : (
              <span>
                {visibleChildrenCount > 0 ? `${visibleChildrenCount} 个子类` : `${taxNode.asset_count} 张照片`}
              </span>
            )}
            {isNewlyEmerged && !isRoot && <span className="mm-new-badge">新出现</span>}
          </div>
        </div>
      </div>

      {/* 一级大类额外显示最多3张精选缩略图预览 */}
      {isLevel1 && taxNode.cover_asset_ids.length > 0 && (
        <div className="mm-node-thumbs">
          {taxNode.cover_asset_ids.slice(0, 3).map((aid) => (
            <img key={aid} className="mm-node-thumb" src={buildThumbUrl(aid)} alt="" />
          ))}
        </div>
      )}

      {/* 悬停/选中时展开节点操作栏，平时保持清爽卡片界面 */}
      <div className="mm-hover-actions">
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
              title="重命名分类"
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
              title="安全删除分类"
            >
              <Trash2 size={10} />
              删除
            </button>
          </>
        )}
      </div>

      {/* 节点独立收起 / 展开按钮（XMind 风格右边缘胶囊） */}
      {visibleChildrenCount > 0 && (
        <button
          type="button"
          className={`mm-collapse-btn ${isCollapsed ? 'collapsed' : ''}`}
          title={isCollapsed ? `点击展开 ${hiddenDescendantCount} 个子分类` : '点击收起该分支'}
          onClick={(e) => {
            e.stopPropagation();
            onToggleCollapse(taxNode.id);
          }}
        >
          {isCollapsed ? `+${hiddenDescendantCount}` : '−'}
        </button>
      )}
    </div>
  );
}

interface KnowledgeGraphFlowData {
  kgNode: KnowledgeGraphNode;
  isSelected: boolean;
  isDimmed: boolean;
  onSelect: (node: KnowledgeGraphNode) => void;
  [key: string]: unknown;
}

const KG_KIND_META: Record<
  KnowledgeGraphNode['kind'],
  { label: string; bg: string; color: string }
> = {
  hub: { label: '核心图库', bg: '#eff6ff', color: '#0071e3' },
  category: { label: '场景大类', bg: '#eef2ff', color: '#4338ca' },
  person: { label: '人物实体', bg: '#fff1f2', color: '#be123c' },
  city: { label: '城市足迹', bg: '#ecfdf5', color: '#047857' },
  tag: { label: '语义标签', bg: '#fffbeb', color: '#b45309' },
  album: { label: '专题图集', bg: '#f5f3ff', color: '#6d28d9' },
};

function KgKindGlyph({ kind }: { kind: KnowledgeGraphNode['kind'] }) {
  if (kind === 'hub') return <Sparkles size={16} color="#ffffff" />;
  if (kind === 'person') return <Users size={15} color="#be123c" />;
  if (kind === 'city') return <MapPin size={15} color="#047857" />;
  if (kind === 'tag') return <Tag size={15} color="#b45309" />;
  if (kind === 'album') return <BookOpen size={15} color="#6d28d9" />;
  return <Layers size={15} color="#4338ca" />;
}

function KnowledgeEntityCard({ data }: NodeProps<Node<KnowledgeGraphFlowData>>) {
  const { kgNode, isSelected, isDimmed, onSelect } = data;
  const meta = KG_KIND_META[kgNode.kind];
  const isHub = kgNode.kind === 'hub';

  return (
    <div
      className={`kg-node ${isHub ? 'kind-hub' : ''} ${isSelected ? 'selected' : ''} ${
        isDimmed ? 'dimmed' : ''
      }`}
      onClick={(e) => {
        e.stopPropagation();
        onSelect(kgNode);
      }}
    >
      <Handle
        type="target"
        position={Position.Left}
        style={{ opacity: 0, left: '50%', top: '50%', pointerEvents: 'none' }}
      />
      <Handle
        type="source"
        position={Position.Right}
        style={{ opacity: 0, left: '50%', top: '50%', pointerEvents: 'none' }}
      />

      {kgNode.cover_face_id ? (
        <img
          src={buildFaceThumbUrl(kgNode.cover_face_id)}
          alt={kgNode.label}
          className="kg-node-avatar"
        />
      ) : kgNode.cover_asset_id ? (
        <img
          src={buildThumbUrl(kgNode.cover_asset_id)}
          alt={kgNode.label}
          className="kg-node-avatar"
          style={{ borderRadius: 10 }}
        />
      ) : (
        <span
          style={{
            width: 32,
            height: 32,
            borderRadius: isHub ? 10 : 999,
            background: isHub ? 'rgba(255,255,255,0.18)' : meta.bg,
            display: 'inline-flex',
            alignItems: 'center',
            justifyContent: 'center',
            flexShrink: 0,
          }}
        >
          <KgKindGlyph kind={kgNode.kind} />
        </span>
      )}

      <div style={{ minWidth: 0, flex: 1 }}>
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            gap: 6,
            marginBottom: 2,
          }}
        >
          <span
            className="kg-kind-pill"
            style={{
              background: isHub ? 'rgba(255,255,255,0.2)' : meta.bg,
              color: isHub ? '#ffffff' : meta.color,
            }}
          >
            {meta.label}
          </span>
          <span
            style={{
              fontSize: 10.5,
              fontWeight: 700,
              color: isHub ? 'rgba(255,255,255,0.86)' : '#64748b',
            }}
          >
            {kgNode.count} 张
          </span>
        </div>
        <div
          style={{
            fontSize: isHub ? 14 : 12.5,
            fontWeight: 800,
            color: isHub ? '#ffffff' : '#0f172a',
            overflow: 'hidden',
            textOverflow: 'ellipsis',
            whiteSpace: 'nowrap',
          }}
          title={kgNode.label}
        >
          {kgNode.label}
        </div>
        {kgNode.subtitle && (
          <div
            style={{
              fontSize: 10.5,
              color: isHub ? 'rgba(255,255,255,0.75)' : '#64748b',
              overflow: 'hidden',
              textOverflow: 'ellipsis',
              whiteSpace: 'nowrap',
            }}
          >
            {kgNode.subtitle}
          </div>
        )}
      </div>
    </div>
  );
}

const nodeTypes: NodeTypes = {
  taxonomyCard: TaxonomyMindCard as NodeTypes[string],
  knowledgeCard: KnowledgeEntityCard as NodeTypes[string],
};

type KgFilterKind = 'all' | 'person_city' | 'category_tag' | 'album_net';

function layoutKnowledgeGraph(
  graph: KnowledgeGraphResponse | null,
  filterKind: KgFilterKind,
  selectedKgId: string | null,
  onSelectKg: (node: KnowledgeGraphNode) => void,
): { nodes: Node<KnowledgeGraphFlowData>[]; edges: Edge[] } {
  if (!graph || graph.nodes.length === 0) {
    return { nodes: [], edges: [] };
  }

  const allowedKinds = new Set<KnowledgeGraphNode['kind']>(['hub']);
  if (filterKind === 'all') {
    allowedKinds.add('category');
    allowedKinds.add('person');
    allowedKinds.add('city');
    allowedKinds.add('tag');
    allowedKinds.add('album');
  } else if (filterKind === 'person_city') {
    allowedKinds.add('person');
    allowedKinds.add('city');
  } else if (filterKind === 'category_tag') {
    allowedKinds.add('category');
    allowedKinds.add('tag');
  } else {
    allowedKinds.add('album');
    allowedKinds.add('category');
    allowedKinds.add('person');
  }

  const visibleNodes = graph.nodes.filter((n) => allowedKinds.has(n.kind));
  const visibleIdSet = new Set(visibleNodes.map((n) => n.id));
  const visibleEdges = graph.edges.filter(
    (e) => visibleIdSet.has(e.source) && visibleIdSet.has(e.target),
  );

  // Connected set for interactive highlight when a node is selected
  const connectedIds = new Set<string>();
  const connectedEdgeIds = new Set<string>();
  if (selectedKgId) {
    connectedIds.add(selectedKgId);
    for (const e of visibleEdges) {
      if (e.source === selectedKgId || e.target === selectedKgId) {
        connectedEdgeIds.add(e.id);
        connectedIds.add(e.source);
        connectedIds.add(e.target);
      }
    }
  }

  const cx = 820;
  const cy = 440;
  const posById = new Map<string, { x: number; y: number }>();

  const byKind: Record<KnowledgeGraphNode['kind'], KnowledgeGraphNode[]> = {
    hub: [],
    category: [],
    person: [],
    city: [],
    tag: [],
    album: [],
  };
  for (const n of visibleNodes) {
    byKind[n.kind].push(n);
  }

  for (const hub of byKind.hub) {
    posById.set(hub.id, { x: cx - 105, y: cy - 36 });
  }

  // Top arc: category (1 row when <= 4, 2 staggered rows when > 4)
  const cats = byKind.category;
  cats.forEach((n, idx) => {
    const colCount = cats.length <= 4 ? cats.length : Math.ceil(cats.length / 2);
    const row = Math.floor(idx / Math.max(1, colCount));
    const col = idx % Math.max(1, colCount);
    const frac = colCount <= 1 ? 0.5 : col / (colCount - 1);
    const span = colCount <= 2 ? 380 : 840;
    const x = cx - 95 - span / 2 + frac * span;
    const arch = Math.sin(frac * Math.PI) * 28;
    const y = (row === 0 ? cy - 250 : cy - 350) - arch;
    posById.set(n.id, { x, y });
  });

  // Left wing: person (1 column when <= 4, 2 staggered vertical columns when > 4)
  const people = byKind.person;
  people.forEach((n, idx) => {
    const perCol = people.length <= 4 ? people.length : Math.ceil(people.length / 2);
    const col = Math.floor(idx / Math.max(1, perCol));
    const row = idx % Math.max(1, perCol);
    const frac = perCol <= 1 ? 0.5 : row / (perCol - 1);
    const ySpan = perCol <= 2 ? 150 : 300;
    const y = cy - 34 - ySpan / 2 + frac * ySpan;
    const x = col === 0 ? cx - 445 : cx - 680;
    posById.set(n.id, { x, y });
  });

  // Right wing: city (1 column when <= 4, 2 staggered vertical columns when > 4)
  const cities = byKind.city;
  cities.forEach((n, idx) => {
    const perCol = cities.length <= 4 ? cities.length : Math.ceil(cities.length / 2);
    const col = Math.floor(idx / Math.max(1, perCol));
    const row = idx % Math.max(1, perCol);
    const frac = perCol <= 1 ? 0.5 : row / (perCol - 1);
    const ySpan = perCol <= 2 ? 150 : 300;
    const y = cy - 34 - ySpan / 2 + frac * ySpan;
    const x = col === 0 ? cx + 260 : cx + 495;
    posById.set(n.id, { x, y });
  });

  // Bottom-left band: tag (1 row when <= 4, 2 staggered rows when > 4)
  const tags = byKind.tag;
  tags.forEach((n, idx) => {
    const colCount = tags.length <= 4 ? tags.length : Math.ceil(tags.length / 2);
    const row = Math.floor(idx / Math.max(1, colCount));
    const col = idx % Math.max(1, colCount);
    const frac = colCount <= 1 ? 0.5 : col / (colCount - 1);
    const span = colCount <= 2 ? 240 : 470;
    const x = cx - 410 - span / 2 + frac * span;
    const y = row === 0 ? cy + 220 : cy + 315;
    posById.set(n.id, { x, y });
  });

  // Bottom-right band: album (1 row when <= 4, 2 staggered rows when > 4)
  const albums = byKind.album;
  albums.forEach((n, idx) => {
    const colCount = albums.length <= 4 ? albums.length : Math.ceil(albums.length / 2);
    const row = Math.floor(idx / Math.max(1, colCount));
    const col = idx % Math.max(1, colCount);
    const frac = colCount <= 1 ? 0.5 : col / (colCount - 1);
    const span = colCount <= 2 ? 240 : 470;
    const x = cx + 230 - span / 2 + frac * span;
    const y = row === 0 ? cy + 220 : cy + 315;
    posById.set(n.id, { x, y });
  });

  const flowNodes: Node<KnowledgeGraphFlowData>[] = visibleNodes.map((n) => ({
    id: n.id,
    type: 'knowledgeCard',
    position: posById.get(n.id) ?? { x: cx, y: cy },
    data: {
      kgNode: n,
      isSelected: n.id === selectedKgId,
      isDimmed: Boolean(selectedKgId && !connectedIds.has(n.id)),
      onSelect: onSelectKg,
    },
  }));

  const hubIds = new Set(byKind.hub.map((h) => h.id));
  const flowEdges: Edge[] = visibleEdges.map((e) => {
    const isFromHub = hubIds.has(e.source);
    const active = selectedKgId ? connectedEdgeIds.has(e.id) : false;
    const dimmed = Boolean(selectedKgId && !active);
    const color = active ? '#0071e3' : isFromHub ? '#93c5fd' : '#cbd5e1';
    return {
      id: e.id,
      source: e.source,
      target: e.target,
      type: 'default',
      animated: active,
      label: active || !isFromHub ? `${e.relation} · ${e.weight}` : undefined,
      labelStyle: {
        fontSize: 10.5,
        fontWeight: 700,
        fill: active ? '#0051a8' : '#475569',
      },
      labelBgStyle: {
        fill: '#ffffff',
        fillOpacity: 0.92,
      },
      labelBgPadding: [6, 3] as [number, number],
      labelBgBorderRadius: 6,
      style: {
        stroke: color,
        strokeWidth: active ? 2.6 : Math.min(2.4, 1.1 + e.weight * 0.14),
        opacity: dimmed ? 0.15 : 0.88,
      },
    };
  });

  return { nodes: flowNodes, edges: flowEdges };
}

function filterTreeByPresence(nodes: TaxonomyNode[], onlyPopulated: boolean): TaxonomyNode[] {
  const out: TaxonomyNode[] = [];
  for (const node of nodes) {
    const filteredChildren = filterTreeByPresence(node.children, onlyPopulated);
    if (!onlyPopulated) {
      out.push({ ...node, children: filteredChildren });
      continue;
    }
    const keep =
      node.level === 0 ||
      node.asset_count > 0 ||
      !node.is_system ||
      filteredChildren.length > 0;
    if (keep) {
      out.push({ ...node, children: filteredChildren });
    }
  }
  return out;
}

function countAllDescendants(node: TaxonomyNode): number {
  let sum = 0;
  for (const child of node.children) {
    sum += 1 + countAllDescendants(child);
  }
  return sum;
}

function layoutMindMap(
  visibleRoots: TaxonomyNode[],
  collapsedIds: Set<string>,
  selectedNodeId: string | null,
  newNodeIds: Set<string>,
  handlers: {
    onSelect: (id: string) => void;
    onToggleCollapse: (id: string) => void;
    onOpenAdd: (node: TaxonomyNode) => void;
    onOpenRename: (node: TaxonomyNode) => void;
    onOpenDelete: (node: TaxonomyNode) => void;
    onDropAsset: (assetId: string, nodeId: string) => Promise<void>;
  },
): { nodes: Node<TaxonomyFlowData>[]; edges: Edge[] } {
  const flowNodes: Node<TaxonomyFlowData>[] = [];
  const flowEdges: Edge[] = [];
  const xStep = 310;
  const yUnit = 108;
  let nextLeafY = 0;

  function place(node: TaxonomyNode, depth: number, inheritedTheme?: BranchTheme): number {
    const { theme, color, bgMini } = detectBranchTheme(node, inheritedTheme);
    const isCollapsed = collapsedIds.has(node.id);
    const shownChildren = isCollapsed ? [] : node.children;

    let centerY: number;
    if (shownChildren.length === 0) {
      centerY = nextLeafY;
      // 保留合理纵向留白，有缩略图的一级大类多给一点呼吸空间
      nextLeafY += node.level === 1 && node.cover_asset_ids.length > 0 ? 156 : yUnit;
    } else {
      const childYs = shownChildren.map((child) => place(child, depth + 1, theme));
      centerY = (childYs[0] + childYs[childYs.length - 1]) / 2;
    }

    flowNodes.push({
      id: node.id,
      type: 'taxonomyCard',
      position: { x: depth * xStep + 36, y: centerY + 76 },
      data: {
        taxNode: node,
        theme,
        edgeColor: color,
        bgMini,
        isSelected: node.id === selectedNodeId,
        isCollapsed,
        visibleChildrenCount: node.children.length,
        hiddenDescendantCount: countAllDescendants(node),
        isNewlyEmerged: newNodeIds.has(node.id),
        onSelect: handlers.onSelect,
        onToggleCollapse: handlers.onToggleCollapse,
        onOpenAdd: handlers.onOpenAdd,
        onOpenRename: handlers.onOpenRename,
        onOpenDelete: handlers.onOpenDelete,
        onDropAsset: handlers.onDropAsset,
      },
    });

    for (const child of shownChildren) {
      const childTheme = detectBranchTheme(child, theme);
      flowEdges.push({
        id: `${node.id}->${child.id}`,
        source: node.id,
        target: child.id,
        type: 'default',
        style: {
          stroke: childTheme.color,
          strokeWidth: node.level === 0 ? 2.6 : 1.9,
          opacity: 0.72,
        },
      });
    }
    return centerY;
  }

  for (const root of visibleRoots) {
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

function buildBreadcrumb(roots: TaxonomyNode[], targetId: string | null): string[] {
  if (!targetId) return ['全部照片'];
  function dfs(list: TaxonomyNode[], path: string[]): string[] | null {
    for (const n of list) {
      const next = [...path, n.level === 0 ? '照片资料库' : n.name];
      if (n.id === targetId) return next;
      const res = dfs(n.children, next);
      if (res) return res;
    }
    return null;
  }
  return dfs(roots, []) || ['照片资料库'];
}

function flattenNodes(
  roots: TaxonomyNode[],
  excludeSubtreeId?: string,
): Array<{ id: string; label: string }> {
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

function collectNodeIds(nodes: TaxonomyNode[], out: Set<string>) {
  for (const n of nodes) {
    out.add(n.id);
    collectNodeIds(n.children, out);
  }
}

function MindMapInner({
  roots,
  selectedNodeId,
  onSelectNode,
  assets,
  triageFilter = 'all',
  onCreateChildNode,
  onRenameNode,
  onDeleteNode,
  onDropAssetToNode,
  onBatchAssignNode,
  onBatchTriage,
  onBatchTrashJunk,
  onOpenRenameForAssets,
  onOpenAsset,
}: MindMapViewProps) {
  const { fitView } = useReactFlow();
  const [canvasMode, setCanvasMode] = useState<'mindmap' | 'graph'>('graph');
  const [onlyPopulated, setOnlyPopulated] = useState(true);
  const [collapsedIds, setCollapsedIds] = useState<Set<string>>(() => new Set());
  const [newNodeIds, setNewNodeIds] = useState<Set<string>>(() => new Set());
  const seenIdsRef = useRef<Set<string> | null>(null);
  const hasAutoCollapsedRef = useRef(false);

  const [kgData, setKgData] = useState<KnowledgeGraphResponse | null>(null);
  const [kgLoading, setKgLoading] = useState(false);
  const [kgFilter, setKgFilter] = useState<KgFilterKind>('all');
  const [selectedKgNode, setSelectedKgNode] = useState<KnowledgeGraphNode | null>(null);
  const [kgAssets, setKgAssets] = useState<AssetItem[]>([]);
  const [kgAssetsLoading, setKgAssetsLoading] = useState(false);

  const [addingParent, setAddingParent] = useState<TaxonomyNode | null>(null);
  const [newNodeName, setNewNodeName] = useState('');
  const [renamingNode, setRenamingNode] = useState<TaxonomyNode | null>(null);
  const [renameText, setRenameText] = useState('');
  const [deletingNode, setDeletingNode] = useState<TaxonomyNode | null>(null);
  const [migrateToId, setMigrateToId] = useState<string>('');
  const [busyAction, setBusyAction] = useState(false);

  const [selectedAssetIds, setSelectedAssetIds] = useState<string[]>([]);
  const [batchTargetNodeId, setBatchTargetNodeId] = useState<string>('');

  const visibleRoots = useMemo(
    () => filterTreeByPresence(roots, onlyPopulated),
    [roots, onlyPopulated],
  );

  // 自动感知新识别或新出现的子类元素，打上「新出现」标记
  useEffect(() => {
    const currentVisible = new Set<string>();
    collectNodeIds(visibleRoots, currentVisible);
    if (currentVisible.size === 0) return;
    if (seenIdsRef.current === null) {
      seenIdsRef.current = currentVisible;
      return;
    }
    const added: string[] = [];
    for (const id of currentVisible) {
      if (!seenIdsRef.current.has(id)) {
        added.push(id);
        seenIdsRef.current.add(id);
      }
    }
    if (added.length > 0) {
      setNewNodeIds((prev) => {
        const next = new Set(prev);
        for (const id of added) next.add(id);
        return next;
      });
    }
  }, [visibleRoots]);

  useEffect(() => {
    if (hasAutoCollapsedRef.current) return;
    const branchIds = new Set<string>();
    for (const r of visibleRoots) {
      for (const cat of r.children) {
        if (cat.children.length > 0) branchIds.add(cat.id);
      }
    }
    if (branchIds.size > 0) {
      hasAutoCollapsedRef.current = true;
      setCollapsedIds(branchIds);
    }
  }, [visibleRoots]);

  const loadKnowledgeGraph = async () => {
    setKgLoading(true);
    try {
      const res = await api.getKnowledgeGraph(8);
      setKgData(res);
    } finally {
      setKgLoading(false);
    }
  };

  useEffect(() => {
    if (canvasMode === 'graph' && !kgData && !kgLoading) {
      void loadKnowledgeGraph();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [canvasMode]);

  const handleSelectKgNode = async (kgNode: KnowledgeGraphNode) => {
    const next = selectedKgNode?.id === kgNode.id ? null : kgNode;
    setSelectedKgNode(next);
    setSelectedAssetIds([]);
    if (!next || next.kind === 'hub') {
      setKgAssets([]);
      return;
    }
    setKgAssetsLoading(true);
    try {
      const flt = next.filter || {};
      const res = await api.listAssets({
        node_id: flt.node_id,
        person_id: flt.person_id,
        city: flt.city,
        tags: flt.tag,
        album_id: flt.album_id,
        limit: 120,
      });
      setKgAssets(res.items);
    } finally {
      setKgAssetsLoading(false);
    }
  };

  const activeNode = useMemo(() => findNode(roots, selectedNodeId), [roots, selectedNodeId]);
  const breadcrumb = useMemo(
    () => buildBreadcrumb(roots, selectedNodeId),
    [roots, selectedNodeId],
  );
  const allFlatNodes = useMemo(() => flattenNodes(roots), [roots]);

  useEffect(() => {
    setSelectedAssetIds([]);
  }, [selectedNodeId, canvasMode]);

  useEffect(() => {
    if (!batchTargetNodeId && allFlatNodes.length > 0) {
      setBatchTargetNodeId(allFlatNodes[0].id);
    }
  }, [allFlatNodes, batchTargetNodeId]);

  const handleToggleCollapse = (id: string) => {
    setCollapsedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) {
        next.delete(id);
      } else {
        next.add(id);
      }
      return next;
    });
    setTimeout(() => void fitView({ padding: 0.18, duration: 220 }), 40);
  };

  const handleExpandAll = () => {
    setCollapsedIds(new Set());
    setTimeout(() => void fitView({ padding: 0.16, duration: 240 }), 50);
  };

  const handleCollapseBranches = () => {
    const branchIds = new Set<string>();
    for (const r of visibleRoots) {
      for (const cat of r.children) {
        if (cat.children.length > 0) branchIds.add(cat.id);
      }
    }
    setCollapsedIds(branchIds);
    setTimeout(() => void fitView({ padding: 0.2, duration: 240 }), 50);
  };

  const { nodes, edges } = useMemo(
    () =>
      layoutMindMap(visibleRoots, collapsedIds, selectedNodeId, newNodeIds, {
        onSelect: onSelectNode,
        onToggleCollapse: handleToggleCollapse,
        onOpenAdd: setAddingParent,
        onOpenRename: (n) => {
          setRenamingNode(n);
          setRenameText(n.name);
        },
        onOpenDelete: (n) => {
          setDeletingNode(n);
          setMigrateToId(n.parent_id || roots[0]?.id || '');
        },
        onDropAsset: onDropAssetToNode,
      }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [visibleRoots, collapsedIds, selectedNodeId, newNodeIds, onSelectNode, onDropAssetToNode],
  );

  const kgFlow = useMemo(
    () =>
      layoutKnowledgeGraph(kgData, kgFilter, selectedKgNode?.id ?? null, (n) => {
        void handleSelectKgNode(n);
      }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [kgData, kgFilter, selectedKgNode],
  );

  const flowNodes: Node[] = canvasMode === 'mindmap' ? nodes : kgFlow.nodes;
  const flowEdges = canvasMode === 'mindmap' ? edges : kgFlow.edges;
  const displayedAssets =
    canvasMode === 'graph' && selectedKgNode && selectedKgNode.kind !== 'hub'
      ? kgAssets
      : assets;

  // 当节点数量或视图模式变化时平稳居中适配画布
  const prevViewSigRef = useRef(`${canvasMode}:${flowNodes.length}:${kgFilter}`);
  useEffect(() => {
    const sig = `${canvasMode}:${flowNodes.length}:${kgFilter}`;
    if (prevViewSigRef.current !== sig) {
      prevViewSigRef.current = sig;
      setTimeout(() => void fitView({ padding: 0.16, duration: 250 }), 60);
    }
  }, [canvasMode, flowNodes.length, kgFilter, fitView]);

  const handleSubmitAdd = async () => {
    if (!addingParent || !newNodeName.trim()) return;
    setBusyAction(true);
    try {
      await onCreateChildNode(addingParent.id, newNodeName.trim());
      setCollapsedIds((prev) => {
        const next = new Set(prev);
        next.delete(addingParent.id);
        return next;
      });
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
    if (selectedAssetIds.length === displayedAssets.length) {
      setSelectedAssetIds([]);
    } else {
      setSelectedAssetIds(displayedAssets.map((a) => a.id));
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
          <div className="mindmap-toolbar-group" style={{ flexWrap: 'wrap' }}>
            {/* 分类脑图 / 知识图谱 导航切换 */}
            <div
              style={{
                display: 'inline-flex',
                background: '#f1f5f9',
                borderRadius: 9,
                padding: 2,
                gap: 2,
                marginRight: 4,
              }}
            >
              <button
                type="button"
                className={`btn ${canvasMode === 'mindmap' ? 'btn-primary' : ''}`}
                style={{
                  height: 28,
                  fontSize: 12,
                  padding: '0 10px',
                  border: 'none',
                  background: canvasMode === 'mindmap' ? undefined : 'transparent',
                }}
                onClick={() => setCanvasMode('mindmap')}
              >
                <FolderTree size={13} />
                分类脑图
              </button>
              <button
                type="button"
                className={`btn ${canvasMode === 'graph' ? 'btn-primary' : ''}`}
                style={{
                  height: 28,
                  fontSize: 12,
                  padding: '0 10px',
                  border: 'none',
                  background: canvasMode === 'graph' ? undefined : 'transparent',
                }}
                onClick={() => setCanvasMode('graph')}
              >
                <Network size={13} />
                知识图谱
              </button>
            </div>

            {canvasMode === 'mindmap' ? (
              <>
                <button
                  type="button"
                  className="btn"
                  style={{ height: 30, fontSize: 12 }}
                  onClick={() => void fitView({ padding: 0.18, duration: 250 })}
                >
                  <Crosshair size={13} />
                  适应居中
                </button>
                <button
                  type="button"
                  className="btn"
                  style={{ height: 30, fontSize: 12 }}
                  onClick={handleExpandAll}
                >
                  <Maximize2 size={13} />
                  全部展开
                </button>
                <button
                  type="button"
                  className="btn"
                  style={{ height: 30, fontSize: 12 }}
                  onClick={handleCollapseBranches}
                >
                  <Minimize2 size={13} />
                  收起分支
                </button>
                <button
                  type="button"
                  className={`btn ${onlyPopulated ? 'btn-primary' : ''}`}
                  style={{ height: 30, fontSize: 12 }}
                  onClick={() => setOnlyPopulated((v) => !v)}
                  title="切换是否隐藏照片数为0的系统空白分类"
                >
                  {onlyPopulated ? <Eye size={13} /> : <EyeOff size={13} />}
                  {onlyPopulated ? '仅显已出现元素' : '正显示全部空预设'}
                </button>
                {roots[0] && (
                  <button
                    type="button"
                    className="btn"
                    style={{ height: 30, fontSize: 12 }}
                    onClick={() => setAddingParent(roots[0])}
                  >
                    <Plus size={13} />
                    新增大类
                  </button>
                )}
              </>
            ) : (
              <>
                {(
                  [
                    { key: 'all', label: '全部关系' },
                    { key: 'person_city', label: '人物 ↔ 城市' },
                    { key: 'category_tag', label: '分类 ↔ 标签' },
                    { key: 'album_net', label: '图集网络' },
                  ] as const
                ).map((tab) => (
                  <button
                    key={tab.key}
                    type="button"
                    className={`btn ${kgFilter === tab.key ? 'btn-primary' : ''}`}
                    style={{ height: 30, fontSize: 12 }}
                    onClick={() => {
                      setKgFilter(tab.key);
                      setSelectedKgNode(null);
                    }}
                  >
                    {tab.label}
                  </button>
                ))}
                <button
                  type="button"
                  className="btn"
                  style={{ height: 30, fontSize: 12 }}
                  onClick={() => void fitView({ padding: 0.16, duration: 250 })}
                >
                  <Crosshair size={13} />
                  自适应居中
                </button>
                <button
                  type="button"
                  className="btn"
                  style={{ height: 30, fontSize: 12 }}
                  disabled={kgLoading}
                  onClick={() => void loadKnowledgeGraph()}
                >
                  <RefreshCw size={13} />
                  {kgLoading ? '刷新中...' : '刷新图谱'}
                </button>
              </>
            )}
          </div>

          <div className="mindmap-tip">
            {canvasMode === 'mindmap'
              ? '点击「+N / −」逐级展开 · 拖拽照片即可归类'
              : '点击图谱节点高亮关系链路并筛选右侧照片'}
          </div>
        </div>

        <div className="mindmap-stage">
          <ReactFlow
            nodes={flowNodes}
            edges={flowEdges}
            nodeTypes={nodeTypes}
            fitView
            fitViewOptions={{ padding: 0.16 }}
            nodesDraggable={false}
            onPaneClick={() => {
              if (canvasMode === 'graph') setSelectedKgNode(null);
            }}
            proOptions={{ hideAttribution: true }}
          >
            <Background variant={BackgroundVariant.Dots} gap={20} size={1.2} color="#cbd5e1" />
            <MiniMap
              zoomable
              pannable
              nodeColor={(n) => {
                if (n.type === 'knowledgeCard') {
                  const kind = (n.data as KnowledgeGraphFlowData)?.kgNode?.kind;
                  return kind ? KG_KIND_META[kind].color : '#64748b';
                }
                return String((n.data as TaxonomyFlowData)?.bgMini || '#94a3b8');
              }}
              style={{
                background: 'rgba(255,255,255,0.88)',
                borderRadius: 10,
                border: '1px solid #e2e8f0',
                width: 150,
                height: 98,
              }}
            />
            <Controls showInteractive={false} />
          </ReactFlow>

          {canvasMode === 'mindmap' && onlyPopulated && flowNodes.length <= 1 && (
            <div className="mm-empty-guide">
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 6, fontWeight: 700, fontSize: 13.5, color: '#0f172a' }}>
                <FolderTree size={16} color="#2563eb" />
                <span>当前暂无已归类的子类，脑图保持极简清爽模式</span>
              </div>
              <div style={{ fontSize: 12, color: '#475569', lineHeight: 1.55 }}>
                导入文件夹并完成智能识别后，系统会在发现「人像 / 旅行 / 美食 / 风景 / 新元素」时自动在画布上点亮对应分支；你也可以手动点击上方「新增大类」或切换显示全部预设。
              </div>
            </div>
          )}
        </div>

        {/* 新增子类弹窗 */}
        {addingParent && (
          <div
            className="modal-backdrop"
            style={{ position: 'absolute', background: 'rgba(11, 28, 48, 0.42)' }}
            onClick={() => setAddingParent(null)}
          >
            <div
              className="modal-dialog"
              onClick={(e) => e.stopPropagation()}
              style={{ width: 360, padding: 20, gap: 12 }}
            >
              <strong style={{ fontSize: 14.5 }}>
                在「{addingParent.level === 0 ? '照片资料库' : addingParent.name}」下新建子分类
              </strong>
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
            style={{ position: 'absolute', background: 'rgba(11, 28, 48, 0.42)' }}
            onClick={() => setRenamingNode(null)}
          >
            <div
              className="modal-dialog"
              onClick={(e) => e.stopPropagation()}
              style={{ width: 360, padding: 20, gap: 12 }}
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
            style={{ position: 'absolute', background: 'rgba(11, 28, 48, 0.46)' }}
            onClick={() => setDeletingNode(null)}
          >
            <div
              className="modal-dialog"
              onClick={(e) => e.stopPropagation()}
              style={{ width: 410, padding: 20, gap: 12 }}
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
                    当前该分类及 {countAllDescendants(deletingNode)} 个子分类共包含{' '}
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

      {/* 右侧检查器：面包屑路径 + 多选批量重命名 / 批量改类 */}
      <section className="mindmap-inspector">
        <div className="inspector-header">
          <div style={{ display: 'flex', alignItems: 'center', gap: 4, fontSize: 11.5, color: '#64748b', flexWrap: 'wrap' }}>
            {(canvasMode === 'graph'
              ? [
                  '知识图谱',
                  ...(selectedKgNode && selectedKgNode.kind !== 'hub'
                    ? [KG_KIND_META[selectedKgNode.kind].label, selectedKgNode.label]
                    : ['全景关联视图']),
                ]
              : breadcrumb
            ).map((seg, idx, arr) => (
              <span key={`${seg}-${idx}`} style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
                {idx > 0 && <ChevronRight size={12} />}
                <span style={idx === arr.length - 1 ? { color: '#2563eb', fontWeight: 700 } : undefined}>
                  {seg}
                </span>
              </span>
            ))}
          </div>

          <div className="inspector-title-row">
            <div>
              <div style={{ fontSize: 15.5, fontWeight: 800 }}>
                {canvasMode === 'graph'
                  ? selectedKgNode && selectedKgNode.kind !== 'hub'
                    ? selectedKgNode.label
                    : `图谱关联写真（${kgData?.nodes.length ?? 0} 实体 · ${kgData?.edges.length ?? 0} 关系）`
                  : activeNode
                    ? activeNode.level === 0
                      ? '全部已扫描照片'
                      : activeNode.name
                    : '全部照片'}
              </div>
              <div style={{ fontSize: 12, color: '#64748b', marginTop: 2 }}>
                {kgAssetsLoading
                  ? '正在加载关联照片...'
                  : `共 ${displayedAssets.length} 张 · ${
                      canvasMode === 'graph'
                        ? '点击左侧图谱节点可切换关系子集'
                        : '可拖拽或批量勾选调整分类'
                    }`}
              </div>
            </div>
            <div style={{ display: 'flex', gap: 6 }}>
              {displayedAssets.length > 0 && (
                <button
                  type="button"
                  className="btn btn-primary"
                  style={{ height: 30, fontSize: 11.5, padding: '0 10px' }}
                  onClick={() =>
                    onOpenRenameForAssets(
                      selectedAssetIds.length > 0
                        ? selectedAssetIds
                        : canvasMode === 'graph' && selectedKgNode && selectedKgNode.kind !== 'hub'
                          ? displayedAssets.map((a) => a.id)
                          : [],
                      canvasMode === 'mindmap' ? activeNode?.id ?? null : selectedKgNode?.filter?.node_id ?? null,
                      selectedAssetIds.length > 0
                        ? `已勾选项 (${selectedAssetIds.length} 张)`
                        : canvasMode === 'graph' && selectedKgNode && selectedKgNode.kind !== 'hub'
                          ? `知识节点「${selectedKgNode.label}」(${displayedAssets.length} 张)`
                          : `「${activeNode?.name || '全部照片'}」(${displayedAssets.length} 张)`,
                    )
                  }
                >
                  <Tag size={13} />
                  {selectedAssetIds.length > 0
                    ? `重命名 (${selectedAssetIds.length})`
                    : '规则重命名'}
                </button>
              )}
              {canvasMode === 'mindmap' && activeNode && (
                <button
                  type="button"
                  className="btn"
                  style={{ height: 30, fontSize: 11.5, padding: '0 10px' }}
                  onClick={() => setAddingParent(activeNode)}
                >
                  <Plus size={13} />
                  加子类
                </button>
              )}
            </div>
          </div>

          {displayedAssets.length > 0 && (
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
                  checked={selectedAssetIds.length > 0 && selectedAssetIds.length === displayedAssets.length}
                  onChange={toggleSelectAll}
                />
                <span>
                  {selectedAssetIds.length > 0 ? `已选 ${selectedAssetIds.length} 张` : '全选本节点照片'}
                </span>
              </label>

              {selectedAssetIds.length > 0 && (
                <div style={{ display: 'flex', alignItems: 'center', gap: 5, flexWrap: 'wrap' }}>
                  {(triageFilter === 'junk_suspected' ||
                    displayedAssets.some((a) => selectedSet.has(a.id) && a.triage_status === 'junk_suspected')) && (
                    <>
                      {onBatchTriage && (
                        <button
                          type="button"
                          className="btn btn-primary"
                          style={{ height: 28, fontSize: 11.5, padding: '0 8px' }}
                          onClick={async () => {
                            await onBatchTriage(selectedAssetIds, 'normal');
                            setSelectedAssetIds([]);
                          }}
                        >
                          <CheckCircle2 size={12} />
                          恢复正常
                        </button>
                      )}
                      {onBatchTrashJunk && (
                        <button
                          type="button"
                          className="btn btn-danger"
                          style={{ height: 28, fontSize: 11.5, padding: '0 8px' }}
                          onClick={async () => {
                            await onBatchTrashJunk(selectedAssetIds);
                            setSelectedAssetIds([]);
                          }}
                        >
                          <Trash2 size={12} />
                          移入回收站
                        </button>
                      )}
                    </>
                  )}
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
          {displayedAssets.length === 0 ? (
            <div className="empty-state">
              <div style={{ fontWeight: 600 }}>
                {canvasMode === 'graph' && selectedKgNode
                  ? `「${selectedKgNode.label}」下暂无可展示照片`
                  : '该分类节点下暂无照片'}
              </div>
              <div style={{ fontSize: 12 }}>
                {canvasMode === 'graph'
                  ? '可点击图谱中的其他人物、城市、标签或图集节点查看关联照片。'
                  : '可先点击顶部「添加文件夹」扫描照片，或从其他节点把照片拖拽到左侧节点卡片中。'}
              </div>
            </div>
          ) : (
            <div className="photo-grid">
              {displayedAssets.map((asset) => (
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
