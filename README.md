# Local LLM — Private AI Chat & Personal Radio

Welcome to **Local LLM**! Think of it as your own personal, private version of Google Gemini—plus a built-in music player and radio news announcer—running right on your own computer.

## What Is This App? (For Non-Technical Readers)

Most popular AI assistants (like ChatGPT or Google Gemini) run on big company servers in the cloud and often require accounts, subscriptions, or sending your personal questions over the internet.

**Local LLM is different:**

- **Private & Free:** The AI runs directly on your own computer using [Ollama](https://ollama.com). There are no monthly fees, no accounts, and no API keys required.
- **Up-to-Date Answers:** Whenever you ask a question, the app automatically checks the internet using DuckDuckGo so the AI can give you current facts, live news, and weather instead of guessing from outdated knowledge.
- **Remembers Helpful Context:** It keeps a private local memory of past chats on your machine so you do not have to repeat yourself.
- **Personal Music Player & News Radio:** Put your favorite songs in a folder, press Play, and listen continuously while you work or chat. Every **30 minutes**, the app automatically looks up the latest news from **Budapest** (or any city you choose), pauses the music, reads the news aloud in your chosen language, and then resumes your music.
- **Speaks Your Language:** Switch the entire app—and the spoken radio news—between **English** (default), **German (Deutsch)**, and **Hungarian (Magyar)** with one click.

---

## All Features at a Glance

### AI Chat (Gemini-Style Interface)

- **Clean, familiar design:** Two-pane Gemini-inspired layout with a collapsible sidebar, saved chat history, starter suggestion cards, and automatic **Light / Dark** themes (following your computer's preference, with a manual toggle in the top bar).
- **Automatic local model selector:** Automatically lists all chat models installed in your local Ollama instance (filtering out embedding models) with a one-click **Refresh** button.
- **Live DuckDuckGo Web & News Search:** Every question automatically searches DuckDuckGo for up-to-date information and includes source links. News searches always gather **at least 5 distinct stories**.
- **Real-time Weather:** Ask for the weather in any city to get live conditions.
- **Persistent Local Memory:** Uses ChromaDB stored locally on your machine to recall relevant details from previous conversations.
- **Rich Formatting:** Renders formatted Markdown, tables, and syntax-highlighted code blocks with one-click **Copy** buttons.

### Language Switcher

- Dropdown in the top bar supporting:
  - **English** _(default)_
  - **German (Deutsch)**
  - **Hungarian (Magyar)**
- Changes all menus, buttons, prompts, news search queries, and the spoken voice of the radio news broadcast.

### Continuous Music Player & Half-Hourly News Radio

- **Continuous folder playback:** Plays `.mp3`, `.wav`, `.ogg`, `.flac`, `.m4a`, `.aac`, `.opus`, and `.webm` files continuously in order or shuffled, with Play/Pause, Previous/Next, Seek bar, Volume slider, and a compact mini-player bar so you can keep chatting while listening.
- **Two easy ways to load music:**
  1. Drop audio files into the `music/` folder (or mount any existing music folder on your computer).
  2. Click **Pick local folder** inside the **Radio & Music** panel to open any folder directly from your browser—no copying or restarting needed.
- **Automatic 30-minute news broadcast:**
  - Defaults to **Budapest** every **30 minutes** (both the city/topic and interval can be edited in the Radio panel, or triggered immediately with **Play news now**).
  - Searches DuckDuckGo News for at least **5** of the most recent headlines, summarizes them into a natural radio script using your local Ollama model, pauses the music, plays a gentle intro chime, **speaks the news aloud** using natural voices (`edge-tts`, with automatic browser speech fallback), displays the transcript with clickable source links, and automatically resumes your music when finished.
- **Accurate Local Time:** Uses your computer's local timezone (configured for `Europe/Budapest` by default and synced with your browser) so spoken timestamps always match your clock.

---

## Getting Started

### What You Need First

1. **Install [Ollama](https://ollama.com/download)** on your computer and make sure it is running.
2. **Download at least one AI model** and the embedding model (used for chat memory) by running these commands in your terminal:

```bash
ollama pull qwen2.5:7b
ollama pull nomic-embed-text
```

> You can pull any additional Ollama chat models (for example `llama3.2`, `mistral`, `gemma3`, etc.)—they will automatically appear in the model dropdown inside the app.

---

### Option 1: Run with Docker (Recommended)

1. Clone this repository and enter the folder:

```bash
git clone https://github.com/bencsbalazs/local-llm-chat.git
cd local-llm-chat
```

2. _(Optional)_ Add some `.mp3` / `.wav` / `.flac` files to the `music/` folder, or point directly to an existing music folder on your computer:

```bash
# Default (uses ./music folder):
docker compose up --build

# Or use an existing music folder on your computer:
HOST_MUSIC_DIR=/path/to/your/Music docker compose up --build
```

3. Open your web browser and go to:

```text
http://localhost:5000
```

For a background production deployment with Gunicorn:

```bash
docker compose -f docker-compose.prod.yml up --build -d
```

---

### Option 2: Run Directly with Python (Without Docker)

1. Create and activate a virtual environment, then install dependencies:

```bash
python3 -m venv venv
source venv/bin/activate        # On Windows: venv\Scripts\activate
pip install -r requirements.txt
```

2. Start the app:

```bash
python app.py
```

3. Open `http://localhost:5000` in your browser.

---

## Configuration (Environment Variables)

| Variable         | Default                            | Description                                             |
| :--------------- | :--------------------------------- | :------------------------------------------------------ |
| `OLLAMA_HOST`    | `http://127.0.0.1:11434`           | Address of your local Ollama server                     |
| `MUSIC_DIR`      | `./music` (`/app/music` in Docker) | Folder scanned for audio files                          |
| `HOST_MUSIC_DIR` | `./music`                          | Host folder mounted into `/app/music` by Docker Compose |
| `TZ`             | `Europe/Budapest`                  | Default server timezone (also synced with your browser) |

---

## How It Works (Architecture Overview)

```text
┌─────────────────────────────────────────────────────────────────────────┐
│                    Web Browser (Gemini-Style UI)                        │
│  • Chat + Streaming Markdown      • Language Switcher (EN / DE / HU)    │
│  • Ollama Model Selector          • Continuous Music + 30-Min News UI   │
└───────────────────────────────────┬─────────────────────────────────────┘
                                    │ HTTP / NDJSON Streaming
                                    ▼
┌─────────────────────────────────────────────────────────────────────────┐
│                         Flask Backend (app.py)                          │
│  • GET  /                   → Renders web UI with Ollama models         │
│  • GET  /api/models         → Lists installed Ollama chat models        │
│  • POST /prompt             → DuckDuckGo search + LangChain/Ollama      │
│  • GET  /api/music/list     → Lists audio files in MUSIC_DIR            │
│  • GET  /api/music/stream/* → Streams audio with HTTP Range seeking     │
│  • POST /api/radio/news     → Fetches ≥5 live news stories & script     │
│  • POST /api/radio/tts      → Generates spoken MP3 (edge-tts)           │
└───────────────┬───────────────────┬─────────────────────┬───────────────┘
                │                   │                     │
                ▼                   ▼                     ▼
      ┌──────────────────┐ ┌─────────────────┐ ┌──────────────────────┐
      │   Local Ollama   │ │    ChromaDB     │ │  DuckDuckGo & TTS    │
      │  (127.0.0.1:11434│ │ (Local Memory)  │ │ (Web, News, Weather, │
      │   Chat + Embed)  │ │ ./chroma_memory │ │  edge-tts voices)    │
      └──────────────────┘ └─────────────────┘ └──────────────────────┘
```

## Contributing

Pull requests and suggestions are always welcome! Feel free to open an issue or submit a PR.
