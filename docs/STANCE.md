# Voice & AI stance (local-first)

NovaCut Studio is a **local-first** editor. This document makes the product rule
explicit (research signal N19 — creator demand for voice isolation, and the
trust cost of anything that smells like a hidden AI dependency):

> **NovaCut ships no AI models and downloads none. No audio, video, project
> data or transcript ever leaves your machine. If a future feature would
> change that, it ships as an explicit opt-in with a declared dependency —
> never silently.**

## What "voice" means in NovaCut today

Every voice-related feature is a deterministic local pass over the bundled
FFmpeg engine or a Windows system component. None of them is a model:

| Feature | How it works | Where it runs |
|---|---|---|
| **Noise removal** (Studio → 🎚 Sound) | FFmpeg `afftdn` spectral denoise on export | bundled FFmpeg, local |
| **Voice presets** (Podcast / Punchy / ASMR) | local FFmpeg filter chains (EQ + compression) on export | bundled FFmpeg, local |
| **Auto-ducking** | sidechain compressor on the music track at export | bundled FFmpeg, local |
| **Loudness normalisation** (−14 LUFS) | EBU R128 loudnorm pass | bundled FFmpeg, local |
| **⏱ Word-level timing** | local signal analysis over the voiceover track (no cloud ASR); whisper-style `.json` import is just a file parse | local |
| **🗣 Narrate (TTS)** | Windows SAPI — a system component, not a download | Windows, local |
| **Narration pitch** | local FFmpeg pass (`asetrate → aresample → atempo`) | bundled FFmpeg, local |
| **🔊 SFX library** | effects synthesised from FFmpeg filter graphs | bundled FFmpeg, local |
| **🧹 Filler-word detection** | built-in EN/中文 word lists + your own list | local data, no NLP |

There is **no ML source separation / voice-isolation model** in the product:
when creators ask for "isolate my voice from the background", NovaCut's honest
answer today is `afftdn` noise removal plus the voice presets — and this doc is
the place that says so out loud instead of letting the absence look like an
oversight.

## The policy, concretely

1. **Zero silent dependencies.** The app runs entirely from what it ships with
   (bundled FFmpeg/ffprobe, Windows system voices). No runtime downloads, no
   model fetches, no telemetry-driven feature gates. The CLI never opens a
   network port; the MCP server is a dependency-free stdio process.
2. **Your data stays yours.** Project files (`.ncproj`), media, recordings and
   transcripts are read and written only inside your folders and the app-data
   directory. The disk-usage and proxy/thumbnail caches stat and write local
   files; nothing is uploaded, ever.
3. **A future model-based feature must earn its way in.** If a model ever
   ships (e.g. genuine ML voice isolation), it must be:
   - **opt-in** — off by default, with the download and its size stated up
     front;
   - **declared** — dependency, license and offline behaviour documented in
     the README *before* the feature lands (this file is the anchor);
   - **local at runtime** — inference on the user's machine, no cloud round
     trip for the user's audio.
4. **The health report is part of the contract.** The 🩺 Project health scan
   (Sprint 27) reports what the project actually carries — media footprint,
   proxy coverage, transcript scale, timeline load, save size — from local
   state only. It is deliberately a read-only diagnostic: it never fetches
   anything to produce its numbers.

## Related reading

- README → *SFX Library & Voice Polish* (the user-facing voice features)
- README → *Performance* + [docs/PERF.md](PERF.md) (the large-project budgets)
- [docs/AGENT-MCP.md](AGENT-MCP.md) (the dependency-free stdio MCP server)