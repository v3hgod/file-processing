"""SQLite FTS5 synchronization with CJK bigram tokenization for unicode61."""

from __future__ import annotations

import re
import sqlite3

try:
    import jieba
except ImportError:
    jieba = None

_CJK_RUN_RE = re.compile(r"[\u4e00-\u9fff]+")
_WORD_RE = re.compile(r"[a-zA-Z0-9_.\-]+|[\u4e00-\u9fff]+")


def tokenize_for_fts(text: str | None) -> str:
    """Split text into unicode61-friendly tokens using jieba + CJK bigrams.

    This ensures 2-character Chinese terms (e.g. '杭州', '妈妈') as well as longer
    phrases, OCR sentences, and ASCII/filename tokens match reliably under FTS5.
    """
    if not text:
        return ""
    tokens: list[str] = []
    seen: set[str] = set()

    def push(tok: str) -> None:
        lowered = tok.lower().strip()
        if lowered and lowered not in seen:
            seen.add(lowered)
            tokens.append(lowered)

    for chunk in _WORD_RE.findall(text):
        if _CJK_RUN_RE.fullmatch(chunk):
            push(chunk)
            if jieba is not None:
                for seg in jieba.cut_for_search(chunk):
                    push(seg)
            length = len(chunk)
            for idx in range(length):
                if idx + 1 < length:
                    push(chunk[idx : idx + 2])
                if length <= 4:
                    push(chunk[idx])
        else:
            push(chunk)
    return " ".join(tokens)


def build_fts_match_query(raw_query: str) -> str:
    """Convert user search text into an FTS5 AND query aligned with tokenize_for_fts."""
    terms: list[str] = []
    for chunk in _WORD_RE.findall(raw_query.strip()):
        if _CJK_RUN_RE.fullmatch(chunk):
            if len(chunk) <= 2:
                terms.append(f'"{chunk}"')
            else:
                # Match overlapping bigrams so multi-char Chinese queries stay exact
                bigrams = [f'"{chunk[i : i + 2]}"' for i in range(len(chunk) - 1)]
                terms.extend(bigrams)
        else:
            terms.append(f'"{chunk}"*')
    return " AND ".join(terms)


def sync_asset_fts(conn: sqlite3.Connection, asset_id: str) -> None:
    """Rebuild the single FTS5 row for `asset_id` from relational tables."""
    asset = conn.execute(
        "SELECT id, file_name FROM assets WHERE id = ?",
        (asset_id,),
    ).fetchone()
    if asset is None:
        conn.execute("DELETE FROM assets_fts WHERE asset_id = ?", (asset_id,))
        return

    detail = conn.execute(
        """
        SELECT ocr_text, country, province, city, district, poi_name
        FROM photo_details WHERE asset_id = ?
        """,
        (asset_id,),
    ).fetchone()

    tags = conn.execute(
        "SELECT tag_value FROM effective_asset_tags WHERE asset_id = ?",
        (asset_id,),
    ).fetchall()

    albums = conn.execute(
        """
        SELECT al.title
        FROM albums al
        JOIN album_assets aa ON aa.album_id = al.id
        WHERE aa.asset_id = ?
        """,
        (asset_id,),
    ).fetchall()

    people = conn.execute(
        """
        SELECT COALESCE(p.name, p.display_label) AS label
        FROM asset_faces af
        JOIN people p ON p.id = af.person_id
        WHERE af.asset_id = ?
        """,
        (asset_id,),
    ).fetchall()

    location_parts: list[str] = []
    ocr_raw = ""
    if detail is not None:
        ocr_raw = detail["ocr_text"] or ""
        location_parts = [
            part
            for part in (
                detail["country"],
                detail["province"],
                detail["city"],
                detail["district"],
                detail["poi_name"],
            )
            if part
        ]

    tags_raw = " ".join(row["tag_value"] for row in tags if row["tag_value"])
    albums_raw = " ".join(row["title"] for row in albums if row["title"])
    people_raw = " ".join(row["label"] for row in people if row["label"])

    conn.execute("DELETE FROM assets_fts WHERE asset_id = ?", (asset_id,))
    conn.execute(
        """
        INSERT INTO assets_fts (
            asset_id, file_name, ocr_text, location_text,
            tags_text, album_titles, people_names
        ) VALUES (?, ?, ?, ?, ?, ?, ?)
        """,
        (
            asset_id,
            tokenize_for_fts(asset["file_name"]),
            tokenize_for_fts(ocr_raw),
            tokenize_for_fts(" ".join(location_parts)),
            tokenize_for_fts(tags_raw),
            tokenize_for_fts(albums_raw),
            tokenize_for_fts(people_raw),
        ),
    )
