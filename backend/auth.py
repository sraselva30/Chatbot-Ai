"""Authentication helpers: bcrypt hashing, email validation, and failed login limiter."""

import hashlib
import re
import secrets
import threading
import time
from collections import deque
from typing import Deque, Dict, Optional, Tuple

import bcrypt

from backend.config import (
    AUTH_LOCKOUT_SECONDS,
    AUTH_MAX_FAILED_LOGINS,
)

EMAIL_RE = re.compile(r"^[^@\s]+@[^@\s]+\.[^@\s]+$")
MIN_PASSWORD_LEN = 8


def normalize_email(email: str) -> str:
    return (email or "").strip().lower()


def is_valid_email(email: str) -> bool:
    return bool(EMAIL_RE.match(email)) and len(email) <= 254


def hash_password(password: str) -> str:
    pw_bytes = password.encode("utf-8")[:72]
    return bcrypt.hashpw(pw_bytes, bcrypt.gensalt(rounds=12)).decode("utf-8")


def verify_password(password: str, password_hash: str) -> bool:
    if not password or not password_hash:
        return False
    try:
        pw_bytes = password.encode("utf-8")[:72]
        return bcrypt.checkpw(pw_bytes, password_hash.encode("utf-8"))
    except Exception:
        return False


def generate_session_token() -> str:
    return secrets.token_urlsafe(32)


def hash_token(token: str) -> str:
    return hashlib.sha256(token.encode("utf-8")).hexdigest()


class FailedLoginLimiter:
    """Locks out repeated failed login attempts per (email, ip) inside AUTH_LOCKOUT_SECONDS."""

    def __init__(self, max_attempts: int = AUTH_MAX_FAILED_LOGINS, window_seconds: int = AUTH_LOCKOUT_SECONDS) -> None:
        self.max_attempts = max_attempts
        self.window_seconds = window_seconds
        self._lock = threading.Lock()
        self._attempts: Dict[Tuple[str, str], Deque[float]] = {}

    def _prune(self, dq: Deque[float], now: float) -> None:
        cutoff = now - self.window_seconds
        while dq and dq[0] <= cutoff:
            dq.popleft()

    def retry_after(self, email: str, ip: str) -> Optional[int]:
        now = time.monotonic()
        with self._lock:
            for key in (("email_ip", f"{email}|{ip}"), ("ip", ip)):
                dq = self._attempts.get(key)
                if not dq:
                    continue
                self._prune(dq, now)
                cap = self.max_attempts if key[0] == "email_ip" else self.max_attempts * 3
                if len(dq) >= cap:
                    return max(1, int(self.window_seconds - (now - dq[0])) + 1)
        return None

    def record_failure(self, email: str, ip: str) -> None:
        now = time.monotonic()
        with self._lock:
            for key in (("email_ip", f"{email}|{ip}"), ("ip", ip)):
                dq = self._attempts.setdefault(key, deque())
                self._prune(dq, now)
                dq.append(now)

    def clear_success(self, email: str, ip: str) -> None:
        with self._lock:
            self._attempts.pop(("email_ip", f"{email}|{ip}"), None)

    def reset(self) -> None:
        with self._lock:
            self._attempts.clear()


failed_login_limiter = FailedLoginLimiter()
