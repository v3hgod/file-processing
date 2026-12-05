# -*- mode: python ; coding: utf-8 -*-
"""PyInstaller spec for bundling the FastAPI Sidecar (`organizer-sidecar.exe`)."""

from PyInstaller.utils.hooks import collect_all, collect_data_files, collect_delvewheel_libs_directory, collect_submodules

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
    "skimage.transform",
    "send2trash",
    "send2trash.win",
]

for pkg in ("reverse_geocode", "jieba", "rapidocr_onnxruntime"):
    datas += collect_data_files(pkg)

for pkg in ("pillow_heif", "onnxruntime", "insightface", "onnx", "av"):
    pkg_datas, pkg_bins, pkg_hidden = collect_all(pkg)
    datas += pkg_datas
    binaries += pkg_bins
    hiddenimports += pkg_hidden

datas, binaries = collect_delvewheel_libs_directory("av", datas=datas, binaries=binaries)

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
    excludes=[
        "tkinter",
        "matplotlib",
        "IPython",
        "jupyter",
        "pytest",
        "setuptools",
        "pip",
        "wheel",
        "onnx.backend.test",
    ],
    noarchive=False,
)

# Prune non-runtime CUDA/TensorRT DLLs (no CUDA toolkit bundled), unused FFmpeg video DLL,
# paddle LAC weights in jieba, C++ headers/sources, and bundled test suites to shrink app size safely.
_DROP_FRAGMENTS = (
    "onnxruntime_providers_cuda",
    "onnxruntime_providers_tensorrt",
    "opencv_videoio_ffmpeg",
    "jieba/lac_small",
    "onnx/backend/test",
    "onnxruntime/quantization/",
    "onnxruntime/transformers/",
    "onnxruntime/tools/",
    "torch/include/",
    "torch/bin/",
    "torch/share/",
    "/tests/",
)
_DROP_EXTS = (".cc", ".cpp", ".c", ".h", ".hpp", ".pdb", ".lib", ".a")


def _keep_bundle_entry(entry: tuple[str, ...]) -> bool:
    dest = entry[0].replace("\\", "/").lower()
    if any(frag in dest for frag in _DROP_FRAGMENTS):
        return False
    if dest.endswith(_DROP_EXTS):
        return False
    return True


a.binaries = [b for b in a.binaries if _keep_bundle_entry(b)]
a.datas = [d for d in a.datas if _keep_bundle_entry(d)]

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
