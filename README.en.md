# dsh-meeting

A local meeting recorder for DeepSeek Harness (macOS only). It captures the microphone and the computer's audio (Tencent Meeting and the like) and turns a recording into a **multi-speaker dialogue**: consecutive lines by one speaker become a turn, speakers are separated automatically after the meeting, translation is optional, and minutes link back to the source transcript. Speech recognition and speaker separation run locally by default (recognition can be pointed at an OpenAI-compatible transcription server); translation and minutes use models configured in DSH.

English | [中文](README.md) | [日本語](README.ja.md)

![Floating captions: Japanese source with Chinese and English translations](docs/overlay-multilang.png)

## Features

| Capability | Details |
|---|---|
| Recording | Saves microphone and computer-output tracks as separate 16 kHz mono WAVs on one capture timeline; falls back to microphone-only when system audio is unavailable |
| Dialogue record | Local voice-activity detection and speech recognition (Chinese, Japanese, English, Cantonese, Korean); consecutive lines by one speaker merge into a turn, read and exported as a multi-speaker dialogue. On two tracks the record reads as Me / Other side until separation runs |
| Automatic speaker separation | Runs after the meeting by default and regroups turns by speaker; several participants on the remote track are numbered separately. Can be switched off or re-run by hand |
| Import recordings | Pick one or several audio files (mp3 / m4a / wav …); they are decoded in the page and imported in turn, each through the same pipeline as a microphone recording: recognition, separation, dialogue, minutes |
| Automatic classification | After a recording or import, the model reads the dialogue and sets a title, project and tags (never over what you typed); with a minutes folder this files itself |
| Minutes folder | Choose a local folder (an Obsidian vault, say); minutes are saved there as Markdown with front matter, under a folder per project, and existing meetings sync with one click |
| Meeting data folder | Recordings, notes and images, transcripts and the rest of the meeting library default to the DSH data directory but can live in a custom folder such as an Obsidian vault; changes take effect after restarting DSH, which moves existing meetings there on startup |
| External recogniser | Live captions, re-cuts and refinement can use any local OpenAI-compatible transcription server (Qwen3-ASR on omlx, LM Studio, vLLM, ...) by setting `asrEngine`, `asrBaseUrl` and `asrModel` in `settings.json`; segmentation stays on the local Silero VAD and everything else is unchanged |
| AI correction (experimental) | Off by default. The raw caption appears first, then the selected model asynchronously revises it using a meeting prompt, with removed and added text shown as a red/green diff. The raw wording is kept; when translation is on, one call does both; minutes use both readings and verify them in context |
| Translation | Off by default and enabled from the quick bar or Settings. Per-caption translation into selected languages, with model, reasoning level and context settings |
| Retranslation | Re-translates a whole meeting with a chosen model and reasoning level |
| Speaker separation | Runs pyannote community-1 over each track's full recording, then aligns frame-level turns to captions; internal identities, renames and merges stay within a track while labels use one global Speaker numbering |
| Local voiceprints | Voiceprints are enrolled only by pressing “Remember this voice”; optional live matching compares known voices asynchronously and prefixes matched overlay captions with a `[Name]` tag, and a separate “Match voiceprints” button becomes available after speaker separation; templates stay on this computer |
| Replay and search | Click any transcript or translated text to play continuously from there, with scrubbing, return-to-playback and pitch-preserving 1–2× speed; keyword search moves between matches |
| Refinement | Optional second pass after the meeting: every caption's audio is recognised again through the configured engine, with the refinement prompt and the previous line as context, and the result is stored beside the original as refined text; needs `asrEngine: 'openai-http'` and runs per track |
| Re-cut | Re-segments and re-transcribes the whole recording into the original's `recut/` directory while keeping the original; translations, minutes, speakers and refinement are separate, while live AI correction edits are carried to matching re-cut captions by text alignment |
| Minutes | A quick overview, themed meeting highlights, complete Q&A, key figures, decisions, action items and open questions. Overview and highlight titles jump back to the transcript; Q&A and other sections keep per-item time anchors. Long meetings are generated and verified in bounded parts with draft/verification progress and a stop button; background refreshes keep the current minutes visible |
| Verification | Deterministic checks cover segments, quotes and times, and an independent model judges support. Unverified claims stay in place with an annotation; titles and time anchors remain clickable for replay; the audit is stored in `minutes.audit.json` |
| Library | Lists saved meetings and searches them by keyword, project, tag and date (the search covers caption text, refined and AI-corrected lines, translations, minutes text and metadata); each meeting carries an editable title, project, tags and notes; switches between original and re-cut, deletes in batches, exports Markdown / JSON / SRT / plain text, and remembers speaker names |
| Interface | Follows the DSH language: Chinese, English and Japanese |

## Install

**Platform support: macOS only. Windows and Linux are not supported.** You need the DSH desktop app on macOS 12 or later (DSH ≥ `0.2.2-rc.5` and < `0.4.0` (verified on the 0.2.2-rc.5 line; DSH 0.4 contains breaking API changes and support is in progress — do not install on 0.4 yet)), plus a usable recogniser: local models or an OpenAI-compatible transcription server. Computer audio requires macOS 14.2 or later; speaker separation and re-cut are Apple Silicon only.

### Install from GitHub

No clone is needed. In a macOS terminal with DSH installed, run:

```sh
dsh plugin --profile web add github:weixshaw/dsh-meeting#main
```

The full Git URL works too:

```sh
dsh plugin --profile web add https://github.com/weixshaw/dsh-meeting.git#main
```

Restart DSH after installing; the **Meeting** entry appears in the sidebar. Run the same command to update. Remove it with `dsh plugin --profile web remove dsh-meeting-plugin`. Git and access to GitHub are required.

> Note: `dsh plugin --profile web add dsh-meeting-plugin` installs the same-named upstream package from npm, which does not include this repository's newer features. Use the GitHub address above.

For local development from a clone, use **Plugins → Add plugin** in DSH and choose the project directory after installing its dependencies; see [Development](docs/DEVELOPMENT.md).

### Download models

Open **Meeting → ⚙ Settings → Local models** and download the components you need:

| Component | Size | Required |
|---|---|---|
| Speech recognition (SenseVoice + Silero VAD) | about 232 MB | Yes; with the OpenAI-compatible engine only the 2 MB Silero VAD is downloaded |
| Speaker separation (pyannote community-1 + ONNX Runtime) | about 34 MB (shares the re-cut runtime) | Optional, Apple Silicon only |
| Re-cut (pyannote segmentation + ONNX Runtime) | about 116 MB | Optional, Apple Silicon only |

### macOS

- macOS is the only supported platform. macOS 12 or later records microphone meetings (the caption overlay is optional and off by default); computer audio needs macOS 14.2 or later (a Core Audio process tap). Re-cut and speaker separation are limited to Apple Silicon; live captions, translation and minutes also work on Intel Macs.
- Fresh installs enable Remote meeting: the computer output is saved as a separate remote track, recognised and separated independently from the microphone; turn it off under Settings → Audio. Notifications, music and other non-meeting audio also enter that track, so headphones are recommended.
- Uses the AppKit overlay `MeetingOverlay.app` and the Core Audio helper `SystemAudio.app` under `sidecar/macos/`; the helper is launched through LaunchServices so it owns its permission identity.
- The first remote-track recording asks for `DSH Meeting System Audio` recording permission, under System Settings → Privacy & Security → Screen & System Audio Recording (Audio Recording on macOS 14). If permission is denied or the helper is not ready, that meeting records the microphone only and Settings shows the reason and a retry action.
- Without a Developer ID, the sidecars are ad-hoc signed. Microphone or system-audio permission may need to be granted again after an upgrade. If macOS blocks an app, allow it under System Settings → Privacy & Security or run `xattr -dr com.apple.quarantine <path>` on the affected `.app`. See [Releasing](docs/RELEASING.md) for signing configuration.

## Quick start

1. Choose **Meeting → New meeting** in the sidebar and grant microphone access when asked; with Remote meeting on, the system-audio permission is requested as well.
2. Select languages under **Settings → Translation targets**. A language added while recording applies to subsequent captions.
3. Speak while the overlay shows captions. Press **Stop** to run the configured automatic refinement and minutes passes; refinement is a second recognition pass through the engine and needs `asrEngine: 'openai-http'`. Manual refinement, retranslation and minutes generation are available on their tabs.
4. Press **Separate speakers** when speaker labels are needed. Click a speaker chip to rename, split or merge within the same track.
5. Search, replay captions or run **Refine / Generate re-cut** on the transcript tab. Open saved meetings from the **Library** tab, which searches by keyword, project, tag and date, edits title, project, tags and notes, and exports Markdown / JSON / SRT / plain text.

See [Usage](docs/USAGE.md) for controls and page details. The Chinese [DETAIL.md](docs/DETAIL.md) gives a feature and limitations overview.

## Settings and data

Settings live in `settings.json` in the user data directory. Keys, defaults and meanings are in the [Settings reference](docs/SETTINGS.md); the authoritative defaults are also defined in [contracts.js](lib/contracts.js).

To use your own speech model, set `asrEngine` to `openai-http`, point `asrBaseUrl` at the server root (for example `http://127.0.0.1:8000`) and fill `asrModel`, or leave it empty to discover the model from `/v1/models`. The server must offer an OpenAI-style `POST /v1/audio/transcriptions`. In this mode "Speech recognition (required)" downloads only the 2 MB VAD segmentation model, and refinement uses the same server as live captions; "Test connection" in Settings lists the models the server offers and which one would be picked.

Title, project, tags and notes of a meeting are stored in that meeting's `meeting.json`. Meetings default to a separate directory under DSH home (surviving plugin upgrades), and setting `meetingsDir` in Settings → Meeting data folder moves the whole meeting library to a custom folder such as an Obsidian vault on the next DSH restart; settings, speaker names, model cache and logs stay under DSH home. See [Data formats](docs/DATA_FORMATS.md) for the meeting layout, settings migrations and legacy data import. Override roots with `DSH_MEETING_DATA`, `DSH_MEETING_CACHE` and `DSH_MEETING_STATE`.

## Notes

- Minutes are an aid derived from the transcript. A verification record says citations match that transcript snapshot, not that the claim is independently true; check important decisions, owners and due dates against the source.
- "Microphone speaker" and "Remote-end speaker" are voice clusters on capture tracks, not participant identities from the meeting platform. Loudspeakers, echo, notifications and music can enter a track; headphones are recommended. Voiceprints are optional, stored locally in the plugin data directory, and never uploaded.
- A re-cut is a fresh recognition pass, so its text can differ from the live transcript. Re-cutting replaces the current re-cut, and deleting the original deletes its re-cut too.
- Refined text is a second reading from the recognition engine, available with the OpenAI-compatible engine. It is stored beside the original and is a variant of it, not the source of truth; minutes quotes and replay keep using the original.
- Tell the people in the room that the meeting is being recorded.

See [Usage](docs/USAGE.md) for more limitations and [Troubleshooting](docs/TROUBLESHOOTING.md) for common problems.

## Development

Node 24 and pnpm 11 on macOS are required:

```sh
pnpm install --frozen-lockfile
pnpm build:client   # builds root client.js from src/client.js and src/client/*
pnpm check          # ESLint, formatting and model-free tests
pnpm test:offline   # model-free tests only
```

See [CONTRIBUTING.md](CONTRIBUTING.md), [Architecture](docs/ARCHITECTURE.md), [Development](docs/DEVELOPMENT.md) and [Releasing](docs/RELEASING.md). The root `client.js` is generated and must not be edited directly.

## License

MIT. Downloaded models and runtimes keep their own licenses: SenseVoice, Silero VAD, pyannote community-1, WeSpeaker and ONNX Runtime; see [third-party notices](docs/THIRD_PARTY.md).