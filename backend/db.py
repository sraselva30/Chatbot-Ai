"""SQLite storage for LearnCore users, sessions, guest limits, and per-user chats."""

import re
import sqlite3
import uuid
from datetime import datetime, timedelta, timezone
from typing import Any, Dict, List, Optional

from backend.config import DB_PATH, GUEST_INACTIVE_DAYS

MAX_TITLE_LENGTH = 55


def _connect() -> sqlite3.Connection:
    DB_PATH.parent.mkdir(parents=True, exist_ok=True)
    conn = sqlite3.connect(str(DB_PATH))
    conn.row_factory = sqlite3.Row
    conn.execute("PRAGMA foreign_keys = ON;")
    return conn


def _now_dt() -> datetime:
    return datetime.now(timezone.utc)


def _now_iso() -> str:
    return _now_dt().isoformat()


def _today_utc() -> str:
    return _now_dt().strftime("%Y-%m-%d")


def _make_title(content: str) -> str:
    """Create a short, readable chat title from the first user question."""
    cleaned = re.sub(r"\s+", " ", (content or "").strip())
    if not cleaned:
        return "New chat"
    if len(cleaned) <= MAX_TITLE_LENGTH:
        return cleaned
    return f"{cleaned[:MAX_TITLE_LENGTH].rstrip()}…"


def init_db() -> None:
    """Create tables and safely migrate legacy DBs without losing any messages."""
    with _connect() as conn:
        conn.execute(
            """
            CREATE TABLE IF NOT EXISTS users (
                id TEXT PRIMARY KEY,
                email TEXT UNIQUE NOT NULL,
                name TEXT NOT NULL,
                password_hash TEXT,
                google_sub TEXT UNIQUE,
                created_at TEXT NOT NULL
            )
            """
        )
        conn.execute(
            """
            CREATE TABLE IF NOT EXISTS sessions (
                token_hash TEXT PRIMARY KEY,
                owner_id TEXT NOT NULL,
                is_guest INTEGER NOT NULL DEFAULT 1,
                user_id TEXT,
                created_at TEXT NOT NULL,
                last_active_at TEXT NOT NULL,
                FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
            )
            """
        )
        conn.execute(
            "CREATE INDEX IF NOT EXISTS idx_sessions_owner ON sessions(owner_id)"
        )
        conn.execute(
            "CREATE INDEX IF NOT EXISTS idx_sessions_guest_active ON sessions(is_guest, last_active_at)"
        )
        conn.execute(
            """
            CREATE TABLE IF NOT EXISTS guest_usage (
                owner_id TEXT NOT NULL,
                day_utc TEXT NOT NULL,
                count INTEGER NOT NULL DEFAULT 0,
                PRIMARY KEY (owner_id, day_utc)
            )
            """
        )
        conn.execute(
            """
            CREATE TABLE IF NOT EXISTS chats (
                id TEXT PRIMARY KEY,
                owner_id TEXT,
                title TEXT,
                created_at TEXT NOT NULL,
                updated_at TEXT
            )
            """
        )
        columns = [
            row["name"]
            for row in conn.execute("PRAGMA table_info(chats)").fetchall()
        ]
        if "owner_id" not in columns:
            conn.execute("ALTER TABLE chats ADD COLUMN owner_id TEXT")
        if "title" not in columns:
            conn.execute("ALTER TABLE chats ADD COLUMN title TEXT")
        if "updated_at" not in columns:
            conn.execute("ALTER TABLE chats ADD COLUMN updated_at TEXT")

        conn.execute(
            "CREATE INDEX IF NOT EXISTS idx_chats_owner_updated ON chats(owner_id, updated_at DESC)"
        )
        conn.execute(
            """
            CREATE TABLE IF NOT EXISTS messages (
                id TEXT PRIMARY KEY,
                chat_id TEXT NOT NULL,
                role TEXT NOT NULL CHECK(role IN ('user', 'bot')),
                content TEXT NOT NULL,
                lang TEXT NOT NULL DEFAULT 'en',
                created_at TEXT NOT NULL,
                FOREIGN KEY (chat_id) REFERENCES chats(id) ON DELETE CASCADE
            )
            """
        )
        conn.execute(
            "CREATE INDEX IF NOT EXISTS idx_messages_chat_created ON messages(chat_id, created_at ASC)"
        )
        conn.commit()

    cleanup_inactive_guests(GUEST_INACTIVE_DAYS)


# =====================================================================
# Users & Sessions
# =====================================================================

def get_user_by_email(email: str) -> Optional[Dict[str, Any]]:
    with _connect() as conn:
        row = conn.execute("SELECT * FROM users WHERE email = ?", (email,)).fetchone()
        return dict(row) if row else None


def get_user_by_google_sub(google_sub: str) -> Optional[Dict[str, Any]]:
    with _connect() as conn:
        row = conn.execute("SELECT * FROM users WHERE google_sub = ?", (google_sub,)).fetchone()
        return dict(row) if row else None


def get_user_by_id(user_id: str) -> Optional[Dict[str, Any]]:
    with _connect() as conn:
        row = conn.execute("SELECT * FROM users WHERE id = ?", (user_id,)).fetchone()
        return dict(row) if row else None


def create_email_user(email: str, name: str, password_hash: str) -> Dict[str, Any]:
    user_id = f"usr_{uuid.uuid4().hex[:16]}"
    now = _now_iso()
    display_name = (name or email.split("@")[0] or "Student").strip()[:80]
    with _connect() as conn:
        conn.execute(
            """
            INSERT INTO users (id, email, name, password_hash, google_sub, created_at)
            VALUES (?, ?, ?, ?, NULL, ?)
            """,
            (user_id, email, display_name, password_hash, now),
        )
        conn.commit()
    return {
        "id": user_id,
        "email": email,
        "name": display_name,
        "password_hash": password_hash,
        "google_sub": None,
        "created_at": now,
    }


def upsert_google_user(google_sub: str, email: str, name: str) -> Dict[str, Any]:
    """Find or create a user from a verified Google ID token."""
    existing = get_user_by_google_sub(google_sub)
    if existing:
        return existing

    by_email = get_user_by_email(email)
    if by_email:
        with _connect() as conn:
            conn.execute(
                "UPDATE users SET google_sub = ? WHERE id = ?",
                (google_sub, by_email["id"]),
            )
            conn.commit()
        by_email["google_sub"] = google_sub
        return by_email

    user_id = f"usr_{uuid.uuid4().hex[:16]}"
    now = _now_iso()
    display_name = (name or email.split("@")[0] or "Student").strip()[:80]
    with _connect() as conn:
        conn.execute(
            """
            INSERT INTO users (id, email, name, password_hash, google_sub, created_at)
            VALUES (?, ?, ?, NULL, ?, ?)
            """,
            (user_id, email, display_name, google_sub, now),
        )
        conn.commit()
    return {
        "id": user_id,
        "email": email,
        "name": display_name,
        "password_hash": None,
        "google_sub": google_sub,
        "created_at": now,
    }


def create_session(
    token_hash: str, owner_id: str, is_guest: bool, user_id: Optional[str] = None
) -> Dict[str, Any]:
    now = _now_iso()
    with _connect() as conn:
        conn.execute(
            """
            INSERT OR REPLACE INTO sessions (token_hash, owner_id, is_guest, user_id, created_at, last_active_at)
            VALUES (?, ?, ?, ?, ?, ?)
            """,
            (token_hash, owner_id, 1 if is_guest else 0, user_id, now, now),
        )
        conn.commit()
    return {
        "token_hash": token_hash,
        "owner_id": owner_id,
        "is_guest": is_guest,
        "user_id": user_id,
        "created_at": now,
        "last_active_at": now,
    }


def get_session(token_hash: str, touch: bool = True) -> Optional[Dict[str, Any]]:
    """Fetch an active session, updating last_active_at if requested.
    Also safely adopts a legacy pre-auth local cookie if it already owns chats in SQLite.
    """
    with _connect() as conn:
        row = conn.execute(
            """
            SELECT s.token_hash, s.owner_id, s.is_guest, s.user_id, s.created_at, s.last_active_at,
                   u.email AS user_email, u.name AS user_name
            FROM sessions s
            LEFT JOIN users u ON u.id = s.user_id
            WHERE s.token_hash = ?
            """,
            (token_hash,),
        ).fetchone()
        if row:
            data = dict(row)
            data["is_guest"] = bool(data["is_guest"])
            if touch:
                now = _now_iso()
                conn.execute(
                    "UPDATE sessions SET last_active_at = ? WHERE token_hash = ?",
                    (now, token_hash),
                )
                conn.commit()
                data["last_active_at"] = now
            return data

        # Backward-compat: if this exact browser cookie already owned legacy chats, keep them as a guest session
        legacy_chat = conn.execute(
            "SELECT 1 FROM chats WHERE owner_id = ? LIMIT 1",
            (token_hash,),
        ).fetchone()
        if legacy_chat:
            now = _now_iso()
            conn.execute(
                """
                INSERT INTO sessions (token_hash, owner_id, is_guest, user_id, created_at, last_active_at)
                VALUES (?, ?, 1, NULL, ?, ?)
                """,
                (token_hash, token_hash, now, now),
            )
            conn.commit()
            return {
                "token_hash": token_hash,
                "owner_id": token_hash,
                "is_guest": True,
                "user_id": None,
                "user_email": None,
                "user_name": None,
                "created_at": now,
                "last_active_at": now,
            }
    return None


def delete_session(token_hash: str) -> None:
    with _connect() as conn:
        conn.execute("DELETE FROM sessions WHERE token_hash = ?", (token_hash,))
        conn.commit()


def migrate_guest_chats_to_user(guest_owner_id: str, user_id: str) -> int:
    """Move all chats belonging to a guest session into a signed-in user account."""
    if not guest_owner_id or not user_id or guest_owner_id == user_id:
        return 0
    with _connect() as conn:
        cur = conn.execute(
            "UPDATE chats SET owner_id = ? WHERE owner_id = ?",
            (user_id, guest_owner_id),
        )
        moved = cur.rowcount
        conn.execute("DELETE FROM guest_usage WHERE owner_id = ?", (guest_owner_id,))
        conn.execute("DELETE FROM sessions WHERE owner_id = ? AND is_guest = 1", (guest_owner_id,))
        conn.commit()
        return moved


# =====================================================================
# Guest Daily Question Limit & 7-Day Inactivity Cleanup
# =====================================================================

def get_guest_usage_today(owner_id: str) -> int:
    with _connect() as conn:
        row = conn.execute(
            "SELECT count FROM guest_usage WHERE owner_id = ? AND day_utc = ?",
            (owner_id, _today_utc()),
        ).fetchone()
        return int(row["count"]) if row else 0


def increment_guest_usage_today(owner_id: str) -> int:
    day = _today_utc()
    with _connect() as conn:
        conn.execute(
            """
            INSERT INTO guest_usage (owner_id, day_utc, count)
            VALUES (?, ?, 1)
            ON CONFLICT(owner_id, day_utc) DO UPDATE SET count = count + 1
            """,
            (owner_id, day),
        )
        conn.commit()
        row = conn.execute(
            "SELECT count FROM guest_usage WHERE owner_id = ? AND day_utc = ?",
            (owner_id, day),
        ).fetchone()
        return int(row["count"]) if row else 1


def cleanup_inactive_guests(days: int = GUEST_INACTIVE_DAYS) -> int:
    """Delete guest sessions, usage rows, and chats inactive for more than `days` days."""
    cutoff = (_now_dt() - timedelta(days=days)).isoformat()
    with _connect() as conn:
        stale = conn.execute(
            """
            SELECT DISTINCT owner_id FROM sessions
            WHERE is_guest = 1 AND last_active_at < ?
            """,
            (cutoff,),
        ).fetchall()
        owner_ids = [r["owner_id"] for r in stale]
        for oid in owner_ids:
            conn.execute(
                "DELETE FROM messages WHERE chat_id IN (SELECT id FROM chats WHERE owner_id = ?)",
                (oid,),
            )
            conn.execute("DELETE FROM chats WHERE owner_id = ?", (oid,))
            conn.execute("DELETE FROM guest_usage WHERE owner_id = ?", (oid,))
            conn.execute("DELETE FROM sessions WHERE owner_id = ? AND is_guest = 1", (oid,))
        conn.commit()
        return len(owner_ids)


# =====================================================================
# Chats & Messages (Strictly Scoped by owner_id)
# =====================================================================

def get_chat_owner(chat_id: str) -> Optional[str]:
    with _connect() as conn:
        row = conn.execute("SELECT owner_id FROM chats WHERE id = ?", (chat_id,)).fetchone()
        return row["owner_id"] if row else None


def chat_belongs_to_owner(chat_id: str, owner_id: str) -> bool:
    existing_owner = get_chat_owner(chat_id)
    return existing_owner is not None and existing_owner == owner_id


def create_chat(owner_id: str, chat_id: Optional[str] = None) -> str:
    cid = chat_id or f"chat_{uuid.uuid4().hex[:16]}"
    now = _now_iso()
    with _connect() as conn:
        row = conn.execute("SELECT owner_id FROM chats WHERE id = ?", (cid,)).fetchone()
        if row is not None:
            if row["owner_id"] != owner_id:
                raise PermissionError("Chat belongs to another user.")
            return cid
        conn.execute(
            "INSERT INTO chats (id, owner_id, title, created_at, updated_at) VALUES (?, ?, NULL, ?, ?)",
            (cid, owner_id, now, now),
        )
        conn.commit()
    return cid


def list_chats(owner_id: str) -> List[Dict[str, Any]]:
    with _connect() as conn:
        rows = conn.execute(
            """
            SELECT
                c.id,
                c.title,
                c.created_at,
                COALESCE(c.updated_at, c.created_at) AS updated_at,
                COUNT(m.id) AS message_count
            FROM chats c
            INNER JOIN messages m ON m.chat_id = c.id
            WHERE c.owner_id = ?
            GROUP BY c.id
            HAVING message_count > 0
            ORDER BY COALESCE(c.updated_at, c.created_at) DESC, c.created_at DESC
            """,
            (owner_id,),
        ).fetchall()
        results: List[Dict[str, Any]] = []
        for r in rows:
            item = dict(r)
            if not item.get("title"):
                item["title"] = "New chat"
            results.append(item)
        return results


def get_latest_chat_id(owner_id: str) -> Optional[str]:
    chats = list_chats(owner_id)
    return chats[0]["id"] if chats else None


def save_message(
    chat_id: str, owner_id: str, role: str, content: str, lang: str = "en"
) -> Dict[str, Any]:
    create_chat(owner_id=owner_id, chat_id=chat_id)
    msg_id = f"{'u' if role == 'user' else 'b'}_{uuid.uuid4().hex[:12]}"
    created_at = _now_iso()
    with _connect() as conn:
        conn.execute(
            """
            INSERT INTO messages (id, chat_id, role, content, lang, created_at)
            VALUES (?, ?, ?, ?, ?, ?)
            """,
            (msg_id, chat_id, role, content, lang, created_at),
        )
        if role == "user":
            existing = conn.execute(
                "SELECT title FROM chats WHERE id = ? AND owner_id = ?",
                (chat_id, owner_id),
            ).fetchone()
            if existing and not existing["title"]:
                conn.execute(
                    "UPDATE chats SET title = ?, updated_at = ? WHERE id = ? AND owner_id = ?",
                    (_make_title(content), created_at, chat_id, owner_id),
                )
            else:
                conn.execute(
                    "UPDATE chats SET updated_at = ? WHERE id = ? AND owner_id = ?",
                    (created_at, chat_id, owner_id),
                )
        else:
            conn.execute(
                "UPDATE chats SET updated_at = ? WHERE id = ? AND owner_id = ?",
                (created_at, chat_id, owner_id),
            )
        conn.commit()
    return {
        "id": msg_id,
        "chat_id": chat_id,
        "role": role,
        "content": content,
        "lang": lang,
        "created_at": created_at,
    }


def get_messages(chat_id: str, owner_id: str) -> List[Dict[str, Any]]:
    with _connect() as conn:
        rows = conn.execute(
            """
            SELECT m.id, m.chat_id, m.role, m.content, m.lang, m.created_at
            FROM messages m
            INNER JOIN chats c ON c.id = m.chat_id
            WHERE m.chat_id = ? AND c.owner_id = ?
            ORDER BY m.created_at ASC, m.rowid ASC
            """,
            (chat_id, owner_id),
        ).fetchall()
        return [dict(r) for r in rows]


def update_message_content(
    message_id: str, chat_id: str, owner_id: str, content: str, lang: str = "en"
) -> Optional[Dict[str, Any]]:
    if not chat_belongs_to_owner(chat_id, owner_id):
        return None
    created_at = _now_iso()
    with _connect() as conn:
        cur = conn.execute(
            """
            UPDATE messages
            SET content = ?, lang = ?, created_at = ?
            WHERE id = ? AND chat_id = ?
            """,
            (content, lang, created_at, message_id, chat_id),
        )
        if cur.rowcount == 0:
            return None
        conn.execute(
            "UPDATE chats SET updated_at = ? WHERE id = ? AND owner_id = ?",
            (created_at, chat_id, owner_id),
        )
        conn.commit()
        row = conn.execute(
            """
            SELECT id, chat_id, role, content, lang, created_at
            FROM messages
            WHERE id = ? AND chat_id = ?
            """,
            (message_id, chat_id),
        ).fetchone()
        return dict(row) if row else None


def get_message_by_id(
    message_id: str, chat_id: str, owner_id: str
) -> Optional[Dict[str, Any]]:
    with _connect() as conn:
        row = conn.execute(
            """
            SELECT m.id, m.chat_id, m.role, m.content, m.lang, m.created_at
            FROM messages m
            INNER JOIN chats c ON c.id = m.chat_id
            WHERE m.id = ? AND m.chat_id = ? AND c.owner_id = ?
            """,
            (message_id, chat_id, owner_id),
        ).fetchone()
        return dict(row) if row else None


def delete_chat(chat_id: str, owner_id: str) -> bool:
    with _connect() as conn:
        row = conn.execute(
            "SELECT id FROM chats WHERE id = ? AND owner_id = ?",
            (chat_id, owner_id),
        ).fetchone()
        if not row:
            return False
        conn.execute("DELETE FROM messages WHERE chat_id = ?", (chat_id,))
        conn.execute("DELETE FROM chats WHERE id = ? AND owner_id = ?", (chat_id, owner_id))
        conn.commit()
        return True


def delete_owner_history(owner_id: str) -> None:
    with _connect() as conn:
        conn.execute(
            "DELETE FROM messages WHERE chat_id IN (SELECT id FROM chats WHERE owner_id = ?)",
            (owner_id,),
        )
        conn.execute("DELETE FROM chats WHERE owner_id = ?", (owner_id,))
        conn.commit()
