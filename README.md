# 文件处理（File Processing）

一款本地离线优先、纯中文界面的 Windows 桌面智能照片与文件整理工具，支持在个人电脑本地完成扫描归类、场景规则重命名、一键安全去重、苹果/夸克风多维相册筛选与可撤销文件落盘，所有原图和索引数据均保留在本地。

> 在 [最新发布](https://github.com/v3hgod/file-processing/releases/latest) 的「Assets」中下载 Windows x64 安装包（`.exe`）。

## 核心功能

- **纯中文首页概览**：一眼掌握纳管照片总量、归类完成度、重复文件可释放空间、最近执行批次与一键撤销入口。
- **彩色交互分类脑图**：按人像、地点、风景、生活多维树状展示分类节点，支持拖拽改类、节点新增/重命名、安全删除分类（照片安全迁移至父节点或目标分类，不删除硬盘原文件）及多选批量重命名。
- **按场景/属性/类型规则重命名**：支持 `{YYYYMMDD}`、`{地点}`、`{人物}`、`{大类}`、`{小类}`、`{图集}`、`{相机}`、`{类型}`、`{序号}` 等变量组合与预设，实时预览新文件名，重名自动编号，支持整批撤销还原。
- **独立「去重中心」与一键自动化去重**：识别内容完全重复与高度连拍相似照片，择优推荐保留最清晰主图，支持移入系统回收站或永久清理，并在清理前核验磁盘实时大小与指纹防误删。
- **时空图集、人像聚类与地点足迹**：本地轻量视觉模型与离线地理解析，支持按事件时间线、人物面孔、省市位置、图内文字检索照片。
- **多源版本检测与自动升级**：支持 GitHub 官方源、Releases 备用源与自定义/局域网 `version.json` 清单检查更新，下载后校验 SHA-256 完整性。

## 目录结构

- `backend/`：FastAPI 本地 Sidecar 服务（SQLite + FTS5、图像处理、去重、规则重命名、更新器）
- `apps/desktop/`：Electron + React + TypeScript + Vite 桌面客户端
- `scripts/`：Windows 开发启动与打包脚本（`package-win.ps1`）
- `docs/`：架构与模块设计文档
- `version.json`：在线版本检查清单

## 本地开发与打包

### 后端开发与测试

```powershell
# 准备视频扫描及播放测试所用的本地媒体工具
./scripts/setup-media-tools.ps1
cd backend
uv sync --extra dev --extra packaging
uv run pytest -v
```

### 前端构建与 Windows 安装包打包

```powershell
# 一键打包后端 Sidecar + Electron NSIS 安装包
./scripts/package-win.ps1
```

打包产物位于 `release/file-processing-Setup-<version>.exe`。安装包包含独立的 FFmpeg 和 FFprobe 命令行工具，许可及源码位置见安装目录中的 `resources/media-tools`。

## 作者与支持

- 作者：好运连连
- 微信号：`fhzyk34995`（软件内提供自愿赞赏入口，所有核心功能均免费本地使用）
