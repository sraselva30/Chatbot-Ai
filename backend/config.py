"""Configuration and system prompt for Student Helper."""

import os
from pathlib import Path
from dotenv import load_dotenv

BASE_DIR = Path(__file__).resolve().parent.parent
load_dotenv(BASE_DIR / ".env")

APP_ENV = os.getenv("APP_ENV", "development").strip().lower()
IS_PRODUCTION = APP_ENV == "production"

GEMINI_API_KEY = os.getenv("GEMINI_API_KEY", "").strip()
GEMINI_MODEL = os.getenv("GEMINI_MODEL", "gemini-helium").strip() or "gemini-helium"

_db_path_env = os.getenv("DB_PATH", "").strip()
DB_PATH = Path(_db_path_env) if _db_path_env else (BASE_DIR / "backend" / "student_helper.db")
FRONTEND_DIR = BASE_DIR / "frontend"

# CORS: same-origin by default. Set comma-separated origins only if hosting frontend separately.
_origins_raw = os.getenv("ALLOWED_ORIGINS", "").strip()
ALLOWED_ORIGINS = [o.strip().rstrip("/") for o in _origins_raw.split(",") if o.strip()]

_cookie_secure_env = os.getenv("COOKIE_SECURE", "").strip().lower()
if _cookie_secure_env in ("true", "1", "yes"):
    COOKIE_SECURE = True
elif _cookie_secure_env in ("false", "0", "no"):
    COOKIE_SECURE = False
else:
    COOKIE_SECURE = IS_PRODUCTION

_trust_proxy_env = os.getenv("TRUST_PROXY_HEADERS", "").strip().lower()
if _trust_proxy_env in ("true", "1", "yes"):
    TRUST_PROXY_HEADERS = True
elif _trust_proxy_env in ("false", "0", "no"):
    TRUST_PROXY_HEADERS = False
else:
    TRUST_PROXY_HEADERS = IS_PRODUCTION

# Auth & Guest settings
GUEST_DAILY_LIMIT = int(os.getenv("GUEST_DAILY_LIMIT", "10"))
GUEST_INACTIVE_DAYS = int(os.getenv("GUEST_INACTIVE_DAYS", "7"))
AUTH_MAX_FAILED_LOGINS = int(os.getenv("AUTH_MAX_FAILED_LOGINS", "5"))
AUTH_LOCKOUT_SECONDS = int(os.getenv("AUTH_LOCKOUT_SECONDS", "900"))  # 15 min

# Rate limits (requests per 60-second sliding window, per user session)
RATE_LIMIT_CHAT_PER_MIN = int(os.getenv("RATE_LIMIT_CHAT_PER_MIN", "20"))
RATE_LIMIT_IMAGE_PER_MIN = int(os.getenv("RATE_LIMIT_IMAGE_PER_MIN", "8"))
RATE_LIMIT_PDF_PER_MIN = int(os.getenv("RATE_LIMIT_PDF_PER_MIN", "6"))
RATE_LIMIT_MATHS_PER_MIN = int(os.getenv("RATE_LIMIT_MATHS_PER_MIN", "8"))
RATE_LIMIT_HISTORY_PER_MIN = int(os.getenv("RATE_LIMIT_HISTORY_PER_MIN", "40"))

LANGUAGE_LABELS = {
    "en": "English (simple, clear Indian English)",
    "ta": "Tamil (தமிழ் — simple, everyday spoken/written Tamil script)",
}

BASE_SYSTEM_PROMPT = """You are LearnCore, a friendly study tutor for students. Answer the question directly first, then explain step by step with a simple example. Use short sentences and easy words. Reply in the student's language. Use headings, lists or tables only when they help. If the question is unclear, ask one short question. If you are not sure, say so. Never make up facts."""


def build_system_prompt(lang: str, mode: str = "normal") -> str:
    """Build the system instruction for the requested language and follow-up mode."""
    lang_desc = LANGUAGE_LABELS.get(lang, LANGUAGE_LABELS["en"])
    prompt = f"{BASE_SYSTEM_PROMPT}\nSELECTED LANGUAGE: {lang_desc}\n"

    if mode == "simpler":
        prompt += (
            "\nSPECIAL INSTRUCTION: The student tapped 'Explain simply'. "
            "Re-explain the given answer in VERY easy, everyday words and very short sentences, "
            "as if explaining to a younger friend who finds reading hard. "
            "Avoid technical words completely (or explain them in 3 simple words). "
            "Include EXACTLY ONE easy daily-life example (from home, school, bus, food, or games)."
        )
    elif mode == "example":
        prompt += (
            "\nSPECIAL INSTRUCTION: The student tapped 'Give an example'. "
            "Give ONE fresh, fun, everyday real-life example that makes the previous answer crystal clear."
        )

    return prompt
