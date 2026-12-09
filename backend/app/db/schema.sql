-- Local Multimodal File Organizer - Phase 1 (Photo Module) SQLite Schema
-- Target Engine: SQLite 3.40+ with WAL mode, Foreign Keys, and FTS5 enabled.

PRAGMA foreign_keys = ON;

-- ============================================================================
-- 1. Media Sources & Incremental Watch Configuration
-- ============================================================================
CREATE TABLE IF NOT EXISTS media_sources (
    id TEXT PRIMARY KEY,
    path TEXT NOT NULL UNIQUE,
    label TEXT NOT NULL,
    enabled_media_types TEXT NOT NULL DEFAULT '["photo"]', -- JSON array: ["photo", "audio", "document", "video"]
    watch_enabled INTEGER NOT NULL DEFAULT 0,               -- 1 = active Watchdog incremental monitor
    is_locked INTEGER NOT NULL DEFAULT 0,                   -- 1 = locked library, protected from global mutations
    ignore_patterns_json TEXT NOT NULL DEFAULT '[]',        -- JSON array of glob/regex exclusions
    last_scanned_at TEXT,
    created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
    updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

-- ============================================================================
-- 2. Dynamic Multi-Level Taxonomy Node Tree (Root -> Major -> Subcategory -> ...)
-- ============================================================================
CREATE TABLE IF NOT EXISTS taxonomy_nodes (
    id TEXT PRIMARY KEY,
    parent_id TEXT REFERENCES taxonomy_nodes(id) ON DELETE CASCADE,
    media_type TEXT NOT NULL CHECK (media_type IN ('photo', 'audio', 'document', 'video')),
    name TEXT NOT NULL,
    slug TEXT NOT NULL,
    level INTEGER NOT NULL DEFAULT 0,                       -- 0=domain root(照片), 1=大类, 2=小类, 3+=custom
    node_kind TEXT NOT NULL CHECK (node_kind IN ('domain', 'category', 'subcategory', 'custom')),
    folder_name TEXT NOT NULL,                              -- Mapped directory segment on disk
    sort_order INTEGER NOT NULL DEFAULT 0,
    is_enabled INTEGER NOT NULL DEFAULT 1,                  -- 0 for reserved future domains (录音/文档/视频)
    is_system INTEGER NOT NULL DEFAULT 0,                   -- 1 for built-in seed nodes
    cover_asset_id TEXT,                                    -- Nullable UI preview cover (no circular FK)
    rules_json TEXT NOT NULL DEFAULT '{}',                  -- Matching hints/keywords/CLIP prompts
    created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
    updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

CREATE UNIQUE INDEX IF NOT EXISTS uq_taxonomy_root_name
    ON taxonomy_nodes(media_type, name) WHERE parent_id IS NULL;

CREATE UNIQUE INDEX IF NOT EXISTS uq_taxonomy_child_name
    ON taxonomy_nodes(parent_id, name) WHERE parent_id IS NOT NULL;

CREATE UNIQUE INDEX IF NOT EXISTS uq_taxonomy_slug
    ON taxonomy_nodes(media_type, slug);

CREATE INDEX IF NOT EXISTS idx_taxonomy_parent
    ON taxonomy_nodes(parent_id, sort_order);

-- ============================================================================
-- 3. Universal File Assets (Extensible across Photo / Audio / Document / Video)
-- ============================================================================
CREATE TABLE IF NOT EXISTS assets (
    id TEXT PRIMARY KEY,
    source_id TEXT REFERENCES media_sources(id) ON DELETE SET NULL,
    media_type TEXT NOT NULL CHECK (media_type IN ('photo', 'audio', 'document', 'video')),
    file_name TEXT NOT NULL,
    extension TEXT NOT NULL,
    original_path TEXT NOT NULL,
    current_path TEXT NOT NULL UNIQUE,
    file_size INTEGER NOT NULL,
    sha256 TEXT,                                            -- Exact duplicate detection
    perceptual_hash TEXT,                                   -- pHash / dHash for burst & near-duplicate detection
    blur_score REAL,                                        -- Sharpness metric (low score -> blurry junk candidate)
    width INTEGER,
    height INTEGER,
    duration_ms INTEGER,                                    -- Reserved for audio / video
    page_count INTEGER,                                     -- Reserved for documents
    captured_at TEXT,                                       -- EXIF DateTimeOriginal or media creation time (ISO8601)
    captured_tz TEXT,
    file_mtime TEXT NOT NULL,
    thumb_path TEXT,                                        -- Local WebP thumbnail cache path
    preview_status TEXT NOT NULL DEFAULT 'pending' CHECK (preview_status IN ('pending', 'ready', 'failed')),
    analysis_status TEXT NOT NULL DEFAULT 'pending' CHECK (analysis_status IN ('pending', 'fast_done', 'analyzing', 'done', 'failed')),
    analysis_error TEXT,
    triage_status TEXT NOT NULL DEFAULT 'normal' CHECK (triage_status IN ('normal', 'junk_suspected', 'junk_confirmed', 'ignored')),
    junk_reason TEXT,                                       -- screenshot | wechat_cache | sticker | receipt_qr | blurry | duplicate
    primary_node_id TEXT REFERENCES taxonomy_nodes(id) ON DELETE SET NULL,
    primary_confidence REAL,
    classification_reason TEXT,
    metadata_json TEXT NOT NULL DEFAULT '{}',               -- Raw/extensible metadata payload
    is_missing INTEGER NOT NULL DEFAULT 0,                  -- 1 if source file vanished outside app
    is_locked INTEGER NOT NULL DEFAULT 0,                   -- 1 = locked asset, protected from global mutations
    created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
    updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

CREATE INDEX IF NOT EXISTS idx_assets_type_captured
    ON assets(media_type, captured_at DESC);

CREATE INDEX IF NOT EXISTS idx_assets_sha256
    ON assets(sha256) WHERE sha256 IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_assets_phash
    ON assets(perceptual_hash) WHERE perceptual_hash IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_assets_primary_node
    ON assets(primary_node_id);

CREATE INDEX IF NOT EXISTS idx_assets_triage_analysis
    ON assets(triage_status, analysis_status);

CREATE TABLE IF NOT EXISTS live_photo_components (
    asset_id TEXT PRIMARY KEY REFERENCES assets(id) ON DELETE CASCADE,
    content_identifier TEXT
);

CREATE INDEX IF NOT EXISTS idx_live_photo_content
    ON live_photo_components(content_identifier) WHERE content_identifier IS NOT NULL;

CREATE TABLE IF NOT EXISTS live_photo_pairs (
    photo_id TEXT PRIMARY KEY REFERENCES assets(id) ON DELETE CASCADE,
    video_id TEXT NOT NULL UNIQUE REFERENCES assets(id) ON DELETE CASCADE
);

-- ============================================================================
-- 4. Photo-Specific Indexed Details (Fast SQL Filtering for Timeline/GPS/Subject)
-- ============================================================================
CREATE TABLE IF NOT EXISTS photo_details (
    asset_id TEXT PRIMARY KEY REFERENCES assets(id) ON DELETE CASCADE,
    camera_make TEXT,
    camera_model TEXT,
    lens_model TEXT,
    iso INTEGER,
    f_number REAL,
    exposure_time TEXT,
    focal_length REAL,
    latitude REAL,
    longitude REAL,
    altitude REAL,
    country TEXT,
    province TEXT,
    city TEXT,
    district TEXT,
    poi_name TEXT,
    location_source TEXT CHECK (location_source IN ('exif_gps', 'manual', 'inferred')),
    is_screenshot INTEGER NOT NULL DEFAULT 0,
    has_faces INTEGER NOT NULL DEFAULT 0,
    face_count INTEGER NOT NULL DEFAULT 0,
    dominant_subject TEXT CHECK (dominant_subject IN ('portrait', 'location', 'landscape', 'life', 'junk')),
    ocr_text TEXT
);

CREATE INDEX IF NOT EXISTS idx_photo_location
    ON photo_details(country, province, city);

CREATE INDEX IF NOT EXISTS idx_photo_subject
    ON photo_details(dominant_subject);

CREATE INDEX IF NOT EXISTS idx_photo_faces
    ON photo_details(has_faces, face_count);

-- ============================================================================
-- 5. Multi-Dimensional Tags & Full-Text Search (FTS5)
-- ============================================================================
CREATE TABLE IF NOT EXISTS photo_ocr_jobs (
    asset_id TEXT PRIMARY KEY REFERENCES assets(id) ON DELETE CASCADE,
    generation TEXT NOT NULL,
    file_mtime_ns INTEGER NOT NULL,
    file_size INTEGER NOT NULL,
    sha256 TEXT,
    status TEXT NOT NULL CHECK (status IN ('pending', 'ready', 'failed')),
    boxes_json TEXT,
    error TEXT
);

CREATE INDEX IF NOT EXISTS idx_photo_ocr_status ON photo_ocr_jobs(status);

CREATE TABLE IF NOT EXISTS asset_tags (
    id TEXT PRIMARY KEY,
    asset_id TEXT NOT NULL REFERENCES assets(id) ON DELETE CASCADE,
    dimension TEXT NOT NULL CHECK (dimension IN ('portrait', 'location', 'landscape', 'life', 'system', 'custom')),
    tag_value TEXT NOT NULL,
    confidence REAL NOT NULL DEFAULT 1.0,
    source TEXT NOT NULL CHECK (source IN ('exif', 'clip', 'vlm', 'ocr', 'rule', 'face', 'manual')),
    created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
    UNIQUE(asset_id, dimension, tag_value)
);

CREATE INDEX IF NOT EXISTS idx_asset_tags_lookup
    ON asset_tags(dimension, tag_value);

CREATE INDEX IF NOT EXISTS idx_asset_tags_asset
    ON asset_tags(asset_id);

-- Synchronized by fts_sync.py inside DB write transactions.
-- Note: CJK text is pre-segmented (jieba / bigrams + space separation) before indexing
-- so 2-character Chinese terms (e.g. "杭州", "妈妈") match cleanly under unicode61.
CREATE VIRTUAL TABLE IF NOT EXISTS assets_fts USING fts5(
    asset_id UNINDEXED,
    file_name,
    ocr_text,
    location_text,
    tags_text,
    album_titles,
    people_names,
    tokenize = 'unicode61'
);

-- ============================================================================
-- 6. People & Face Clustering (InsightFace 512-d Vectors)
-- ============================================================================
CREATE TABLE IF NOT EXISTS people (
    id TEXT PRIMARY KEY,
    name TEXT,                                              -- User-assigned name (e.g. "妈妈"), nullable until named
    display_label TEXT NOT NULL,                            -- Fallback label (e.g. "未命名人物 #1")
    cover_face_id TEXT,                                     -- Nullable preview face crop id (no circular FK)
    cover_asset_id TEXT,                                    -- Optional manual asset cover fallback
    is_hidden INTEGER NOT NULL DEFAULT 0,                   -- Hide passersby / low-interest clusters
    merged_into_id TEXT REFERENCES people(id) ON DELETE SET NULL,
    created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
    updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

CREATE TABLE IF NOT EXISTS asset_faces (
    id TEXT PRIMARY KEY,
    asset_id TEXT NOT NULL REFERENCES assets(id) ON DELETE CASCADE,
    person_id TEXT REFERENCES people(id) ON DELETE SET NULL,
    bbox_x REAL NOT NULL,                                   -- Normalized 0.0 ~ 1.0
    bbox_y REAL NOT NULL,
    bbox_w REAL NOT NULL,
    bbox_h REAL NOT NULL,
    det_score REAL NOT NULL,
    face_area_ratio REAL NOT NULL,                          -- bbox_w * bbox_h, feeds dominant_subject weight
    embedding_blob BLOB NOT NULL,                           -- Float32 normalized vector
    cluster_confidence REAL,
    is_manual_verified INTEGER NOT NULL DEFAULT 0,
    thumb_crop_path TEXT,
    created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

CREATE INDEX IF NOT EXISTS idx_faces_asset ON asset_faces(asset_id);
CREATE INDEX IF NOT EXISTS idx_faces_person ON asset_faces(person_id);

-- ============================================================================
-- 7. Semantic Embeddings (CLIP / SigLIP Vectors for Natural-Language Search)
-- ============================================================================
CREATE TABLE IF NOT EXISTS asset_embeddings (
    asset_id TEXT PRIMARY KEY REFERENCES assets(id) ON DELETE CASCADE,
    model_name TEXT NOT NULL,
    dim INTEGER NOT NULL,
    vector_blob BLOB NOT NULL,                              -- Normalized float32 embedding
    updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

-- ============================================================================
-- 8. Albums (Event Auto-Cluster + Inherited Folder + Cross-Node Virtual Curated)
-- ============================================================================
CREATE TABLE IF NOT EXISTS albums (
    id TEXT PRIMARY KEY,
    title TEXT NOT NULL,
    album_type TEXT NOT NULL CHECK (album_type IN ('event_auto', 'folder_inherited', 'virtual_curated')),
    theme_category TEXT NOT NULL DEFAULT '事件主题',
    physical_folder_name TEXT,                              -- Non-null when materialized as leaf album folder on disk
    primary_node_id TEXT REFERENCES taxonomy_nodes(id) ON DELETE SET NULL,
    cover_asset_id TEXT,                                    -- Nullable cover image id (no circular FK)
    start_at TEXT,
    end_at TEXT,
    location_summary TEXT,
    description TEXT,
    is_locked INTEGER NOT NULL DEFAULT 0,                   -- 1 = user edited, prevent auto re-clustering overwrite
    created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
    updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

CREATE TABLE IF NOT EXISTS album_themes (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL UNIQUE,
    icon TEXT NOT NULL DEFAULT '📁',
    sort_order INTEGER NOT NULL DEFAULT 0,
    is_system INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

CREATE TABLE IF NOT EXISTS tag_definitions (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL UNIQUE,
    category TEXT NOT NULL DEFAULT '自定义',
    emoji TEXT NOT NULL DEFAULT '🏷️',
    color TEXT NOT NULL DEFAULT '#0071e3',
    is_system INTEGER NOT NULL DEFAULT 0,
    sort_order INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
    updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

CREATE TABLE IF NOT EXISTS album_assets (
    album_id TEXT NOT NULL REFERENCES albums(id) ON DELETE CASCADE,
    asset_id TEXT NOT NULL REFERENCES assets(id) ON DELETE CASCADE,
    sort_order INTEGER NOT NULL DEFAULT 0,
    added_source TEXT NOT NULL CHECK (added_source IN ('auto_cluster', 'folder_import', 'manual')),
    created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
    PRIMARY KEY (album_id, asset_id)
);

CREATE INDEX IF NOT EXISTS idx_album_assets_asset ON album_assets(asset_id);

-- ============================================================================
-- 9. Dry-Run Organization Proposals & Reversible Execution Rollback Logs
-- ============================================================================
CREATE TABLE IF NOT EXISTS organization_proposals (
    id TEXT PRIMARY KEY,
    asset_id TEXT NOT NULL UNIQUE REFERENCES assets(id) ON DELETE CASCADE,
    proposed_node_id TEXT REFERENCES taxonomy_nodes(id) ON DELETE SET NULL,
    proposed_album_id TEXT REFERENCES albums(id) ON DELETE SET NULL,
    proposed_target_path TEXT NOT NULL,
    action_type TEXT NOT NULL CHECK (action_type IN ('move', 'copy', 'quarantine', 'skip')),
    reason TEXT NOT NULL,
    confidence REAL NOT NULL DEFAULT 0.0,
    status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'approved', 'modified', 'rejected', 'executed')),
    created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
    updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

CREATE INDEX IF NOT EXISTS idx_proposals_status ON organization_proposals(status);

CREATE TABLE IF NOT EXISTS execution_batches (
    id TEXT PRIMARY KEY,
    mode TEXT NOT NULL CHECK (mode IN ('move', 'copy', 'rename', 'dedup')),
    target_root TEXT NOT NULL,
    total_count INTEGER NOT NULL DEFAULT 0,
    success_count INTEGER NOT NULL DEFAULT 0,
    failed_count INTEGER NOT NULL DEFAULT 0,
    status TEXT NOT NULL DEFAULT 'running' CHECK (status IN ('running', 'completed', 'partial_failed', 'rolled_back')),
    created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
    completed_at TEXT,
    rolled_back_at TEXT
);

CREATE TABLE IF NOT EXISTS execution_items (
    id TEXT PRIMARY KEY,
    batch_id TEXT NOT NULL REFERENCES execution_batches(id) ON DELETE CASCADE,
    asset_id TEXT REFERENCES assets(id) ON DELETE SET NULL,
    proposal_id TEXT REFERENCES organization_proposals(id) ON DELETE SET NULL,
    action TEXT NOT NULL CHECK (action IN ('move', 'copy', 'rename_on_conflict', 'quarantine', 'rename', 'dedup_trash', 'dedup_delete')),
    src_path TEXT NOT NULL,
    dst_path TEXT NOT NULL,
    src_node_id TEXT,
    dst_node_id TEXT,
    src_album_id TEXT,
    dst_album_id TEXT,
    status TEXT NOT NULL CHECK (status IN ('success', 'failed', 'skipped', 'rolled_back')),
    error_message TEXT,
    executed_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
    rolled_back_at TEXT
);

CREATE INDEX IF NOT EXISTS idx_exec_items_batch ON execution_items(batch_id, status);

-- ============================================================================
-- 10. Application Settings & Optional VLM / Model Preferences
-- ============================================================================
CREATE TABLE IF NOT EXISTS app_settings (
    key TEXT PRIMARY KEY,
    value_json TEXT NOT NULL,
    updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

-- A read-only classification also covers locked photos without editing their tags.
CREATE VIEW IF NOT EXISTS detected_screenshots AS
SELECT a.id AS asset_id
FROM assets a LEFT JOIN photo_details pd ON pd.asset_id = a.id
WHERE a.media_type = 'photo' AND (
    pd.is_screenshot = 1 OR a.junk_reason = 'screenshot'
    OR EXISTS (SELECT 1 FROM asset_tags t WHERE t.asset_id = a.id AND t.tag_value IN ('聊天截图', '屏幕截图', '截屏'))
    OR lower(a.file_name) GLOB 'screenshot*'
    OR lower(a.file_name) GLOB 'screen_shot*'
    OR lower(a.file_name) GLOB 'snipaste*'
    OR a.file_name GLOB '截屏*' OR (a.file_name GLOB '截图*' AND a.file_name NOT GLOB '截图与票据*')
    OR a.file_name GLOB '微信截图*' OR lower(a.file_name) GLOB 'qq截图*'
    OR lower(a.file_name) GLOB 'screen shot *'
    OR lower(a.file_name) GLOB 'screen capture *'
    OR lower(a.file_name) GLOB '屏幕截图*'
    OR lower(a.file_name) GLOB '屏幕快照*'
    OR lower(a.file_name) GLOB '屏幕截屏*'
    OR lower(replace(a.current_path, char(92), '/')) LIKE '%/screenshots/%'
    OR replace(a.current_path, char(92), '/') LIKE '%/屏幕截图/%'
    OR replace(a.current_path, char(92), '/') LIKE '%/截图/%'
);

CREATE TABLE IF NOT EXISTS dismissed_screenshot_tags (
    asset_id TEXT PRIMARY KEY REFERENCES assets(id) ON DELETE CASCADE
);

CREATE VIEW IF NOT EXISTS effective_asset_tags AS
SELECT id, asset_id, dimension, tag_value, confidence, source FROM asset_tags
UNION ALL
SELECT 'screenshot:' || d.asset_id, d.asset_id, 'system', '截图', 1.0, 'rule'
FROM detected_screenshots d
WHERE NOT EXISTS (SELECT 1 FROM asset_tags t WHERE t.asset_id = d.asset_id AND t.tag_value = '截图')
  AND NOT EXISTS (SELECT 1 FROM dismissed_screenshot_tags x WHERE x.asset_id = d.asset_id);

CREATE VIEW IF NOT EXISTS screenshot_photos AS
SELECT DISTINCT t.asset_id FROM effective_asset_tags t JOIN assets a ON a.id = t.asset_id
WHERE t.tag_value = '截图' AND a.media_type = 'photo' AND a.is_missing = 0;
