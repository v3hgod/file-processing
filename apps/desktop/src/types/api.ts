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
  is_locked?: boolean;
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
  duration_ms?: number | null;
  live_video?: { id: string; file_name: string; current_path: string } | null;
  id: string;
  source_id?: string | null;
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
  is_locked?: boolean;
  source_locked?: boolean;
  tags?: string[];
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
    skipped?: number;
    current_file: string;
    last_error: string | null;
  };
  counts: {
    pending_stage2: number;
    done_stage2: number;
    indexed_vectors: number;
    ocr_pending?: number;
    ocr_ready?: number;
    ocr_failed?: number;
  };
  engines: {
    face: { loaded: boolean; provider: string; last_error: string | null };
    clip: { loaded: boolean; model_name: string; device: string; last_error: string | null };
    ocr: { loaded: boolean; last_error: string | null };
  };
}

export interface AiModelOption {
  id: string;
  label: string;
}

export interface AiProviderPreset {
  id: string;
  name: string;
  vendor: string;
  region: string;
  protocol: 'ollama' | 'openai_compat' | 'anthropic';
  default_base_url: string;
  default_model: string;
  models: AiModelOption[];
  key_placeholder: string;
  key_hint: string;
  needs_key: boolean;
}

export interface VlmConfig {
  allow_cloud?: boolean;
  analysis_mode?: 'low_confidence' | 'all';
  enabled: boolean;
  preset_id?: string;
  provider: 'ollama' | 'openai_compat' | 'anthropic';
  base_url: string;
  model: string;
  api_key: string;
  has_api_key?: boolean;
  custom_prompt?: string;
}

export interface VlmTestResult {
  ok: boolean;
  latency_ms: number;
  reply?: string;
  message: string;
}

export interface TimelineGroup {
  year_month: string;
  label: string;
  count: number;
  items: AssetItem[];
}

export type LibraryScale = 'year' | 'month' | 'day' | 'all';
export type SearchMode = 'auto' | 'text' | 'name' | 'semantic';

export interface LibrarySummary {
  key: string;
  label: string;
  count: number;
  cover_id: string;
  cover_ids?: string[];
}

export interface PlaceCluster {
  row: number;
  column: number;
  latitude: number;
  longitude: number;
  count: number;
  cover_id: string;
  label?: string | null;
}

export interface PlaceBounds {
  south: number;
  north: number;
  west: number;
  east: number;
}

export interface OcrResult {
  text: string | null;
  status: 'legacy' | 'not_analyzed' | 'pending' | 'ready' | 'failed';
  lines: Array<{ text: string; quad: Array<[number, number]>; confidence: number | null }>;
  error: string | null;
}

export interface AlbumThemeItem {
  id: string;
  name: string;
  icon: string;
  is_system: boolean;
}

export interface AlbumItem {
  id: string;
  title: string;
  album_type: 'event_auto' | 'folder_inherited' | 'virtual_curated';
  theme_category?: string;
  is_locked?: boolean;
  physical_folder_name: string | null;
  cover_asset_id: string | null;
  start_at: string | null;
  end_at: string | null;
  location_summary: string | null;
  description: string | null;
  asset_count: number;
}

export interface TagDefinition {
  id: string;
  name: string;
  category: string;
  emoji: string;
  color: string;
  is_system: boolean;
  asset_count: number;
}

export interface PersonItem {
  id: string;
  name: string | null;
  display_label: string;
  cover_face_id: string | null;
  cover_asset_id?: string | null;
  is_hidden?: boolean;
  asset_count: number;
}

export interface SimilarPersonPair {
  target_id: string;
  target_label: string;
  target_cover_face_id: string | null;
  target_count: number;
  source_id: string;
  source_label: string;
  source_cover_face_id: string | null;
  source_count: number;
  similarity: number;
  co_occur_count: number;
}

export interface RecoverableAssetItem {
  id: string;
  file_name: string;
  current_path: string;
  file_size: number;
  width: number | null;
  height: number | null;
  triage_status: string;
  junk_reason: string | null;
  captured_at: string | null;
}

export interface PlaceStat {
  label: string;
  filter_city?: string;
  country?: string | null;
  province?: string | null;
  city?: string | null;
  asset_count: number;
  cover_asset_id: string | null;
  bounds?: PlaceBounds;
}

export interface CountryPlaceStat {
  label: string;
  asset_count: number;
  cover_asset_id: string;
  bounds: PlaceBounds;
}

export interface PlacesStats {
  gps_total: number;
  places: PlaceStat[];
  countries?: CountryPlaceStat[];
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

export interface ExecutionSampleItem {
  src_name: string;
  dst_name: string;
  action: string;
  status: string;
}

export interface ExecutionBatchItem {
  id: string;
  mode: 'move' | 'copy' | 'rename' | 'dedup';
  batch_category?: string;
  category_key?: 'move' | 'copy' | 'rename' | 'dedup' | string;
  category_label?: string;
  type_description?: string;
  can_rollback?: boolean;
  target_root: string;
  total_count: number;
  success_count: number;
  failed_count: number;
  status: 'running' | 'completed' | 'partial_failed' | 'rolled_back';
  created_at: string;
  completed_at: string | null;
  rolled_back_at: string | null;
  sample_items?: ExecutionSampleItem[];
}

export interface ExecutionBatchesResponse {
  items: ExecutionBatchItem[];
  counts?: {
    all: number;
    move: number;
    copy: number;
    archive: number;
    rename: number;
    dedup: number;
  };
  summary?: {
    total_batches: number;
    total_files: number;
    total_success: number;
    rollback_ready_count: number;
    rolled_back_count: number;
  };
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

export interface SmartCollection {
  id: string;
  title: string;
  subtitle: string;
  accent: string;
  asset_count: number;
  cover_asset_ids: string[];
  filter: {
    media_kind?: string;
    dominant_subject?: string;
    themes?: string[];
  };
}

export interface GalleryFacets {
  devices: Array<{ value: string; label: string; count: number }>;
  sources: Array<{ id: string; label: string; count: number }>;
  media_types: Array<{ id: string; label: string; count: number }>;
  people: Array<{ id: string; label: string; cover_face_id: string | null; asset_count: number }>;
  places: Array<{ city: string; label: string; asset_count: number }>;
  themes: Array<{ label: string; emoji: string; asset_count: number }>;
  years: string[];
  months?: string[];
  smart_collections: SmartCollection[];
}

export interface GalleryFilterState {
  device: string;
  sourceId: string;
  mediaKind: string;
  personIds: string[];
  cities: string[];
  themes: string[];
  tags?: string[];
  year: string;
  yearMonth?: string;
  day?: string;
}

export interface UserPreferences {
  theme_mode: 'light' | 'auto';
  accent_color: string;
  density: 'compact' | 'standard' | 'relaxed';
  grid_thumb_size: number;
  show_card_badges: boolean;
  show_donate_card: boolean;
  default_organize_mode: 'copy' | 'move';
  default_target_root: string;
  default_junk_strategy: 'quarantine' | 'receipts';
  materialize_event_albums: boolean;
  default_rename_template: string;
  custom_rename_presets: Array<{ id: string; name: string; template: string }>;
  cluster_custom_enabled: boolean;
  cluster_max_gap_hours: number;
  cluster_max_distance_km: number;
  cluster_min_assets: number;
  confirm_batch_threshold: number;
  offline_privacy_lock: boolean;
}

export interface KnowledgeGraphNode {
  id: string;
  kind: 'hub' | 'category' | 'person' | 'city' | 'tag' | 'album';
  label: string;
  subtitle: string;
  count: number;
  cover_asset_id?: string | null;
  cover_face_id?: string | null;
  filter: {
    node_id?: string;
    person_id?: string;
    city?: string;
    tag?: string;
    album_id?: string;
  };
}

export interface KnowledgeGraphEdge {
  id: string;
  source: string;
  target: string;
  relation: string;
  weight: number;
}

export interface KnowledgeGraphResponse {
  total_assets: number;
  nodes: KnowledgeGraphNode[];
  edges: KnowledgeGraphEdge[];
}

export type ActiveView =
  | 'home'
  | 'library'
  | 'mindmap'
  | 'albums'
  | 'people'
  | 'places'
  | 'tags'
  | 'dedup'
  | 'organize'
  | 'settings';
