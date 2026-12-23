import os
import logging
import json
import uuid
import datetime
import urllib.request
import urllib.parse
import re
from flask import Flask, request, render_template, jsonify, Response, stream_with_context
import chromadb
import ollama as ollama_client
from langchain_ollama import ChatOllama
from langchain.agents import create_agent
from langchain_core.messages import HumanMessage, AIMessage, SystemMessage, AIMessageChunk
from langchain_core.tools import tool
from ddgs import DDGS

logging.basicConfig(level=logging.INFO)

app = Flask(__name__)

# ---------------------------------------------------------------------------
# ChromaDB persistent memory
# ---------------------------------------------------------------------------
CHROMA_PATH = "./chroma_memory"
EMBED_MODEL = "nomic-embed-text"
OLLAMA_HOST = os.environ.get("OLLAMA_HOST", "http://localhost:11434")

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
# Tools with robust exception handling
# ---------------------------------------------------------------------------
@tool
def duckduckgo_news_search(query: str, timelimit: str = "w") -> str:
    """Search for the latest, breaking, and actual news headlines and articles from news publishers.
    Use this tool whenever the user asks for news, latest developments, breaking stories, current events,
    or what is happening today or recently.
    timelimit options:
    - 'd': past day / 24 hours (use for today's news or breaking news)
    - 'w': past week (recommended for recent news)
    - 'm': past month
    """
    if not query or not query.strip():
        return "Please provide a search term to find news."
    try:
        clean_query = query.strip()
        results = []
        with DDGS(timeout=10) as ddgs:
            # 1. Search with requested timelimit
            try:
                results = list(ddgs.news(clean_query, timelimit=timelimit, max_results=5))
            except Exception as e:
                logging.info(f"News search with timelimit={timelimit} failed: {e}")
                results = []

            # 2. If no results and timelimit was strict ('d' or 'w'), widen the window
            if not results and timelimit in ("d", "w"):
                try:
                    results = list(ddgs.news(clean_query, timelimit="m", max_results=5))
                except Exception as e:
                    logging.info(f"Fallback news search with timelimit=m failed: {e}")
                    results = []

            # 3. If still no results, try news without timelimit filter
            if not results:
                try:
                    results = list(ddgs.news(clean_query, max_results=5))
                except Exception as e:
                    logging.info(f"Fallback news search without timelimit failed: {e}")
                    results = []

            if not results:
                return f"No news articles found for query '{clean_query}'. Please try broader search keywords or general web search."

            formatted = []
            for r in results:
                title = r.get("title", "Untitled")
                url = r.get("url") or r.get("href", "")
                source = r.get("source", "News Source")
                date = r.get("date", "Recent")
                body = r.get("body", "").strip() if r.get("body") else ""

                header = f"[{title}]({url})" if url else title
                item = f"{header}\nSource: {source} | Published: {date}"
                if body:
                    item += f"\nSummary: {body}"
                formatted.append(item)

            return "\n\n---\n\n".join(formatted)

    except Exception as e:
        logging.warning(f"Error during news search: {e}")
        return f"Could not retrieve news for '{query}' ({str(e)}). Proceed using your existing knowledge or suggest trying another query."


@tool
def duckduckgo_search_tool(query: str, timelimit: str = None) -> str:
    """A general web search engine. Useful for facts, websites, documentation, and reference information.
    For recent or breaking news, duckduckgo_news_search should be preferred.
    """
    if not query or not query.strip():
        return "Please provide a valid search query."
    try:
        clean_query = query.strip()
        is_news_intent = any(k in clean_query.lower() for k in ["news", "latest", "breaking", "today", "yesterday"])
        results = []
        with DDGS(timeout=10) as ddgs:
            # If the user/model queries news via general search, include news results
            if is_news_intent:
                try:
                    news_results = list(ddgs.news(clean_query, timelimit=timelimit or "w", max_results=4))
                    results.extend(news_results)
                except Exception as e:
                    logging.info(f"News query in web search tool encountered issue: {e}")

            # Also perform text search
            try:
                search_kwargs = {"max_results": 5}
                if timelimit:
                    search_kwargs["timelimit"] = timelimit
                text_results = list(ddgs.text(clean_query, **search_kwargs))
                results.extend(text_results)
            except Exception as e:
                logging.info(f"Text search in web search tool encountered issue: {e}")

            if not results:
                return f"No good DuckDuckGo search results found for query: '{query}'. Please answer using your existing knowledge or ask for clarification."

            formatted = []
            seen_urls = set()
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
                    meta_parts.append(f"Date: {date}")
                meta_str = f" ({' | '.join(meta_parts)})" if meta_parts else ""

                formatted.append(f"[{title}]({url}){meta_str}\n{body}")

            return "\n\n".join(formatted[:6])

    except Exception as e:
        logging.info(f"DuckDuckGo search encountered an issue: {e}")
        return f"DuckDuckGo search could not retrieve results ({str(e)}). Proceed using your existing knowledge."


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


def get_installed_llms() -> list[str]:
    """Retrieve locally installed LLM chat models from Ollama."""
    try:
        res = ollama_client.list()
        models_list = getattr(res, "models", None)
        if models_list is None and isinstance(res, dict):
            models_list = res.get("models", [])

        llms = []
        for m in models_list:
            name = getattr(m, "model", None) or (m.get("model") if isinstance(m, dict) else str(m))
            details = getattr(m, "details", None) or (m.get("details", {}) if isinstance(m, dict) else {})
            family = getattr(details, "family", "") or (details.get("family", "") if isinstance(details, dict) else "")

            # Filter out embedding models
            if "embed" in name.lower() or "nomic-bert" in str(family).lower() or "bge" in name.lower():
                continue
            llms.append(name)

        return llms if llms else [DEFAULT_MODEL]
    except Exception as e:
        logging.error(f"Error fetching Ollama models: {e}")
        return [DEFAULT_MODEL]


def get_default_model(installed: list[str]) -> str:
    """Return default model, preferring qwen."""
    if not installed:
        return DEFAULT_MODEL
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
    if not model_name or model_name not in installed:
        model_name = default_m

    if model_name not in _agents_cache:
        model_llm = ChatOllama(model=model_name, base_url=OLLAMA_HOST)
        _agents_cache[model_name] = create_agent(model_llm, tools=tools)

    return _agents_cache[model_name]


# ---------------------------------------------------------------------------
# Routes
# ---------------------------------------------------------------------------
@app.route("/", methods=["GET"])
def index():
    installed = get_installed_llms()
    default_m = get_default_model(installed)
    return render_template("index.html", installed_models=installed, default_model=default_m)


@app.route("/api/models", methods=["GET"])
def list_models():
    installed = get_installed_llms()
    default_m = get_default_model(installed)
    return jsonify({
        "models": installed,
        "default": default_m
    })


@app.route("/prompt", methods=["POST"])
def handle_prompt():
    try:
        model_name = None
        if request.is_json:
            data = request.get_json() or {}
            messages_data = data.get("messages", [])
            model_name = data.get("model")
        else:
            prompt = request.form.get("prompt", "")
            model_name = request.form.get("model")
            logging.info(f"Received prompt: {prompt}")
            messages_data = [{"role": "user", "content": prompt}]

        installed_models = get_installed_llms()
        default_model = get_default_model(installed_models)
        if not model_name or model_name not in installed_models:
            model_name = default_model

        agent = get_agent(model_name)

        # Extract the latest user message for memory retrieval / persistence
        latest_user_msg = ""
        for msg in reversed(messages_data):
            if msg.get("role") == "user":
                latest_user_msg = msg.get("content", "")
                break

        # Retrieve relevant memories and build the system prompt
        memories = query_relevant_memories(latest_user_msg) if latest_user_msg else []
        now = datetime.datetime.now()
        today_str = now.strftime("%A, %B %d, %Y")
        system_content = (
            "You are a very smart, helpful, and friendly AI assistant. "
            f"Today's date is {today_str}. "
            "Answer the user's questions clearly, accurately, and concisely. "
            "You have access to the following real-time tools:\n"
            "- duckduckgo_news_search: Search specifically for actual news articles, breaking stories, headlines, and recent events from news outlets. ALWAYS use this tool whenever the user asks for news, current events, recent developments, or what happened today/recently. Mention the publication date and source when presenting news.\n"
            "- duckduckgo_search_tool: Search the web for general knowledge, websites, facts, and documentation.\n"
            "- get_current_weather: Get real-time weather information for any location.\n"
            "Use tools whenever current facts, actual news, or external real-time data are needed. "
            "For general questions, coding, explanations, and casual conversation, answer directly without searching."
        )
        if memories:
            context_str = "\n---\n".join(memories)
            system_content += (
                "\n\nHere are relevant details from previous conversations with the user:\n"
                f"{context_str}\n"
                "Use these if they are relevant to the current question."
            )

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

        def generate():
            try:
                yield (json.dumps({"state": "thinking"}) + "\n").encode("utf-8")
                
                sentence_buffer = ""
                full_reply_parts = []
                has_started_responding = False

                # Regex to find the end of a sentence during streaming:
                # 1. Matches punctuation [.!?] followed by optional quotes/brackets and whitespace
                # 2. Or a newline
                sentence_end_pattern = re.compile(r"([.!?]+[\"\x27\)\]]*\s+|\n+)")
                abbrev_pattern = re.compile(r"\b(mr|mrs|ms|dr|prof|e\.g|i\.e|vs|etc|pl|stb)\.\s+$", re.IGNORECASE)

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

                            if text:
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


@app.after_request
def add_header(response):
    response.headers["Cache-Control"] = "no-store, no-cache, must-revalidate, max-age=0"
    response.headers["Pragma"] = "no-cache"
    response.headers["Expires"] = "0"
    return response


if __name__ == "__main__":
    app.run(host="0.0.0.0", debug=True, port=5000)

