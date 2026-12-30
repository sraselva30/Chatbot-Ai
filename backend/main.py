"""FastAPI backend for LearnCore with Auth, Guest Access, Rate Limits & Per-User Isolation."""

import asyncio
import json
import threading
import time
from typing import Literal, Optional

from fastapi import FastAPI, File, Form, HTTPException, Query, Request, Response, UploadFile
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse, JSONResponse, StreamingResponse
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel, Field

from backend import auth, db
from backend.config import (
    ALLOWED_ORIGINS,
    COOKIE_SECURE,
    FRONTEND_DIR,
    GEMINI_API_KEY,
    GEMINI_MODEL,
    GUEST_DAILY_LIMIT,
    GUEST_INACTIVE_DAYS,
    IS_PRODUCTION,
    RATE_LIMIT_CHAT_PER_MIN,
    RATE_LIMIT_HISTORY_PER_MIN,
    RATE_LIMIT_IMAGE_PER_MIN,
    RATE_LIMIT_MATHS_PER_MIN,
    RATE_LIMIT_PDF_PER_MIN,
    TRUST_PROXY_HEADERS,
)
from backend.gemini_client import (
    GeminiConfigError,
    GeminiRateLimitError,
    generate_answer,
    generate_image_answer,
    generate_maths_solution,
    generate_pdf_answer,
    stream_answer,
)
from backend.rate_limit import rate_limiter

ALLOWED_IMAGE_TYPES = {"image/jpeg", "image/png", "image/webp"}
MAX_IMAGE_BYTES = 5 * 1024 * 1024  # 5 MB
MAX_PDF_BYTES = 10 * 1024 * 1024  # 10 MB

SESSION_COOKIE_NAME = "sh_session"
USER_SESSION_MAX_AGE = 60 * 60 * 24 * 180  # 180 days
GUEST_SESSION_MAX_AGE = 60 * 60 * 24 * GUEST_INACTIVE_DAYS  # 7 days

_cleanup_started = False

app = FastAPI(
    title="LearnCore API",
    version="2.0.0",
    docs_url=None if IS_PRODUCTION else "/docs",
    redoc_url=None if IS_PRODUCTION else "/redoc",
    openapi_url=None if IS_PRODUCTION else "/openapi.json",
)

if ALLOWED_ORIGINS:
    app.add_middleware(
        CORSMiddleware,
        allow_origins=ALLOWED_ORIGINS,
        allow_credentials=True,
        allow_methods=["GET", "POST", "DELETE", "OPTIONS"],
        allow_headers=["Content-Type"],
    )


@app.middleware("http")
async def security_headers_middleware(request: Request, call_next):
    response = await call_next(request)
    response.headers["X-Content-Type-Options"] = "nosniff"
    response.headers["X-Frame-Options"] = "DENY"
    response.headers["Referrer-Policy"] = "strict-origin-when-cross-origin"
    response.headers["Permissions-Policy"] = "camera=(self), microphone=(self)"
    return response


def _guest_cleanup_loop() -> None:
    while True:
        time.sleep(60 * 60 * 6)  # Every 6 hours
        try:
            db.cleanup_inactive_guests(GUEST_INACTIVE_DAYS)
        except Exception:
            pass


@app.on_event("startup")
def on_startup() -> None:
    global _cleanup_started
    db.init_db()
    if not _cleanup_started:
        _cleanup_started = True
        threading.Thread(target=_guest_cleanup_loop, daemon=True).start()


def _get_client_ip(request: Request) -> str:
    if TRUST_PROXY_HEADERS:
        forwarded = request.headers.get("x-forwarded-for", "")
        if forwarded:
            return forwarded.split(",")[0].strip()
    return request.client.host if request.client else "unknown"


def _set_session_cookie(response: Response, token: str, is_guest: bool) -> None:
    response.set_cookie(
        key=SESSION_COOKIE_NAME,
        value=token,
        max_age=GUEST_SESSION_MAX_AGE if is_guest else USER_SESSION_MAX_AGE,
        httponly=True,
        secure=COOKIE_SECURE,
        samesite="lax",
        path="/",
    )


def _clear_session_cookie(response: Response) -> None:
    response.delete_cookie(
        key=SESSION_COOKIE_NAME,
        path="/",
        httponly=True,
        secure=COOKIE_SECURE,
        samesite="lax",
    )


def _get_current_session(request: Request, touch: bool = True):
    raw_token = (request.cookies.get(SESSION_COOKIE_NAME) or "").strip()
    if len(raw_token) < 24:
        return None
    token_hash = auth.hash_token(raw_token)
    return db.get_session(token_hash, touch=touch)


def _require_session(request: Request):
    session = _get_current_session(request, touch=True)
    if not session:
        raise HTTPException(
            status_code=401,
            detail="Please log in or continue as guest first.",
        )
    return session


def _auth_payload(session) -> dict:
    if not session:
        return {
            "authenticated": False,
            "is_guest": False,
            "user": None,
            "guest_daily_limit": GUEST_DAILY_LIMIT,
            "guest_remaining": None,
        }
    is_guest = bool(session["is_guest"])
    guest_remaining = None
    if is_guest:
        used = db.get_guest_usage_today(session["owner_id"])
        guest_remaining = max(0, GUEST_DAILY_LIMIT - used)
    user_info = None
    if not is_guest and session.get("user_id"):
        user_info = {
            "id": session["user_id"],
            "email": session.get("user_email"),
            "name": session.get("user_name"),
        }
    return {
        "authenticated": True,
        "is_guest": is_guest,
        "user": user_info,
        "guest_daily_limit": GUEST_DAILY_LIMIT,
        "guest_remaining": guest_remaining,
    }


def _enforce_rate_limit(
    request: Request, owner_id: str, bucket: str, per_user_limit: int
) -> None:
    retry_user = rate_limiter.check(f"{bucket}:user", owner_id, per_user_limit)
    if retry_user is not None:
        raise HTTPException(
            status_code=429,
            detail="Too many requests right now. Please wait a minute and try again.",
            headers={"Retry-After": str(retry_user)},
        )

    client_ip = _get_client_ip(request)
    ip_limit = max(per_user_limit * 3, per_user_limit + 10)
    retry_ip = rate_limiter.check(f"{bucket}:ip", client_ip, ip_limit)
    if retry_ip is not None:
        raise HTTPException(
            status_code=429,
            detail="Too many requests from this network. Please wait a minute and try again.",
            headers={"Retry-After": str(retry_ip)},
        )


def _enforce_guest_daily_limit(session) -> None:
    if not session.get("is_guest"):
        return
    used = db.get_guest_usage_today(session["owner_id"])
    if used >= GUEST_DAILY_LIMIT:
        raise HTTPException(
            status_code=429,
            detail=f"Guest daily limit reached ({GUEST_DAILY_LIMIT} questions/day). Please sign up or log in to continue!",
        )


def _record_guest_question(session) -> Optional[int]:
    if not session.get("is_guest"):
        return None
    used = db.increment_guest_usage_today(session["owner_id"])
    return max(0, GUEST_DAILY_LIMIT - used)


def _resolve_chat_for_owner(chat_id: Optional[str], owner_id: str) -> str:
    if not chat_id:
        return db.create_chat(owner_id=owner_id)
    existing_owner = db.get_chat_owner(chat_id)
    if existing_owner is None:
        return db.create_chat(owner_id=owner_id, chat_id=chat_id)
    if existing_owner != owner_id:
        raise HTTPException(
            status_code=403,
            detail="You do not have access to that chat.",
        )
    return chat_id


def _upgrade_or_start_user_session(request: Request, response: Response, user: dict) -> dict:
    """Create a user session and migrate any existing guest chats from the current cookie."""
    existing = _get_current_session(request, touch=False)
    moved_chats = 0
    if existing and existing.get("is_guest"):
        moved_chats = db.migrate_guest_chats_to_user(existing["owner_id"], user["id"])
        db.delete_session(existing["token_hash"])
    elif existing:
        db.delete_session(existing["token_hash"])

    new_token = auth.generate_session_token()
    token_hash = auth.hash_token(new_token)
    sess = db.create_session(
        token_hash=token_hash,
        owner_id=user["id"],
        is_guest=False,
        user_id=user["id"],
    )
    sess["user_email"] = user["email"]
    sess["user_name"] = user["name"]
    _set_session_cookie(response, new_token, is_guest=False)
    payload = _auth_payload(sess)
    payload["moved_chats"] = moved_chats
    return payload


# =====================================================================
# Request Models
# =====================================================================

class SignupRequest(BaseModel):
    email: str = Field(..., min_length=3, max_length=254)
    password: str = Field(..., min_length=8, max_length=128)
    name: Optional[str] = Field(default="", max_length=80)


class LoginRequest(BaseModel):
    email: str = Field(..., min_length=3, max_length=254)
    password: str = Field(..., min_length=1, max_length=128)


class ChatRequest(BaseModel):
    chat_id: Optional[str] = Field(default=None, max_length=64)
    message: str = Field(..., min_length=1, max_length=2000)
    lang: Literal["en", "ta"] = "en"
    mode: Literal["normal", "simpler", "example"] = "normal"
    replace_bot_id: Optional[str] = Field(default=None, max_length=64)
    replace_user_id: Optional[str] = Field(default=None, max_length=64)
    target_text: Optional[str] = Field(default=None, max_length=3000)


# =====================================================================
# Health & Auth Endpoints
# =====================================================================

@app.get("/api/health")
def health_check():
    key_configured = bool(GEMINI_API_KEY and GEMINI_API_KEY != "your_gemini_api_key_here")
    return {
        "status": "ok",
        "model": GEMINI_MODEL,
        "api_key_configured": key_configured,
    }


@app.get("/api/auth/me")
def auth_me(request: Request):
    session = _get_current_session(request, touch=True)
    return _auth_payload(session)


@app.post("/api/auth/guest")
def auth_guest(request: Request, response: Response):
    existing = _get_current_session(request, touch=True)
    if existing and existing.get("is_guest"):
        return _auth_payload(existing)

    token = auth.generate_session_token()
    token_hash = auth.hash_token(token)
    owner_id = f"gst_{token_hash[:24]}"
    sess = db.create_session(
        token_hash=token_hash,
        owner_id=owner_id,
        is_guest=True,
        user_id=None,
    )
    _set_session_cookie(response, token, is_guest=True)
    return _auth_payload(sess)


@app.post("/api/auth/signup")
def auth_signup(payload: SignupRequest, request: Request, response: Response):
    email = auth.normalize_email(payload.email)
    if not auth.is_valid_email(email):
        raise HTTPException(status_code=400, detail="Please enter a valid email address.")
    if len(payload.password) < auth.MIN_PASSWORD_LEN:
        raise HTTPException(status_code=400, detail="Password must be at least 8 characters.")

    client_ip = _get_client_ip(request)
    retry_ip = rate_limiter.check("signup:ip", client_ip, 10)
    if retry_ip is not None:
        raise HTTPException(
            status_code=429,
            detail="Too many signup attempts. Please wait a minute and try again.",
            headers={"Retry-After": str(retry_ip)},
        )

    if db.get_user_by_email(email):
        raise HTTPException(status_code=409, detail="An account with this email already exists. Please log in.")

    pw_hash = auth.hash_password(payload.password)
    user = db.create_email_user(email=email, name=(payload.name or "").strip(), password_hash=pw_hash)
    return _upgrade_or_start_user_session(request, response, user)


@app.post("/api/auth/login")
def auth_login(payload: LoginRequest, request: Request, response: Response):
    email = auth.normalize_email(payload.email)
    client_ip = _get_client_ip(request)

    retry_after = auth.failed_login_limiter.retry_after(email, client_ip)
    if retry_after is not None:
        raise HTTPException(
            status_code=429,
            detail="Too many failed login attempts. Please wait 15 minutes and try again.",
            headers={"Retry-After": str(retry_after)},
        )

    user = db.get_user_by_email(email)
    if not user or not user.get("password_hash") or not auth.verify_password(payload.password, user["password_hash"]):
        auth.failed_login_limiter.record_failure(email, client_ip)
        raise HTTPException(status_code=401, detail="Invalid email or password.")

    auth.failed_login_limiter.clear_success(email, client_ip)
    return _upgrade_or_start_user_session(request, response, user)


@app.post("/api/auth/logout")
def auth_logout(request: Request, response: Response):
    existing = _get_current_session(request, touch=False)
    if existing:
        db.delete_session(existing["token_hash"])
    _clear_session_cookie(response)
    return {"status": "logged_out"}


# =====================================================================
# Chat History Endpoints (Auth / Guest Protected & Owner-Scoped)
# =====================================================================

@app.get("/api/chats")
def get_chats(request: Request):
    session = _require_session(request)
    owner_id = session["owner_id"]
    _enforce_rate_limit(request, owner_id, "history", RATE_LIMIT_HISTORY_PER_MIN)
    return {"chats": db.list_chats(owner_id)}


@app.post("/api/chats")
def create_new_chat(request: Request):
    session = _require_session(request)
    owner_id = session["owner_id"]
    _enforce_rate_limit(request, owner_id, "history", RATE_LIMIT_HISTORY_PER_MIN)
    chat_id = db.create_chat(owner_id=owner_id)
    return {"chat_id": chat_id}


@app.delete("/api/chats/{chat_id}")
def delete_single_chat(chat_id: str, request: Request):
    session = _require_session(request)
    owner_id = session["owner_id"]
    _enforce_rate_limit(request, owner_id, "history", RATE_LIMIT_HISTORY_PER_MIN)
    deleted = db.delete_chat(chat_id, owner_id)
    if not deleted:
        raise HTTPException(status_code=404, detail="Chat not found.")
    return {"status": "deleted", "chat_id": chat_id}


@app.get("/api/history")
def get_history(
    request: Request,
    chat_id: Optional[str] = Query(default=None, max_length=64),
):
    session = _require_session(request)
    owner_id = session["owner_id"]
    _enforce_rate_limit(request, owner_id, "history", RATE_LIMIT_HISTORY_PER_MIN)

    if chat_id:
        if not db.chat_belongs_to_owner(chat_id, owner_id):
            raise HTTPException(status_code=404, detail="Chat not found.")
        messages = db.get_messages(chat_id, owner_id)
        return {"chat_id": chat_id, "messages": messages}

    target_chat_id = db.get_latest_chat_id(owner_id)
    if not target_chat_id:
        return {"chat_id": None, "messages": []}
    messages = db.get_messages(target_chat_id, owner_id)
    return {"chat_id": target_chat_id, "messages": messages}


@app.delete("/api/history")
def clear_history(request: Request):
    session = _require_session(request)
    owner_id = session["owner_id"]
    _enforce_rate_limit(request, owner_id, "history", RATE_LIMIT_HISTORY_PER_MIN)
    db.delete_owner_history(owner_id)
    return {"status": "deleted"}


# =====================================================================
# File Validation & Helpers
# =====================================================================

def _detect_image_mime(image_bytes: bytes) -> Optional[str]:
    if image_bytes.startswith(b"\xff\xd8\xff"):
        return "image/jpeg"
    if image_bytes.startswith(b"\x89PNG\r\n\x1a\n"):
        return "image/png"
    if len(image_bytes) >= 12 and image_bytes[:4] == b"RIFF" and image_bytes[8:12] == b"WEBP":
        return "image/webp"
    return None


def _inspect_pdf(pdf_bytes: bytes) -> Optional[str]:
    if not pdf_bytes.startswith(b"%PDF-"):
        return "invalid"
    try:
        import pymupdf

        doc = pymupdf.open(stream=pdf_bytes, filetype="pdf")
        try:
            if doc.needs_pass:
                return "password_protected"
            if len(doc) == 0:
                return "empty"
        finally:
            doc.close()
    except Exception:
        return "invalid"
    return None


def _trim_history_for_retry(
    history, replace_user_id: Optional[str], replace_bot_id: Optional[str]
):
    excluded = {i for i in (replace_user_id, replace_bot_id) if i}
    if not excluded:
        return history
    return [m for m in history if m.get("id") not in excluded]


def _sse_event(event: str, data: dict) -> str:
    return f"event: {event}\ndata: {json.dumps(data, ensure_ascii=False)}\n\n"


# =====================================================================
# AI Chat, Streaming, Photo, PDF & Maths Endpoints
# =====================================================================

@app.post("/api/chat-stream")
async def chat_stream_endpoint(payload: ChatRequest, request: Request):
    session = _require_session(request)
    owner_id = session["owner_id"]
    _enforce_rate_limit(request, owner_id, "chat", RATE_LIMIT_CHAT_PER_MIN)
    _enforce_guest_daily_limit(session)

    chat_id = _resolve_chat_for_owner(payload.chat_id, owner_id)
    question = payload.message.strip()
    if not question:
        raise HTTPException(status_code=400, detail="Question cannot be empty.")

    raw_history = db.get_messages(chat_id, owner_id)
    history = _trim_history_for_retry(
        raw_history, payload.replace_user_id, payload.replace_bot_id
    )

    loop = asyncio.get_running_loop()
    queue: asyncio.Queue = asyncio.Queue()
    stop_event = threading.Event()

    def _producer() -> None:
        try:
            for chunk in stream_answer(
                question=question,
                history=history,
                lang=payload.lang,
                mode=payload.mode,
                target_text=payload.target_text or "",
                stop_event=stop_event,
            ):
                if stop_event.is_set():
                    break
                loop.call_soon_threadsafe(queue.put_nowait, ("delta", chunk))
            loop.call_soon_threadsafe(queue.put_nowait, ("end", None))
        except Exception as exc:
            loop.call_soon_threadsafe(queue.put_nowait, ("error", exc))

    threading.Thread(target=_producer, daemon=True).start()

    async def _event_generator():
        chunks = []
        yield _sse_event("start", {"chat_id": chat_id})
        try:
            while True:
                if await request.is_disconnected():
                    stop_event.set()
                    return
                try:
                    kind, value = await asyncio.wait_for(queue.get(), timeout=0.5)
                except asyncio.TimeoutError:
                    continue

                if kind == "delta":
                    chunks.append(value)
                    yield _sse_event("delta", {"text": value})
                elif kind == "error":
                    if isinstance(value, GeminiConfigError):
                        yield _sse_event("error", {
                            "status": 503,
                            "detail": "AI key is not set up yet. Please add GEMINI_API_KEY in the .env file.",
                        })
                    elif isinstance(value, GeminiRateLimitError):
                        yield _sse_event("error", {
                            "status": 429,
                            "detail": "API limit reached. Please wait a minute and try again.",
                        })
                    else:
                        yield _sse_event("error", {
                            "status": 502,
                            "detail": "Sorry, I could not get an answer right now. Please try again.",
                        })
                    return
                elif kind == "end":
                    break

            if stop_event.is_set() or await request.is_disconnected():
                stop_event.set()
                return

            full_text = "".join(chunks).strip()
            if not full_text:
                yield _sse_event("error", {
                    "status": 502,
                    "detail": "Sorry, I could not get an answer right now. Please try again.",
                })
                return

            guest_remaining = _record_guest_question(session)

            if payload.replace_bot_id:
                updated_bot = db.update_message_content(
                    payload.replace_bot_id, chat_id, owner_id, full_text, payload.lang
                )
                existing_user = (
                    db.get_message_by_id(payload.replace_user_id, chat_id, owner_id)
                    if payload.replace_user_id
                    else None
                )
                if updated_bot:
                    yield _sse_event("done", {
                        "chat_id": chat_id,
                        "user_message": existing_user,
                        "bot_message": updated_bot,
                        "replaced": True,
                        "guest_remaining": guest_remaining,
                    })
                    return

            user_msg = db.save_message(chat_id, owner_id, "user", question, payload.lang)
            bot_msg = db.save_message(chat_id, owner_id, "bot", full_text, payload.lang)
            yield _sse_event("done", {
                "chat_id": chat_id,
                "user_message": user_msg,
                "bot_message": bot_msg,
                "replaced": False,
                "guest_remaining": guest_remaining,
            })
        finally:
            stop_event.set()

    return StreamingResponse(
        _event_generator(),
        media_type="text/event-stream",
        headers={
            "Cache-Control": "no-cache",
            "Connection": "keep-alive",
            "X-Accel-Buffering": "no",
        },
    )


@app.post("/api/chat")
async def chat_endpoint(payload: ChatRequest, request: Request):
    session = _require_session(request)
    owner_id = session["owner_id"]
    _enforce_rate_limit(request, owner_id, "chat", RATE_LIMIT_CHAT_PER_MIN)
    _enforce_guest_daily_limit(session)

    chat_id = _resolve_chat_for_owner(payload.chat_id, owner_id)
    question = payload.message.strip()
    if not question:
        raise HTTPException(status_code=400, detail="Question cannot be empty.")

    raw_history = db.get_messages(chat_id, owner_id)
    history = _trim_history_for_retry(
        raw_history, payload.replace_user_id, payload.replace_bot_id
    )

    try:
        answer_text = await asyncio.to_thread(
            generate_answer,
            question=question,
            history=history,
            lang=payload.lang,
            mode=payload.mode,
            target_text=payload.target_text or "",
        )
    except GeminiConfigError as exc:
        raise HTTPException(
            status_code=503,
            detail="AI key is not set up yet. Please add GEMINI_API_KEY in the .env file.",
        ) from exc
    except GeminiRateLimitError as exc:
        raise HTTPException(
            status_code=429,
            detail="API limit reached. Please wait a minute and try again.",
        ) from exc
    except Exception as exc:
        raise HTTPException(
            status_code=502,
            detail="Sorry, I could not get an answer right now. Please try again.",
        ) from exc

    if await request.is_disconnected():
        return JSONResponse({"status": "cancelled"}, status_code=499)

    guest_remaining = _record_guest_question(session)

    if payload.replace_bot_id:
        updated_bot = db.update_message_content(
            payload.replace_bot_id, chat_id, owner_id, answer_text, payload.lang
        )
        existing_user = (
            db.get_message_by_id(payload.replace_user_id, chat_id, owner_id)
            if payload.replace_user_id
            else None
        )
        if updated_bot:
            return {
                "chat_id": chat_id,
                "user_message": existing_user,
                "bot_message": updated_bot,
                "replaced": True,
                "guest_remaining": guest_remaining,
            }

    user_msg = db.save_message(chat_id, owner_id, "user", question, payload.lang)
    bot_msg = db.save_message(chat_id, owner_id, "bot", answer_text, payload.lang)

    return {
        "chat_id": chat_id,
        "user_message": user_msg,
        "bot_message": bot_msg,
        "replaced": False,
        "guest_remaining": guest_remaining,
    }


@app.post("/api/chat-image")
async def chat_image_endpoint(
    request: Request,
    image: UploadFile = File(...),
    message: str = Form(""),
    chat_id: Optional[str] = Form(None),
    lang: Literal["en", "ta"] = Form("en"),
    replace_bot_id: Optional[str] = Form(None),
    replace_user_id: Optional[str] = Form(None),
):
    session = _require_session(request)
    owner_id = session["owner_id"]
    _enforce_rate_limit(request, owner_id, "image", RATE_LIMIT_IMAGE_PER_MIN)
    _enforce_guest_daily_limit(session)

    declared_type = (image.content_type or "").lower()
    if declared_type == "image/jpg":
        declared_type = "image/jpeg"
    if declared_type not in ALLOWED_IMAGE_TYPES:
        raise HTTPException(status_code=400, detail="Please choose a JPG, PNG, or WEBP image.")

    image_bytes = await image.read(MAX_IMAGE_BYTES + 1)
    if not image_bytes:
        raise HTTPException(status_code=400, detail="The image file is empty. Please choose another photo.")
    if len(image_bytes) > MAX_IMAGE_BYTES:
        raise HTTPException(status_code=413, detail="Image is too big. Please choose a photo under 5 MB.")

    detected_mime = _detect_image_mime(image_bytes)
    if not detected_mime or detected_mime not in ALLOWED_IMAGE_TYPES:
        raise HTTPException(status_code=400, detail="Please choose a valid JPG, PNG, or WEBP image.")

    target_chat_id = _resolve_chat_for_owner(chat_id, owner_id)
    optional_text = message.strip()[:2000]
    raw_history = db.get_messages(target_chat_id, owner_id)
    history = _trim_history_for_retry(raw_history, replace_user_id, replace_bot_id)

    try:
        answer_text = await asyncio.to_thread(
            generate_image_answer,
            image_bytes=image_bytes,
            mime_type=detected_mime,
            question=optional_text,
            history=history,
            lang=lang,
        )
    except GeminiConfigError as exc:
        raise HTTPException(
            status_code=503,
            detail="AI key is not set up yet. Please add GEMINI_API_KEY in the .env file.",
        ) from exc
    except GeminiRateLimitError as exc:
        raise HTTPException(
            status_code=429,
            detail="API limit reached. Please wait a minute and try again.",
        ) from exc
    except Exception as exc:
        raise HTTPException(
            status_code=502,
            detail="Sorry, I could not read that photo right now. Please try again.",
        ) from exc

    if await request.is_disconnected():
        return JSONResponse({"status": "cancelled"}, status_code=499)

    guest_remaining = _record_guest_question(session)

    if replace_bot_id:
        updated_bot = db.update_message_content(
            replace_bot_id, target_chat_id, owner_id, answer_text, lang
        )
        existing_user = (
            db.get_message_by_id(replace_user_id, target_chat_id, owner_id)
            if replace_user_id
            else None
        )
        if updated_bot:
            return {
                "chat_id": target_chat_id,
                "user_message": existing_user,
                "bot_message": updated_bot,
                "replaced": True,
                "guest_remaining": guest_remaining,
            }

    saved_user_text = f"📷 {optional_text}" if optional_text else "📷 [Photo question]"
    user_msg = db.save_message(target_chat_id, owner_id, "user", saved_user_text, lang)
    bot_msg = db.save_message(target_chat_id, owner_id, "bot", answer_text, lang)

    return {
        "chat_id": target_chat_id,
        "user_message": user_msg,
        "bot_message": bot_msg,
        "replaced": False,
        "guest_remaining": guest_remaining,
    }


@app.post("/api/chat-pdf")
async def chat_pdf_endpoint(
    request: Request,
    pdf: UploadFile = File(...),
    action: Literal["summary", "important_questions", "simpler", "question"] = Form("summary"),
    message: str = Form(""),
    chat_id: Optional[str] = Form(None),
    lang: Literal["en", "ta"] = Form("en"),
    replace_bot_id: Optional[str] = Form(None),
    replace_user_id: Optional[str] = Form(None),
):
    session = _require_session(request)
    owner_id = session["owner_id"]
    _enforce_rate_limit(request, owner_id, "pdf", RATE_LIMIT_PDF_PER_MIN)
    _enforce_guest_daily_limit(session)

    declared_type = (pdf.content_type or "").lower()
    filename = (pdf.filename or "notes.pdf").strip()
    is_pdf_name = filename.lower().endswith(".pdf")
    if declared_type not in (
        "application/pdf",
        "application/x-pdf",
        "application/octet-stream",
        "",
    ) or (declared_type in ("application/octet-stream", "") and not is_pdf_name):
        raise HTTPException(status_code=400, detail="Please choose a PDF file only.")

    pdf_bytes = await pdf.read(MAX_PDF_BYTES + 1)
    if not pdf_bytes:
        raise HTTPException(status_code=400, detail="This PDF file is empty. Please choose another PDF.")
    if len(pdf_bytes) > MAX_PDF_BYTES:
        raise HTTPException(status_code=413, detail="PDF is too big. Please choose a file under 10 MB.")

    pdf_err = await asyncio.to_thread(_inspect_pdf, pdf_bytes)
    if pdf_err == "password_protected":
        raise HTTPException(
            status_code=400,
            detail="This PDF is password-protected. Please unlock it first and upload again.",
        )
    if pdf_err == "empty":
        raise HTTPException(status_code=400, detail="This PDF has no pages. Please choose another PDF.")
    if pdf_err == "invalid":
        raise HTTPException(status_code=400, detail="This file is not a valid PDF. Please choose another PDF.")

    optional_text = message.strip()[:2000]
    if action == "question" and not optional_text:
        raise HTTPException(status_code=400, detail="Please type or speak a question about the PDF.")

    target_chat_id = _resolve_chat_for_owner(chat_id, owner_id)
    raw_history = db.get_messages(target_chat_id, owner_id)
    history = _trim_history_for_retry(raw_history, replace_user_id, replace_bot_id)

    try:
        answer_text = await asyncio.to_thread(
            generate_pdf_answer,
            pdf_bytes=pdf_bytes,
            action=action,
            question=optional_text,
            history=history,
            lang=lang,
        )
    except GeminiConfigError as exc:
        raise HTTPException(
            status_code=503,
            detail="AI key is not set up yet. Please add GEMINI_API_KEY in the .env file.",
        ) from exc
    except GeminiRateLimitError as exc:
        raise HTTPException(
            status_code=429,
            detail="API limit reached. Please wait a minute and try again.",
        ) from exc
    except Exception as exc:
        raise HTTPException(
            status_code=502,
            detail="Sorry, I could not read that PDF right now. Please try again.",
        ) from exc

    if await request.is_disconnected():
        return JSONResponse({"status": "cancelled"}, status_code=499)

    guest_remaining = _record_guest_question(session)

    if replace_bot_id:
        updated_bot = db.update_message_content(
            replace_bot_id, target_chat_id, owner_id, answer_text, lang
        )
        existing_user = (
            db.get_message_by_id(replace_user_id, target_chat_id, owner_id)
            if replace_user_id
            else None
        )
        if updated_bot:
            return {
                "chat_id": target_chat_id,
                "user_message": existing_user,
                "bot_message": updated_bot,
                "replaced": True,
                "guest_remaining": guest_remaining,
            }

    action_labels = {
        "summary": "Summary",
        "important_questions": "Important questions",
        "simpler": "Explain simply",
    }
    safe_name = filename[:80]
    if action == "question":
        saved_user_text = f"📄 {safe_name}\n{optional_text}"
    else:
        saved_user_text = f"📄 {safe_name} — {action_labels.get(action, 'PDF notes')}"

    user_msg = db.save_message(target_chat_id, owner_id, "user", saved_user_text, lang)
    bot_msg = db.save_message(target_chat_id, owner_id, "bot", answer_text, lang)

    return {
        "chat_id": target_chat_id,
        "user_message": user_msg,
        "bot_message": bot_msg,
        "replaced": False,
        "guest_remaining": guest_remaining,
    }


@app.post("/api/maths-steps")
async def maths_steps_endpoint(
    request: Request,
    problem: str = Form(""),
    lang: Literal["en", "ta"] = Form("en"),
    chat_id: Optional[str] = Form(None),
    image: Optional[UploadFile] = File(default=None),
):
    session = _require_session(request)
    owner_id = session["owner_id"]
    _enforce_rate_limit(request, owner_id, "maths", RATE_LIMIT_MATHS_PER_MIN)
    _enforce_guest_daily_limit(session)

    if chat_id and not db.chat_belongs_to_owner(chat_id, owner_id):
        raise HTTPException(status_code=403, detail="You do not have access to that chat.")

    cleaned_problem = problem.strip()[:1000]
    image_bytes: Optional[bytes] = None
    detected_mime: Optional[str] = None

    if image is not None and image.filename:
        declared_type = (image.content_type or "").lower()
        if declared_type == "image/jpg":
            declared_type = "image/jpeg"
        if declared_type not in ALLOWED_IMAGE_TYPES:
            raise HTTPException(status_code=400, detail="Please choose a JPG, PNG, or WEBP image.")
        image_bytes = await image.read(MAX_IMAGE_BYTES + 1)
        if not image_bytes:
            raise HTTPException(status_code=400, detail="The image file is empty. Please choose another photo.")
        if len(image_bytes) > MAX_IMAGE_BYTES:
            raise HTTPException(status_code=413, detail="Image is too big. Please choose a photo under 5 MB.")
        detected_mime = _detect_image_mime(image_bytes)
        if not detected_mime or detected_mime not in ALLOWED_IMAGE_TYPES:
            raise HTTPException(status_code=400, detail="Please choose a valid JPG, PNG, or WEBP image.")

    if not cleaned_problem and not image_bytes:
        raise HTTPException(status_code=400, detail="Please type, speak, or add a photo of a maths problem.")

    try:
        solution = await asyncio.to_thread(
            generate_maths_solution,
            problem=cleaned_problem,
            image_bytes=image_bytes,
            mime_type=detected_mime,
            lang=lang,
        )
    except GeminiConfigError as exc:
        raise HTTPException(
            status_code=503,
            detail="AI key is not set up yet. Please add GEMINI_API_KEY in the .env file.",
        ) from exc
    except GeminiRateLimitError as exc:
        raise HTTPException(
            status_code=429,
            detail="API limit reached. Please wait a minute and try again.",
        ) from exc
    except Exception as exc:
        raise HTTPException(
            status_code=502,
            detail="Sorry, I could not solve this maths problem right now. Please try again.",
        ) from exc

    if await request.is_disconnected():
        return JSONResponse({"status": "cancelled"}, status_code=499)

    guest_remaining = _record_guest_question(session)
    solution["guest_remaining"] = guest_remaining
    return solution


# Serve frontend static files strictly from FRONTEND_DIR
if FRONTEND_DIR.exists():
    app.mount("/static", StaticFiles(directory=str(FRONTEND_DIR)), name="static")


@app.get("/")
def serve_index():
    return FileResponse(str(FRONTEND_DIR / "index.html"))


@app.get("/{filename}")
def serve_frontend_asset(filename: str):
    if filename.startswith("api/") or filename.startswith("."):
        raise HTTPException(status_code=404, detail="Not found")
    file_path = (FRONTEND_DIR / filename).resolve()
    if FRONTEND_DIR.resolve() not in file_path.parents or not file_path.is_file():
        raise HTTPException(status_code=404, detail="File not found")
    return FileResponse(str(file_path))
