# Step 1：技术架构、数据模型与工程规范设计（照片模块 MVP + 多模态扩展底座）

## 1. 本机开发环境勘测与硬件适配结论

在正式设计打包与 AI 推理管道前，对当前开发主机进行了实际勘测，结果如下：

| 检查项 | 实测结果 | 对工程选型的影响 |
| :--- | :--- | :--- |
| **Node.js / npm** | `v24.15.0` / `11.12.1` | 可直接支持 Electron 33+ 与 React/Vite/TypeScript 前端构建 |
| **GPU 算力** | **NVIDIA GeForce RTX 4060 (8188 MiB)** | 极大利好：可流畅运行 `InsightFace (CUDA/ONNX-GPU)`、`SigLIP / Chinese-CLIP`、`RapidOCR` 及可选本地 `Ollama` 多模态模型 |
| **Git / winget** | 已就绪 | 可用于版本管理与依赖工具链自动安装 |
| **Python 运行时** | **当前 PATH 未安装 Python** | **Step 2 首要前置步骤**：需通过 `winget` 安装 Python 3.12 与 `uv` 包管理器后再创建虚拟环境 |

---

## 2. 总体架构与前后端通信设计

系统采用 **Electron（桌面原生壳） + React/TypeScript（渲染界面） + Python FastAPI Sidecar（本地引擎） + SQLite（本地单文件主库）** 四层协同架构：

```text
+-----------------------------------------------------------------------+
|                       Electron Main Process (Node)                    |
|  - Sidecar 生命周期管理（分配空闲端口、注入 Token、健康探针、崩溃重启）       |
|  - 系统原生 IPC（多文件夹选择、Windows 资源管理器定位、托盘/窗口管理）      |
+-------------------+-----------------------------------+---------------+
                    | Electron IPC (Preload 白名单)      | Child Process
                    v                                   v
+---------------------------------------+   +---------------------------+
|     React + TypeScript Renderer       |   |  Python FastAPI Sidecar   |
|  - 5大主视图（脑图/图集/时间线/人像/地点）|<->|  - REST API + SSE 事件流   |
|  - 顶部超级找图栏 & Dry-run 审核台      |   |  - 扫描队列 & Watchdog     |
|  - React Flow 交互节点树               |   |  - MediaAnalyzerPlugin 池  |
+---------------------------------------+   +-------------+-------------+
                                                          |
                          +-------------------------------+-----------------------+
                          v                               v                       v
               +---------------------+       +------------------------+  +----------------+
               |   SQLite + FTS5     |       |  In-Memory / FAISS     |  |  本地磁盘缓存    |
               | (资产/节点/图集/日志) |       | (CLIP & 人脸向量索引)   |  | (WebP 缩略图/模型)|
               +---------------------+       +------------------------+  +----------------+
```

### 2.1 三条通信信道边界（严格职责分离）

1. **Electron IPC（`contextBridge` 最小权限白名单）**
   - `dialog:pickFolders`：调用系统多文件夹选择器，返回真实磁盘路径给前端。
   - `shell:revealInExplorer(path)`：在 Windows 文件资源管理器中选中指定照片或整理后目录。
   - `sidecar:getConnectionInfo()`：向渲染进程下发 Sidecar 动态端口（`http://127.0.0.1:<port>`）与一次性随机会话 `Authorization: Bearer <token>`。
   - 安全规范：`nodeIntegration: false`、`contextIsolation: true`，渲染进程不直接操作文件系统。
2. **REST API（HTTP/JSON over Localhost）**
   - 负责所有增删改查、分类树操作、Dry-run 提案修改、批处理执行/撤销、多维组合与语义搜图。
   - **所有请求强制校验 `X-Sidecar-Token` / `Bearer` 密钥**，防止本机其他浏览器页面或进程越权访问个人照片库。
   - 缩略图与原图预览通过 `/api/media/{asset_id}/thumb?size=320|960` 提供，并附带基于 `sha256` 的强缓存头 `Cache-Control: public, max-age=31536000, immutable`。
3. **SSE 事件推送（`GET /api/events/stream`）**
   - 相比 WebSocket，SSE 在 FastAPI + Electron 单向实时状态推送场景下更轻量且支持断线自动重连：
     - `scan.progress`（已发现文件数 / 当前扫描目录）
     - `analysis.stage1_ready`（缩略图与 EXIF 就绪，时间线立即刷新）
     - `analysis.stage2_progress`（人脸、CLIP 向量、OCR 进度）
     - `watcher.new_assets`（Watchdog 监听到源目录新增照片，提醒生成提案）
     - `batch.execution_progress`（执行整理与回滚逐条状态）

---

## 3. Electron 与 Python Sidecar 进程管理及 Windows 打包方案

### 3.1 Sidecar 生命周期管理

1. **启动与端口协商**：
   - Electron 启动后先使用 Node `net` 模块探测可用空闲端口（如 `48100~48999` 区间），并生成 32 字节随机 `SIDECAR_TOKEN`。
   - **开发模式**：调用 `uv run uvicorn app.main:app --host 127.0.0.1 --port <port>`。
   - **打包生产模式**：启动 `resources/backend/organizer-sidecar.exe --host 127.0.0.1 --port <port>`。
   - Electron 轮询 `GET /healthz`（每 150ms 一次，最长 15s），就绪后再展示主窗口，避免首屏报错。
2. **异常恢复与防僵尸进程**：
   - 监听 Sidecar `exit` 事件：非正常退出时最多自动重启 3 次，并通知前端弹出重连提示。
   - 退出清理：Electron `before-quit` 时先发送 `POST /internal/shutdown` 通知 FastAPI 优雅关闭数据库连接与 Watchdog 线程；若 2 秒内未退出，在 Windows 上执行 `taskkill /pid <pid> /T /F` 强制清理整个进程树（防止 AI worker 残留占用显存）。

### 3.2 Windows 打包与 AI 模型分发策略

- **后端打包**：使用 `PyInstaller --onedir`（而非 `--onefile`，避免每次启动解压几百 MB 耗时）生成 `organizer-sidecar.exe`，连同 `electron-builder` NSIS 安装包一并输出。
- **AI 模型外置（关键减重）**：
  - 安装包**不包含** `InsightFace`、`SigLIP/Chinese-CLIP`、`RapidOCR` 权重文件，安装包体积可控制在 **150MB~250MB** 内。
  - 模型权重首次运行时按需下载至 `%LOCALAPPDATA%\FileOrganizer\models\`，并内置 SHA256 校验与镜像源切换开关。
  - 离线 GPS 逆地理编码库（如基于 GeoNames 精简城市坐标 KD-Tree + 中国行政区划表，约 15~30MB）直接内置于后端资源目录，零网络即可解析省/市/区县。
- **数据目录隔离**：
  - SQLite 数据库：`%LOCALAPPDATA%\FileOrganizer\data\library.db`
  - 缩略图与人脸切片缓存：`%LOCALAPPDATA%\FileOrganizer\cache\thumbs\`
  - 运行日志：`%LOCALAPPDATA%\FileOrganizer\logs\`

---

## 4. 完整项目目录结构

```text
g:\文件整理\
├── apps/
│   └── desktop/                          # Electron + React + TypeScript 客户端
│       ├── electron/
│       │   ├── main.ts                   # 窗口管理、Sidecar 宿主、Windows 进程树清理
│       │   ├── preload.ts                # 安全 IPC 白名单暴露
│       │   └── sidecar.ts                # 端口探测、Token 注入、健康检查
│       ├── src/
│       │   ├── api/                      # Typed REST Client & SSE Hooks
│       │   ├── components/
│       │   │   ├── SearchBar/            # 顶部统一超级找图栏（语义/OCR/多维筛选）
│       │   │   ├── PhotoGrid/            # 虚拟滚动瀑布流/网格与拖拽源
│       │   │   └── ProposalDrawer/       # Dry-run 提案确认与杂图预审区
│       │   ├── views/
│       │   │   ├── MindMapView/          # 视图1：React Flow 节点脑图（照片→大类→小类）
│       │   │   ├── AlbumsView/           # 视图2：图集（事件/继承/虚拟精选）
│       │   │   ├── TimelineView/         # 视图3：时间线日历轴
│       │   │   ├── PeopleView/           # 视图4：人像聚类墙与命名合并
│       │   │   └── PlacesView/           # 视图5：地点足迹与城市聚合
│       │   ├── stores/                   # Zustand UI 状态与筛选上下文
│       │   └── App.tsx
│       ├── electron-builder.yml
│       └── package.json
├── backend/                              # 内嵌 Python FastAPI 服务
│   ├── app/
│   │   ├── main.py                       # FastAPI 入口、Token 中间件、SSE 路由
│   │   ├── config/
│   │   │   └── taxonomy_default.json     # 默认节点树、主体权重阈值、杂图拦截规则
│   │   ├── db/
│   │   │   ├── schema.sql                # 核心 SQLite + FTS5 建表脚本
│   │   │   ├── session.py                # SQLite WAL 连接池与迁移器
│   │   │   └── fts_sync.py               # FTS5 多表聚合索引同步器
│   │   ├── plugins/
│   │   │   ├── base.py                   # MediaAnalyzerPlugin 抽象契约与注册表
│   │   │   ├── photo/                    # Phase 1 激活：PhotoAnalyzerPlugin
│   │   │   │   ├── fast_meta.py          # SHA256/pHash/EXIF/杂图规则引擎
│   │   │   │   ├── geo_offline.py        # 离线 GPS 逆地理编码（省/市/区）
│   │   │   │   ├── face_engine.py        # InsightFace 检测与 HDBSCAN/阈值聚类
│   │   │   │   ├── clip_engine.py        # SigLIP/Chinese-CLIP 分类与语义向量
│   │   │   │   ├── ocr_engine.py         # RapidOCR 图内文字抽取
│   │   │   │   ├── subject_judge.py      # 画面主体权重冲突裁决器
│   │   │   │   └── vlm_optional.py       # 可选 Ollama / 云端多模态大模型适配器
│   │   │   ├── audio/                    # [预留] Phase 2: Whisper + 说话人 + 摘要
│   │   │   ├── document/                 # [预留] Phase 3: PDF/Office 抽取 + 分类
│   │   │   └── video/                    # [预留] Phase 4: FFmpeg 抽帧 + CLIP + 字幕
│   │   ├── services/
│   │   │   ├── scanner.py                # 多源扫描 + Watchdog 增量监听
│   │   │   ├── album_clusterer.py        # 时空图集聚类与原文件夹继承
│   │   │   ├── search_engine.py          # 混合检索引擎（SQL 过滤 + FTS5 + 向量相似度）
│   │   │   ├── organizer.py              # Dry-run 提案生成、重名保护与安全执行
│   │   │   └── rollback.py               # Batch 一键整批撤销还原
│   │   └── routers/                      # taxonomy, assets, search, albums, people, organize, batches
│   ├── pyproject.toml
│   └── sidecar.spec                      # PyInstaller 打包配置
├── docs/
│   └── step1-architecture.md             # 本文档
└── scripts/
    └── dev.ps1                           # 一键同时拉起 FastAPI 与 Electron 开发环境
```

---

## 5. SQLite 数据模型与混合检索架构

完整建表脚本已落盘于 `backend/app/db/schema.sql`，核心表职责划分如下：

1. **配置与来源层**：
   - `media_sources`：记录用户添加的多个杂乱源目录、`watch_enabled` 增量监控开关、忽略规则。
   - `taxonomy_nodes`：自引用多级树（`照片` 为 `level=0` 根节点，`人像/地点/风景/生活` 为 `level=1` 大类，小类及自定义无限延伸节点为 `level>=2`），同时保存物理映射目录名 `folder_name` 与匹配提示 `rules_json`；预留 `录音/文档/视频`（`is_enabled=0`）。
   - `app_settings`：目标根目录、默认移动/复制模式、可选 Ollama/Cloud VLM 配置。
2. **统一资产与多维索引层**：
   - `assets`：所有媒体类型共用主表，含 `sha256`、`perceptual_hash`、`blur_score`、`triage_status`（正常/疑似杂图/已忽略）、`primary_node_id`（物理落地主节点）及保留字段 `duration_ms`（音视频）、`page_count`（文档）。
   - `photo_details`：照片专有高频查询字段（相机型号、经纬度、省/市/区、POI、`dominant_subject`、`face_count`、`ocr_text`）。
   - `asset_tags`：多维标签表，保证即便照片物理上只能落在一个目录，软件内依然同时拥有 `portrait / location / landscape / life` 全维度标签。
   - `assets_fts`（**FTS5 虚拟全文表**）：聚合文件名、OCR 文本、省市地名、多维标签、图集标题、已命名人物姓名。实测验证原生 `trigram` 对 2 字中文词（如“杭州”“妈妈”）不命中而 `unicode61` 需分词，因此由 `fts_sync.py` 在写入前对中文做分词/二字切分后存入，确保中英文都能毫秒级精准召回。
3. **人脸与向量层**：
   - `people` & `asset_faces`：保存归一化人脸框坐标、`face_area_ratio`（直接参与画面主体权重裁决）和 512 维特征向量，支持人物命名、合并与隐藏路人。
   - `asset_embeddings`：保存每张图的语义向量 BLOB；后端启动时将向量矩阵加载到内存/FAISS 索引中，10 万张照片的语义搜图延迟可控制在几十毫秒内。
4. **图集层**：
   - `albums` & `album_assets`：通过 `album_type`（`event_auto | folder_inherited | virtual_curated`）统一支撑三种图集——事件图集可绑定 `primary_node_id` 与 `physical_folder_name` 落盘为末级子文件夹，而“虚拟精选图集”的 `physical_folder_name` 为空，仅在软件内聚合展示。
5. **安全预览与一键回滚层**：
   - `organization_proposals`：Dry-run 提案 staging 表，记录每张待整理照片的 `proposed_node_id`、`proposed_album_id`、`proposed_target_path`、`action_type`（`move | copy | quarantine | skip`）与审核状态。
   - `execution_batches` & `execution_items`：每次执行整理生成一个 Batch，逐条记录 `src_path <-> dst_path`、`src_node_id <-> dst_node_id` 与冲突重命名信息，支持整批原子性撤销回原位置。

---

## 6. `MediaAnalyzerPlugin` 接口与两阶段 AI 分析流水线

插件契约已落盘于 `backend/app/plugins/base.py`，默认规则配置见 `backend/app/config/taxonomy_default.json`。

### 6.1 两阶段流水线（保证界面“秒开可见，后台静默变聪明”）

- **Stage 1：毫秒级快速通道（`extract_fast_metadata` + `generate_thumbnail`）**
  - 计算 `SHA256`（完全重复图去重）与 `pHash`（连拍相似图检测）；
  - 解析 EXIF 拍摄时间、相机型号、GPS 坐标（并立即通过本地离线地理库转为省/市）；
  - 执行杂图规则预分流：命中截屏前缀、微信缓存路径特征、低尺寸无 EXIF 表情包/小图或高模糊度图片，自动标为 `junk_suspected` 进入“杂图预审区”；
  - 生成 320px/960px WebP 缩略图。
  - **效果**：扫描后几秒内，时间线、地点基础分布与杂图预审即可立即可用。
- **Stage 2：GPU 异步深层管道（`analyze_deep`，优先跑在 RTX 4060 CUDA 上）**
  - 运行 `InsightFace` 检测人脸框、人脸占比与 512 维特征向量并增量聚类；
  - 运行 `Chinese-CLIP` / `SigLIP` 计算图像语义向量，并对预设/自定义节点树提示词进行零样本相似度打分；
  - 运行 `RapidOCR` 抽取图内文字（仅对长图、截图、票据或含文字概率高的图片重点提取，兼顾速度），命中发票/订单/验证码关键词时辅助归入 `生活/截图与票据`；
  - （可选）若用户启用了 Ollama 或云端 VLM，则对低置信度照片或新聚类的事件图集补充语义命名建议。

### 6.2 「画面主体权重」物理冲突裁决逻辑

当一张照片同时具有人像、GPS 地点与风景特征时，`subject_judge.py` 按以下优先级链与视觉占比评分裁决唯一物理主归宿：

1. **杂图拦截优先**：若处于 `junk_suspected`（且用户未移回正常库），建议进入 `quarantine` 或 `生活/截图与票据`。
2. **主体为“人像”**：检测到清晰人脸（`det_score >= 0.65`），且最大人脸面积占比 `face_area_ratio >= 0.045`（或画面中心存在显著人像主体且 CLIP 人像分高于风景/街景分），物理主节点判为 **`人像`**（若已关联到已知人物分组如“家人”，直达对应小类）。
3. **主体为“风景”**：无人脸或仅远景小人（`face_area_ratio < 0.025`），且 CLIP 自然风光/建筑/夜景得分显著高于日常物品得分 → 判为 **`风景`** 下对应小类。
4. **主体为“地点/打卡”**：具备显著城市街景/地标特征或属于跨城旅行时空聚类事件，且包含有效城市/POI 信息 → 判为 **`地点`**（支持按城市名自动延伸子节点，如 `地点/杭州`）。
5. **主体为“生活”**：美食、宠物、居家日常物品、运动记录、票据等 → 判为 **`生活`** 下对应小类。
6. **兜底保留**：无论主归宿落在四者中的哪一类，所有同步提取到的 **人物、省市地点、风景/生活标签、拍摄时间** 全部写入 `photo_details`、`asset_faces` 与 `asset_tags`，找图时互不丢失。

---

## 7. 五大视图与核心 API 接口规划

| 模块 | 核心端点规划 | 职责说明 |
| :--- | :--- | :--- |
| **扫描与监控** | `POST /api/sources`, `POST /api/sources/{id}/scan`, `PATCH /api/sources/{id}/watch` | 管理多源目录、触发全量扫描、启停 Watchdog 增量监控 |
| **节点脑图树** | `GET /api/taxonomy/tree`, `POST /api/taxonomy/nodes`, `PATCH /api/taxonomy/nodes/{id}` | 获取 `照片→大类→小类` 树与计数/封面，支持脑图实时增删改与拖拽重排 |
| **混合找图** | `POST /api/search` | 统一接受 `query`（自然语言+OCR+关键词）、`person_ids`、`location`、`tags`、`date_range`、`node_id`、`album_id` 多条件交集检索 |
| **人像墙** | `GET /api/people`, `PATCH /api/people/{id}`, `POST /api/people/merge` | 浏览人物聚类墙、给未命名人物命名、合并同一人重复簇、隐藏路人 |
| **图集与足迹** | `GET /api/albums`, `POST /api/albums`, `POST /api/albums/recluster`, `GET /api/places/stats` | 时空聚类事件图集、虚拟精选图集、按省市统计足迹照片 |
| **提案与执行** | `POST /api/proposals/generate`, `PATCH /api/proposals/{id}`, `POST /api/batches/execute`, `POST /api/batches/{id}/rollback` | 生成 Dry-run 整理计划、拖拽改类/批量批准、安全移动/复制落地、一键整批撤销 |
| **实时事件流** | `GET /api/events/stream` | SSE 实时推送扫描、Stage1/2 处理、Watchdog 新增与执行进度 |
