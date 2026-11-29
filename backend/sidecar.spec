# -*- mode: python ; coding: utf-8 -*-
"""PyInstaller spec for bundling the FastAPI Sidecar (`organizer-sidecar.exe`)."""

from PyInstaller.utils.hooks import collect_all, collect_data_files, collect_submodules

datas = [
    ("app/db/schema.sql", "app/db"),
    ("app/config/taxonomy_default.json", "app/config"),
    ("app/config/china_cities.json", "app/config"),
]
binaries = []
hiddenimports = [
    "uvicorn.logging",
    "uvicorn.loops",
    "uvicorn.loops.auto",
    "uvicorn.protocols",
    "uvicorn.protocols.http",
    "uvicorn.protocols.http.auto",
    "uvicorn.protocols.websockets",
    "uvicorn.protocols.websockets.auto",
    "uvicorn.lifespan",
    "uvicorn.lifespan.on",
    "watchdog.observers.winapi",
    "watchdog.observers.read_directory_changes",
    "scipy.spatial.transform._rotation_groups",
    "cv2",
    "send2trash",
    "send2trash.win",
]

for pkg in ("reverse_geocode", "jieba", "rapidocr_onnxruntime", "insightface"):
    datas += collect_data_files(pkg)

for pkg in ("pillow_heif", "onnxruntime"):
    pkg_datas, pkg_bins, pkg_hidden = collect_all(pkg)
    datas += pkg_datas
    binaries += pkg_bins
    hiddenimports += pkg_hidden

hiddenimports += collect_submodules("app")
hiddenimports += collect_submodules("transformers.models.chinese_clip")

a = Analysis(
    ["sidecar_entry.py"],
    pathex=["."],
    binaries=binaries,
    datas=datas,
    hiddenimports=hiddenimports,
    hookspath=[],
    hooksconfig={},
    runtime_hooks=[],
    excludes=["tkinter", "matplotlib", "IPython", "jupyter", "pytest"],
    noarchive=False,
)
pyz = PYZ(a.pure)

exe = EXE(
    pyz,
    a.scripts,
    [],
    exclude_binaries=True,
    name="organizer-sidecar",
    debug=False,
    bootloader_ignore_signals=False,
    strip=False,
    upx=False,
    console=True,
    disable_windowed_traceback=False,
)
coll = COLLECT(
    exe,
    a.binaries,
    a.datas,
    strip=False,
    upx=False,
    upx_exclude=[],
    name="organizer-sidecar",
)
