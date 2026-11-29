"""Dry-run proposal review, batch execution, and one-click rollback endpoints."""

from __future__ import annotations

import json
from typing import Any

from fastapi import APIRouter, HTTPException, Query, Request
from pydantic import BaseModel, Field

from app.db.session import get_db_connection
from app.services.organizer import (
    execute_batch,
    generate_proposals,
    rollback_batch,
    update_proposal,
)

router = APIRouter(tags=["organize"])


class GenerateProposalsRequest(BaseModel):
    target_root: str = Field(..., min_length=1)
    mode: str = Field(default="move", pattern="^(move|copy)$")
    materialize_event_albums: bool = True
    junk_strategy: str = Field(default="quarantine", pattern="^(quarantine|receipts)$")
    force_regenerate: bool = False


class UpdateProposalRequest(BaseModel):
    proposed_node_id: str | None = None
    action_type: str | None = Field(default=None, pattern="^(move|copy|quarantine|skip)$")
    status: str | None = Field(
        default=None, pattern="^(pending|approved|modified|rejected|executed)$"
    )


class BatchProposalActionRequest(BaseModel):
    action: str = Field(
        ...,
        pattern="^(approve_all|approve_normal_skip_junk|approve_selected|reject_selected)$",
    )
    proposal_ids: list[str] = Field(default_factory=list)


class ExecuteBatchRequest(BaseModel):
    mode: str | None = Field(default=None, pattern="^(move|copy)$")
    proposal_ids: list[str] | None = None


@router.get("/api/organize/settings")
def get_organize_settings(request: Request) -> dict[str, Any]:
    settings = request.app.state.settings
    with get_db_connection(settings.db_path) as conn:
        row = conn.execute(
            "SELECT value_json FROM app_settings WHERE key = 'execution_mode'"
        ).fetchone()
    return json.loads(row["value_json"]) if row else {"mode": "move", "target_root": ""}


@router.post("/api/proposals/generate")
def api_generate_proposals(payload: GenerateProposalsRequest, request: Request) -> dict[str, Any]:
    settings = request.app.state.settings
    with get_db_connection(settings.db_path) as conn:
        return generate_proposals(
            conn,
            target_root=payload.target_root,
            mode=payload.mode,
            materialize_event_albums=payload.materialize_event_albums,
            junk_strategy=payload.junk_strategy,
            force_regenerate=payload.force_regenerate,
        )


@router.get("/api/proposals")
def api_list_proposals(
    request: Request,
    status: str | None = Query(default=None),
    limit: int = Query(default=200, ge=1, le=500),
    offset: int = Query(default=0, ge=0),
) -> dict[str, Any]:
    settings = request.app.state.settings
    with get_db_connection(settings.db_path) as conn:
        summary_rows = conn.execute(
            "SELECT status, COUNT(*) AS cnt FROM organization_proposals GROUP BY status"
        ).fetchall()
        summary = {r["status"]: r["cnt"] for r in summary_rows}

        where_sql = "WHERE op.status = ?" if status and status != "all" else ""
        params: list[Any] = [status] if status and status != "all" else []

        rows = conn.execute(
            f"""
            SELECT
                op.*,
                a.file_name, a.current_path, a.triage_status, a.junk_reason,
                tn.name AS proposed_node_name,
                al.title AS proposed_album_title
            FROM organization_proposals op
            JOIN assets a ON a.id = op.asset_id
            LEFT JOIN taxonomy_nodes tn ON tn.id = op.proposed_node_id
            LEFT JOIN albums al ON al.id = op.proposed_album_id
            {where_sql}
            ORDER BY CASE op.status
                WHEN 'pending' THEN 0
                WHEN 'modified' THEN 1
                WHEN 'approved' THEN 2
                WHEN 'rejected' THEN 3
                ELSE 4
            END, op.updated_at DESC
            LIMIT ? OFFSET ?
            """,
            [*params, limit, offset],
        ).fetchall()

    return {
        "summary": summary,
        "items": [
            {
                "id": r["id"],
                "asset_id": r["asset_id"],
                "file_name": r["file_name"],
                "current_path": r["current_path"],
                "triage_status": r["triage_status"],
                "junk_reason": r["junk_reason"],
                "proposed_node_id": r["proposed_node_id"],
                "proposed_node_name": r["proposed_node_name"],
                "proposed_album_id": r["proposed_album_id"],
                "proposed_album_title": r["proposed_album_title"],
                "proposed_target_path": r["proposed_target_path"],
                "action_type": r["action_type"],
                "reason": r["reason"],
                "confidence": r["confidence"],
                "status": r["status"],
            }
            for r in rows
        ],
    }


@router.patch("/api/proposals/{proposal_id}")
def api_update_proposal(
    proposal_id: str,
    payload: UpdateProposalRequest,
    request: Request,
) -> dict[str, Any]:
    settings = request.app.state.settings
    with get_db_connection(settings.db_path) as conn:
        try:
            return update_proposal(
                conn,
                proposal_id,
                proposed_node_id=payload.proposed_node_id,
                action_type=payload.action_type,
                status=payload.status,
            )
        except KeyError as exc:
            raise HTTPException(status_code=404, detail=str(exc)) from exc


@router.post("/api/proposals/batch-action")
def api_batch_proposal_action(
    payload: BatchProposalActionRequest,
    request: Request,
) -> dict[str, Any]:
    settings = request.app.state.settings
    with get_db_connection(settings.db_path) as conn:
        if payload.action == "approve_all":
            cur = conn.execute(
                """
                UPDATE organization_proposals
                SET status = 'approved', updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
                WHERE status IN ('pending', 'modified') AND action_type != 'skip'
                """
            )
        elif payload.action == "approve_normal_skip_junk":
            cur = conn.execute(
                """
                UPDATE organization_proposals
                SET status = CASE WHEN action_type = 'quarantine' THEN 'rejected' ELSE 'approved' END,
                    updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
                WHERE status IN ('pending', 'modified') AND action_type != 'skip'
                """
            )
        elif payload.action == "approve_selected":
            if not payload.proposal_ids:
                return {"updated": 0}
            ph = ",".join("?" for _ in payload.proposal_ids)
            cur = conn.execute(
                f"""
                UPDATE organization_proposals
                SET status = 'approved', updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
                WHERE id IN ({ph}) AND status != 'executed'
                """,
                payload.proposal_ids,
            )
        else:
            if not payload.proposal_ids:
                return {"updated": 0}
            ph = ",".join("?" for _ in payload.proposal_ids)
            cur = conn.execute(
                f"""
                UPDATE organization_proposals
                SET status = 'rejected', updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
                WHERE id IN ({ph}) AND status != 'executed'
                """,
                payload.proposal_ids,
            )
        conn.commit()
        return {"updated": cur.rowcount}


@router.post("/api/batches/execute")
def api_execute_batch(payload: ExecuteBatchRequest, request: Request) -> dict[str, Any]:
    settings = request.app.state.settings
    with get_db_connection(settings.db_path) as conn:
        return execute_batch(conn, mode=payload.mode, proposal_ids=payload.proposal_ids)


@router.get("/api/batches")
def api_list_batches(request: Request) -> dict[str, Any]:
    settings = request.app.state.settings
    with get_db_connection(settings.db_path) as conn:
        rows = conn.execute(
            "SELECT * FROM execution_batches ORDER BY created_at DESC LIMIT 50"
        ).fetchall()
    return {
        "items": [
            {
                "id": r["id"],
                "mode": r["mode"],
                "target_root": r["target_root"],
                "total_count": r["total_count"],
                "success_count": r["success_count"],
                "failed_count": r["failed_count"],
                "status": r["status"],
                "created_at": r["created_at"],
                "completed_at": r["completed_at"],
                "rolled_back_at": r["rolled_back_at"],
            }
            for r in rows
        ]
    }


@router.post("/api/batches/{batch_id}/rollback")
def api_rollback_batch(batch_id: str, request: Request) -> dict[str, Any]:
    settings = request.app.state.settings
    with get_db_connection(settings.db_path) as conn:
        try:
            return rollback_batch(conn, batch_id)
        except KeyError as exc:
            raise HTTPException(status_code=404, detail=str(exc)) from exc
        except ValueError as exc:
            raise HTTPException(status_code=400, detail=str(exc)) from exc
