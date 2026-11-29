import type {
  AiStatus,
  AlbumItem,
  AssetItem,
  DedupGroupsResponse,
  DedupSettings,
  ExecutionBatchItem,
  MediaSource,
  PersonItem,
  PlaceStat,
  ProposalItem,
  RenamePreset,
  RenamePreviewItem,
  RenameVariable,
  ScanStatus,
  SystemOverview,
  TaxonomyNode,
  TimelineGroup,
  UpdateCheckResult,
  UpdateConfig,
  UpdateDownloadState,
  VlmConfig,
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

export function buildThumbUrl(assetId: string): string {
  const { baseUrl, token } = cachedConnection;
  const suffix = token ? `?token=${encodeURIComponent(token)}` : '';
  return `${baseUrl}/api/media/${assetId}/thumb${suffix}`;
}

export function buildOriginalUrl(assetId: string): string {
  const { baseUrl, token } = cachedConnection;
  const suffix = token ? `?token=${encodeURIComponent(token)}` : '';
  return `${baseUrl}/api/media/${assetId}/original${suffix}`;
}

export function buildFaceThumbUrl(faceId: string): string {
  const { baseUrl, token } = cachedConnection;
  const suffix = token ? `?token=${encodeURIComponent(token)}` : '';
  return `${baseUrl}/api/faces/${faceId}/thumb${suffix}`;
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
    try {
      const parsed = JSON.parse(body);
      if (parsed?.detail) throw new Error(String(parsed.detail));
    } catch {
      // plain text fallback
    }
    throw new Error(body || `请求失败 (${res.status})`);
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
  getTimeline: (triageStatus = 'all', q = '') => {
    const sp = new URLSearchParams({ triage_status: triageStatus });
    if (q) sp.set('q', q);
    return apiFetch<{ total: number; groups: TimelineGroup[] }>(`/api/timeline?${sp.toString()}`);
  },
  assignNode: (assetId: string, nodeId: string, triageStatus?: string) =>
    apiFetch<{ asset_id: string; node_id: string }>(`/api/assets/${assetId}/assign-node`, {
      method: 'PATCH',
      body: JSON.stringify({ node_id: nodeId, triage_status: triageStatus }),
    }),
  batchAssignNode: (assetIds: string[], nodeId: string) =>
    apiFetch<{ updated_count: number }>('/api/assets/batch-assign-node', {
      method: 'POST',
      body: JSON.stringify({ asset_ids: assetIds, node_id: nodeId, triage_status: 'normal' }),
    }),

  listAlbums: () => apiFetch<{ items: AlbumItem[] }>('/api/albums'),
  reclusterAlbums: () =>
    apiFetch<{ albums_created: number; assets_grouped: number }>('/api/albums/recluster', {
      method: 'POST',
    }),
  createAlbum: (title: string, assetIds: string[] = []) =>
    apiFetch<{ id: string; title: string }>('/api/albums', {
      method: 'POST',
      body: JSON.stringify({ title, asset_ids: assetIds }),
    }),
  listPeople: () => apiFetch<{ items: PersonItem[] }>('/api/people'),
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
  getAiStatus: () => apiFetch<AiStatus>('/api/ai/status'),
  triggerAiAnalysis: (force = false) =>
    apiFetch<AiStatus['progress']>('/api/ai/analyze-pending', {
      method: 'POST',
      body: JSON.stringify({ force }),
    }),
  getVlmConfig: () => apiFetch<VlmConfig>('/api/ai/vlm-config'),
  updateVlmConfig: (cfg: VlmConfig) =>
    apiFetch<{ saved: boolean }>('/api/ai/vlm-config', {
      method: 'PUT',
      body: JSON.stringify(cfg),
    }),
  getPlacesStats: () => apiFetch<{ gps_total: number; places: PlaceStat[] }>('/api/places/stats'),
  search: (payload: {
    query?: string;
    node_id?: string;
    album_id?: string;
    triage_status?: string;
    city?: string;
  }) =>
    apiFetch<{ total: number; items: AssetItem[] }>('/api/search', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  getOrganizeSettings: () =>
    apiFetch<{
      mode: 'move' | 'copy';
      target_root: string;
      materialize_event_albums?: boolean;
      junk_strategy?: 'quarantine' | 'receipts';
    }>('/api/organize/settings'),
  generateProposals: (payload: {
    target_root: string;
    mode: 'move' | 'copy';
    materialize_event_albums: boolean;
    junk_strategy: 'quarantine' | 'receipts';
    force_regenerate?: boolean;
  }) =>
    apiFetch<{ created: number; updated: number; skipped: number; target_root: string }>(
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
  listBatches: () => apiFetch<{ items: ExecutionBatchItem[] }>('/api/batches'),
  rollbackBatch: (batchId: string) =>
    apiFetch<{ batch_id: string; reverted_count: number; errors: string[]; status: string }>(
      `/api/batches/${batchId}/rollback`,
      { method: 'POST' },
    ),

  getDedupGroups: (maxHamming = 6) =>
    apiFetch<DedupGroupsResponse>(`/api/dedup/groups?max_hamming=${maxHamming}`),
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

  getRenamePresets: () =>
    apiFetch<{ presets: RenamePreset[]; variables: RenameVariable[] }>('/api/rename/presets'),
  previewRename: (payload: {
    template: string;
    asset_ids?: string[];
    node_id?: string;
    album_id?: string;
  }) =>
    apiFetch<{ total: number; changed_count: number; items: RenamePreviewItem[] }>(
      '/api/rename/preview',
      { method: 'POST', body: JSON.stringify(payload) },
    ),
  executeRename: (items: Array<{ asset_id: string; new_name: string }>) =>
    apiFetch<{ batch_id: string; success_count: number; failed_count: number; status: string }>(
      '/api/rename/execute',
      { method: 'POST', body: JSON.stringify({ items }) },
    ),

  getOverview: () => apiFetch<SystemOverview>('/api/system/overview'),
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
