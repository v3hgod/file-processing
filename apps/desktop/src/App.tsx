import { useCallback, useEffect, useRef, useState } from 'react';
import { api, initApiConnection, subscribeEvents } from './api/client';
import { DonateModal } from './components/DonateModal';
import { PhotoModal } from './components/PhotoModal';
import { RenameModal } from './components/RenameModal';
import { SearchBar } from './components/SearchBar';
import { Sidebar } from './components/Sidebar';
import { UpdateModal } from './components/UpdateModal';
import type {
  ActiveView,
  AiStatus,
  AlbumItem,
  AssetItem,
  MediaSource,
  PersonItem,
  PlaceStat,
  ScanStatus,
  SystemOverview,
  TaxonomyNode,
  TimelineGroup,
  UpdateCheckResult,
  UpdateDownloadState,
  VlmConfig,
} from './types/api';
import { AlbumsView } from './views/AlbumsView';
import { DedupView } from './views/DedupView';
import { HomeView } from './views/HomeView';
import { MindMapView } from './views/MindMapView';
import { OrganizeView } from './views/OrganizeView';
import { PeopleView, PlacesView } from './views/PeoplePlacesViews';
import { TimelineView } from './views/TimelineView';

interface RenameModalState {
  open: boolean;
  assetIds?: string[];
  nodeId?: string | null;
  albumId?: string | null;
  scopeLabel: string;
}

export function App() {
  const [ready, setReady] = useState(false);
  const [sidecarBanner, setSidecarBanner] = useState<string | null>(null);
  const [activeView, setActiveView] = useState<ActiveView>('home');

  const [query, setQuery] = useState('');
  const [triageFilter, setTriageFilter] = useState<'all' | 'normal' | 'junk_suspected'>('all');

  const [overview, setOverview] = useState<SystemOverview | null>(null);
  const [sources, setSources] = useState<MediaSource[]>([]);
  const [scanStatus, setScanStatus] = useState<ScanStatus | null>(null);
  const [treeRoots, setTreeRoots] = useState<TaxonomyNode[]>([]);
  const [selectedNodeId, setSelectedNodeId] = useState<string | null>('domain_photo');

  const [nodeAssets, setNodeAssets] = useState<AssetItem[]>([]);
  const [timelineGroups, setTimelineGroups] = useState<TimelineGroup[]>([]);
  const [timelineTotal, setTimelineTotal] = useState(0);

  const [albums, setAlbums] = useState<AlbumItem[]>([]);
  const [selectedAlbumId, setSelectedAlbumId] = useState<string | null>(null);
  const [albumAssets, setAlbumAssets] = useState<AssetItem[]>([]);

  const [people, setPeople] = useState<PersonItem[]>([]);
  const [selectedPersonId, setSelectedPersonId] = useState<string | null>(null);
  const [personAssets, setPersonAssets] = useState<AssetItem[]>([]);
  const [placesStats, setPlacesStats] = useState<{ gps_total: number; places: PlaceStat[] }>({
    gps_total: 0,
    places: [],
  });
  const [pendingProposalsCount, setPendingProposalsCount] = useState(0);
  const [aiStatus, setAiStatus] = useState<AiStatus | null>(null);
  const [dedupRefreshTrigger, setDedupRefreshTrigger] = useState(0);

  // 弹窗与扩展能力状态
  const [donateModalOpen, setDonateModalOpen] = useState(false);
  const [updateModalOpen, setUpdateModalOpen] = useState(false);
  const [updateResult, setUpdateResult] = useState<UpdateCheckResult | null>(null);
  const [updateDownload, setUpdateDownload] = useState<UpdateDownloadState | null>(null);

  const [renameState, setRenameState] = useState<RenameModalState>({
    open: false,
    scopeLabel: '全部已扫描照片',
  });

  const [vlmModalOpen, setVlmModalOpen] = useState(false);
  const [vlmConfig, setVlmConfig] = useState<VlmConfig>({
    enabled: false,
    provider: 'ollama',
    base_url: 'http://127.0.0.1:11434',
    model: 'qwen2.5vl:7b',
    api_key: '',
  });

  const [activeAsset, setActiveAsset] = useState<AssetItem | null>(null);
  const [manualFolderModal, setManualFolderModal] = useState(false);
  const [manualFolderPath, setManualFolderPath] = useState('');

  const refreshCore = useCallback(async () => {
    const [
      srcList,
      treeRes,
      albumRes,
      peopleRes,
      placesRes,
      scanRes,
      propRes,
      aiRes,
      overviewRes,
    ] = await Promise.all([
      api.listSources(),
      api.getTaxonomyTree(false),
      api.listAlbums(),
      api.listPeople(),
      api.getPlacesStats(),
      api.getScanStatus(),
      api.listProposals('pending'),
      api.getAiStatus(),
      api.getOverview(),
    ]);
    setSources(srcList);
    setTreeRoots(treeRes.roots);
    setAlbums(albumRes.items);
    setPeople(peopleRes.items);
    setPlacesStats(placesRes);
    setScanStatus(scanRes);
    setAiStatus(aiRes);
    setOverview(overviewRes);
    setPendingProposalsCount(
      (propRes.summary.pending ?? 0) +
        (propRes.summary.modified ?? 0) +
        (propRes.summary.approved ?? 0),
    );
    setDedupRefreshTrigger((n) => n + 1);
  }, []);

  const refreshAssets = useCallback(async () => {
    const trimmed = query.trim();
    const [nodeRes, tlRes] = await Promise.all([
      trimmed
        ? api.search({
            query: trimmed,
            node_id: selectedNodeId ?? undefined,
            triage_status: triageFilter,
          })
        : api.listAssets({
            node_id: selectedNodeId ?? undefined,
            triage_status: triageFilter,
            limit: 240,
          }),
      api.getTimeline(triageFilter, trimmed),
    ]);
    setNodeAssets(nodeRes.items);
    setTimelineGroups(tlRes.groups);
    setTimelineTotal(tlRes.total);
  }, [selectedNodeId, triageFilter, query]);

  const refreshCoreRef = useRef(refreshCore);
  refreshCoreRef.current = refreshCore;
  const refreshAssetsRef = useRef(refreshAssets);
  refreshAssetsRef.current = refreshAssets;

  useEffect(() => {
    let cleanupSse: (() => void) | undefined;
    let cleanupStatus: (() => void) | undefined;
    let updateCheckTimer: ReturnType<typeof setTimeout> | undefined;

    void (async () => {
      try {
        await initApiConnection();
        setReady(true);
        await refreshCoreRef.current();

        cleanupSse = subscribeEvents({
          'scan.progress': (data) => setScanStatus(data as ScanStatus),
          'analysis.stage1_ready': () => {
            void refreshAssetsRef.current();
          },
          'analysis.stage2_progress': (data) => {
            const prog = data as AiStatus['progress'];
            setAiStatus((prev) => (prev ? { ...prev, progress: prog } : prev));
            if (!prog.is_running) {
              void refreshCoreRef.current();
              void refreshAssetsRef.current();
            }
          },
          'watcher.new_assets': (data) => {
            const info = data as { count?: number; sample?: string };
            setSidecarBanner(
              `监听到源目录新增 ${info.count ?? 1} 张照片（${info.sample ?? ''}），正在后台自动扫描...`,
            );
          },
          'scan.completed': (data) => {
            setScanStatus(data as ScanStatus);
            void refreshCoreRef.current();
            void refreshAssetsRef.current();
          },
          'taxonomy.updated': () => {
            void refreshCoreRef.current();
            void refreshAssetsRef.current();
          },
          'system.update_progress': (data) => {
            setUpdateDownload(data as UpdateDownloadState);
          },
        });

        // 启动后静默检测版本更新（如果启用自动检测）
        updateCheckTimer = setTimeout(() => {
          void api
            .getVersion()
            .then((v) => {
              if (v.update_config?.auto_check) {
                return api.checkUpdate().then((res) => setUpdateResult(res));
              }
              return undefined;
            })
            .catch(() => {
              // 静默忽略离线时的启动检测异常
            });
        }, 3000);
      } catch (err) {
        setSidecarBanner(`连接本地后端服务失败：${String(err)}`);
      }

      if (window.organizerBridge) {
        cleanupStatus = window.organizerBridge.onSidecarStatus((status) => {
          if (status.state === 'ready') {
            setSidecarBanner(null);
            void refreshCoreRef.current();
          } else if (status.message) {
            setSidecarBanner(status.message);
          }
        });
      }
    })();

    return () => {
      if (updateCheckTimer) clearTimeout(updateCheckTimer);
      cleanupSse?.();
      cleanupStatus?.();
    };
  }, []);

  useEffect(() => {
    if (!ready) return;
    const timer = setTimeout(() => {
      void refreshAssets().catch((err) => {
        setSidecarBanner(`加载照片列表失败：${String(err)}`);
      });
    }, 150);
    return () => clearTimeout(timer);
  }, [ready, refreshAssets]);

  useEffect(() => {
    if (!ready || !selectedAlbumId) {
      setAlbumAssets([]);
      return;
    }
    void api.listAssets({ album_id: selectedAlbumId, limit: 300 }).then((r) => setAlbumAssets(r.items));
  }, [ready, selectedAlbumId]);

  useEffect(() => {
    if (!ready || !selectedPersonId) {
      setPersonAssets([]);
      return;
    }
    void api.listAssets({ person_id: selectedPersonId, limit: 300 }).then((r) => setPersonAssets(r.items));
  }, [ready, selectedPersonId]);

  const handleAddFolders = async () => {
    try {
      setSidecarBanner(null);
      if (window.organizerBridge) {
        const picked = await window.organizerBridge.pickFolders();
        if (picked.length === 0) return;
        await api.addSources(picked);
        await refreshCore();
        const status = await api.triggerScan();
        setScanStatus(status);
      } else {
        setManualFolderModal(true);
      }
    } catch (err) {
      setSidecarBanner(`添加并扫描文件夹失败：${String(err)}`);
    }
  };

  const handleManualAddFolder = async () => {
    if (!manualFolderPath.trim()) return;
    try {
      setSidecarBanner(null);
      await api.addSources([manualFolderPath.trim()]);
      setManualFolderPath('');
      setManualFolderModal(false);
      await refreshCore();
      const status = await api.triggerScan();
      setScanStatus(status);
    } catch (err) {
      setSidecarBanner(`添加文件夹失败：${String(err)}`);
    }
  };

  const handleScanAndAnalyze = async () => {
    try {
      setSidecarBanner(null);
      if (sources.length === 0) {
        await handleAddFolders();
        return;
      }
      const st = await api.triggerScan();
      setScanStatus(st);
      await api.triggerAiAnalysis(false);
      await refreshCore();
    } catch (err) {
      setSidecarBanner(`一键扫描与分析失败：${String(err)}`);
    }
  };

  const handleAssignNode = async (assetId: string, nodeId: string) => {
    await api.assignNode(assetId, nodeId, 'normal');
    await Promise.all([refreshCore(), refreshAssets()]);
    if (activeAsset?.id === assetId) {
      setActiveAsset((prev) => (prev ? { ...prev, primary_node_id: nodeId } : null));
    }
  };

  const handleOpenGlobalRename = () => {
    if (activeView === 'mindmap' && selectedNodeId) {
      setRenameState({
        open: true,
        nodeId: selectedNodeId,
        scopeLabel: `当前分类节点下照片 (${nodeAssets.length} 张)`,
      });
      return;
    }
    setRenameState({
      open: true,
      nodeId: 'domain_photo',
      scopeLabel: `全部已扫描照片 (${timelineTotal} 张)`,
    });
  };

  const appVersion = overview?.version || '0.2.0';

  return (
    <div className="app-shell">
      <Sidebar
        activeView={activeView}
        onSelectView={setActiveView}
        sources={sources}
        onToggleWatchSource={async (id, nextWatch) => {
          await api.toggleWatchSource(id, nextWatch);
          await refreshCore();
        }}
        onDeleteSource={async (id) => {
          await api.deleteSource(id);
          await refreshCore();
        }}
        totalPhotos={timelineTotal}
        albumsCount={albums.length}
        peopleCount={people.length}
        gpsTotal={placesStats.gps_total}
        dedupGroupsCount={overview?.dedup_groups_count ?? 0}
        pendingProposalsCount={pendingProposalsCount}
        onOpenDonate={() => setDonateModalOpen(true)}
      />

      <main className="main-area">
        <SearchBar
          query={query}
          onQueryChange={setQuery}
          triageFilter={triageFilter}
          onTriageChange={setTriageFilter}
          scanStatus={scanStatus}
          aiStatus={aiStatus}
          appVersion={appVersion}
          updateResult={updateResult}
          onOpenUpdateModal={() => setUpdateModalOpen(true)}
          onAddFolders={() => void handleAddFolders()}
          onTriggerScan={async () => {
            const st = await api.triggerScan();
            setScanStatus(st);
          }}
          onOpenRename={handleOpenGlobalRename}
          onTriggerAi={async () => {
            try {
              const force = (aiStatus?.counts.pending_stage2 ?? 0) === 0;
              await api.triggerAiAnalysis(force);
              await refreshCore();
            } catch (err) {
              setSidecarBanner(`启动智能识别失败：${String(err)}`);
            }
          }}
          onOpenVlmModal={async () => {
            const cfg = await api.getVlmConfig();
            setVlmConfig(cfg);
            setVlmModalOpen(true);
          }}
          hasSources={sources.length > 0}
        />

        {sidecarBanner && (
          <div
            style={{
              background: '#fff7ed',
              color: '#c2410c',
              padding: '6px 18px',
              fontSize: 12.5,
              borderBottom: '1px solid #fed7aa',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
            }}
          >
            <span>{sidecarBanner}</span>
            <button
              type="button"
              className="btn"
              style={{ height: 24, fontSize: 11, padding: '0 8px' }}
              onClick={() => setSidecarBanner(null)}
            >
              关闭
            </button>
          </div>
        )}

        <div className="content-body">
          {activeView === 'home' && (
            <HomeView
              overview={overview}
              scanStatus={scanStatus}
              aiStatus={aiStatus}
              appVersion={appVersion}
              updateResult={updateResult}
              onAddFolders={handleAddFolders}
              onScanAndAnalyze={handleScanAndAnalyze}
              onOpenRename={handleOpenGlobalRename}
              onJumpView={setActiveView}
              onOpenDonate={() => setDonateModalOpen(true)}
              onOpenUpdateModal={() => setUpdateModalOpen(true)}
              onRollbackBatch={async (batchId) => {
                const res = await api.rollbackBatch(batchId);
                setSidecarBanner(`已撤销批次 ${batchId}，共恢复 ${res.reverted_count} 个文件。`);
                await Promise.all([refreshCore(), refreshAssets()]);
              }}
            />
          )}

          {activeView === 'mindmap' && (
            <MindMapView
              roots={treeRoots}
              selectedNodeId={selectedNodeId}
              onSelectNode={setSelectedNodeId}
              assets={nodeAssets}
              onCreateChildNode={async (parentId, name) => {
                await api.createNode(parentId, name);
                await refreshCore();
              }}
              onRenameNode={async (nodeId, name) => {
                await api.renameNode(nodeId, name);
                await Promise.all([refreshCore(), refreshAssets()]);
              }}
              onDeleteNode={async (nodeId, migrateTo) => {
                const res = await api.deleteNode(nodeId, migrateTo);
                setSidecarBanner(
                  `已删除分类节点，${res.migrated_assets} 张照片已安全保留并迁移归类。`,
                );
                await Promise.all([refreshCore(), refreshAssets()]);
              }}
              onDropAssetToNode={handleAssignNode}
              onBatchAssignNode={async (assetIds, nodeId) => {
                await api.batchAssignNode(assetIds, nodeId);
                await Promise.all([refreshCore(), refreshAssets()]);
              }}
              onOpenRenameForAssets={(assetIds, nodeId, scopeLabel) => {
                setRenameState({
                  open: true,
                  assetIds: assetIds.length > 0 ? assetIds : undefined,
                  nodeId: assetIds.length > 0 ? undefined : nodeId,
                  scopeLabel,
                });
              }}
              onOpenAsset={setActiveAsset}
            />
          )}

          {activeView === 'timeline' && (
            <TimelineView groups={timelineGroups} onOpenAsset={setActiveAsset} />
          )}

          {activeView === 'albums' && (
            <AlbumsView
              albums={albums}
              selectedAlbumId={selectedAlbumId}
              albumAssets={albumAssets}
              onSelectAlbum={setSelectedAlbumId}
              onCreateAlbum={async (title) => {
                await api.createAlbum(title);
                await refreshCore();
              }}
              onReclusterAlbums={async () => {
                await api.reclusterAlbums();
                await refreshCore();
              }}
              onOpenRenameAlbum={(albumId, title) => {
                setRenameState({
                  open: true,
                  albumId,
                  scopeLabel: `图集「${title}」`,
                });
              }}
              onOpenAsset={setActiveAsset}
            />
          )}

          {activeView === 'people' && (
            <PeopleView
              people={people}
              selectedPersonId={selectedPersonId}
              personAssets={personAssets}
              onSelectPerson={setSelectedPersonId}
              onRenamePerson={async (pid, name) => {
                await api.renamePerson(pid, name);
                await refreshCore();
              }}
              onMergePeople={async (sourceIds, targetId) => {
                await api.mergePeople(sourceIds, targetId);
                await refreshCore();
              }}
              onHidePerson={async (pid) => {
                await api.hidePerson(pid, true);
                await refreshCore();
              }}
              onOpenAsset={setActiveAsset}
            />
          )}

          {activeView === 'places' && (
            <PlacesView
              gpsTotal={placesStats.gps_total}
              places={placesStats.places}
              onFilterByCity={(city) => {
                setQuery(city);
                setSelectedNodeId('domain_photo');
                setActiveView('mindmap');
              }}
            />
          )}

          {activeView === 'dedup' && (
            <DedupView
              refreshTrigger={dedupRefreshTrigger}
              onChanged={async () => {
                await Promise.all([refreshCore(), refreshAssets()]);
              }}
            />
          )}

          {activeView === 'organize' && (
            <OrganizeView
              treeRoots={treeRoots}
              onRefreshLibrary={async () => {
                await Promise.all([refreshCore(), refreshAssets()]);
              }}
            />
          )}
        </div>
      </main>

      <PhotoModal
        asset={activeAsset}
        nodes={treeRoots}
        onClose={() => setActiveAsset(null)}
        onAssignNode={handleAssignNode}
      />

      <DonateModal open={donateModalOpen} onClose={() => setDonateModalOpen(false)} />

      <UpdateModal
        open={updateModalOpen}
        onClose={() => setUpdateModalOpen(false)}
        currentVersion={appVersion}
        checkResult={updateResult}
        downloadState={updateDownload}
        onCheckNow={async () => {
          const res = await api.checkUpdate();
          setUpdateResult(res);
        }}
        onStartDownload={async (res) => {
          if (!res.download_url) return;
          const st = await api.downloadUpdate({
            url: res.download_url,
            sha256: res.sha256,
          });
          setUpdateDownload(st);
        }}
        onIgnoreVersion={async (ver) => {
          await api.saveUpdateConfig({ ignored_version: ver });
          const res = await api.checkUpdate();
          setUpdateResult(res);
          setUpdateModalOpen(false);
        }}
      />

      <RenameModal
        open={renameState.open}
        onClose={() => setRenameState((prev) => ({ ...prev, open: false }))}
        assetIds={renameState.assetIds}
        nodeId={renameState.nodeId}
        albumId={renameState.albumId}
        scopeLabel={renameState.scopeLabel}
        onCompleted={async () => {
          await Promise.all([refreshCore(), refreshAssets()]);
          if (selectedAlbumId) {
            const albumRes = await api.listAssets({ album_id: selectedAlbumId, limit: 300 });
            setAlbumAssets(albumRes.items);
          }
        }}
      />

      {vlmModalOpen && (
        <div className="modal-backdrop" onClick={() => setVlmModalOpen(false)}>
          <div
            onClick={(e) => e.stopPropagation()}
            style={{
              background: '#fff',
              borderRadius: 12,
              padding: 20,
              width: 460,
              display: 'flex',
              flexDirection: 'column',
              gap: 12,
            }}
          >
            <strong>可选视觉大模型精修设置</strong>
            <div style={{ fontSize: 12, color: '#64748b' }}>
              默认全流程均可在本地离线免费运行；仅对低把握度的疑难照片，可按需开启本地视觉大模型或云端接口进行辅助精修分类。
            </div>
            <label style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 13 }}>
              <input
                type="checkbox"
                checked={vlmConfig.enabled}
                onChange={(e) => setVlmConfig({ ...vlmConfig, enabled: e.target.checked })}
              />
              启用可选疑难照片精修
            </label>
            <select
              value={vlmConfig.provider}
              onChange={(e) =>
                setVlmConfig({ ...vlmConfig, provider: e.target.value as 'ollama' | 'openai_compat' })
              }
              style={{ height: 36, borderRadius: 8, border: '1px solid #cbd5e1', padding: '0 8px' }}
            >
              <option value="ollama">本地大模型引擎 (隐私优先)</option>
              <option value="openai_compat">自定义兼容接口 (云端或局域网服务)</option>
            </select>
            <input
              value={vlmConfig.base_url}
              onChange={(e) => setVlmConfig({ ...vlmConfig, base_url: e.target.value })}
              placeholder="服务地址，例如 http://127.0.0.1:11434"
              style={{ height: 36, borderRadius: 8, border: '1px solid #cbd5e1', padding: '0 10px' }}
            />
            <input
              value={vlmConfig.model}
              onChange={(e) => setVlmConfig({ ...vlmConfig, model: e.target.value })}
              placeholder="模型名称，例如 qwen2.5vl:7b"
              style={{ height: 36, borderRadius: 8, border: '1px solid #cbd5e1', padding: '0 10px' }}
            />
            {vlmConfig.provider === 'openai_compat' && (
              <input
                type="password"
                value={vlmConfig.api_key}
                onChange={(e) => setVlmConfig({ ...vlmConfig, api_key: e.target.value })}
                placeholder="接口访问密钥（如需要）"
                style={{ height: 36, borderRadius: 8, border: '1px solid #cbd5e1', padding: '0 10px' }}
              />
            )}
            <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8 }}>
              <button type="button" className="btn" onClick={() => setVlmModalOpen(false)}>
                取消
              </button>
              <button
                type="button"
                className="btn btn-primary"
                onClick={async () => {
                  await api.updateVlmConfig(vlmConfig);
                  setVlmModalOpen(false);
                }}
              >
                保存设置
              </button>
            </div>
          </div>
        </div>
      )}

      {manualFolderModal && (
        <div className="modal-backdrop" onClick={() => setManualFolderModal(false)}>
          <div
            onClick={(e) => e.stopPropagation()}
            style={{
              background: '#fff',
              borderRadius: 12,
              padding: 20,
              width: 440,
              display: 'flex',
              flexDirection: 'column',
              gap: 12,
            }}
          >
            <strong>输入本地照片文件夹路径</strong>
            <input
              autoFocus
              value={manualFolderPath}
              onChange={(e) => setManualFolderPath(e.target.value)}
              placeholder="例如：D:\我的照片"
              style={{ height: 38, borderRadius: 8, border: '1px solid #cbd5e1', padding: '0 10px' }}
            />
            <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8 }}>
              <button type="button" className="btn" onClick={() => setManualFolderModal(false)}>
                取消
              </button>
              <button type="button" className="btn btn-primary" onClick={() => void handleManualAddFolder()}>
                添加并扫描
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
