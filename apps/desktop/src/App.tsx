import { lazy, Suspense, useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { api, initApiConnection, subscribeEvents } from './api/client';
import { AiConfigModal } from './components/AiConfigModal';
import { DonateModal } from './components/DonateModal';
import { EMPTY_GALLERY_FILTER } from './components/GalleryFilterBar';
import { HelpTriageModal } from './components/HelpTriageModal';
import { OneClickOrganizeModal } from './components/OneClickOrganizeModal';
import { PhotoModal } from './components/PhotoModal';
import { findPhotoOrigin, type PhotoOrigin } from './components/quickLookMotion';
import { RenameModal } from './components/RenameModal';
import { SearchBar } from './components/SearchBar';
import { Sidebar } from './components/Sidebar';
import { UpdateModal } from './components/UpdateModal';
import type {
  ActiveView,
  AiStatus,
  AlbumItem,
  AlbumThemeItem,
  AssetItem,
  GalleryFacets,
  GalleryFilterState,
  MediaSource,
  PersonItem,
  PlacesStats,
  ScanStatus,
  SearchMode,
  SystemOverview,
  TagDefinition,
  TaxonomyNode,
  UpdateCheckResult,
  UpdateDownloadState,
  UserPreferences,
} from './types/api';
import { AlbumsView } from './views/AlbumsView';
import { AllLibraryView, type LibraryPreviewNavigation, type LibraryScope } from './views/AllLibraryView';
import { DedupView } from './views/DedupView';
import { HomeView } from './views/HomeView';
import { OrganizeView } from './views/OrganizeView';
import { PeopleView, PlacesView } from './views/PeoplePlacesViews';
import { SettingsView } from './views/SettingsView';
import { TagsView } from './views/TagsView';

const MindMapView = lazy(() => import('./views/MindMapView').then(({ MindMapView }) => ({ default: MindMapView })));

interface RenameModalState {
  open: boolean;
  assetIds?: string[];
  nodeId?: string | null;
  albumId?: string | null;
  personId?: string | null;
  city?: string | null;
  scopeLabel: string;
}

const DEFAULT_PREFERENCES: UserPreferences = {
  theme_mode: 'light',
  accent_color: '#0066ff',
  density: 'standard',
  grid_thumb_size: 164,
  show_card_badges: true,
  show_donate_card: true,
  default_organize_mode: 'copy',
  default_target_root: '',
  default_junk_strategy: 'quarantine',
  materialize_event_albums: true,
  default_rename_template: '{YYYYMMDD}_{地点}_{小类}_{序号}',
  custom_rename_presets: [],
  cluster_custom_enabled: false,
  cluster_max_gap_hours: 24,
  cluster_max_distance_km: 45,
  cluster_min_assets: 4,
  confirm_batch_threshold: 50,
  offline_privacy_lock: true,
};

const ACCENT_TOKEN_MAP: Record<
  string,
  { accent: string; hover: string; soft: string; border: string; shadow: string }
> = {
  '#0066ff': {
    accent: '#0066ff',
    hover: '#0050cb',
    soft: '#eef4ff',
    border: 'rgba(0, 102, 255, 0.24)',
    shadow: '0 6px 16px -4px rgba(0, 102, 255, 0.32)',
  },
  '#0071e3': {
    accent: '#0071e3',
    hover: '#0058b3',
    soft: '#eff6ff',
    border: 'rgba(0, 113, 227, 0.24)',
    shadow: '0 6px 16px -4px rgba(0, 113, 227, 0.32)',
  },
  '#059669': {
    accent: '#059669',
    hover: '#047857',
    soft: '#ecfdf5',
    border: 'rgba(5, 150, 105, 0.24)',
    shadow: '0 6px 16px -4px rgba(5, 150, 105, 0.32)',
  },
  '#7c3aed': {
    accent: '#7c3aed',
    hover: '#6d28d9',
    soft: '#f5f3ff',
    border: 'rgba(124, 58, 237, 0.24)',
    shadow: '0 6px 16px -4px rgba(124, 58, 237, 0.32)',
  },
  '#d97706': {
    accent: '#d97706',
    hover: '#b45309',
    soft: '#fffbeb',
    border: 'rgba(217, 119, 6, 0.24)',
    shadow: '0 6px 16px -4px rgba(217, 119, 6, 0.32)',
  },
};

const GRID_GAPS = { compact: 8, standard: 12, relaxed: 16 };

function applyPreferencesToDom(prefs: UserPreferences) {
  const root = document.documentElement;
  const key = (prefs.accent_color || '#0066ff').toLowerCase();
  const tok = ACCENT_TOKEN_MAP[key] || {
    accent: prefs.accent_color || '#0066ff',
    hover: prefs.accent_color || '#0050cb',
    soft: '#eef4ff',
    border: 'rgba(0, 102, 255, 0.24)',
    shadow: '0 6px 16px -4px rgba(0, 102, 255, 0.28)',
  };
  root.style.setProperty('--accent', tok.accent);
  root.style.setProperty('--accent-hover', tok.hover);
  root.style.setProperty('--accent-soft', tok.soft);
  root.style.setProperty('--accent-border', tok.border);
  root.style.setProperty('--shadow-accent', tok.shadow);
  root.style.setProperty('--grid-min', `${prefs.grid_thumb_size || 164}px`);
  root.dataset.showBadges = prefs.show_card_badges ? 'true' : 'false';
  root.style.setProperty('--grid-gap', `${GRID_GAPS[prefs.density]}px`);
  if (prefs.density === 'compact') {
    root.style.setProperty('--view-pad', '14px 16px 18px');
  } else if (prefs.density === 'relaxed') {
    root.style.setProperty('--view-pad', '24px 28px 28px');
  } else {
    root.style.setProperty('--view-pad', '20px 24px 24px');
  }
}

export function App() {
  const [ready, setReady] = useState(false);
  const [sidecarBanner, setSidecarBanner] = useState<string | null>(null);
  const [navigation, setNavigation] = useState<{ pages: ActiveView[]; index: number; backward: boolean }>({ backward: false, pages: ['library'], index: 0 });
  const activeView = navigation.pages[navigation.index];
  const setActiveView = useCallback((view: ActiveView) => {
    setNavigation(current => {
      if (current.pages[current.index] === view) return current;
      const pages = [...current.pages.slice(0, current.index + 1), view].slice(-40);
      return { pages, index: pages.length - 1, backward: false };
    });
  }, []);
  const stepView = (step: number) => {
    setNavigation(current => ({ ...current, backward: step < 0, index: Math.max(0, Math.min(current.pages.length - 1, current.index + step)) }));
  };

  const [query, setQuery] = useState('');
  const [searchMode, setSearchMode] = useState<SearchMode>('auto');
  const [triageFilter, setTriageFilter] = useState<'all' | 'normal' | 'junk_suspected'>('all');

  const [overview, setOverview] = useState<SystemOverview | null>(null);
  const [sources, setSources] = useState<MediaSource[]>([]);
  const [scanStatus, setScanStatus] = useState<ScanStatus | null>(null);
  const [treeRoots, setTreeRoots] = useState<TaxonomyNode[]>([]);
  const [selectedNodeId, setSelectedNodeId] = useState<string | null>('domain_photo');

  const [nodeAssets, setNodeAssets] = useState<AssetItem[]>([]);

  const [albums, setAlbums] = useState<AlbumItem[]>([]);
  const [selectedAlbumId, setSelectedAlbumId] = useState<string | null>(null);
  const [albumAssets, setAlbumAssets] = useState<AssetItem[]>([]);

  const [people, setPeople] = useState<PersonItem[]>([]);
  const [selectedPersonId, setSelectedPersonId] = useState<string | null>(null);
  const [personAssets, setPersonAssets] = useState<AssetItem[]>([]);
  const [placesStats, setPlacesStats] = useState<PlacesStats>({
    gps_total: 0,
    places: [],
  });
  const [pendingProposalsCount, setPendingProposalsCount] = useState(0);
  const [aiStatus, setAiStatus] = useState<AiStatus | null>(null);
  const [dedupRefreshTrigger, setDedupRefreshTrigger] = useState(0);
  const [galleryFacets, setGalleryFacets] = useState<GalleryFacets | null>(null);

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
  const [quickOrganizeOpen, setQuickOrganizeOpen] = useState(false);
  const [organizeModalOpts, setOrganizeModalOpts] = useState<{
    tab: 'organize' | 'smart';
    scopeType: 'all' | 'source' | 'album' | 'node';
    scopeId: string;
  }>({ tab: 'organize', scopeType: 'all', scopeId: '' });
  const [albumThemes, setAlbumThemes] = useState<AlbumThemeItem[]>([]);
  const [tagCategories, setTagCategories] = useState<string[]>([]);
  const [tagCatalog, setTagCatalog] = useState<TagDefinition[]>([]);
  const [sidebarCollapsed, setSidebarCollapsed] = useState(false);
  const [libraryScope, setLibraryScope] = useState<LibraryScope>('all');
  const [libraryFilter, setLibraryFilter] = useState<GalleryFilterState>(EMPTY_GALLERY_FILTER);
  const [libraryRefreshToken, setLibraryRefreshToken] = useState(0);
  const [helpTriageOpen, setHelpTriageOpen] = useState(false);
  const [reclusterSummary, setReclusterSummary] = useState<{
    albums_created: number;
    assets_grouped: number;
  } | null>(null);

  const [activeAsset, setActiveAsset] = useState<AssetItem | null>(null);
  const [previewLaunch, setPreviewLaunch] = useState<{ assetId: string; origin?: PhotoOrigin } | null>(null);
  const [previewInfo, setPreviewInfo] = useState(false);
  const [previewSequence, setPreviewSequence] = useState<AssetItem[]>([]);
  const focusBeforePreview = useRef<{ element: HTMLElement; assetId: string } | null>(null);
  useLayoutEffect(() => {
    const previous = focusBeforePreview.current;
    if (activeAsset || !previous) return;
    focusBeforePreview.current = null;
    const target = previous.element.isConnected && previous.element !== document.body
      ? previous.element
      : document.querySelector<HTMLElement>(`[data-asset-id="${CSS.escape(previous.assetId)}"]`);
    target?.focus({ preventScroll: true });
  }, [activeAsset]);
  const closePhoto = useCallback(() => {
    setActiveAsset(null);
    setPreviewLaunch(null);
    setPreviewInfo(false);
    setPreviewSequence([]);
  }, []);
  const openPhoto = useCallback((asset: AssetItem | null) => {
    if (!asset) return closePhoto();
    if (!focusBeforePreview.current && document.activeElement instanceof HTMLElement) {
      focusBeforePreview.current = { element: document.activeElement, assetId: asset.id };
    }
    setPreviewLaunch({ assetId: asset.id, origin: findPhotoOrigin(asset.id) });
    setActiveAsset(asset);
  }, [closePhoto]);
  const navigatePhoto = useCallback((asset: AssetItem) => {
    setPreviewLaunch(null);
    setActiveAsset(asset);
  }, []);
  const [libraryPreview, setLibraryPreview] = useState<LibraryPreviewNavigation | null>(null);
  const [manualFolderModal, setManualFolderModal] = useState(false);
  const [manualFolderPath, setManualFolderPath] = useState('');
  const [userPrefs, setUserPrefs] = useState<UserPreferences>(DEFAULT_PREFERENCES);

  const coreRequest = useRef(0);
  const refreshCore = useCallback(async (refreshGallery = true) => {
    const request = ++coreRequest.current;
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
      facetsRes,
      themesRes,
      tagsRes,
      prefsRes,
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
      api.getGalleryFacets(),
      api.listAlbumThemes(),
      api.listTagCatalog(),
      refreshGallery ? api.getUserPreferences() : null,
    ]);
    if (refreshGallery) setLibraryRefreshToken((n) => n + 1);
    if (request !== coreRequest.current) return;
    if (prefsRes) {
      setUserPrefs(prefsRes.preferences);
      applyPreferencesToDom(prefsRes.preferences);
    }
    setSources(srcList);
    setTreeRoots(treeRes.roots);
    setAlbums(albumRes.items);
    setPeople(peopleRes.items);
    setPlacesStats(placesRes);
    setScanStatus(scanRes);
    setAiStatus(aiRes);
    setOverview(overviewRes);
    setGalleryFacets(facetsRes);
    setAlbumThemes(themesRes.items);
    setTagCategories(tagsRes.categories);
    setTagCatalog(tagsRes.items);
    setPendingProposalsCount(
      (propRes.summary.pending ?? 0) +
        (propRes.summary.modified ?? 0) +
        (propRes.summary.approved ?? 0),
    );
    setDedupRefreshTrigger((n) => n + 1);
  }, []);

  const [firstGalleryPageSettled, setFirstGalleryPageSettled] = useState(false);
  const onGalleryPageSettled = useCallback(() => setFirstGalleryPageSettled(true), []);
  const startedInitialStats = useRef(false);
  useEffect(() => {
    if (!ready || startedInitialStats.current) return;
    const start = () => {
      startedInitialStats.current = true;
      void refreshCore(false).catch(err => setSidecarBanner(`加载图库统计失败：${String(err)}`));
    };
    if (firstGalleryPageSettled || activeView !== 'library') {
      start();
      return;
    }
    // A slow or stalled timeline should not prevent navigation or sidebar updates.
    const timeout = setTimeout(start, 1000);
    return () => clearTimeout(timeout);
  }, [ready, firstGalleryPageSettled, activeView, refreshCore]);

  const nodeRequest = useRef(0);
  const refreshAssets = useCallback(async () => {
    if (activeView !== 'mindmap') return;
    const request = ++nodeRequest.current;
    const trimmed = query.trim();
    const nodeRes = trimmed
      ? await api.search({ query: trimmed, search_mode: searchMode, node_id: selectedNodeId ?? undefined, triage_status: triageFilter })
      : await api.listAssets({ node_id: selectedNodeId ?? undefined, triage_status: triageFilter, limit: 240 });
    if (request === nodeRequest.current) setNodeAssets(nodeRes.items);
  }, [activeView, selectedNodeId, triageFilter, query, searchMode]);

  const refreshCoreRef = useRef(refreshCore);
  refreshCoreRef.current = refreshCore;
  const refreshAssetsRef = useRef(refreshAssets);
  refreshAssetsRef.current = refreshAssets;

  useEffect(() => {
    let connected = false;
    let cleanupSse: (() => void) | undefined;
    let generation = 0;
    let updateCheckTimer: ReturnType<typeof setTimeout> | undefined;

    const connect = async () => {
      const current = ++generation;
      cleanupSse?.();
      clearTimeout(updateCheckTimer);
      try {
        await initApiConnection();
        if (generation !== current) return;
        // Apply saved geometry before the virtual grid measures its first row.
        const prefs = await api.getUserPreferences().catch(() => null);
        if (generation !== current) return;
        if (prefs) {
          setUserPrefs(prefs.preferences);
          applyPreferencesToDom(prefs.preferences);
        }
        const reconnecting = connected;
        if (reconnecting) setLibraryRefreshToken((n) => n + 1);
        connected = true;
        setReady(true);
        setSidecarBanner(null);

        cleanupSse = subscribeEvents({
          'system.resync': () => {
            void Promise.all([refreshCoreRef.current(), refreshAssetsRef.current()])
              .catch((err) => setSidecarBanner(`刷新图库失败：${String(err)}`));
          },
          'scan.progress': (data) => setScanStatus(data as ScanStatus),
          'analysis.stage1_ready': () => {
            setLibraryRefreshToken((n) => n + 1);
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
          'analysis.ocr_progress': (data) => {
            const counts = data as Pick<AiStatus['counts'], 'ocr_pending' | 'ocr_ready' | 'ocr_failed'>;
            setAiStatus((prev) => (prev ? { ...prev, counts: { ...prev.counts, ...counts } } : prev));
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

        if (reconnecting) await refreshCoreRef.current(false);
        if (generation !== current) return;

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
        if (generation === current) setSidecarBanner(`连接本地后端服务失败：${String(err)}`);
      }
    };
    const cleanupStatus = window.organizerBridge?.onSidecarStatus((status) => {
      if (status.state === 'ready') {
        void connect();
      } else if (status.message) {
        setSidecarBanner(status.message);
      }
    });
    void connect();

    return () => {
      ++generation;
      if (updateCheckTimer) clearTimeout(updateCheckTimer);
      cleanupSse?.();
      cleanupStatus?.();
    };
  }, []);

  useEffect(() => {
    if (!ready || activeView !== 'mindmap') return;
    setNodeAssets([]);
    const timer = setTimeout(() => {
      void refreshAssets().catch((err) => {
        setSidecarBanner(`加载照片列表失败：${String(err)}`);
      });
    }, 150);
    return () => {
      clearTimeout(timer);
      ++nodeRequest.current;
    };
  }, [ready, activeView, refreshAssets]);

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

  const handleBatchTriage = async (assetIds: string[], status: 'normal' | 'ignored') => {
    if (assetIds.length === 0) return;
    try {
      const res = await api.triageAssets(assetIds, status);
      setSidecarBanner(
        status === 'normal'
          ? `已将 ${res.updated} 张照片恢复为「正常相册」。`
          : `已忽略 ${res.updated} 张杂图。`,
      );
      await Promise.all([refreshCore(), refreshAssets()]);
    } catch (err) {
      setSidecarBanner(`批量标记失败：${String(err)}`);
    }
  };

  const handleBatchTrashJunk = async (assetIds: string[]) => {
    if (assetIds.length === 0) return;
    try {
      const res = await api.trashJunkAssets(assetIds, 'trash');
      setSidecarBanner(`已安全将 ${res.deleted_count} 张杂图移入系统回收站。`);
      await Promise.all([refreshCore(), refreshAssets()]);
    } catch (err) {
      setSidecarBanner(`清理杂图失败：${String(err)}`);
    }
  };

  useEffect(() => {
    if (!window.organizerBridge?.onMenuAction) return;
    return window.organizerBridge.onMenuAction((action) => {
      if (action === 'add-folders') {
        void handleAddFolders();
      } else if (action === 'quick-organize') {
        setQuickOrganizeOpen(true);
      } else if (action === 'open-rename') {
        openRenameRef.current();
      } else if (action === 'open-help') {
        setHelpTriageOpen(true);
      } else if (action === 'open-vlm') {
        setVlmModalOpen(true);
      } else if (action === 'open-update') {
        setUpdateModalOpen(true);
      } else if (action === 'open-donate') {
        setDonateModalOpen(true);
      }
    });
  }, []);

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
      setActiveAsset((prev) => (prev?.id === assetId ? { ...prev, primary_node_id: nodeId } : prev));
    }
  };

  const handleOpenGlobalRename = () => {
    if (activeView === 'people' && selectedPersonId) {
      const person = people.find((p) => p.id === selectedPersonId);
      const label = person?.name || person?.display_label || '当前人物';
      setRenameState({
        open: true,
        personId: selectedPersonId,
        scopeLabel: `人像图集「${label}」 (${personAssets.length} 张)`,
      });
      return;
    }
    if (activeView === 'albums' && selectedAlbumId) {
      const album = albums.find((a) => a.id === selectedAlbumId);
      setRenameState({
        open: true,
        albumId: selectedAlbumId,
        scopeLabel: `图集「${album?.title || '当前图集'}」 (${albumAssets.length} 张)`,
      });
      return;
    }
    if (activeView === 'mindmap' && selectedNodeId && selectedNodeId !== 'domain_photo') {
      setRenameState({
        open: true,
        nodeId: selectedNodeId,
        scopeLabel: `当前分类节点下照片 (${nodeAssets.length} 张)`,
      });
      return;
    }
    const activeCtxFilter = activeView === 'library' ? libraryFilter : null;
    if (activeCtxFilter && (query.trim() || libraryScope !== 'all' || activeCtxFilter.sourceId
      || activeCtxFilter.device || activeCtxFilter.mediaKind !== 'all'
      || activeCtxFilter.personIds.length || activeCtxFilter.cities.length
      || activeCtxFilter.themes.length || activeCtxFilter.tags?.length || activeCtxFilter.year !== 'all'
      || (activeCtxFilter.yearMonth && activeCtxFilter.yearMonth !== 'all')
      || (activeCtxFilter.day && activeCtxFilter.day !== 'all'))) {
      setSidecarBanner('请先在图库中勾选要重命名的照片，再从批量工具栏打开重命名预览。');
      return;
    }
    setRenameState({
      open: true,
      nodeId: 'domain_photo',
      scopeLabel: `全部已扫描照片 (${(overview?.total_photos ?? 0)} 张)`,
    });
  };
  const openRenameRef = useRef(handleOpenGlobalRename);
  openRenameRef.current = handleOpenGlobalRename;

  const sequenceIndex = (activeView === 'places' || activeView === 'albums') && activeAsset ? previewSequence.findIndex((asset) => asset.id === activeAsset.id) : -1;
  const previewNavigation = activeView === 'library' && libraryPreview?.assetId === activeAsset?.id ? libraryPreview
    : sequenceIndex >= 0 ? {
      previous: previewSequence[sequenceIndex - 1], next: previewSequence[sequenceIndex + 1],
      neighbors: previewSequence.slice(Math.max(0, sequenceIndex - 3), sequenceIndex + 4),
    } : null;
  const appVersion = overview?.version || '0.2.2';

  return (
    <div className="app-shell" data-view={activeView} data-sidebar-collapsed={sidebarCollapsed}>
      <Sidebar
        backgroundInert={Boolean(activeAsset)}
        collapsed={sidebarCollapsed}
        activeView={activeView}
        onSelectView={(view) => {
          if (view !== activeView) {
            closePhoto();
            setLibraryPreview(null);
          }
          setActiveView(view);
        }}
        sources={sources}
        onToggleWatchSource={async (id, nextWatch) => {
          await api.toggleWatchSource(id, nextWatch);
          await refreshCore();
        }}
        onToggleLockSource={async (id, nextLock) => {
          await api.toggleSourceLock(id, nextLock);
          setSidecarBanner(
            nextLock
              ? '🔒 已锁定该图库源：全库整理、重命名、去重或重识别都将自动保护跳过其内部所有照片。'
              : '🔓 已解锁该图库源，恢复常规管理。',
          );
          await Promise.all([refreshCore(), refreshAssets()]);
        }}
        onDeleteSource={async (id) => {
          await api.deleteSource(id);
          await refreshCore();
        }}
        totalMedia={galleryFacets?.media_types.find(({ id }) => id === 'all')?.count ?? overview?.total_photos ?? 0}
        albumsCount={albums.length}
        peopleCount={people.length}
        gpsTotal={placesStats.gps_total}
        tagsCount={tagCatalog.length}
        dedupGroupsCount={overview?.dedup_groups_count ?? 0}
        pendingProposalsCount={pendingProposalsCount}
        showDonateCard={userPrefs.show_donate_card}
        onOpenDonate={() => setDonateModalOpen(true)}
      />

      <main className="main-area" inert={Boolean(activeAsset)}>
        <SearchBar
          canGoBack={navigation.index > 0}
          canGoForward={navigation.index < navigation.pages.length - 1}
          onStepView={stepView}
          sidebarCollapsed={sidebarCollapsed}
          onToggleSidebar={() => setSidebarCollapsed((collapsed) => !collapsed)}
          activeView={activeView}
          query={query}
          onQueryChange={setQuery}
          searchMode={searchMode}
          onSearchModeChange={setSearchMode}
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
          onOpenQuickOrganize={() => {
            setOrganizeModalOpts({ tab: 'organize', scopeType: 'all', scopeId: '' });
            setQuickOrganizeOpen(true);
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
          onRetryOcr={async () => {
            try {
              await api.retryOcr();
              setAiStatus(await api.getAiStatus());
            } catch (err) {
              setSidecarBanner(`重试文字识别失败：${String(err)}`);
            }
          }}
          onOpenVlmModal={() => {
            setVlmModalOpen(true);
          }}
          hasSources={sources.length > 0}
        />

        {sidecarBanner && (
          <div className="sidecar-banner">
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

        <div key={activeView} className="content-body" data-backward={navigation.backward}>
          {activeView === 'home' && (
            <HomeView
              overview={overview}
              scanStatus={scanStatus}
              aiStatus={aiStatus}
              appVersion={appVersion}
              updateResult={updateResult}
              onAddFolders={handleAddFolders}
              onScanAndAnalyze={handleScanAndAnalyze}
              onOpenQuickOrganize={() => {
            setOrganizeModalOpts({ tab: 'organize', scopeType: 'all', scopeId: '' });
            setQuickOrganizeOpen(true);
          }}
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

          {activeView === 'library' && !ready && <p role="status">正在连接本地图库…</p>}
          {activeView === 'library' && ready && (
            <AllLibraryView
              onPageSettled={firstGalleryPageSettled ? undefined : onGalleryPageSettled}
              gridGap={GRID_GAPS[userPrefs.density]}
              preferredThumbSize={userPrefs.grid_thumb_size}
              searchMode={searchMode}
              onAddFolders={handleAddFolders}
              onClearQuery={() => setQuery('')}
              hasSources={sources.length > 0}
              query={query}
              facets={galleryFacets}
              filter={libraryFilter}
              onChangeFilter={setLibraryFilter}
              scopeTab={libraryScope}
              onChangeScope={setLibraryScope}
              onBatchTriage={handleBatchTriage}
              onBatchTrashJunk={handleBatchTrashJunk}
              treeRoots={treeRoots}
              albums={albums}
              people={people}
              tagCatalog={tagCatalog}
              refreshToken={libraryRefreshToken}
              onBatchAssignNode={async (assetIds, nodeId) => {
                const res = await api.batchAssignNode(assetIds, nodeId);
                if (res.skipped_locked) {
                  setSidecarBanner(`已归类 ${res.updated_count} 张照片（跳过 ${res.skipped_locked} 张锁定照片）。`);
                }
                await Promise.all([refreshCore(), refreshAssets()]);
              }}
              onOpenRenameForAssets={(assetIds, scopeLabel) => {
                setRenameState({
                  open: true,
                  assetIds,
                  scopeLabel,
                });
              }}
              onRefreshLibrary={async () => {
                await Promise.all([refreshCore(), refreshAssets()]);
              }}
              onOpenAsset={openPhoto}
              previewAssetId={activeAsset?.id}
              onPreviewNavigation={setLibraryPreview}
            />
          )}

          {activeView === 'mindmap' && (
            <Suspense fallback={<p role="status">正在加载分类脑图…</p>}>
              <MindMapView
                roots={treeRoots}
                selectedNodeId={selectedNodeId}
                onSelectNode={setSelectedNodeId}
                assets={nodeAssets}
                triageFilter={triageFilter}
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
                onBatchTriage={handleBatchTriage}
                onBatchTrashJunk={handleBatchTrashJunk}
                onOpenRenameForAssets={(assetIds, nodeId, scopeLabel) => {
                  setRenameState({
                    open: true,
                    assetIds: assetIds.length > 0 ? assetIds : undefined,
                    nodeId: assetIds.length > 0 ? undefined : nodeId,
                    scopeLabel,
                  });
                }}
                onOpenAsset={openPhoto}
              />
            </Suspense>
          )}

          {activeView === 'albums' && (
            <AlbumsView
              albums={albums}
              people={people}
              albumThemes={albumThemes}
              facets={galleryFacets}
              query={query}
              selectedAlbumId={selectedAlbumId}
              albumAssets={albumAssets}
              onSelectAlbum={setSelectedAlbumId}
              onOpenScreenshots={() => {
                setQuery('');
                setLibraryScope('all');
                setLibraryFilter({ ...EMPTY_GALLERY_FILTER, mediaKind: 'screenshot' });
                setActiveView('library');
              }}
              onCreateAlbum={async (title, themeCategory) => {
                await api.createAlbum(title, [], themeCategory);
                await refreshCore();
              }}
              reclusterSummary={reclusterSummary}
              onReclusterAlbums={async () => {
                try {
                  const res = await api.reclusterAlbums();
                  setReclusterSummary(res);
                  setSidecarBanner(
                    `时空重聚类完成：按地级市与时间自动生成 ${res.albums_created} 个事件图集（涵盖 ${res.assets_grouped} 张照片）。`,
                  );
                  await refreshCore();
                } catch (err) {
                  setSidecarBanner(`时空重聚类失败：${String(err)}`);
                }
              }}
              onOpenRenameAlbum={(albumId, title) => {
                setRenameState({
                  open: true,
                  albumId,
                  scopeLabel: `图集「${title}」`,
                });
              }}
              onOpenRenameAssets={(assetIds, scopeLabel) => {
                setRenameState({
                  open: true,
                  assetIds,
                  scopeLabel,
                });
              }}
              onOpenOrganizeAlbum={(albumId, tab) => {
                setOrganizeModalOpts({
                  tab,
                  scopeType: albumId ? 'album' : 'all',
                  scopeId: albumId,
                });
                setQuickOrganizeOpen(true);
              }}
              onRefreshLibrary={async () => {
                await Promise.all([refreshCore(), refreshAssets()]);
              }}
              onRefreshAlbumAssets={async () => {
                if (selectedAlbumId) {
                  const r = await api.listAssets({ album_id: selectedAlbumId, limit: 300 });
                  setAlbumAssets(r.items);
                }
              }}
              onOpenAsset={(asset, neighbors) => { setPreviewSequence(neighbors); openPhoto(asset); }}
            />
          )}

          {activeView === 'tags' && (
            <TagsView
              categories={tagCategories}
              tags={tagCatalog}
              query={query}
              onSelectTagForFilter={(tagName) => {
                setQuery('');
                setLibraryScope('all');
                setLibraryFilter({ ...EMPTY_GALLERY_FILTER, tags: [tagName] });
                setActiveView('library');
              }}
              onRefreshLibrary={async () => {
                await Promise.all([refreshCore(), refreshAssets()]);
              }}
            />
          )}

          {activeView === 'people' && (
            <PeopleView
              people={people}
              albums={albums}
              query={query}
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
              onHidePerson={async (pid, isHidden = true) => {
                await api.hidePerson(pid, isHidden);
                await refreshCore();
              }}
              onOpenRenamePerson={(pid, label, count) => {
                setRenameState({
                  open: true,
                  personId: pid,
                  scopeLabel: `人像图集「${label}」 (${count} 张)`,
                });
              }}
              onOpenRenameAssets={(assetIds, scopeLabel) => {
                setRenameState({
                  open: true,
                  assetIds,
                  scopeLabel,
                });
              }}
              onRefreshLibrary={async () => {
                await Promise.all([refreshCore(), refreshAssets()]);
                if (selectedPersonId) {
                  const pplRes = await api.listAssets({ person_id: selectedPersonId, limit: 300 });
                  setPersonAssets(pplRes.items);
                }
              }}
              onOpenAsset={openPhoto}
            />
          )}

          {activeView === 'places' && (
            <PlacesView
              onOpenAsset={(asset, neighbors) => { setPreviewSequence(neighbors); openPhoto(asset); }}
              gpsTotal={placesStats.gps_total}
              places={placesStats.places}
              countries={placesStats.countries}
              query={query}
              onFilterByCity={(city) => {
                setLibraryFilter({ ...EMPTY_GALLERY_FILTER, cities: [city] });
                setLibraryScope('all');
                setActiveView('library');
              }}
              onOpenRenameCity={(city, count) => {
                setRenameState({
                  open: true,
                  city,
                  scopeLabel: `地点足迹「${city}」 (${count} 张)`,
                });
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
              onOpenClassification={() => setActiveView('mindmap')}
              onOpenRename={handleOpenGlobalRename}
              onOpenDedup={() => setActiveView('dedup')}
              onOpenScopedOrganize={() => {
                setOrganizeModalOpts({ tab: 'organize', scopeType: 'all', scopeId: '' });
                setQuickOrganizeOpen(true);
              }}
              treeRoots={treeRoots}
              onRefreshLibrary={async () => {
                await Promise.all([refreshCore(), refreshAssets()]);
              }}
            />
          )}

          {activeView === 'settings' && (
            <SettingsView
              preferences={userPrefs}
              appVersion={appVersion}
              updateResult={updateResult}
              onSavePreferences={async (nextPrefs) => {
                const res = await api.saveUserPreferences(nextPrefs);
                setUserPrefs(res.preferences);
                applyPreferencesToDom(res.preferences);
              }}
              onOpenVlmModal={() => setVlmModalOpen(true)}
              onOpenUpdateModal={() => setUpdateModalOpen(true)}
              onJumpView={setActiveView}
              onRefreshLibrary={async () => {
                await Promise.all([refreshCore(), refreshAssets()]);
              }}
            />
          )}
        </div>
      </main>

      <PhotoModal
        key={activeAsset?.id}
        immersive={activeView === 'library' || activeView === 'places' || activeView === 'albums'}
        asset={activeAsset}
        entering={previewLaunch?.assetId === activeAsset?.id}
        launchOrigin={previewLaunch?.origin}
        previous={previewNavigation?.previous}
        next={previewNavigation?.next}
        neighbors={previewNavigation?.neighbors}
        inspectorOpen={previewInfo}
        onToggleInspector={() => setPreviewInfo((visible) => !visible)}
        onNavigate={navigatePhoto}
        nodes={treeRoots}
        tagCatalog={tagCatalog}
        albums={albums}
        people={people}
        onClose={closePhoto}
        onAssignNode={handleAssignNode}
        onUpdatedAsset={async () => {
          await Promise.all([refreshCore(), refreshAssets()]);
          if (selectedAlbumId) {
            const albumRes = await api.listAssets({ album_id: selectedAlbumId, limit: 300 });
            setAlbumAssets(albumRes.items);
          }
          if (selectedPersonId) {
            const pplRes = await api.listAssets({ person_id: selectedPersonId, limit: 300 });
            setPersonAssets(pplRes.items);
          }
        }}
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
        personId={renameState.personId}
        city={renameState.city}
        scopeLabel={renameState.scopeLabel}
        defaultTemplate={userPrefs.default_rename_template}
        customPresets={userPrefs.custom_rename_presets}
        onCompleted={async () => {
          await Promise.all([refreshCore(), refreshAssets()]);
          if (selectedAlbumId) {
            const albumRes = await api.listAssets({ album_id: selectedAlbumId, limit: 300 });
            setAlbumAssets(albumRes.items);
          }
          if (selectedPersonId) {
            const pplRes = await api.listAssets({ person_id: selectedPersonId, limit: 300 });
            setPersonAssets(pplRes.items);
          }
        }}
      />

      <AiConfigModal
        open={vlmModalOpen}
        onClose={() => setVlmModalOpen(false)}
        onSaved={(savedCfg) => {
          setSidecarBanner(
            savedCfg.enabled
              ? `已启用 AI 视觉大模型（${savedCfg.model}），识别时将智能扩展新场景分类。`
              : '已切换为仅使用本地内置识别引擎。',
          );
        }}
      />

      <OneClickOrganizeModal
        open={quickOrganizeOpen}
        onClose={() => setQuickOrganizeOpen(false)}
        sources={sources}
        albums={albums}
        albumThemes={albumThemes}
        treeRoots={treeRoots}
        totalPhotos={overview?.total_photos ?? 0}
        junkCount={overview?.junk_suspected_count ?? 0}
        initialTab={organizeModalOpts.tab}
        initialScopeType={organizeModalOpts.scopeType}
        initialScopeId={organizeModalOpts.scopeId}
        onCompleted={async () => {
          await Promise.all([refreshCore(), refreshAssets()]);
          if (selectedAlbumId) {
            const albumRes = await api.listAssets({ album_id: selectedAlbumId, limit: 300 });
            setAlbumAssets(albumRes.items);
          }
        }}
      />

      <HelpTriageModal
        open={helpTriageOpen}
        onClose={() => setHelpTriageOpen(false)}
        onJumpToTriage={() => {
          setLibraryFilter(EMPTY_GALLERY_FILTER);
          setLibraryScope('junk_suspected');
          setActiveView('library');
        }}
      />

      {manualFolderModal && (
        <div className="modal-backdrop" onClick={() => setManualFolderModal(false)}>
          <div
            className="modal-dialog"
            onClick={(e) => e.stopPropagation()}
            style={{
              width: 'min(440px, 94vw)',
              padding: 22,
              gap: 14,
            }}
          >
            <strong style={{ fontSize: 15.5, color: 'var(--text-primary)' }}>输入本地照片文件夹路径</strong>
            <input
              autoFocus
              value={manualFolderPath}
              onChange={(e) => setManualFolderPath(e.target.value)}
              placeholder="例如：D:\我的照片"
              style={{
                height: 38,
                borderRadius: 10,
                border: '1px solid var(--border-strong)',
                padding: '0 12px',
                fontSize: 13,
              }}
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
