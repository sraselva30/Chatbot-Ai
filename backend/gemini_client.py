"""Gemini API wrapper using the official google-genai SDK."""

import re
import threading
from typing import Any, Dict, Iterator, List, Optional, Tuple

from google import genai
from google.genai import types
from pydantic import BaseModel, Field, field_validator

from backend.config import GEMINI_API_KEY, GEMINI_MODEL, LANGUAGE_LABELS, build_system_prompt

MAX_HISTORY_MESSAGES = 10
MAX_HISTORY_CHARS_PER_MSG = 1200
FALLBACK_MODELS = [
    "gemini-3.8-flash",
]

# Simple keyword detection to keep normal questions fast (MINIMAL thinking)
# while giving hard maths / coding problems more thinking (MEDIUM).
_HARD_REASONING_RE = re.compile(
    r"(\b(solve|equation|integral|derivative|differentiate|matrix|matrices|vector|"
    r"probability|permutation|combination|theorem|proof|factor|quadratic|polynomial|"
    r"algorithm|debug|traceback|exception|syntax error|recursion|recursive|"
    r"dynamic programming|complexity|big[- ]?o|binary search|linked list|tree|graph|"
    r"sql query|regex|compile|runtime error|logic error|write a (python|java|c\+\+|c|js|program|code|function)|"
    r"implement|optimize|refactor)\b|"
    r"[=^√∫∑π]|"
    r"சமன்பாடு|வகைக்கெழு|தொகையீடு|அணி|நிகழ்தகவு|நிரூபி|அல்காரிதம்|பிழை|நிரல்)",
    re.IGNORECASE,
)

_client_lock = threading.Lock()
_cached_client: Optional[genai.Client] = None
_cached_api_key: Optional[str] = None


class GeminiConfigError(RuntimeError):
    """Raised when GEMINI_API_KEY is missing or placeholder."""


class GeminiRateLimitError(RuntimeError):
    """Raised when the Gemini API quota or rate limit is reached."""


def _is_rate_limit_error(exc: Exception) -> bool:
    err_str = str(exc).upper()
    return (
        "429" in err_str
        or "RESOURCE_EXHAUSTED" in err_str
        or "QUOTA" in err_str
        or "RATE LIMIT" in err_str
    )


def _is_retryable_model_error(exc: Exception) -> bool:
    err_str = str(exc).upper()
    return (
        "404" in err_str
        or "NOT_FOUND" in err_str
        or "503" in err_str
        or "UNAVAILABLE" in err_str
    )


def _get_client() -> genai.Client:
    """Return a reused singleton genai.Client so requests avoid TLS/connection overhead."""
    global _cached_client, _cached_api_key
    if not GEMINI_API_KEY or GEMINI_API_KEY == "your_gemini_api_key_here":
        raise GeminiConfigError(
            "GEMINI_API_KEY is not set in the .env file."
        )
    with _client_lock:
        if _cached_client is None or _cached_api_key != GEMINI_API_KEY:
            _cached_client = genai.Client(api_key=GEMINI_API_KEY)
            _cached_api_key = GEMINI_API_KEY
        return _cached_client


def _choose_thinking_level(question: str, mode: str = "normal") -> types.ThinkingLevel:
    """Use MINIMAL thinking for fast normal chat responses."""
    return types.ThinkingLevel.MINIMAL


def _thinking_fallback_levels(
    thinking_level: Optional[types.ThinkingLevel],
) -> List[Optional[types.ThinkingLevel]]:
    """Return ordered thinking levels to try if a model rejects the preferred level."""
    if thinking_level == types.ThinkingLevel.MINIMAL:
        return [types.ThinkingLevel.MINIMAL, types.ThinkingLevel.LOW, None]
    if thinking_level == types.ThinkingLevel.LOW:
        return [types.ThinkingLevel.LOW, None]
    if thinking_level is not None:
        return [thinking_level, None]
    return [None]


def _make_config(
    system_instruction: str,
    temperature: float,
    max_output_tokens: int,
    thinking_level: Optional[types.ThinkingLevel] = None,
) -> types.GenerateContentConfig:
    kwargs: Dict[str, Any] = {
        "system_instruction": system_instruction,
        "temperature": temperature,
        "max_output_tokens": max_output_tokens,
    }
    if thinking_level is not None:
        kwargs["thinking_config"] = types.ThinkingConfig(thinking_level=thinking_level)
    return types.GenerateContentConfig(**kwargs)


def _model_candidates() -> List[str]:
    candidates = [GEMINI_MODEL]
    for model_name in FALLBACK_MODELS:
        if model_name not in candidates:
            candidates.append(model_name)
    return candidates


def _build_history_contents(history: List[Dict[str, str]]) -> List[types.Content]:
    recent_history = history[-MAX_HISTORY_MESSAGES:]
    contents: List[types.Content] = []
    for item in recent_history:
        role = "user" if item.get("role") == "user" else "model"
        text = (item.get("content") or "").strip()
        if not text:
            continue
        if len(text) > MAX_HISTORY_CHARS_PER_MSG:
            text = text[:MAX_HISTORY_CHARS_PER_MSG] + "…"
        contents.append(
            types.Content(
                role=role,
                parts=[types.Part.from_text(text=text)],
            )
        )
    return contents


def _build_chat_contents(
    question: str,
    history: List[Dict[str, str]],
    mode: str = "normal",
    target_text: str = "",
) -> Tuple[List[types.Content], str]:
    contents = _build_history_contents(history)
    user_prompt = question.strip()
    cleaned_target = (target_text or "").strip()

    if mode == "simpler":
        if cleaned_target:
            user_prompt = (
                "Re-explain this answer in very easy words with very short sentences "
                "and ONE daily-life example:\n\n"
                f"{cleaned_target[:2500]}"
            )
        else:
            user_prompt = (
                "Re-explain your previous answer in very easy words with very short sentences "
                "and ONE daily-life example."
            )
    elif mode == "example":
        if cleaned_target:
            user_prompt = (
                "Give ONE easy daily-life example for this answer:\n\n"
                f"{cleaned_target[:2500]}"
            )
        else:
            user_prompt = "Please give one easy real-life example for your previous answer."

    contents.append(
        types.Content(
            role="user",
            parts=[types.Part.from_text(text=user_prompt)],
        )
    )
    return contents, user_prompt


def _call_with_fallback(
    client: genai.Client,
    contents: List[types.Content],
    system_instruction: str,
    thinking_level: Optional[types.ThinkingLevel] = None,
    max_output_tokens: int = 1200,
) -> str:
    last_error = None
    saw_rate_limit = False
    candidates = _model_candidates()
    thinking_levels = _thinking_fallback_levels(thinking_level)

    for idx, model_name in enumerate(candidates):
        has_next = idx < len(candidates) - 1
        for t_idx, t_level in enumerate(thinking_levels):
            has_next_level = t_idx < len(thinking_levels) - 1
            try:
                response = client.models.generate_content(
                    model=model_name,
                    contents=contents,
                    config=_make_config(
                        system_instruction=system_instruction,
                        temperature=0.5,
                        max_output_tokens=max_output_tokens,
                        thinking_level=t_level,
                    ),
                )
                text = (getattr(response, "text", None) or "").strip()
                if text:
                    return text
                break
            except Exception as exc:
                last_error = exc
                if _is_rate_limit_error(exc):
                    saw_rate_limit = True
                    break
                if has_next_level and "INVALID_ARGUMENT" in str(exc).upper():
                    continue
                if has_next:
                    break
                if saw_rate_limit:
                    raise GeminiRateLimitError(
                        "API limit reached. Please wait a minute and try again."
                    ) from exc
                raise

    if saw_rate_limit:
        raise GeminiRateLimitError(
            "API limit reached. Please wait a minute and try again."
        ) from last_error
    if last_error is not None:
        raise last_error
    raise RuntimeError("Gemini returned an empty response.")


def generate_answer(
    question: str,
    history: List[Dict[str, str]],
    lang: str = "en",
    mode: str = "normal",
    target_text: str = "",
) -> str:
    """Generate a student-friendly answer via Gemini API with adaptive thinking."""
    client = _get_client()
    system_instruction = build_system_prompt(lang=lang, mode=mode)
    contents, _ = _build_chat_contents(question, history, mode=mode, target_text=target_text)
    thinking_level = _choose_thinking_level(question, mode=mode)
    return _call_with_fallback(
        client,
        contents,
        system_instruction,
        thinking_level=thinking_level,
    )


def stream_answer(
    question: str,
    history: List[Dict[str, str]],
    lang: str = "en",
    mode: str = "normal",
    target_text: str = "",
    stop_event: Optional[threading.Event] = None,
) -> Iterator[str]:
    """Yield text chunks as Gemini generates them, with adaptive thinking and model fallback."""
    client = _get_client()
    system_instruction = build_system_prompt(lang=lang, mode=mode)
    contents, _ = _build_chat_contents(question, history, mode=mode, target_text=target_text)
    thinking_level = _choose_thinking_level(question, mode=mode)

    last_error = None
    saw_rate_limit = False
    candidates = _model_candidates()
    thinking_levels = _thinking_fallback_levels(thinking_level)

    for idx, model_name in enumerate(candidates):
        has_next = idx < len(candidates) - 1
        emitted_any = False
        for t_idx, t_level in enumerate(thinking_levels):
            has_next_level = t_idx < len(thinking_levels) - 1
            try:
                stream = client.models.generate_content_stream(
                    model=model_name,
                    contents=contents,
                    config=_make_config(
                        system_instruction=system_instruction,
                        temperature=0.5,
                        max_output_tokens=1200,
                        thinking_level=t_level,
                    ),
                )
                for chunk in stream:
                    if stop_event is not None and stop_event.is_set():
                        return
                    txt = getattr(chunk, "text", None) or ""
                    if txt:
                        emitted_any = True
                        yield txt
                if emitted_any:
                    return
                break
            except Exception as exc:
                last_error = exc
                if _is_rate_limit_error(exc):
                    saw_rate_limit = True
                    if not emitted_any and has_next:
                        break
                    raise GeminiRateLimitError(
                        "API limit reached. Please wait a minute and try again."
                    ) from exc
                if not emitted_any and has_next_level and "INVALID_ARGUMENT" in str(exc).upper():
                    continue
                if not emitted_any and has_next:
                    break
                raise

    if saw_rate_limit:
        raise GeminiRateLimitError(
            "API limit reached. Please wait a minute and try again."
        ) from last_error
    if last_error is not None:
        raise last_error
    raise RuntimeError("Gemini returned an empty response.")


def generate_image_answer(
    image_bytes: bytes,
    mime_type: str,
    question: str,
    history: List[Dict[str, str]],
    lang: str = "en",
) -> str:
    """Analyze a student's photo and optional text question in one Gemini request."""
    client = _get_client()
    system_instruction = build_system_prompt(lang=lang, mode="normal")
    contents = _build_history_contents(history)

    cleaned_question = (question or "").strip()
    if cleaned_question:
        prompt_text = (
            f"The student uploaded a photo with this question:\n{cleaned_question}\n\n"
            "Look carefully at the photo and help the student in simple steps."
        )
    else:
        prompt_text = (
            "Look carefully at this photo from a student. "
            "Read any question, problem, diagram, or text in it and explain or solve it simply."
        )

    contents.append(
        types.Content(
            role="user",
            parts=[
                types.Part.from_bytes(data=image_bytes, mime_type=mime_type),
                types.Part.from_text(text=prompt_text),
            ],
        )
    )

    return _call_with_fallback(
        client,
        contents,
        system_instruction,
        thinking_level=types.ThinkingLevel.LOW,
    )


def generate_pdf_answer(
    pdf_bytes: bytes,
    action: str,
    question: str,
    history: List[Dict[str, str]],
    lang: str = "en",
) -> str:
    """Answer ONLY from an attached PDF using Gemini, always citing page numbers."""
    client = _get_client()
    lang_desc = LANGUAGE_LABELS.get(lang, LANGUAGE_LABELS["en"])

    system_instruction = (
        "You are Student Helper, a warm, patient, and friendly AI tutor helping a student read PDF notes.\n"
        f"SELECTED LANGUAGE: {lang_desc}\n"
        "STRICT PDF RULES (follow all of them carefully):\n"
        "1. Answer ONLY using facts written inside the attached PDF.\n"
        "2. Do NOT use outside knowledge or invent facts that are not in the PDF.\n"
        "3. Always mention the page number(s) where each fact comes from (for example: Page 2, Page 3-4).\n"
        "4. If the answer or topic is NOT found in the attached PDF, clearly say honestly that it is not in this PDF.\n"
        "5. Reply ONLY in the selected language.\n"
        "6. Use very simple words, short sentences, and clear numbered or bulleted points so it is easy to read and listen to aloud.\n"
        "7. Avoid markdown tables or heavy symbols so text-to-speech reads it smoothly.\n"
        "8. Keep all content safe and suitable for students.\n"
    )

    cleaned_question = (question or "").strip()
    if action == "summary":
        prompt_text = (
            "Give a simple, short summary of this PDF for a student. "
            "Use bullet points and mention page numbers for each main point."
        )
    elif action == "important_questions":
        prompt_text = (
            "List the most important study/exam questions from this PDF, "
            "with a very short simple answer for each question and its page number."
        )
    elif action == "simpler":
        prompt_text = (
            "Explain the main ideas in this PDF in VERY easy words and short sentences, "
            "as if explaining to a friend who finds reading hard. "
            "Mention page numbers, and give one simple example based only on the PDF if available."
        )
    else:
        prompt_text = (
            f"The student asked this question about the attached PDF:\n{cleaned_question}\n\n"
            "Answer ONLY from the PDF and mention the page number(s). "
            "If this is not in the PDF, say clearly that it is not in the PDF."
        )

    contents: List[types.Content] = []
    # Include brief recent PDF context only for follow-up questions
    for item in history[-4:]:
        text = (item.get("content") or "").strip()
        if not text:
            continue
        role = "user" if item.get("role") == "user" else "model"
        contents.append(
            types.Content(role=role, parts=[types.Part.from_text(text=text[:600])])
        )

    contents.append(
        types.Content(
            role="user",
            parts=[
                types.Part.from_bytes(data=pdf_bytes, mime_type="application/pdf"),
                types.Part.from_text(text=prompt_text),
            ],
        )
    )

    last_error = None
    saw_rate_limit = False
    candidates = _model_candidates()
    thinking_levels = _thinking_fallback_levels(types.ThinkingLevel.LOW)
    for idx, model_name in enumerate(candidates):
        has_next = idx < len(candidates) - 1
        for t_idx, t_level in enumerate(thinking_levels):
            has_next_level = t_idx < len(thinking_levels) - 1
            try:
                response = client.models.generate_content(
                    model=model_name,
                    contents=contents,
                    config=_make_config(
                        system_instruction=system_instruction,
                        temperature=0.3,
                        max_output_tokens=1200,
                        thinking_level=t_level,
                    ),
                )
                text = (getattr(response, "text", None) or "").strip()
                if text:
                    return text
                break
            except Exception as exc:
                last_error = exc
                if _is_rate_limit_error(exc):
                    saw_rate_limit = True
                    break
                if has_next_level and "INVALID_ARGUMENT" in str(exc).upper():
                    continue
                if has_next:
                    break
                if saw_rate_limit:
                    raise GeminiRateLimitError(
                        "API limit reached. Please wait a minute and try again."
                    ) from exc
                raise

    if saw_rate_limit:
        raise GeminiRateLimitError(
            "API limit reached. Please wait a minute and try again."
        ) from last_error
    if last_error is not None:
        raise last_error
    raise RuntimeError("Gemini returned an empty response for the PDF.")


class MathsStep(BaseModel):
    working: str = Field(..., min_length=1, max_length=240)
    explanation: str = Field(..., min_length=2, max_length=320)

    @field_validator("working", "explanation")
    @classmethod
    def strip_non_empty(cls, value: str) -> str:
        cleaned = value.strip()
        if not cleaned:
            raise ValueError("Maths step field cannot be empty.")
        return cleaned


class MathsSolutionSchema(BaseModel):
    problem: str = Field(..., min_length=1, max_length=320)
    steps: List[MathsStep] = Field(..., min_length=1, max_length=12)
    final_answer: str = Field(..., min_length=1, max_length=220)
    similar_sum: str = Field(..., min_length=2, max_length=260)

    @field_validator("problem", "final_answer", "similar_sum")
    @classmethod
    def strip_non_empty(cls, value: str) -> str:
        cleaned = value.strip()
        if not cleaned:
            raise ValueError("Maths solution field cannot be empty.")
        return cleaned


def _extract_json_and_code_flag(response: Any) -> Tuple[str, bool]:
    """Extract final text JSON and detect whether Gemini executed Python code."""
    verified = False
    text_parts: List[str] = []
    candidates = getattr(response, "candidates", None) or []
    if candidates and getattr(candidates[0], "content", None):
        parts = getattr(candidates[0].content, "parts", None) or []
        for part in parts:
            if getattr(part, "code_execution_result", None) is not None:
                res = part.code_execution_result
                outcome = str(getattr(res, "outcome", "") or "").upper()
                if "OUTCOME_OK" in outcome or not outcome:
                    verified = True
            if getattr(part, "thought", False):
                continue
            txt = getattr(part, "text", None)
            if txt:
                text_parts.append(txt)

    raw_text = "".join(text_parts).strip()
    if not raw_text:
        raw_text = (getattr(response, "text", None) or "").strip()

    # Strip accidental markdown code fences if present
    if raw_text.startswith("```"):
        raw_text = re.sub(r"^```(?:json)?\s*", "", raw_text, flags=re.IGNORECASE)
        raw_text = re.sub(r"\s*```$", "", raw_text).strip()

    return raw_text, verified


def generate_maths_solution(
    problem: str,
    image_bytes: Optional[bytes] = None,
    mime_type: Optional[str] = None,
    lang: str = "en",
) -> Dict[str, Any]:
    """Solve a maths problem step-by-step as validated JSON, checking math with code execution."""
    client = _get_client()
    lang_desc = LANGUAGE_LABELS.get(lang, LANGUAGE_LABELS["en"])

    cleaned_problem = (problem or "").strip()
    parts: List[types.Part] = []
    if image_bytes and mime_type:
        parts.append(types.Part.from_bytes(data=image_bytes, mime_type=mime_type))
        if cleaned_problem:
            prompt_text = (
                f"Look at this maths problem photo and the student's note:\n{cleaned_problem}\n\n"
                "Verify every calculation using Python code execution, then return the step-by-step JSON."
            )
        else:
            prompt_text = (
                "Read the maths problem from this photo. "
                "Verify every calculation using Python code execution, then return the step-by-step JSON."
            )
    else:
        prompt_text = (
            f"Solve this maths problem step by step:\n{cleaned_problem}\n\n"
            "Verify every calculation using Python code execution, then return the step-by-step JSON."
        )
    parts.append(types.Part.from_text(text=prompt_text))

    system_instruction = (
        "You are Student Helper, a warm, patient maths tutor for students.\n"
        f"SELECTED LANGUAGE: {lang_desc}\n"
        "RULES:\n"
        "1. Write problem, every explanation, and similar_sum ONLY in the selected language (keep numbers and math symbols standard).\n"
        "2. Use the Python code_execution tool to calculate and double-check all arithmetic or algebra answers.\n"
        "3. Break the solution into small, clear steps (usually 2 to 7 steps).\n"
        "4. For each step:\n"
        "   - working: ONE short line of maths working (no long paragraph, no markdown).\n"
        "   - explanation: ONE very simple sentence explaining what we did in that step.\n"
        "5. Write final_answer clearly and simply.\n"
        "6. Write ONE similar practice problem in similar_sum (different numbers, same type, no answer).\n"
        "7. Avoid LaTeX backslashes like \\frac or \\times — use plain readable symbols like +, -, ×, ÷, =, / so it reads cleanly aloud.\n"
        "8. Return valid JSON matching the requested schema."
    )

    last_error = None
    saw_rate_limit = False
    contents = [types.Content(role="user", parts=parts)]
    candidates = _model_candidates()

    for idx, model_name in enumerate(candidates):
        has_next = idx < len(candidates) - 1
        # First try with BOTH code_execution + structured JSON schema
        for use_code_exec in (True, False):
            try:
                cfg_kwargs: Dict[str, Any] = {
                    "system_instruction": system_instruction,
                    "temperature": 0.2,
                    "max_output_tokens": 1800,
                    "thinking_config": types.ThinkingConfig(
                        thinking_level=types.ThinkingLevel.LOW
                    ),
                    "response_mime_type": "application/json",
                    "response_schema": MathsSolutionSchema,
                }
                if use_code_exec:
                    cfg_kwargs["tools"] = [
                        types.Tool(code_execution=types.ToolCodeExecution())
                    ]

                response = client.models.generate_content(
                    model=model_name,
                    contents=contents,
                    config=types.GenerateContentConfig(**cfg_kwargs),
                )
                raw_text, verified = _extract_json_and_code_flag(response)
                if not raw_text:
                    raise ValueError("Gemini returned an empty maths JSON.")
                validated = MathsSolutionSchema.model_validate_json(raw_text)
                result = validated.model_dump()
                result["verified_by_code"] = bool(use_code_exec and verified)
                return result
            except Exception as exc:
                last_error = exc
                if _is_rate_limit_error(exc):
                    saw_rate_limit = True
                    if has_next:
                        break
                    raise GeminiRateLimitError(
                        "API limit reached. Please wait a minute and try again."
                    ) from exc
                err_name = type(exc).__name__
                err_upper = str(exc).upper()
                # If combining code_execution + response_schema failed on this model, try without code_execution
                if use_code_exec and (
                    "INVALID_ARGUMENT" in err_upper
                    or "NOT SUPPORTED" in err_upper
                    or "UNSUPPORTED" in err_upper
                    or "VALIDATIONERROR" in err_name.upper()
                    or "JSONDECODEERROR" in err_name.upper()
                    or "EMPTY MATHS JSON" in err_upper
                ):
                    continue
                if has_next:
                    break  # move to next model
                raise

    if saw_rate_limit:
        raise GeminiRateLimitError(
            "API limit reached. Please wait a minute and try again."
        ) from last_error
    if last_error is not None:
        raise last_error
    raise RuntimeError("Could not generate a valid step-by-step maths solution.")
