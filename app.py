import os
import asyncio
import logging
import json
import uuid
import datetime
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError
import urllib.request
import urllib.parse
import re
from flask import Flask, request, render_template, jsonify, Response, stream_with_context, send_from_directory, abort
import chromadb
import ollama
from langchain_ollama import ChatOllama
from langchain.agents import create_agent
from langchain_core.messages import HumanMessage, AIMessage, SystemMessage, AIMessageChunk
from langchain_core.tools import tool
from ddgs import DDGS

try:
    import edge_tts
except ImportError:
    edge_tts = None

logging.basicConfig(level=logging.INFO)

app = Flask(__name__)

# ---------------------------------------------------------------------------
# ChromaDB persistent memory
# ---------------------------------------------------------------------------
CHROMA_PATH = "./chroma_memory"
EMBED_MODEL = "nomic-embed-text"
OLLAMA_HOST = os.environ.get("OLLAMA_HOST", "http://localhost:11434")
MUSIC_DIR = os.path.abspath(os.environ.get("MUSIC_DIR", "./music"))
try:
    os.makedirs(MUSIC_DIR, exist_ok=True)
except OSError:
    pass
ollama_client = ollama.Client(host=OLLAMA_HOST)

chroma_client = chromadb.PersistentClient(path=CHROMA_PATH)
memory_collection = chroma_client.get_or_create_collection(
    name="conversation_history",
    metadata={"hnsw:space": "cosine"}
)


def get_embedding(text: str) -> list[float]:
    """Generate an embedding vector using Ollama."""
    try:
        response = ollama_client.embeddings(model=EMBED_MODEL, prompt=text)
        return response.get("embedding", [])
    except Exception as e:
        logging.warning(f"Error generating embedding: {e}")
        return []


def save_memory(user_msg: str, assistant_msg: str):
    """Save a conversation turn to the vector store."""
    try:
        content = f"User: {user_msg}\nAssistant: {assistant_msg}"
        embedding = get_embedding(content)
        if embedding:
            memory_collection.add(
                documents=[content],
                embeddings=[embedding],
                metadatas=[{"role": "dialogue_turn"}],
                ids=[str(uuid.uuid4())]
            )
    except Exception as e:
        logging.warning(f"Could not save conversation turn to ChromaDB: {e}")


def query_relevant_memories(query: str, n_results: int = 3) -> list[str]:
    """Retrieve semantically relevant past conversation turns from ChromaDB."""
    try:
        if memory_collection.count() == 0:
            return []
        query_vector = get_embedding(query)
        if not query_vector:
            return []
        results = memory_collection.query(
            query_embeddings=[query_vector],
            n_results=min(n_results, memory_collection.count())
        )
        if results and "documents" in results and results["documents"]:
            return results["documents"][0]
        return []
    except Exception as e:
        logging.warning(f"Could not query ChromaDB memory: {e}")
        return []


# ---------------------------------------------------------------------------
# DuckDuckGo Search Helpers & Tools
# ---------------------------------------------------------------------------
_VALID_TIMELIMITS = {"d", "w", "m", "y"}

_GREETING_PATTERN = re.compile(
    r"^\s*(hi|hello|hey|yo|sup|good\s+(morning|afternoon|evening)|"
    r"thanks|thank\s+you|thx|ok|okay|bye|goodbye|"
    r"hallo|servus|moin|guten\s+(morgen|tag|abend)|danke|tschüss|"
    r"szia|sziasztok|hell[oó]|üdv|kösz|köszi|köszönöm|viszlát)[\s!.,?]*$",
    re.IGNORECASE,
)

_NEWS_INTENT_PATTERN = re.compile(
    r"\b(news|headlines?|breaking\s+news|breaking\s+stor(?:y|ies)|current\s+events?|"
    r"nachrichten|schlagzeilen|aktuelles|"
    r"hír|hírek|híreket)\b",
    re.IGNORECASE,
)


_STOP_WORDS = {
    # English conversational / question filler words
    "a", "an", "the", "is", "are", "was", "were", "be", "been", "being",
    "what", "whats", "who", "whos", "where", "when", "why", "how", "which",
    "can", "could", "would", "should", "do", "does", "did", "will", "shall",
    "you", "your", "me", "my", "i", "we", "us", "it", "this", "that", "these", "those",
    "tell", "explain", "give", "find", "search", "show", "please", "about",
    "of", "in", "on", "at", "for", "to", "from", "with", "by", "as", "or", "and",
    # German filler words
    "der", "die", "das", "ein", "eine", "einen", "einem", "einer",
    "was", "wer", "wo", "wann", "warum", "wie", "welche", "welcher", "welches",
    "ist", "sind", "war", "waren", "kann", "kannst", "können", "bitte", "mir", "über",
    "erkläre", "sag", "zeige", "suche", "und", "oder", "für", "von", "mit", "zu", "im", "am",
    # Hungarian filler words
    "a", "az", "egy", "mi", "mik", "ki", "kik", "hol", "mikor", "miért", "hogy", "hogyan",
    "melyik", "milyen", "van", "vannak", "volt", "lesz", "lehet", "tudsz", "mondd", "el",
    "kérlek", "nekem", "róla", "erről", "arról", "és", "vagy", "hogy", "is",
}


def _clean_timelimit(timelimit: str | None) -> str | None:
    if not timelimit or not isinstance(timelimit, str):
        return None
    tl = timelimit.strip().lower()
    return tl if tl in _VALID_TIMELIMITS else None


def _extract_keywords(query: str, max_words: int = 5) -> str:
    cleaned = re.sub(r"[?!.,;:()\"']+", " ", query).strip()
    words = cleaned.split()
    keywords = [w for w in words if w.lower() not in _STOP_WORDS and len(w) > 1]
    if not keywords:
        keywords = words
    return " ".join(keywords[:max_words])


def _should_auto_search(prompt: str) -> bool:
    if not prompt or not prompt.strip():
        return False
    return not bool(_GREETING_PATTERN.match(prompt.strip()))


def _is_news_query(prompt: str) -> bool:
    return bool(prompt and _NEWS_INTENT_PATTERN.search(prompt))


APP_TIMEZONE = os.environ.get("TZ", "Europe/Budapest")


def _get_local_now(tz_name: str | None = None) -> datetime.datetime:
    """Return timezone-aware local datetime using client TZ, APP_TIMEZONE, or host localtime."""
    for candidate in (tz_name, APP_TIMEZONE, "Europe/Budapest"):
        if not candidate:
            continue
        try:
            return datetime.datetime.now(ZoneInfo(candidate))
        except (ZoneInfoNotFoundError, Exception):
            continue
    return datetime.datetime.now().astimezone()


def _dedupe_results(results: list[dict]) -> list[dict]:
    """Deduplicate search results by URL or normalized title."""
    deduped: list[dict] = []
    seen_urls: set[str] = set()
    seen_titles: set[str] = set()
    for r in results:
        url = (r.get("url") or r.get("href") or "").strip()
        title_key = (r.get("title") or "").strip().lower()
        if url and url in seen_urls:
            continue
        if title_key and title_key in seen_titles:
            continue
        if url:
            seen_urls.add(url)
        if title_key:
            seen_titles.add(title_key)
        deduped.append(r)
    return deduped


def _run_ddg_news(
    query: str,
    timelimit: str | None = "w",
    max_results: int = 8,
    min_results: int = 5,
) -> list[dict]:
    clean_query = _extract_keywords(query, max_words=6) or query.strip()
    if not clean_query:
        return []
    tl = _clean_timelimit(timelimit)
    collected: list[dict] = []
    fetch_count = max(max_results, min_results + 3)

    with DDGS(timeout=10) as ddgs:
        # 1. Try requested timelimit
        if tl:
            try:
                collected.extend(list(ddgs.news(clean_query, timelimit=tl, max_results=fetch_count)))
                collected = _dedupe_results(collected)
            except Exception as e:
                logging.info(f"DDG news search (timelimit={tl}) failed: {e}")

        # 2. Widen window to past week if 'd' had fewer than min_results
        if len(collected) < min_results and tl == "d":
            try:
                collected.extend(list(ddgs.news(clean_query, timelimit="w", max_results=fetch_count)))
                collected = _dedupe_results(collected)
            except Exception as e:
                logging.info(f"DDG news fallback (timelimit=w) failed: {e}")

        # 3. Widen window to past month if still fewer than min_results
        if len(collected) < min_results and tl in ("d", "w"):
            try:
                collected.extend(list(ddgs.news(clean_query, timelimit="m", max_results=fetch_count)))
                collected = _dedupe_results(collected)
            except Exception as e:
                logging.info(f"DDG news fallback (timelimit=m) failed: {e}")

        # 4. Try news without timelimit if still fewer than min_results
        if len(collected) < min_results:
            try:
                collected.extend(list(ddgs.news(clean_query, max_results=fetch_count)))
                collected = _dedupe_results(collected)
            except Exception as e:
                logging.info(f"DDG news fallback (no timelimit) failed: {e}")

        # 5. Fallback to general web text search if still fewer than min_results
        if len(collected) < min_results:
            try:
                collected.extend(list(ddgs.text(clean_query, max_results=fetch_count)))
                collected = _dedupe_results(collected)
            except Exception as e:
                logging.info(f"DDG news->text fallback failed: {e}")

    return collected[:max_results]


def _run_ddg_text(query: str, timelimit: str | None = None, max_results: int = 6) -> list[dict]:
    raw_query = query.strip()
    if not raw_query:
        return []
    keyword_query = _extract_keywords(raw_query, max_words=6) or raw_query
    tl = _clean_timelimit(timelimit)
    results: list[dict] = []

    with DDGS(timeout=10) as ddgs:
        # Include news results if query has news intent
        if _is_news_query(raw_query):
            try:
                results.extend(list(ddgs.news(keyword_query, timelimit=tl or "w", max_results=4)))
            except Exception as e:
                logging.info(f"DDG news inside text search failed: {e}")

        # 1. Text search with keyword query (and timelimit if requested)
        text_results: list[dict] = []
        if tl:
            try:
                text_results = list(ddgs.text(keyword_query, timelimit=tl, max_results=max_results))
            except Exception as e:
                logging.info(f"DDG text search (timelimit={tl}) failed: {e}")

        # 2. Retry without timelimit
        if not text_results:
            try:
                text_results = list(ddgs.text(keyword_query, max_results=max_results))
            except Exception as e:
                logging.info(f"DDG text search ({keyword_query!r}) failed: {e}")

        # 3. Retry with shorter core topic (first 2 keywords, or longest noun-like keyword)
        if not text_results:
            kw_list = keyword_query.split()
            fallback_queries = []
            if len(kw_list) > 2:
                fallback_queries.append(" ".join(kw_list[:2]))
                fallback_queries.append(" ".join(kw_list[-2:]))
            if kw_list:
                # Prefer capitalized proper noun or longest keyword (e.g. "Python", "Vienna")
                proper = [w for w in kw_list if w[0].isupper()]
                topic = proper[0] if proper else max(kw_list, key=len)
                if topic.lower() != keyword_query.lower():
                    fallback_queries.append(topic)

            seen_fb = {keyword_query.lower()}
            for fb_q in fallback_queries:
                if not fb_q or fb_q.lower() in seen_fb:
                    continue
                seen_fb.add(fb_q.lower())
                try:
                    text_results = list(ddgs.text(fb_q, max_results=max_results))
                    if text_results:
                        break
                except Exception as e:
                    logging.info(f"DDG text fallback ({fb_q!r}) failed: {e}")

        # 4. Final fallback to DuckDuckGo news endpoint if text engines returned nothing
        if not text_results and not results:
            try:
                text_results = list(ddgs.news(keyword_query, max_results=max_results))
            except Exception as e:
                logging.info(f"DDG text->news fallback failed: {e}")

        results.extend(text_results)

    return results


def _format_ddg_results(results: list[dict], limit: int = 6) -> str:
    formatted: list[str] = []
    seen_urls: set[str] = set()
    for r in results:
        url = r.get("url") or r.get("href", "")
        if url and url in seen_urls:
            continue
        if url:
            seen_urls.add(url)

        title = r.get("title", "Untitled")
        body = r.get("body", "").strip() if r.get("body") else ""
        source = r.get("source", "")
        date = r.get("date", "")

        meta_parts = []
        if source:
            meta_parts.append(f"Source: {source}")
        if date:
            meta_parts.append(f"Published: {date}")
        meta_str = f" ({' | '.join(meta_parts)})" if meta_parts else ""

        header = f"[{title}]({url})" if url else title
        formatted.append(f"{header}{meta_str}\n{body}" if body else f"{header}{meta_str}")

    return "\n\n---\n\n".join(formatted[:limit])


@tool
def duckduckgo_news_search(query: str, timelimit: str | None = "w") -> str:
    """Search DuckDuckGo for the latest news headlines and articles from news publishers.
    Use this tool whenever the user asks for news, latest developments, breaking stories, or current events.
    Use short, focused 3-6 word queries.
    timelimit options: 'd' (past day), 'w' (past week), 'm' (past month), or None.
    """
    if not query or not query.strip():
        return "Please provide a search term to find news."
    try:
        results = _run_ddg_news(query, timelimit=timelimit, max_results=8, min_results=5)
        if not results:
            return f"No news articles found for query '{query.strip()}'. Try broader keywords."
        return _format_ddg_results(results, limit=7)
    except Exception as e:
        logging.warning(f"Error during news search: {e}")
        return f"Could not retrieve news for '{query}' ({str(e)})."


@tool
def duckduckgo_search_tool(query: str, timelimit: str | None = None) -> str:
    """Search the web using DuckDuckGo for facts, websites, documentation, products, jobs, prices, and up-to-date information.
    Use short, focused 3-6 word search queries and omit timelimit unless specifically looking for very recent results.
    """
    if not query or not query.strip():
        return "Please provide a valid search query."
    try:
        results = _run_ddg_text(query, timelimit=timelimit, max_results=6)
        if not results:
            return f"No DuckDuckGo search results found for query: '{query.strip()}'."
        return _format_ddg_results(results, limit=6)
    except Exception as e:
        logging.info(f"DuckDuckGo search encountered an issue: {e}")
        return f"DuckDuckGo search could not retrieve results ({str(e)})."


@tool
def get_current_weather(location: str) -> str:
    """Gets the current weather for a specific city or location."""
    try:
        city = urllib.parse.quote(location)
        url = f"https://wttr.in/{city}?format=3"
        req = urllib.request.Request(url, headers={'User-Agent': 'Mozilla/5.0'})
        with urllib.request.urlopen(req, timeout=5) as response:
            return response.read().decode('utf-8').strip()
    except Exception as e:
        return f"Error fetching weather for {location}: {str(e)}"


tools = [duckduckgo_news_search, duckduckgo_search_tool, get_current_weather]

# ---------------------------------------------------------------------------
# Dynamic Model Discovery & Agent Management
# ---------------------------------------------------------------------------
DEFAULT_MODEL = "qwen2.5:7b"
_agents_cache: dict[str, any] = {}


def fetch_ollama_models() -> tuple[list[str], dict[str, dict], bool, str | None]:
    """Fetch locally installed chat models directly from Ollama."""
    try:
        res = ollama_client.list()
        models_list = getattr(res, "models", None)
        if models_list is None and isinstance(res, dict):
            models_list = res.get("models", [])

        llms: list[str] = []
        model_details: dict[str, dict] = {}
        for m in models_list or []:
            name = (
                getattr(m, "model", None)
                or getattr(m, "name", None)
                or (m.get("model") or m.get("name") if isinstance(m, dict) else None)
            )
            if not name:
                continue
            details = getattr(m, "details", None) or (m.get("details", {}) if isinstance(m, dict) else {})
            family = getattr(details, "family", "") or (details.get("family", "") if isinstance(details, dict) else "")
            param_size = getattr(details, "parameter_size", "") or (
                details.get("parameter_size", "") if isinstance(details, dict) else ""
            )
            quant = getattr(details, "quantization_level", "") or (
                details.get("quantization_level", "") if isinstance(details, dict) else ""
            )

            # Filter out embedding-only models
            name_lower = name.lower()
            family_lower = str(family).lower()
            if "embed" in name_lower or "nomic-bert" in family_lower or "bge" in name_lower:
                continue

            llms.append(name)
            model_details[name] = {
                "family": family or "",
                "parameter_size": param_size or "",
                "quantization": quant or "",
            }

        return llms, model_details, True, None
    except Exception as e:
        logging.error(f"Error fetching Ollama models from {OLLAMA_HOST}: {e}")
        return [], {}, False, str(e)


def get_installed_llms() -> list[str]:
    """Retrieve locally installed LLM chat models from Ollama."""
    llms, _, _, _ = fetch_ollama_models()
    return llms


def get_default_model(installed: list[str]) -> str:
    """Return default model from installed Ollama models, preferring qwen."""
    if not installed:
        return ""
    # First priority: qwen2.5:7b
    if "qwen2.5:7b" in installed:
        return "qwen2.5:7b"
    # Second priority: any model with qwen in its name
    for m in installed:
        if "qwen" in m.lower():
            return m
    return installed[0]


def get_agent(model_name: str):
    """Retrieve or create an agent configured for the specified model."""
    installed = get_installed_llms()
    default_m = get_default_model(installed)
    if not model_name or (installed and model_name not in installed):
        model_name = default_m or model_name or DEFAULT_MODEL

    if model_name not in _agents_cache:
        model_llm = ChatOllama(model=model_name, base_url=OLLAMA_HOST)
        _agents_cache[model_name] = create_agent(model_llm, tools=tools)

    return _agents_cache[model_name]


# ---------------------------------------------------------------------------
# Routes
# ---------------------------------------------------------------------------
@app.route("/", methods=["GET"])
def index():
    installed, _, connected, _ = fetch_ollama_models()
    default_m = get_default_model(installed)
    return render_template(
        "index.html",
        installed_models=installed,
        default_model=default_m,
        ollama_connected=connected,
    )


@app.route("/api/models", methods=["GET"])
def list_models():
    installed, details, connected, error = fetch_ollama_models()
    default_m = get_default_model(installed)
    return jsonify({
        "models": installed,
        "default": default_m,
        "details": details,
        "connected": connected,
        "error": error,
    })


@app.route("/prompt", methods=["POST"])
def handle_prompt():
    try:
        model_name = None
        client_tz = None
        if request.is_json:
            data = request.get_json() or {}
            messages_data = data.get("messages", [])
            model_name = data.get("model")
            client_tz = data.get("timezone")
        else:
            prompt = request.form.get("prompt", "")
            model_name = request.form.get("model")
            logging.info(f"Received prompt: {prompt}")
            messages_data = [{"role": "user", "content": prompt}]

        installed_models = get_installed_llms()
        default_model = get_default_model(installed_models)
        if installed_models:
            if not model_name or model_name not in installed_models:
                model_name = default_model
        elif not model_name:
            return jsonify({
                "status": "error",
                "error": "No Ollama models available. Make sure Ollama is running and has at least one chat model installed.",
            }), 503

        agent = get_agent(model_name)

        # Extract the latest user message for memory retrieval / persistence
        latest_user_msg = ""
        for msg in reversed(messages_data):
            if msg.get("role") == "user":
                latest_user_msg = msg.get("content", "")
                break

        # Retrieve relevant memories and build the base system prompt
        memories = query_relevant_memories(latest_user_msg) if latest_user_msg else []
        now = _get_local_now(client_tz)
        today_str = now.strftime("%A, %B %d, %Y (%H:%M %Z)")
        base_system_content = (
            "You are a very smart, helpful, and friendly AI assistant with live DuckDuckGo web search access. "
            f"Today's date is {today_str}. "
            "Answer the user's questions clearly, accurately, and concisely in the same language the user used. "
            "You have access to the following real-time tools:\n"
            "- duckduckgo_search_tool: Search the web via DuckDuckGo for facts, documentation, websites, products, prices, jobs, or any general question. Use short 3-6 word queries.\n"
            "- duckduckgo_news_search: Search DuckDuckGo News for latest headlines, breaking stories, and recent events. Mention publication date and source.\n"
            "- get_current_weather: Get real-time weather information for any location.\n"
            "ALWAYS use live DuckDuckGo search results to ground your answer with accurate, up-to-date facts and cite source links when relevant. "
            "If initial DuckDuckGo search results are already provided below and answer the question, use them directly; "
            "if you need more specific details, news, or weather data, call the appropriate tool."
        )
        if memories:
            context_str = "\n---\n".join(memories)
            base_system_content += (
                "\n\nHere are relevant details from previous conversations with the user:\n"
                f"{context_str}\n"
                "Use these if they are relevant to the current question."
            )

        def generate():
            try:
                yield (json.dumps({"state": "thinking"}) + "\n").encode("utf-8")

                system_content = base_system_content

                # Automatically run DuckDuckGo search for user questions so every
                # query is grounded in live web results regardless of model behavior.
                if latest_user_msg and _should_auto_search(latest_user_msg):
                    is_news = _is_news_query(latest_user_msg)
                    yield (json.dumps({
                        "state": "searching the news" if is_news else "search on the internet"
                    }) + "\n").encode("utf-8")
                    try:
                        raw_results = (
                            _run_ddg_news(latest_user_msg, timelimit="w", max_results=8, min_results=5)
                            if is_news
                            else _run_ddg_text(latest_user_msg, max_results=6)
                        )
                        if raw_results:
                            formatted_web = _format_ddg_results(raw_results, limit=7 if is_news else 6)
                            system_content += (
                                "\n\nLive DuckDuckGo search results for the user's latest question:\n"
                                f"{formatted_web}\n\n"
                                "Use these live DuckDuckGo results to answer accurately and include relevant markdown links to sources."
                            )
                            yield (json.dumps({"state": "processing the findings"}) + "\n").encode("utf-8")
                    except Exception as search_err:
                        logging.warning(f"Automatic DuckDuckGo search failed: {search_err}")

                # Convert simple dicts to LangChain message objects
                lc_messages = [SystemMessage(content=system_content)]
                for msg in messages_data:
                    role = msg.get("role")
                    content = msg.get("content", "")
                    if role == "user":
                        lc_messages.append(HumanMessage(content=content))
                    elif role == "assistant":
                        lc_messages.append(AIMessage(content=content))
                    elif role == "system":
                        lc_messages.append(SystemMessage(content=content))

                sentence_buffer = ""
                full_reply_parts = []
                has_started_responding = False

                # Regex to find the end of a sentence during streaming:
                # 1. Matches punctuation [.!?] followed by optional quotes/brackets and whitespace
                # 2. Or a newline
                sentence_end_pattern = re.compile(r"([.!?]+[\"\x27\)\]]*\s+|\n+)")
                abbrev_pattern = re.compile(r"\b(mr|mrs|ms|dr|prof|e\.g|i\.e|vs|etc|pl|stb)\.\s+$", re.IGNORECASE)

                def emit_text_chunk(text: str):
                    nonlocal sentence_buffer, has_started_responding
                    if not text:
                        return
                    if not has_started_responding:
                        yield (json.dumps({"state": "responding"}) + "\n").encode("utf-8")
                        has_started_responding = True

                    full_reply_parts.append(text)
                    sentence_buffer += text

                    while True:
                        m = sentence_end_pattern.search(sentence_buffer)
                        if m:
                            sent = sentence_buffer[:m.end()]
                            if abbrev_pattern.search(sent) and "\n" not in sent and len(sentence_buffer) < 200:
                                break
                            yield (json.dumps({
                                "message": {"content": sent},
                                "done": False
                            }) + "\n").encode("utf-8")
                            sentence_buffer = sentence_buffer[len(sent):]
                        else:
                            if len(sentence_buffer) > 200:
                                sp = sentence_buffer.rfind(" ", 80, 200)
                                if sp != -1:
                                    sent = sentence_buffer[:sp + 1]
                                    yield (json.dumps({
                                        "message": {"content": sent},
                                        "done": False
                                    }) + "\n").encode("utf-8")
                                    sentence_buffer = sentence_buffer[len(sent):]
                                    continue
                            break

                try:
                    for mode, payload in agent.stream({"messages": lc_messages}, stream_mode=["messages", "updates"]):
                        if mode == "updates":
                            if "model" in payload:
                                messages = payload["model"].get("messages", [])
                                if messages:
                                    msg = messages[-1]
                                    if hasattr(msg, "tool_calls") and msg.tool_calls:
                                        for tc in msg.tool_calls:
                                            tc_name = tc.get("name", "") if isinstance(tc, dict) else getattr(tc, "name", "")
                                            if tc_name == "duckduckgo_news_search":
                                                yield (json.dumps({"state": "searching the news"}) + "\n").encode("utf-8")
                                            elif tc_name == "duckduckgo_search_tool":
                                                yield (json.dumps({"state": "search on the internet"}) + "\n").encode("utf-8")
                                            elif tc_name == "get_current_weather":
                                                yield (json.dumps({"state": "checking weather"}) + "\n").encode("utf-8")
                                            else:
                                                yield (json.dumps({"state": f"using {tc_name}"}) + "\n").encode("utf-8")
                            elif "tools" in payload:
                                yield (json.dumps({"state": "processing the findings"}) + "\n").encode("utf-8")

                        elif mode == "messages":
                            chunk, meta = payload
                            node = meta.get("langgraph_node")
                            if node in ("model", "agent") and isinstance(chunk, AIMessageChunk):
                                if getattr(chunk, "tool_call_chunks", None):
                                    continue

                                chunk_content = chunk.content
                                text = ""
                                if isinstance(chunk_content, list):
                                    text = "".join(part.get("text", "") if isinstance(part, dict) else str(part) for part in chunk_content)
                                elif isinstance(chunk_content, str):
                                    text = chunk_content

                                yield from emit_text_chunk(text)
                except Exception as agent_err:
                    # Fallback for Ollama models that do not support native tool calling:
                    # stream directly with the DuckDuckGo results already in system_content.
                    if "does not support tools" in str(agent_err).lower():
                        logging.info(f"Model {model_name} does not support tool calling; streaming directly with DuckDuckGo context.")
                        direct_llm = ChatOllama(model=model_name, base_url=OLLAMA_HOST)
                        for chunk in direct_llm.stream(lc_messages):
                            chunk_content = getattr(chunk, "content", "")
                            text = (
                                "".join(part.get("text", "") if isinstance(part, dict) else str(part) for part in chunk_content)
                                if isinstance(chunk_content, list)
                                else (chunk_content if isinstance(chunk_content, str) else "")
                            )
                            yield from emit_text_chunk(text)
                    else:
                        raise

                if sentence_buffer:
                    if not has_started_responding:
                        yield (json.dumps({"state": "responding"}) + "\n").encode("utf-8")
                        has_started_responding = True
                    yield (json.dumps({
                        "message": {"content": sentence_buffer},
                        "done": False
                    }) + "\n").encode("utf-8")

                final_answer = "".join(full_reply_parts)
                if latest_user_msg and final_answer:
                    save_memory(latest_user_msg, final_answer)

                yield (json.dumps({
                    "message": {"content": ""},
                    "done": True
                }) + "\n").encode("utf-8")

            except Exception as e:
                logging.exception(f"Error calling agent: {e}")
                yield (json.dumps({
                    "error": f"Error calling agent: {str(e)}",
                    "done": True
                }) + "\n").encode("utf-8")

        response = Response(stream_with_context(generate()), content_type="application/x-ndjson")
        response.headers["X-Accel-Buffering"] = "no"
        return response

    except Exception as e:
        logging.error(f"Error initiating LLM connection: {str(e)}")
        return jsonify({
            "status": "error",
            "message": {"role": "assistant", "content": f"Error initiating LLM connection: {str(e)}"},
            "html": f"<p class='error-msg'>Error initiating LLM connection: {str(e)}</p>"
        }), 500


# ---------------------------------------------------------------------------
# Music Player & Half-Hourly Budapest News Radio Endpoints
# ---------------------------------------------------------------------------
_AUDIO_EXTENSIONS = {".mp3", ".wav", ".ogg", ".flac", ".m4a", ".aac", ".opus", ".webm"}

_RADIO_LANG_CONFIG = {
    "en": {
        "name": "English",
        "native_name": "English",
        "voice": "en-US-AndrewNeural",
        "closing": "And now, back to the music.",
        "news_queries": lambda loc: [f"{loc} news", f"{loc} latest news"],
        "empty_msg": lambda loc, t_str: f"It is {t_str}. I could not reach the latest news feed for {loc} right now. And now, back to the music.",
    },
    "de": {
        "name": "German",
        "native_name": "Deutsch",
        "voice": "de-DE-KatjaNeural",
        "closing": "Und jetzt zurück zur Musik.",
        "news_queries": lambda loc: [f"{loc} Nachrichten", f"{loc} aktuell", f"{loc} news"],
        "empty_msg": lambda loc, t_str: f"Es ist {t_str} Uhr. Leider konnten gerade keine aktuellen Nachrichten aus {loc} abgerufen werden. Und jetzt zurück zur Musik.",
    },
    "hu": {
        "name": "Hungarian",
        "native_name": "magyar",
        "voice": "hu-HU-NoemiNeural",
        "closing": "És most jöjjön újra a zene!",
        "news_queries": lambda loc: [f"{loc} hírek", f"{loc} friss hírek", f"{loc} news"],
        "empty_msg": lambda loc, t_str: f"Jó napot, {t_str} van. Jelenleg nem sikerült friss híreket lekérni {loc} térségéből. És most jöjjön újra a zene!",
    },
}


def _scan_music_directory() -> list[dict]:
    """Scan MUSIC_DIR recursively for supported audio tracks."""
    tracks: list[dict] = []
    if not os.path.isdir(MUSIC_DIR):
        return tracks

    for root, dirs, files in os.walk(MUSIC_DIR):
        dirs[:] = sorted(d for d in dirs if not d.startswith("."))
        for fname in sorted(files):
            if fname.startswith("."):
                continue
            ext = os.path.splitext(fname)[1].lower()
            if ext not in _AUDIO_EXTENSIONS:
                continue
            full_path = os.path.join(root, fname)
            rel_path = os.path.relpath(full_path, MUSIC_DIR).replace(os.sep, "/")
            folder = os.path.dirname(rel_path)
            stem = os.path.splitext(fname)[0]
            try:
                size = os.path.getsize(full_path)
            except OSError:
                size = 0
            tracks.append({
                "id": rel_path,
                "name": stem,
                "filename": fname,
                "folder": folder,
                "url": "/api/music/stream/" + urllib.parse.quote(rel_path, safe="/"),
                "size": size,
            })

    tracks.sort(key=lambda t: t["id"].lower())
    return tracks


@app.route("/api/music/list", methods=["GET"])
def list_music_tracks():
    tracks = _scan_music_directory()
    return jsonify({
        "music_dir": MUSIC_DIR,
        "count": len(tracks),
        "tracks": tracks,
    })


@app.route("/api/music/stream/<path:track_path>", methods=["GET"])
def stream_music_track(track_path: str):
    ext = os.path.splitext(track_path)[1].lower()
    if ext not in _AUDIO_EXTENSIONS:
        abort(404)
    return send_from_directory(MUSIC_DIR, track_path, conditional=True)


def _strip_markdown_for_speech(text: str) -> str:
    """Remove markdown formatting and raw URLs so TTS sounds natural."""
    cleaned = re.sub(r"\[([^\]]+)\]\([^)]+\)", r"\1", text)
    cleaned = re.sub(r"https?://\S+", "", cleaned)
    cleaned = re.sub(r"[*_`#>]+", "", cleaned)
    cleaned = re.sub(r"\n{2,}", "\n\n", cleaned)
    return cleaned.strip()


@app.route("/api/radio/news", methods=["POST"])
def radio_news_bulletin():
    data = request.get_json(silent=True) or {}
    location = (data.get("location") or "Budapest").strip() or "Budapest"
    lang = (data.get("language") or "en").strip().lower()
    if lang not in _RADIO_LANG_CONFIG:
        lang = "en"
    lang_cfg = _RADIO_LANG_CONFIG[lang]

    requested_model = (data.get("model") or "").strip()
    installed_models = get_installed_llms()
    if installed_models:
        model_name = requested_model if requested_model in installed_models else get_default_model(installed_models)
    else:
        model_name = requested_model or DEFAULT_MODEL

    # 1. Search DuckDuckGo News and collect at least 5 unique recent stories
    min_news_items = 5
    raw_results: list[dict] = []
    queries = lang_cfg["news_queries"](location)
    for q in queries:
        try:
            batch = _run_ddg_news(q, timelimit="d", max_results=8, min_results=min_news_items)
            raw_results = _dedupe_results(raw_results + batch)
            if len(raw_results) >= min_news_items:
                break
        except Exception as e:
            logging.warning(f"Radio news query {q!r} failed: {e}")

    sources: list[dict] = []
    for r in raw_results[:7]:
        url = r.get("url") or r.get("href", "")
        sources.append({
            "title": r.get("title", "Untitled"),
            "url": url,
            "source": r.get("source", ""),
            "date": r.get("date", ""),
            "body": (r.get("body") or "").strip(),
        })

    client_tz = (data.get("timezone") or "").strip() or None
    now = _get_local_now(client_tz)
    time_str = now.strftime("%H:%M")
    date_str = now.strftime("%Y-%m-%d")

    if not sources:
        return jsonify({
            "location": location,
            "language": lang,
            "model": model_name,
            "generated_at": now.isoformat(timespec="seconds"),
            "script": lang_cfg["empty_msg"](location, time_str),
            "sources": [],
        })

    # 2. Ask Ollama to write a crisp spoken radio anchor news script covering at least 5 stories
    story_count = min(len(sources), 7)
    target_stories = min(len(sources), max(5, len(sources)))
    articles_text = _format_ddg_results(raw_results, limit=story_count)
    radio_system = (
        f"You are a warm, professional radio news anchor broadcasting live at {time_str} ({date_str}). "
        f"CRITICAL LANGUAGE REQUIREMENT: Write the ENTIRE spoken news bulletin strictly in {lang_cfg['name']} ({lang_cfg['native_name']}). "
        f"If any source articles are in another language, translate and report them naturally in {lang_cfg['name']}.\n"
        f"Summarize the most recent news from {location} using ONLY the provided live articles below.\n"
        "Rules:\n"
        f"- Start with a short radio greeting in {lang_cfg['name']} mentioning the exact local time ({time_str}) and {location}.\n"
        f"- You MUST cover AT LEAST 5 distinct news stories (report {target_stories} stories from the provided list, one brief clear paragraph or 1-2 smooth sentences per story, about 150-230 words total).\n"
        "- Do NOT use markdown formatting, bullet points, numbers, asterisks, hashtags, or URLs — write pure spoken prose.\n"
        f"- End with exactly: \"{lang_cfg['closing']}\""
    )
    radio_user = (
        f"Latest DuckDuckGo News articles for {location} "
        f"(write the entire radio script in {lang_cfg['name']}, covering at least 5 stories):\n\n{articles_text}"
    )

    script = ""
    try:
        llm = ChatOllama(model=model_name, base_url=OLLAMA_HOST)
        resp = llm.invoke([SystemMessage(content=radio_system), HumanMessage(content=radio_user)])
        raw_content = getattr(resp, "content", "")
        if isinstance(raw_content, list):
            raw_content = "".join(
                part.get("text", "") if isinstance(part, dict) else str(part) for part in raw_content
            )
        script = _strip_markdown_for_speech(str(raw_content))
    except Exception as e:
        logging.warning(f"Ollama radio bulletin summary failed, using direct headlines: {e}")

    if not script:
        # Fallback: direct spoken headline readout if LLM is unavailable
        headlines = ". ".join(s["title"] for s in sources[:max(5, len(sources))])
        script = f"{location}, {time_str}. {headlines}. {lang_cfg['closing']}"

    return jsonify({
        "location": location,
        "language": lang,
        "model": model_name,
        "generated_at": now.isoformat(timespec="seconds"),
        "script": script,
        "sources": [{"title": s["title"], "url": s["url"], "source": s["source"], "date": s["date"]} for s in sources],
    })


async def _synthesize_edge_tts(text: str, voice: str) -> bytes:
    communicate = edge_tts.Communicate(text, voice=voice)
    chunks: list[bytes] = []
    async for chunk in communicate.stream():
        if chunk.get("type") == "audio":
            chunks.append(chunk["data"])
    return b"".join(chunks)


@app.route("/api/radio/tts", methods=["POST"])
def radio_tts():
    if edge_tts is None:
        return jsonify({"error": "Server TTS not installed; use browser speech synthesis."}), 503

    data = request.get_json(silent=True) or {}
    text = (data.get("text") or "").strip()
    if not text:
        return jsonify({"error": "No text provided."}), 400

    lang = (data.get("language") or "en").strip().lower()
    voice = _RADIO_LANG_CONFIG.get(lang, _RADIO_LANG_CONFIG["en"])["voice"]

    last_err = None
    for attempt in range(2):
        try:
            audio_bytes = asyncio.run(_synthesize_edge_tts(text[:2500], voice))
            if audio_bytes:
                return Response(audio_bytes, mimetype="audio/mpeg")
            last_err = "TTS returned empty audio."
        except Exception as e:
            last_err = str(e)
            logging.warning(f"Edge TTS attempt {attempt + 1} failed ({e})")

    return jsonify({"error": f"TTS synthesis failed: {last_err}"}), 503


@app.after_request
def add_header(response):
    if not request.path.startswith("/api/music/stream/"):
        response.headers["Cache-Control"] = "no-store, no-cache, must-revalidate, max-age=0"
        response.headers["Pragma"] = "no-cache"
        response.headers["Expires"] = "0"
    return response


if __name__ == "__main__":
    app.run(host="0.0.0.0", debug=True, port=5000)

