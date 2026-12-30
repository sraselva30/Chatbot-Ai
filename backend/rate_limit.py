"""Lightweight thread-safe sliding-window rate limiter."""

import threading
import time
from collections import deque
from typing import Deque, Dict, Optional, Tuple


class SlidingWindowLimiter:
    """Tracks request timestamps per (bucket, key) inside a rolling window."""

    def __init__(self, window_seconds: int = 60, max_keys: int = 5000) -> None:
        self.window_seconds = window_seconds
        self.max_keys = max_keys
        self._lock = threading.Lock()
        self._events: Dict[Tuple[str, str], Deque[float]] = {}
        self._last_cleanup = time.monotonic()

    def _cleanup(self, now: float) -> None:
        cutoff = now - self.window_seconds
        stale = [k for k, dq in self._events.items() if not dq or dq[-1] < cutoff]
        for k in stale:
            del self._events[k]
        # Hard cap to avoid unbounded memory growth under abuse
        if len(self._events) > self.max_keys:
            overflow = len(self._events) - self.max_keys
            for k in list(self._events.keys())[:overflow]:
                del self._events[k]
        self._last_cleanup = now

    def check(self, bucket: str, key: str, limit: int) -> Optional[int]:
        """Record a hit if allowed. Returns None if allowed, or retry_after seconds if blocked."""
        if limit <= 0:
            return None

        now = time.monotonic()
        cutoff = now - self.window_seconds
        map_key = (bucket, key)

        with self._lock:
            if now - self._last_cleanup > self.window_seconds:
                self._cleanup(now)

            dq = self._events.get(map_key)
            if dq is None:
                dq = deque()
                self._events[map_key] = dq

            while dq and dq[0] <= cutoff:
                dq.popleft()

            if len(dq) >= limit:
                retry_after = max(1, int(self.window_seconds - (now - dq[0])) + 1)
                return retry_after

            dq.append(now)
            return None

    def reset(self) -> None:
        """Clear all recorded hits (useful for tests)."""
        with self._lock:
            self._events.clear()


rate_limiter = SlidingWindowLimiter(window_seconds=60)
