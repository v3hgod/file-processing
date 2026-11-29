export interface TaxonomyNode {
  id: string;
  parent_id: string | null;
  media_type: 'photo' | 'audio' | 'document' | 'video';
  name: string;
  slug: string;
  level: number;
  node_kind: string;
  folder_name: string;
  sort_order: number;
  is_enabled: boolean;
  is_system: boolean;
  direct_count: number;
  asset_count: number;
  cover_asset_ids: string[];
  children: TaxonomyNode[];
}

export interface MediaSource {
  id: string;
  path: string;
  label: string;
  enabled_media_types: string[];
  watch_enabled: boolean;
  last_scanned_at: string | null;
  asset_count: number;
  created_at: string;
}

export interface ScanStatus {
  is_scanning: boolean;
  job_id: string | null;
  current_source: string;
  discovered: number;
  processed: number;
  skipped: number;
  failed: number;
  started_at: string | null;
  finished_at: string | null;
  last_error: string | null;
}

export interface AssetItem {
  id: string;
  media_type: string;
  file_name: string;
  extension: string;
  current_path: string;
  file_size: number;
  blur_score?: number | null;
  width: number | null;
  height: number | null;
  captured_at: string | null;
  triage_status: 'normal' | 'junk_suspected' | 'junk_confirmed' | 'ignored';
  junk_reason: string | null;
  primary_node_id: string | null;
  node_name: string | null;
  primary_confidence: number | null;
  classification_reason: string | null;
  preview_status: string;
  camera_model: string | null;
  latitude: number | null;
  longitude: number | null;
  city: string | null;
  dominant_subject: string | null;
  is_screenshot: boolean;
  face_count?: number;
  ocr_text?: string | null;
  semantic_score?: number | null;
}

export interface AiStatus {
  progress: {
    is_running: boolean;
    total: number;
    processed: number;
    failed: number;
    current_file: string;
    last_error: string | null;
  };
  counts: {
    pending_stage2: number;
    done_stage2: number;
    indexed_vectors: number;
  };
  engines: {
    face: { loaded: boolean; provider: string; last_error: string | null };
    clip: { loaded: boolean; model_name: string; device: string; last_error: string | null };
    ocr: { loaded: boolean; last_error: string | null };
  };
}

export interface VlmConfig {
  enabled: boolean;
  provider: 'ollama' | 'openai_compat';
  base_url: string;
  model: string;
  api_key: string;
}

export interface TimelineGroup {
  year_month: string;
  label: string;
  count: number;
  items: AssetItem[];
}

export interface AlbumItem {
  id: string;
  title: string;
  album_type: 'event_auto' | 'folder_inherited' | 'virtual_curated';
  physical_folder_name: string | null;
  cover_asset_id: string | null;
  start_at: string | null;
  end_at: string | null;
  location_summary: string | null;
  description: string | null;
  asset_count: number;
}

export interface PersonItem {
  id: string;
  name: string | null;
  display_label: string;
  cover_face_id: string | null;
  asset_count: number;
}

export interface PlaceStat {
  label: string;
  filter_city?: string;
  country?: string | null;
  province?: string | null;
  city?: string | null;
  asset_count: number;
  cover_asset_id: string | null;
}

export interface ProposalItem {
  id: string;
  asset_id: string;
  file_name: string;
  current_path: string;
  triage_status: string;
  junk_reason: string | null;
  proposed_node_id: string | null;
  proposed_node_name: string | null;
  proposed_album_id: string | null;
  proposed_album_title: string | null;
  proposed_target_path: string;
  action_type: 'move' | 'copy' | 'quarantine' | 'skip';
  reason: string;
  confidence: number;
  status: 'pending' | 'approved' | 'modified' | 'rejected' | 'executed';
}

export interface ExecutionBatchItem {
  id: string;
  mode: 'move' | 'copy' | 'rename' | 'dedup';
  target_root: string;
  total_count: number;
  success_count: number;
  failed_count: number;
  status: 'running' | 'completed' | 'partial_failed' | 'rolled_back';
  created_at: string;
  completed_at: string | null;
  rolled_back_at: string | null;
}

export interface DuplicateGroupItem {
  id: string;
  file_name: string;
  current_path: string;
  file_size: number;
  width: number | null;
  height: number | null;
  blur_score: number | null;
  captured_at: string | null;
  camera_model?: string | null;
  has_gps?: boolean;
  triage_status: string;
  is_recommended_keep: boolean;
}

export interface DuplicateGroup {
  group_id: string;
  kind: 'exact_sha256' | 'near_phash';
  similarity_level?: 'exact' | 'high_burst' | 'normal_similar';
  max_distance?: number;
  count: number;
  reclaimable_bytes: number;
  recommended_keep_id: string;
  items: DuplicateGroupItem[];
}

export interface DedupGroupsResponse {
  exact_count: number;
  similar_count: number;
  exact_reclaimable_bytes: number;
  similar_reclaimable_bytes: number;
  total_reclaimable_bytes: number;
  exact_groups: DuplicateGroup[];
  similar_groups: DuplicateGroup[];
}

export interface DedupSettings {
  auto_dedup_after_scan: boolean;
  auto_scope: 'exact_only' | 'exact_and_high_burst';
  delete_mode: 'trash' | 'permanent';
}

export interface RenamePreset {
  id: string;
  name: string;
  template: string;
}

export interface RenameVariable {
  token: string;
  label: string;
}

export interface RenamePreviewItem {
  asset_id: string;
  old_name: string;
  new_name: string;
  current_path: string;
  new_path: string;
  changed: boolean;
  scene_label: string;
}

export interface SystemOverview {
  app_name: string;
  version: string;
  total_photos: number;
  weekly_new: number;
  categorized_pct: number;
  categories_count: number;
  subcategories_count: number;
  sources_count: number;
  watching_count: number;
  dedup_groups_count: number;
  dedup_exact_count: number;
  dedup_reclaimable_bytes: number;
  people_count: number;
  cities_count: number;
  pending_proposals_count: number;
  junk_suspected_count: number;
  recent_batches: ExecutionBatchItem[];
  recent_albums: AlbumItem[];
}

export interface UpdateConfig {
  auto_check: boolean;
  channel: string;
  primary_url: string;
  backup_url: string;
  custom_url: string;
  ignored_version: string;
}

export interface UpdateCheckResult {
  status: 'latest' | 'update_available' | 'offline';
  has_newer_version: boolean;
  is_ignored: boolean;
  current_version: string;
  latest_version: string;
  release_date?: string;
  force_update?: boolean;
  changelog: string[];
  download_url?: string;
  backup_download_url?: string;
  sha256?: string;
  size_bytes?: number;
  channel_used: string;
  errors?: string[];
  message: string;
}

export interface UpdateDownloadState {
  is_downloading: boolean;
  progress_percent: number;
  downloaded_bytes: number;
  total_bytes: number;
  installer_path: string | null;
  error: string | null;
  verified_sha256: boolean;
}

export type ActiveView =
  | 'home'
  | 'mindmap'
  | 'timeline'
  | 'albums'
  | 'people'
  | 'places'
  | 'dedup'
  | 'organize';
