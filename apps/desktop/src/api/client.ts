import type {
  AiProviderPreset,
  AiStatus,
  AlbumItem,
  AlbumThemeItem,
  AssetItem,
  DedupGroupsResponse,
  DedupSettings,
  ExecutionBatchesResponse,
  GalleryFacets,
  KnowledgeGraphResponse,
  MediaSource,
  PersonItem,
  PlacesStats,
  PlaceCluster,
  OcrResult,
  LibraryScale,
  LibrarySummary,
  ProposalItem,
  RecoverableAssetItem,
  RenamePreset,
  RenamePreviewItem,
  RenameVariable,
  ScanStatus,
  SearchMode,
  SimilarPersonPair,
  SystemOverview,
  TagDefinition,
  TaxonomyNode,
  TimelineGroup,
  UpdateCheckResult,
  UpdateConfig,
  UpdateDownloadState,
  UserPreferences,
  VlmConfig,
  VlmTestResult,
} from '../types/api';

interface ConnectionInfo {
  baseUrl: string;
  token: string;
  port: number;
}

let cachedConnection: ConnectionInfo = {
  baseUrl: 'http://127.0.0.1:48100',
  token: '',
  port: 48100,
};

export async function initApiConnection(): Promise<ConnectionInfo> {
  if (window.organizerBridge) {
    const info = await window.organizerBridge.getConnectionInfo();
    if (info && info.baseUrl) {
      cachedConnection = info;
    }
  }
  return cachedConnection;
}

function buildAuthUrl(path: string): string {
  const { baseUrl, token } = cachedConnection;
  const suffix = token ? `?token=${encodeURIComponent(token)}` : '';
  return `${baseUrl}${path}${suffix}`;
}

export function buildThumbUrl(assetId: string): string {
  return buildAuthUrl(`/api/media/${assetId}/thumb`);
}

export function buildPreviewUrl(assetId: string): string {
  return buildAuthUrl(`/api/media/${assetId}/preview`);
}

export function buildVideoUrl(assetId: string, compatibility = false): string {
  const url = new URL(buildAuthUrl(`/api/media/${encodeURIComponent(assetId)}/video`));
  if (compatibility) url.searchParams.set('compatibility', 'true');
  return url.href;
}

export function buildFaceThumbUrl(faceId: string): string {
  return buildAuthUrl(`/api/faces/${faceId}/thumb`);
}

async function apiFetch<T>(path: string, init?: RequestInit): Promise<T> {
  const { baseUrl, token } = cachedConnection;
  const headers = new Headers(init?.headers);
  if (!headers.has('Content-Type') && init?.body) {
    headers.set('Content-Type', 'application/json');
  }
  if (token) {
    headers.set('Authorization', `Bearer ${token}`);
  }

  const res = await fetch(`${baseUrl}${path}`, { ...init, headers });
  if (!res.ok) {
    const body = await res.text();
    let message = body || `请求失败 (${res.status})`;
    try {
      const parsed = JSON.parse(body);
      if (typeof parsed?.detail === 'string') message = parsed.detail;
    } catch {
      // plain text fallback
    }
    throw new Error(message);
  }
  return (await res.json()) as T;
}

export const api = {
  listSources: () => apiFetch<MediaSource[]>('/api/sources'),
  addSources: (paths: string[]) =>
    apiFetch<{ sources: MediaSource[] }>('/api/sources', {
      method: 'POST',
      body: JSON.stringify({ paths }),
    }),
  deleteSource: (id: string) =>
    apiFetch<{ deleted: string }>(`/api/sources/${id}`, { method: 'DELETE' }),
  toggleWatchSource: (id: string, watchEnabled: boolean) =>
    apiFetch<{ id: string; watch_enabled: boolean }>(`/api/sources/${id}/watch`, {
      method: 'PATCH',
      body: JSON.stringify({ watch_enabled: watchEnabled }),
    }),
  toggleSourceLock: (id: string, isLocked: boolean) =>
    apiFetch<{ id: string; is_locked: boolean }>(`/api/sources/${id}/lock`, {
      method: 'PATCH',
      body: JSON.stringify({ is_locked: isLocked }),
    }),
  triggerScan: (sourceIds?: string[]) =>
    apiFetch<ScanStatus>('/api/sources/scan', {
      method: 'POST',
      body: JSON.stringify({ source_ids: sourceIds ?? null }),
    }),
  getScanStatus: () => apiFetch<ScanStatus>('/api/sources/scan/status'),

  getTaxonomyTree: (includeDisabled = false) =>
    apiFetch<{ roots: TaxonomyNode[] }>(
      `/api/taxonomy/tree?media_type=photo&include_disabled=${includeDisabled}`,
    ),
  getKnowledgeGraph: (maxPerKind = 8) =>
    apiFetch<KnowledgeGraphResponse>(
      `/api/taxonomy/knowledge-graph?max_per_kind=${maxPerKind}`,
    ),
  createNode: (parentId: string, name: string) =>
    apiFetch<{ id: string; name: string }>('/api/taxonomy/nodes', {
      method: 'POST',
      body: JSON.stringify({ parent_id: parentId, name }),
    }),
  renameNode: (nodeId: string, name: string) =>
    apiFetch<{ id: string; name: string }>(`/api/taxonomy/nodes/${nodeId}`, {
      method: 'PATCH',
      body: JSON.stringify({ name, folder_name: name }),
    }),
  deleteNode: (nodeId: string, migrateTo?: string) => {
    const q = migrateTo ? `?migrate_to=${encodeURIComponent(migrateTo)}` : '';
    return apiFetch<{ deleted: string; migrated_to: string | null; migrated_assets: number }>(
      `/api/taxonomy/nodes/${nodeId}${q}`,
      { method: 'DELETE' },
    );
  },

  listAssets: (params: Record<string, string | number | undefined>) => {
    const sp = new URLSearchParams();
    for (const [k, v] of Object.entries(params)) {
      if (v !== undefined && v !== '') {
        sp.set(k, String(v));
      }
    }
    return apiFetch<{ total: number; items: AssetItem[] }>(`/api/assets?${sp.toString()}`);
  },
  getTimeline: (params: {
    searchMode?: SearchMode;
    triageStatus?: string;
    granularity?: LibraryScale;
    q?: string;
    sourceId?: string;
    device?: string;
    mediaKind?: string;
    personIds?: string[];
    cities?: string[];
    themes?: string[];
    tags?: string[];
    year?: string;
    yearMonth?: string;
    day?: string;
    summary?: boolean;
    lockedOnly?: boolean;
    limit?: number;
    offset?: number;
  } = {}, signal?: AbortSignal) => {
    const sp = new URLSearchParams({
      triage_status: params.triageStatus ?? 'all',
      granularity: params.granularity ?? 'month',
      limit: String(params.limit ?? 300),
      offset: String(params.offset ?? 0),
    });
    if (params.q) sp.set('q', params.q);
    if (params.q && params.searchMode) sp.set('search_mode', params.searchMode);
    if (params.sourceId) sp.set('source_id', params.sourceId);
    if (params.device) sp.set('device', params.device);
    if (params.mediaKind && params.mediaKind !== 'all') sp.set('media_kind', params.mediaKind);
    if (params.personIds?.length) sp.set('person_ids', params.personIds.join(','));
    if (params.cities?.length) sp.set('cities', params.cities.join(','));
    if (params.themes?.length) sp.set('themes', params.themes.join(','));
    if (params.tags?.length) sp.set('tags', params.tags.join(','));
    if (params.year && params.year !== 'all') sp.set('year', params.year);
    if (params.yearMonth && params.yearMonth !== 'all') sp.set('year_month', params.yearMonth);
    if (params.day && params.day !== 'all') sp.set('day', params.day);
    if (params.summary) sp.set('summary', 'true');
    if (params.lockedOnly !== undefined) sp.set('locked_only', String(params.lockedOnly));
    return apiFetch<{ total: number; years: string[]; groups: TimelineGroup[]; matched_person?: boolean; summaries?: LibrarySummary[] }>(
      `/api/timeline?${sp.toString()}`,
      { signal },
    );
  },
  getGalleryFacets: () => apiFetch<GalleryFacets>('/api/gallery/facets'),
  assignNode: (assetId: string, nodeId: string, triageStatus?: string) =>
    apiFetch<{ asset_id: string; node_id: string }>(`/api/assets/${assetId}/assign-node`, {
      method: 'PATCH',
      body: JSON.stringify({ node_id: nodeId, triage_status: triageStatus }),
    }),
  batchAssignNode: (assetIds: string[], nodeId: string) =>
    apiFetch<{ updated_count: number; skipped_locked?: number }>('/api/assets/batch-assign-node', {
      method: 'POST',
      body: JSON.stringify({ asset_ids: assetIds, node_id: nodeId, triage_status: 'normal' }),
    }),
  toggleAssetLock: (assetId: string, isLocked: boolean) =>
    apiFetch<{ id: string; is_locked: boolean }>(`/api/assets/${assetId}/lock`, {
      method: 'PATCH',
      body: JSON.stringify({ is_locked: isLocked }),
    }),
  batchToggleAssetLock: (assetIds: string[], isLocked: boolean) =>
    apiFetch<{ updated: number; is_locked: boolean }>('/api/assets/batch-lock', {
      method: 'POST',
      body: JSON.stringify({ asset_ids: assetIds, is_locked: isLocked }),
    }),

  listAlbumThemes: () => apiFetch<{ items: AlbumThemeItem[] }>('/api/album-themes'),
  createAlbumTheme: (name: string, icon = '📁') =>
    apiFetch<AlbumThemeItem>('/api/album-themes', {
      method: 'POST',
      body: JSON.stringify({ name, icon }),
    }),
  deleteAlbumTheme: (themeId: string) =>
    apiFetch<{ deleted: string }>(`/api/album-themes/${themeId}`, { method: 'DELETE' }),

  listAlbums: () => apiFetch<{ items: AlbumItem[] }>('/api/albums'),
  reclusterAlbums: () =>
    apiFetch<{ albums_created: number; assets_grouped: number }>('/api/albums/recluster', {
      method: 'POST',
    }),
  createAlbum: (title: string, assetIds: string[] = [], themeCategory = '事件主题') =>
    apiFetch<{ id: string; title: string; theme_category: string }>('/api/albums', {
      method: 'POST',
      body: JSON.stringify({ title, asset_ids: assetIds, theme_category: themeCategory }),
    }),
  updateAlbum: (
    albumId: string,
    payload: {
      title?: string;
      theme_category?: string;
      is_locked?: boolean;
      description?: string;
      cover_asset_id?: string;
    },
  ) =>
    apiFetch<{
      id: string;
      title: string;
      theme_category: string;
      is_locked: boolean;
      cover_asset_id?: string | null;
    }>(
      `/api/albums/${albumId}`,
      { method: 'PATCH', body: JSON.stringify(payload) },
    ),
  deleteAlbum: (albumId: string) =>
    apiFetch<{ deleted: string; title: string }>(`/api/albums/${albumId}`, {
      method: 'DELETE',
    }),
  addAssetsToAlbum: (albumId: string, assetIds: string[]) =>
    apiFetch<{ album_id: string; added: number }>(`/api/albums/${albumId}/assets`, {
      method: 'POST',
      body: JSON.stringify({ asset_ids: assetIds }),
    }),
  removeAssetsFromAlbum: (albumId: string, assetIds: string[]) =>
    apiFetch<{ album_id: string; removed: number; skipped_locked?: number }>(`/api/albums/${albumId}/assets/remove`, {
      method: 'POST',
      body: JSON.stringify({ asset_ids: assetIds }),
    }),
  smartCurateAlbum: (payload: {
    album_id?: string;
    title?: string;
    theme_category?: string;
    prompt_keywords: string;
    scope_type?: 'all' | 'source' | 'node';
    scope_id?: string;
    tag_name?: string;
    asset_ids?: string[];
    dry_run: boolean;
  }) =>
    apiFetch<{
      dry_run: boolean;
      total?: number;
      items?: AssetItem[];
      album_id?: string;
      added?: number;
      matched_total?: number;
    }>('/api/albums/smart-curate', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  listTagCatalog: () => apiFetch<{ categories: string[]; items: TagDefinition[] }>('/api/tags/catalog'),
  createTagDefinition: (payload: { name: string; category?: string; emoji?: string; color?: string }) =>
    apiFetch<TagDefinition>('/api/tags/catalog', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  updateTagDefinition: (
    tagId: string,
    payload: { name?: string; category?: string; emoji?: string; color?: string },
  ) =>
    apiFetch<TagDefinition & { skipped_locked?: number }>(`/api/tags/catalog/${tagId}`, {
      method: 'PATCH',
      body: JSON.stringify(payload),
    }),
  deleteTagDefinition: (tagId: string) =>
    apiFetch<{ deleted: string }>(`/api/tags/catalog/${tagId}`, { method: 'DELETE' }),
  getAssetTags: (assetId: string) =>
    apiFetch<{ asset_id: string; items: Array<{ id: string; tag_value: string; source: string }> }>(
      `/api/assets/${assetId}/tags`,
    ),
  batchUpdateAssetTags: (
    assetIds: string[],
    addTags: string[] = [],
    removeTags: string[] = [],
    allowLockedAppend = false,
  ) =>
    apiFetch<{ updated_assets: number; skipped_locked: number }>('/api/assets/batch-tags', {
      method: 'POST',
      body: JSON.stringify({
        asset_ids: assetIds,
        add_tags: addTags,
        remove_tags: removeTags,
        allow_locked_append: allowLockedAppend,
      }),
    }),
  listPeople: (includeHidden = false) =>
    apiFetch<{ hidden_count?: number; items: PersonItem[] }>(
      `/api/people?include_hidden=${includeHidden}`,
    ),
  renamePerson: (personId: string, name: string) =>
    apiFetch<{ id: string; name: string }>(`/api/people/${personId}`, {
      method: 'PATCH',
      body: JSON.stringify({ name }),
    }),
  mergePeople: (sourceIds: string[], targetId: string) =>
    apiFetch<{ target_id: string; merged: number }>('/api/people/merge', {
      method: 'POST',
      body: JSON.stringify({ source_ids: sourceIds, target_id: targetId }),
    }),
  hidePerson: (personId: string, isHidden = true) =>
    apiFetch<{ id: string; is_hidden: boolean }>(`/api/people/${personId}/hide`, {
      method: 'PATCH',
      body: JSON.stringify({ is_hidden: isHidden }),
    }),
  reclusterPeople: () =>
    apiFetch<{
      merged_clusters: number;
      total_people: number;
      merges: Array<{ from_label: string; to_label: string; similarity: number; moved_faces: number }>;
    }>('/api/people/recluster', { method: 'POST' }),
  moveAssetsToPerson: (assetIds: string[], targetPersonId: string, sourcePersonId?: string) =>
    apiFetch<{ target_person_id: string; moved: number; added: number; skipped_locked: number }>(
      '/api/people/move-assets',
      {
        method: 'POST',
        body: JSON.stringify({
          asset_ids: assetIds,
          target_person_id: targetPersonId,
          source_person_id: sourcePersonId ?? null,
        }),
      },
    ),
  setPersonCover: (personId: string, payload: { asset_id?: string; face_id?: string }) =>
    apiFetch<{ id: string; cover_face_id: string | null; cover_asset_id: string | null }>(
      `/api/people/${personId}/cover`,
      { method: 'PATCH', body: JSON.stringify(payload) },
    ),
  getPeopleMergeSuggestions: () =>
    apiFetch<{ items: SimilarPersonPair[] }>('/api/people/merge-suggestions'),
  dismissPeopleMerge: (personA: string, personB: string) =>
    apiFetch<{ dismissed: string[] }>('/api/people/dismiss-merge', {
      method: 'POST',
      body: JSON.stringify({ person_a: personA, person_b: personB }),
    }),
  getAiStatus: () => apiFetch<AiStatus>('/api/ai/status'),
  retryOcr: () => apiFetch<{ queued: number }>('/api/ai/ocr/retry', { method: 'POST' }),
  triggerAiAnalysis: (
    force = false,
    scopeType: 'all' | 'source' | 'album' | 'node' = 'all',
    scopeId?: string,
  ) =>
    apiFetch<AiStatus['progress']>('/api/ai/analyze-pending', {
      method: 'POST',
      body: JSON.stringify({ force, scope_type: scopeType, scope_id: scopeId ?? null }),
    }),
  getVlmPresets: () =>
    apiFetch<{ presets: AiProviderPreset[]; default_prompt: string }>('/api/ai/vlm-presets'),
  getVlmConfig: () => apiFetch<VlmConfig>('/api/ai/vlm-config'),
  updateVlmConfig: (cfg: VlmConfig) =>
    apiFetch<{ saved: boolean; enabled: boolean; preset_id: string; model: string; has_api_key: boolean }>(
      '/api/ai/vlm-config',
      {
        method: 'PUT',
        body: JSON.stringify(cfg),
      },
    ),
  testVlmConfig: (cfg: VlmConfig) =>
    apiFetch<VlmTestResult>('/api/ai/vlm-test', {
      method: 'POST',
      body: JSON.stringify(cfg),
    }),
  getPlacesStats: () => apiFetch<PlacesStats>('/api/places/stats'),
  getPlaceClusters: (query: URLSearchParams, signal: AbortSignal) =>
    apiFetch<{ clusters: PlaceCluster[] }>(`/api/places/map?${query}`, { signal }),
  getPlacePhotos: (query: URLSearchParams, signal: AbortSignal) =>
    apiFetch<{ items: AssetItem[]; total: number }>(`/api/places/map/photos?${query}`, { signal }),
  getAssetOcr: (id: string, signal: AbortSignal) =>
    apiFetch<OcrResult>(`/api/assets/${id}/ocr`, { signal }),
  createBurstAlbum: (groupId: string, ids: string[], coverId: string) =>
    apiFetch<{ album_id: string; count: number; created: boolean }>('/api/dedup/burst-album', {
      method: 'POST', body: JSON.stringify({ group_id: groupId, asset_ids: ids, cover_id: coverId }),
    }),
  search: (payload: {
    search_mode?: SearchMode;
    query?: string;
    node_id?: string;
    album_id?: string;
    person_id?: string;
    person_ids?: string[];
    source_id?: string;
    device?: string;
    media_kind?: string;
    dominant_subject?: string;
    triage_status?: string;
    city?: string;
    cities?: string[];
    themes?: string[];
    tags?: string[];
    year?: string;
    year_month?: string;
    day?: string;
    locked_only?: boolean;
    limit?: number;
  }) =>
    apiFetch<{ total: number; items: AssetItem[] }>('/api/search', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  getOrganizeSettings: () =>
    apiFetch<{
      mode: 'move' | 'copy';
      target_root: string;
      in_place?: boolean;
      materialize_event_albums?: boolean;
      junk_strategy?: 'quarantine' | 'receipts';
    }>('/api/organize/settings'),
  generateProposals: (payload: {
    target_root?: string;
    in_place?: boolean;
    mode: 'move' | 'copy';
    materialize_event_albums: boolean;
    junk_strategy: 'quarantine' | 'receipts';
    force_regenerate?: boolean;
    scope_type?: 'all' | 'source' | 'album' | 'node';
    scope_id?: string;
  }) =>
    apiFetch<{ created: number; updated: number; skipped: number; skipped_locked?: number; target_root: string; in_place?: boolean }>(
      '/api/proposals/generate',
      { method: 'POST', body: JSON.stringify(payload) },
    ),
  listProposals: (status = 'all') =>
    apiFetch<{ summary: Record<string, number>; items: ProposalItem[] }>(
      `/api/proposals?status=${encodeURIComponent(status)}`,
    ),
  updateProposal: (
    id: string,
    payload: { proposed_node_id?: string; action_type?: string; status?: string },
  ) =>
    apiFetch<ProposalItem>(`/api/proposals/${id}`, {
      method: 'PATCH',
      body: JSON.stringify(payload),
    }),
  batchProposalAction: (
    action: 'approve_all' | 'approve_normal_skip_junk' | 'approve_selected' | 'reject_selected',
    proposalIds: string[] = [],
  ) =>
    apiFetch<{ updated: number }>('/api/proposals/batch-action', {
      method: 'POST',
      body: JSON.stringify({ action, proposal_ids: proposalIds }),
    }),
  executeBatch: (mode?: 'move' | 'copy', proposalIds?: string[]) =>
    apiFetch<{
      batch_id: string;
      mode: string;
      total: number;
      success_count: number;
      failed_count: number;
      status: string;
    }>('/api/batches/execute', {
      method: 'POST',
      body: JSON.stringify({ mode, proposal_ids: proposalIds }),
    }),
  quickOrganize: (payload: {
    target_root?: string;
    in_place?: boolean;
    mode: 'move' | 'copy';
    materialize_event_albums: boolean;
    junk_strategy: 'quarantine' | 'receipts';
    include_junk: boolean;
    scope_type?: 'all' | 'source' | 'album' | 'node';
    scope_id?: string;
  }) =>
    apiFetch<{
      generated: { created: number; updated: number; skipped: number; skipped_locked?: number; target_root: string; in_place?: boolean };
      approved_count: number;
      batch: {
        batch_id: string;
        mode: string;
        total: number;
        success_count: number;
        failed_count: number;
        status: string;
      };
      target_root: string;
      in_place?: boolean;
      mode: string;
    }>('/api/organize/quick-execute', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  listBatches: (category = 'all') =>
    apiFetch<ExecutionBatchesResponse>(
      category && category !== 'all'
        ? `/api/batches?category=${encodeURIComponent(category)}`
        : '/api/batches',
    ),
  rollbackBatch: (batchId: string) =>
    apiFetch<{ batch_id: string; reverted_count: number; errors: string[]; status: string }>(
      `/api/batches/${batchId}/rollback`,
      { method: 'POST' },
    ),

  getDedupGroups: (maxHamming = 6) =>
    apiFetch<DedupGroupsResponse>(`/api/dedup/groups?max_hamming=${maxHamming}`),
  getRecoverableDedupAssets: () =>
    apiFetch<{ total: number; items: RecoverableAssetItem[] }>('/api/dedup/recoverable'),
  autoCleanDedup: (payload: {
    scope: 'exact_only' | 'exact_and_high_burst';
    delete_mode: 'trash' | 'permanent';
    selected_deletes?: Array<{ asset_id: string; keep_id: string }>;
    max_hamming?: number;
  }) =>
    apiFetch<{
      batch_id: string | null;
      deleted_count: number;
      reclaimed_bytes: number;
      skipped: Array<{ id: string; reason: string }>;
      delete_mode: string;
      pending_similar_count?: number;
    }>('/api/dedup/auto-clean', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  getDedupSettings: () => apiFetch<DedupSettings>('/api/dedup/settings'),
  saveDedupSettings: (payload: DedupSettings) =>
    apiFetch<DedupSettings>('/api/dedup/settings', {
      method: 'PUT',
      body: JSON.stringify(payload),
    }),
  triageAssets: (
    assetIds: string[],
    triageStatus: 'normal' | 'junk_confirmed' | 'ignored',
    junkReason?: string,
  ) =>
    apiFetch<{ updated: number; triage_status: string }>('/api/dedup/triage', {
      method: 'POST',
      body: JSON.stringify({
        asset_ids: assetIds,
        triage_status: triageStatus,
        junk_reason: junkReason,
      }),
    }),
  trashJunkAssets: (assetIds: string[], deleteMode: 'trash' | 'permanent' = 'trash') =>
    apiFetch<{
      batch_id: string | null;
      deleted_count: number;
      reclaimed_bytes: number;
      skipped: Array<{ id: string; reason: string }>;
      delete_mode: string;
    }>('/api/dedup/trash-junk', {
      method: 'POST',
      body: JSON.stringify({ asset_ids: assetIds, delete_mode: deleteMode }),
    }),

  getRenamePresets: () =>
    apiFetch<{ presets: RenamePreset[]; variables: RenameVariable[] }>('/api/rename/presets'),
  previewRename: (payload: {
    template: string;
    asset_ids?: string[];
    node_id?: string;
    album_id?: string;
    person_id?: string;
    city?: string;
  }, signal?: AbortSignal) =>
    apiFetch<{ total: number; changed_count: number; items: RenamePreviewItem[] }>(
      '/api/rename/preview',
      { method: 'POST', body: JSON.stringify(payload), signal },
    ),
  executeRename: (items: Array<{ asset_id: string; new_name: string }>, scopeLabel?: string) =>
    apiFetch<{ batch_id: string; success_count: number; failed_count: number; status: string }>(
      '/api/rename/execute',
      { method: 'POST', body: JSON.stringify({ items, scope_label: scopeLabel }) },
    ),

  getOverview: () => apiFetch<SystemOverview>('/api/system/overview'),
  getUserPreferences: () =>
    apiFetch<{
      preferences: UserPreferences;
      locked_sources_count: number;
      locked_assets_count: number;
    }>('/api/system/preferences'),
  saveUserPreferences: (prefs: Partial<UserPreferences>) =>
    apiFetch<{
      preferences: UserPreferences;
      locked_sources_count: number;
      locked_assets_count: number;
    }>('/api/system/preferences', {
      method: 'PUT',
      body: JSON.stringify(prefs),
    }),
  getVersion: () =>
    apiFetch<{ app_name: string; version: string; platform: string; update_config: UpdateConfig }>(
      '/api/system/version',
    ),
  saveUpdateConfig: (cfg: Partial<UpdateConfig>) =>
    apiFetch<{ update_config: UpdateConfig }>('/api/system/update-config', {
      method: 'PUT',
      body: JSON.stringify(cfg),
    }),
  checkUpdate: () =>
    apiFetch<UpdateCheckResult>('/api/system/check-update', { method: 'POST' }),
  downloadUpdate: (payload: { url: string; sha256?: string; file_name?: string }) =>
    apiFetch<UpdateDownloadState>('/api/system/download-update', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  getUpdateProgress: () => apiFetch<UpdateDownloadState>('/api/system/update-progress'),
};

export function subscribeEvents(
  handlers: Record<string, (data: unknown) => void>,
): () => void {
  const { baseUrl, token } = cachedConnection;
  const suffix = token ? `?token=${encodeURIComponent(token)}` : '';
  const es = new EventSource(`${baseUrl}/api/events/stream${suffix}`);

  for (const [eventName, fn] of Object.entries(handlers)) {
    es.addEventListener(eventName, (ev) => {
      try {
        fn(JSON.parse((ev as MessageEvent).data));
      } catch {
        fn({});
      }
    });
  }

  return () => es.close();
}
