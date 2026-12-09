"""AI Stage-2 control, People cluster management (rename/merge/hide), face crops, and VLM config."""

from __future__ import annotations

import json
import uuid
from pathlib import Path
from typing import Any

from fastapi import APIRouter, HTTPException, Request
from fastapi.responses import FileResponse
from pydantic import BaseModel, Field

from app.db.fts_sync import sync_asset_fts
from app.db.session import get_db_connection
from app.plugins.photo.face_engine import list_similar_person_pairs, recluster_people_faces
from app.plugins.photo.vlm_optional import (
    DEFAULT_VLM_PROMPT_TEMPLATE,
    MAINSTREAM_AI_PRESETS,
    test_vlm_connection,
)
from app.services.events import event_bus
from app.services.ocr_queue import ocr_counts

router = APIRouter(tags=["ai_people"])


class AnalyzeTriggerRequest(BaseModel):
    asset_ids: list[str] | None = None
    force: bool = False
    scope_type: str = Field(default="all", pattern="^(all|source|album|node)$")
    scope_id: str | None = None


class RenamePersonRequest(BaseModel):
    name: str = Field(..., min_length=1, max_length=64)


class MergePeopleRequest(BaseModel):
    source_ids: list[str] = Field(..., min_length=1)
    target_id: str


class HidePersonRequest(BaseModel):
    is_hidden: bool = True


class DismissMergeRequest(BaseModel):
    person_a: str
    person_b: str


class MoveAssetsToPersonRequest(BaseModel):
    asset_ids: list[str] = Field(..., min_length=1)
    target_person_id: str
    source_person_id: str | None = None


class SetPersonCoverRequest(BaseModel):
    asset_id: str | None = None
    face_id: str | None = None


class VlmConfigRequest(BaseModel):
    enabled: bool = False
    allow_cloud: bool = False
    analysis_mode: str = Field(default="low_confidence", pattern="^(low_confidence|all)$")
    preset_id: str = "qwen"
    provider: str = Field(default="openai_compat", pattern="^(ollama|openai_compat|anthropic)$")
    base_url: str = "https://dashscope.aliyuncs.com/compatible-mode/v1"
    model: str = "qwen-vl-plus-latest"
    api_key: str = ""
    custom_prompt: str = ""


@router.get("/api/ai/status")
def get_ai_status(request: Request) -> dict[str, Any]:
    settings = request.app.state.settings
    ai_manager = request.app.state.ai_manager
    with get_db_connection(settings.db_path) as conn:
        pending_row = conn.execute(
            """
            SELECT COUNT(*) AS cnt FROM assets
            WHERE is_missing = 0 AND media_type = 'photo' AND analysis_status IN ('pending', 'fast_done', 'failed')
                AND is_locked = 0 AND NOT EXISTS (SELECT 1 FROM media_sources
                    WHERE media_sources.id = assets.source_id AND media_sources.is_locked = 1)
            """
        ).fetchone()
        done_row = conn.execute(
            """
            SELECT COUNT(*) AS cnt FROM assets
            WHERE is_missing = 0 AND media_type = 'photo' AND analysis_status = 'done'
            """
        ).fetchone()
        vec_row = conn.execute("SELECT COUNT(*) AS cnt FROM asset_embeddings").fetchone()
        ocr = ocr_counts(conn)
    status_data = ai_manager.get_status()
    status_data["counts"] = {
        "pending_stage2": pending_row["cnt"] if pending_row else 0,
        "done_stage2": done_row["cnt"] if done_row else 0,
        "indexed_vectors": vec_row["cnt"] if vec_row else 0,
        **ocr,
    }
    return status_data


@router.post("/api/ai/ocr/retry", status_code=202)
def retry_ocr(request: Request) -> dict[str, int]:
    with get_db_connection(request.app.state.settings.db_path) as conn:
        return {"queued": request.app.state.ai_manager.ocr_queue.retry(conn)}


@router.post("/api/ai/analyze-pending", status_code=202)
def trigger_ai_analysis(
    request: Request,
    payload: AnalyzeTriggerRequest | None = None,
) -> dict[str, Any]:
    ai_manager = request.app.state.ai_manager
    return ai_manager.start_analyze_pending(
        asset_ids=payload.asset_ids if payload else None,
        force=payload.force if payload else False,
        scope_type=payload.scope_type if payload else "all",
        scope_id=payload.scope_id if payload else None,
    )


@router.get("/api/ai/vlm-presets")
def get_vlm_presets() -> dict[str, Any]:
    """Return mainstream AI provider presets and the optimized default classification prompt."""
    return {
        "presets": MAINSTREAM_AI_PRESETS,
        "default_prompt": DEFAULT_VLM_PROMPT_TEMPLATE,
    }


@router.get("/api/ai/vlm-config")
def get_vlm_config(request: Request) -> dict[str, Any]:
    settings = request.app.state.settings
    with get_db_connection(settings.db_path) as conn:
        row = conn.execute(
            "SELECT value_json FROM app_settings WHERE key = 'vlm_config'"
        ).fetchone()
    if not row:
        return {
            "enabled": False,
            "allow_cloud": False,
            "analysis_mode": "low_confidence",
            "preset_id": "qwen",
            "provider": "openai_compat",
            "base_url": "https://dashscope.aliyuncs.com/compatible-mode/v1",
            "model": "qwen-vl-plus-latest",
            "api_key": "",
            "has_api_key": False,
            "custom_prompt": "",
        }
    data = json.loads(row["value_json"])
    has_key = bool(data.get("api_key"))
    if has_key:
        data["api_key"] = "***"
    data.setdefault("preset_id", "ollama" if data.get("provider") == "ollama" else "custom")
    data.setdefault("custom_prompt", "")
    data.setdefault("allow_cloud", False)
    data.setdefault("analysis_mode", "low_confidence")
    data["has_api_key"] = has_key
    return data


@router.put("/api/ai/vlm-config")
def update_vlm_config(payload: VlmConfigRequest, request: Request) -> dict[str, Any]:
    settings = request.app.state.settings
    with get_db_connection(settings.db_path) as conn:
        existing_row = conn.execute(
            "SELECT value_json FROM app_settings WHERE key = 'vlm_config'"
        ).fetchone()
        existing = json.loads(existing_row["value_json"]) if existing_row else {}
        api_key = existing.get("api_key", "") if payload.api_key == "***" else payload.api_key.strip()
        saved = {
            "enabled": payload.enabled,
            "allow_cloud": payload.allow_cloud,
            "analysis_mode": payload.analysis_mode,
            "preset_id": payload.preset_id.strip() or "custom",
            "provider": payload.provider,
            "base_url": payload.base_url.strip(),
            "model": payload.model.strip(),
            "api_key": api_key,
            "custom_prompt": payload.custom_prompt.strip(),
        }
        conn.execute(
            """
            INSERT INTO app_settings (key, value_json)
            VALUES ('vlm_config', ?)
            ON CONFLICT(key) DO UPDATE SET
                value_json = excluded.value_json,
                updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
            """,
            (json.dumps(saved, ensure_ascii=False),),
        )
        conn.commit()
    return {
        "saved": True,
        "enabled": payload.enabled,
        "preset_id": saved["preset_id"],
        "provider": payload.provider,
        "model": saved["model"],
        "has_api_key": bool(api_key),
    }


@router.post("/api/ai/vlm-test")
def test_vlm_config(payload: VlmConfigRequest, request: Request) -> dict[str, Any]:
    """Verify the specified AI API key/endpoint/model is reachable right now."""
    settings = request.app.state.settings
    api_key = payload.api_key.strip()
    if api_key == "***":
        with get_db_connection(settings.db_path) as conn:
            row = conn.execute(
                "SELECT value_json FROM app_settings WHERE key = 'vlm_config'"
            ).fetchone()
            existing = json.loads(row["value_json"]) if row else {}
            api_key = str(existing.get("api_key") or "")

    return test_vlm_connection(
        {
            "provider": payload.provider,
            "base_url": payload.base_url.strip(),
            "model": payload.model.strip(),
            "api_key": api_key,
        }
    )


@router.get("/api/faces/{face_id}/thumb")
def get_face_thumb(face_id: str, request: Request) -> FileResponse:
    settings = request.app.state.settings
    media_map = {
        ".webp": "image/webp",
        ".jpg": "image/jpeg",
        ".jpeg": "image/jpeg",
        ".png": "image/png",
    }

    with get_db_connection(settings.db_path) as conn:
        row = conn.execute(
            """
            SELECT af.thumb_crop_path, af.person_id, af.bbox_x, af.bbox_y, af.bbox_w, af.bbox_h,
                   a.current_path
            FROM asset_faces af
            LEFT JOIN assets a ON a.id = af.asset_id
            WHERE af.id = ?
            """,
            (face_id,),
        ).fetchone()
        if row is not None and row["thumb_crop_path"]:
            p = Path(row["thumb_crop_path"])
            if p.exists():
                return FileResponse(p, media_type=media_map.get(p.suffix.lower(), "image/webp"))

        # 1) Direct cached crop file fallback (fixes orphaned cover_face_id whose .webp still sits in faces_dir)
        for ext, mt in media_map.items():
            cand = settings.faces_dir / f"{face_id}{ext}"
            if cand.exists():
                return FileResponse(cand, media_type=mt)

        # 2) Person live face fallback when original cover face record/file is gone
        person_row = conn.execute(
            "SELECT id FROM people WHERE cover_face_id = ? LIMIT 1",
            (face_id,),
        ).fetchone()
        alt_face = None
        if person_row is not None:
            alt_face = conn.execute(
                """
                SELECT af.id, af.thumb_crop_path, af.bbox_x, af.bbox_y, af.bbox_w, af.bbox_h,
                       a.current_path
                FROM asset_faces af
                JOIN assets a ON a.id = af.asset_id
                WHERE af.person_id = ? AND a.is_missing = 0
                ORDER BY af.det_score DESC
                LIMIT 1
                """,
                (person_row["id"],),
            ).fetchone()
        if alt_face is not None and alt_face["thumb_crop_path"]:
            ap = Path(alt_face["thumb_crop_path"])
            if ap.exists():
                return FileResponse(ap, media_type=media_map.get(ap.suffix.lower(), "image/webp"))

        # 3) On-demand re-crop from source asset bbox if cache file was wiped
        crop_src = row if (row is not None and row["current_path"]) else alt_face
        if crop_src is not None and crop_src["current_path"]:
            src_img_path = Path(crop_src["current_path"])
            if src_img_path.exists():
                try:
                    from PIL import Image, ImageOps
                    import pillow_heif

                    pillow_heif.register_heif_opener()
                    settings.faces_dir.mkdir(parents=True, exist_ok=True)
                    with Image.open(src_img_path) as raw:
                        img = ImageOps.exif_transpose(raw)
                        if img.mode != "RGB":
                            img = img.convert("RGB")
                        w, h = img.size
                        bx = float(crop_src["bbox_x"] or 0.0)
                        by = float(crop_src["bbox_y"] or 0.0)
                        bw = float(crop_src["bbox_w"] or 0.0)
                        bh = float(crop_src["bbox_h"] or 0.0)
                        pad_x, pad_y = bw * 0.25, bh * 0.25
                        left = max(0, int((bx - pad_x) * w))
                        top = max(0, int((by - pad_y) * h))
                        right = min(w, int((bx + bw + pad_x) * w))
                        bottom = min(h, int((by + bh + pad_y) * h))
                        if right > left and bottom > top:
                            out_crop = settings.faces_dir / f"{face_id}.webp"
                            crop = img.crop((left, top, right, bottom))
                            crop.thumbnail((192, 192), Image.Resampling.LANCZOS)
                            crop.save(out_crop, format="WEBP", quality=85)
                            return FileResponse(out_crop, media_type="image/webp")
                except Exception:
                    pass

    raise HTTPException(status_code=404, detail="人脸头像切片不存在")


@router.patch("/api/people/{person_id}")
def rename_person(person_id: str, payload: RenamePersonRequest, request: Request) -> dict[str, Any]:
    settings = request.app.state.settings
    new_name = payload.name.strip()
    with get_db_connection(settings.db_path) as conn:
        cur = conn.execute(
            """
            UPDATE people
            SET name = ?, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
            WHERE id = ?
            """,
            (new_name, person_id),
        )
        if cur.rowcount == 0:
            raise HTTPException(status_code=404, detail="人物不存在")
        asset_rows = conn.execute(
            "SELECT DISTINCT asset_id FROM asset_faces WHERE person_id = ?",
            (person_id,),
        ).fetchall()
        for r in asset_rows:
            sync_asset_fts(conn, r["asset_id"])
        conn.commit()
    return {"id": person_id, "name": new_name}


@router.post("/api/people/merge")
def merge_people(payload: MergePeopleRequest, request: Request) -> dict[str, Any]:
    settings = request.app.state.settings
    with get_db_connection(settings.db_path) as conn:
        conn.execute("BEGIN IMMEDIATE")
        target = conn.execute("SELECT id FROM people WHERE id = ? AND merged_into_id IS NULL", (payload.target_id,)).fetchone()
        if target is None:
            raise HTTPException(status_code=404, detail="目标人物不存在")
        requested = set(payload.source_ids) - {payload.target_id}
        if not requested:
            return {"target_id": payload.target_id, "merged": 0}
        placeholders = ",".join("?" for _ in requested)
        merged_sources = [row["id"] for row in conn.execute(
            f"SELECT id FROM people WHERE id IN ({placeholders}) AND merged_into_id IS NULL",
            tuple(requested),
        )]
        if not merged_sources:
            return {"target_id": payload.target_id, "merged": 0}
        ph = ",".join("?" for _ in merged_sources)
        affected_assets = conn.execute(
            f"SELECT DISTINCT asset_id FROM asset_faces WHERE person_id IN ({ph})",
            merged_sources,
        ).fetchall()
        conn.execute(
            f"UPDATE asset_faces SET person_id = ? WHERE person_id IN ({ph})",
            [payload.target_id, *merged_sources],
        )
        conn.execute(
            f"UPDATE people SET merged_into_id = ?, is_hidden = 1 WHERE id IN ({ph})",
            [payload.target_id, *merged_sources],
        )
        for r in affected_assets:
            sync_asset_fts(conn, r["asset_id"])
        conn.commit()
    return {"target_id": payload.target_id, "merged": len(merged_sources)}


@router.patch("/api/people/{person_id}/hide")
def hide_person(person_id: str, payload: HidePersonRequest, request: Request) -> dict[str, Any]:
    settings = request.app.state.settings
    with get_db_connection(settings.db_path) as conn:
        cur = conn.execute(
            "UPDATE people SET is_hidden = ? WHERE id = ?",
            (1 if payload.is_hidden else 0, person_id),
        )
        if cur.rowcount == 0:
            raise HTTPException(status_code=404, detail="人物不存在")
        conn.commit()
    return {"id": person_id, "is_hidden": payload.is_hidden}


@router.post("/api/people/recluster")
def recluster_people(request: Request) -> dict[str, Any]:
    """Automatically merge high-similarity split face clusters into unified person profiles."""
    settings = request.app.state.settings
    with get_db_connection(settings.db_path) as conn:
        return recluster_people_faces(conn)


@router.get("/api/people/merge-suggestions")
def get_people_merge_suggestions(request: Request) -> dict[str, Any]:
    settings = request.app.state.settings
    with get_db_connection(settings.db_path) as conn:
        return {"items": list_similar_person_pairs(conn)}


@router.post("/api/people/dismiss-merge")
def dismiss_people_merge(payload: DismissMergeRequest, request: Request) -> dict[str, Any]:
    settings = request.app.state.settings
    pair = sorted((payload.person_a, payload.person_b))
    with get_db_connection(settings.db_path) as conn:
        row = conn.execute(
            "SELECT value_json FROM app_settings WHERE key = 'dismissed_face_merges'"
        ).fetchone()
        items: list[list[str]] = []
        if row:
            try:
                items = json.loads(row["value_json"])
            except Exception:
                items = []
        if pair not in items:
            items.append(pair)
        conn.execute(
            """
            INSERT INTO app_settings (key, value_json)
            VALUES ('dismissed_face_merges', ?)
            ON CONFLICT(key) DO UPDATE SET
                value_json = excluded.value_json,
                updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
            """,
            (json.dumps(items),),
        )
        conn.commit()
    return {"dismissed": pair}


@router.post("/api/people/move-assets")
def move_assets_to_person(payload: MoveAssetsToPersonRequest, request: Request) -> dict[str, Any]:
    """Assign photos to a target person, or reassign from `source_person_id` to `target_person_id`."""
    settings = request.app.state.settings
    moved_count = 0
    added_count = 0
    skipped_locked = 0

    with get_db_connection(settings.db_path) as conn:
        target = conn.execute(
            "SELECT id, cover_face_id, cover_asset_id FROM people WHERE id = ? AND merged_into_id IS NULL",
            (payload.target_person_id,),
        ).fetchone()
        if target is None:
            raise HTTPException(status_code=404, detail="目标人物不存在")

        target_has_cover = bool(target["cover_face_id"] or target["cover_asset_id"])
        for aid in dict.fromkeys(payload.asset_ids):
            asset_row = conn.execute(
                """
                SELECT a.id,
                       COALESCE(a.is_locked, 0) AS a_lock,
                       COALESCE(ms.is_locked, 0) AS s_lock
                FROM assets a
                LEFT JOIN media_sources ms ON ms.id = a.source_id
                WHERE a.id = ?
                """,
                (aid,),
            ).fetchone()
            if asset_row is None:
                continue
            is_locked = bool(asset_row["a_lock"] or asset_row["s_lock"])
            if is_locked and payload.source_person_id and payload.source_person_id != payload.target_person_id:
                skipped_locked += 1
                continue

            if payload.source_person_id and payload.source_person_id != payload.target_person_id:
                cur = conn.execute(
                    "UPDATE asset_faces SET person_id = ? WHERE asset_id = ? AND person_id = ?",
                    (payload.target_person_id, aid, payload.source_person_id),
                )
                if cur.rowcount > 0:
                    moved_count += 1
                    src_cover = conn.execute(
                        "SELECT cover_face_id FROM people WHERE id = ?",
                        (payload.source_person_id,),
                    ).fetchone()
                    if src_cover and src_cover["cover_face_id"]:
                        still_src = conn.execute(
                            "SELECT id FROM asset_faces WHERE id = ? AND person_id = ?",
                            (src_cover["cover_face_id"], payload.source_person_id),
                        ).fetchone()
                        if still_src is None:
                            alt = conn.execute(
                                "SELECT id FROM asset_faces WHERE person_id = ? ORDER BY det_score DESC LIMIT 1",
                                (payload.source_person_id,),
                            ).fetchone()
                            conn.execute(
                                "UPDATE people SET cover_face_id = ? WHERE id = ?",
                                (alt["id"] if alt else None, payload.source_person_id),
                            )
                    if not target_has_cover:
                        moved_face = conn.execute(
                            "SELECT id FROM asset_faces WHERE asset_id = ? AND person_id = ? ORDER BY det_score DESC LIMIT 1",
                            (aid, payload.target_person_id),
                        ).fetchone()
                        if moved_face:
                            conn.execute(
                                "UPDATE people SET cover_face_id = ? WHERE id = ?",
                                (moved_face["id"], payload.target_person_id),
                            )
                        else:
                            conn.execute(
                                "UPDATE people SET cover_asset_id = ? WHERE id = ?",
                                (aid, payload.target_person_id),
                            )
                        target_has_cover = True
                    sync_asset_fts(conn, aid)
                    continue

            already = conn.execute(
                "SELECT id FROM asset_faces WHERE asset_id = ? AND person_id = ? LIMIT 1",
                (aid, payload.target_person_id),
            ).fetchone()
            if already is None:
                unassigned = conn.execute(
                    "SELECT id FROM asset_faces WHERE asset_id = ? AND person_id IS NULL ORDER BY det_score DESC LIMIT 1",
                    (aid,),
                ).fetchone()
                if unassigned is not None:
                    conn.execute(
                        "UPDATE asset_faces SET person_id = ? WHERE id = ?",
                        (payload.target_person_id, unassigned["id"]),
                    )
                    face_ref = unassigned["id"]
                else:
                    face_ref = uuid.uuid4().hex
                    conn.execute(
                        """
                        INSERT INTO asset_faces (
                            id, asset_id, person_id, bbox_x, bbox_y, bbox_w, bbox_h,
                            det_score, face_area_ratio, embedding_blob, cluster_confidence, thumb_crop_path
                        ) VALUES (?, ?, ?, 0.25, 0.2, 0.5, 0.5, 1.0, 0.25, X'', 1.0, NULL)
                        """,
                        (face_ref, aid, payload.target_person_id),
                    )
                added_count += 1
                if not target_has_cover:
                    conn.execute(
                        "UPDATE people SET cover_asset_id = ? WHERE id = ?",
                        (aid, payload.target_person_id),
                    )
                    target_has_cover = True
                sync_asset_fts(conn, aid)

        conn.commit()

    event_bus.publish_sync("taxonomy.updated", {"reason": "people_assets_moved", "target_person_id": payload.target_person_id})
    return {
        "target_person_id": payload.target_person_id,
        "moved": moved_count,
        "added": added_count,
        "skipped_locked": skipped_locked,
    }


@router.patch("/api/people/{person_id}/cover")
def set_person_cover(person_id: str, payload: SetPersonCoverRequest, request: Request) -> dict[str, Any]:
    """Set the cover display image (face crop or selected photo) for a person profile."""
    settings = request.app.state.settings
    if not payload.asset_id and not payload.face_id:
        raise HTTPException(status_code=400, detail="请指定封面照片或人脸 ID")

    with get_db_connection(settings.db_path) as conn:
        person = conn.execute("SELECT id, cover_face_id, cover_asset_id FROM people WHERE id = ?", (person_id,)).fetchone()
        if person is None:
            raise HTTPException(status_code=404, detail="人物不存在")

        new_cover_face_id: str | None = person["cover_face_id"]
        new_cover_asset_id: str | None = None

        if payload.face_id:
            new_cover_face_id = payload.face_id
            new_cover_asset_id = None
        elif payload.asset_id:
            asset = conn.execute(
                "SELECT id FROM assets WHERE id = ? AND is_missing = 0",
                (payload.asset_id,),
            ).fetchone()
            if asset is None:
                raise HTTPException(status_code=404, detail="所选封面照片不存在")
            face_row = conn.execute(
                """
                SELECT id, thumb_crop_path
                FROM asset_faces
                WHERE asset_id = ? AND person_id = ?
                ORDER BY det_score DESC
                LIMIT 1
                """,
                (payload.asset_id, person_id),
            ).fetchone()
            has_real_face_crop = False
            if face_row is not None:
                fid = face_row["id"]
                crop_path = face_row["thumb_crop_path"]
                if (crop_path and Path(crop_path).exists()) or any(
                    (settings.faces_dir / f"{fid}{ext}").exists() for ext in (".webp", ".jpg", ".png")
                ):
                    has_real_face_crop = True
            if face_row is not None and has_real_face_crop:
                new_cover_face_id = face_row["id"]
                new_cover_asset_id = None
            else:
                # Set full-photo cover cleanly when manually added photo lacks a cached face crop
                new_cover_asset_id = payload.asset_id

        conn.execute(
            """
            UPDATE people
            SET cover_face_id = ?, cover_asset_id = ?, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
            WHERE id = ?
            """,
            (new_cover_face_id, new_cover_asset_id, person_id),
        )
        conn.commit()

    event_bus.publish_sync("taxonomy.updated", {"reason": "person_cover_updated", "person_id": person_id})
    return {
        "id": person_id,
        "cover_face_id": new_cover_face_id,
        "cover_asset_id": new_cover_asset_id,
    }
