# LearnCore

**LearnCore** is a mobile-first AI study tutor for students in **English** and **தமிழ் (Tamil)**, built with plain HTML/CSS/JavaScript, Python FastAPI, SQLite, and the Gemini API (`gemini-helium` with `gemini-3.8-flash` fallback).

## Features
- **Simple Tutor Answers:** Streams answers word-by-word with Markdown, code blocks, tables, and KaTeX math formulas.
- **Voice Support:** Speak questions (`ta-IN` / `en-IN`) and listen to answers aloud.
- **`+` Tools Menu:**
  - **Photo question:** Take a photo or upload an image (resized automatically before sending).
  - **PDF notes:** Upload a PDF (up to 10 MB) for summaries, important questions, or Q&A with page numbers.
  - **Step-by-step maths:** Interactive step-by-step math explanations with code-checked calculations.
- **Chat History & Auth:** Email/password login, Guest mode with daily limits, per-user chat isolation, Dark/Light mode, Stop, Copy, and Retry.

## How to Run Locally

1. **Install dependencies:**
   ```powershell
   python -m pip install -r requirements.txt
   ```
2. **Create `.env`:**
   Copy `.env.example` to `.env` and set your key from [Google AI Studio](https://aistudio.google.com/apikey):
   ```env
   GEMINI_API_KEY=your_gemini_api_key
   GEMINI_MODEL=gemini-helium
   ```
3. **Start the server:**
   ```powershell
   python -m uvicorn backend.main:app --host 127.0.0.1 --port 8080
   ```
4. Open **http://127.0.0.1:8080** in Chrome or Edge.
