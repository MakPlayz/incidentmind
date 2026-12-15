"""Runtime configuration, read from environment variables (or a .env file)."""

import os
from pathlib import Path

from dotenv import load_dotenv

ROOT = Path(__file__).resolve().parent.parent
load_dotenv(ROOT / ".env")

DATA_DIR = ROOT / "data"

# Hindsight: set HINDSIGHT_URL (self-hosted, e.g. http://localhost:8888)
# or HINDSIGHT_URL=https://api.hindsight.ai plus HINDSIGHT_API_KEY for Hindsight Cloud.
HINDSIGHT_URL = os.getenv("HINDSIGHT_URL", "").strip()
HINDSIGHT_API_KEY = os.getenv("HINDSIGHT_API_KEY", "").strip() or None
BANK_ID = os.getenv("HINDSIGHT_BANK_ID", "kestrelpay-sre").strip()

# LLM: Groq (OpenAI-compatible tool calling).
GROQ_API_KEY = os.getenv("GROQ_API_KEY", "").strip()
GROQ_MODEL = os.getenv("GROQ_MODEL", "openai/gpt-oss-120b").strip()

# Company / team flavour used in prompts.
COMPANY = os.getenv("COMPANY_NAME", "Kestrel Pay")
