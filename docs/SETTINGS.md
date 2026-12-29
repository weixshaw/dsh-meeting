# Settings

Stored in `settings.json` in the user data directory (by default `$DSH_HOME/data/dsh-meeting-plugin/settings.json`); the page controls write to it. The file carries an internal `settingsVersion`: an upgrade migrates older settings in order and keeps `settings.json.bak` first; an unreadable file is kept as `settings.json.corrupt` and the engine starts from defaults.

| Key | Default | Meaning |
|---|---|---|
| `refine` | `false` | Allow the post-meeting second-pass refinement; the page triggers it with “Refine” (the live meeting or a saved one). Needs `asrEngine: 'openai-http'`: with the local SenseVoice engine the button is unavailable |
| `refinePrompt` | empty | Prompt sent with every second-pass request: context, names, terms and correction rules. The previous caption is added as context on top of it. Capped at 8000 characters |
| `refineMaxMinutes` | `30` | Length limit for automatic refinement (5-240 minutes); longer meetings are skipped with a reason |
| `threads` | `14` | CPU threads for local recognition / speaker separation (1-32). Not used by the OpenAI-compatible engine |
| `translateTo` | `[]` | Enabled translation targets; empty means translation is off. The quick bar and Settings expose an opt-in switch. Turning it off clears the targets, stops new automatic work, and rejects late in-flight results; existing translations are kept. |
| `translateModel` | `auto` | Model for live translation, selectable in Settings |
| `translateEffort` | `off` | Reasoning level for translation: `auto` / `off` / `low` / `high` / `max`; off is fastest for subtitles |
| `translateContext` | `2` | Preceding raw subtitles sent as context for live translation and AI correction (0-5 lines, `0` disables) |
| `aiCorrect` | `false` | Opt-in live AI correction. Raw captions appear first, then the selected model revises them asynchronously; a failed or late answer never replaces newer text |
| `aiCorrectModel` | `auto` | Model for live AI correction. When correction and translation are both on, this model makes the single combined call |
| `aiCorrectEffort` | `off` | Reasoning level for AI correction: `auto` / `off` / `low` / `high` / `max` |
| `aiCorrectPrompt` | empty | Meeting background, names, terms or general editing instructions sent with each caption; empty fixes only clear recognition errors. Capped at 8000 characters |
| `retranslateModel` | `auto` | Model for retranslation, independent of live translation |
| `retranslateEffort` | `auto` | Reasoning level for retranslation: `auto` follows the model |
| `retranslateBudget` | `8000` | Estimated output tokens per retranslation request (500-32000); bigger means more lines at once, and a truncated reply is split and retried |
| `remoteMeeting` | `true` | Remote meeting: record the computer output as a separate remote track, transcribed and separated independently from the microphone. On by default on a fresh install (macOS only); needs the `SystemAudio` helper and the Screen & System Audio Recording permission, headphones recommended, applies to the next meeting. When permission is missing or the helper is not ready, the meeting records the microphone only and Settings shows the reason |
| `micProcessing` | `clean` | Microphone processing: `clean` turns only noise suppression off; `raw` applies nothing; `call` turns everything on |
| `micDeviceId` | empty | Input device id; empty is the system default. Chosen in Settings → Audio |
| `autoMinutes` | `true` | Generate minutes after the meeting |
| `minutesModel` | `auto` | Model for minutes, selectable in Settings |
| `minutesEffort` | `auto` | Reasoning level for minutes: `auto` follows the model; off is faster and cheaper but may reduce quality |
| `minutesLanguage` | `auto` | Language of the minutes: `auto` (meeting language), `zh`, `ja` or `en` |
| `minutesPrompt` | empty | Extra minutes instructions appended to the prompt; use it for aliases, terms and corrections |
| `minRms` | `0.002` | Segments quieter than this RMS are dropped (about -54 dBFS; raise for stricter filtering) |
| `micExpectedSpeakers` | `0` | Expected active speakers on the microphone track; `0` estimates automatically, `1` assigns one speaker group, `2–20` is recorded as a requested count for comparison and no longer forces community-1's automatic count |
| `remoteExpectedSpeakers` | `0` | Expected active speakers on the remote track, same semantics; counts only people actually speaking in the computer audio |
| `minutesDir` | empty | An absolute folder (a notes vault) where every meeting's minutes are also saved as Markdown, under a folder per project, as they are generated and whenever title or project changes. Empty keeps minutes inside the meeting folder only. The page's 选择… button opens the native directory picker |
| `meetingsDir` | empty | An absolute folder for the whole meeting library (recordings, notes and pasted images, transcripts, minutes and metadata). Empty uses `DSH_MEETING_DATA/meetings`. Takes effect after DSH restarts; on startup the existing library is moved to the new folder and the old one is removed. A non-empty destination is never overwritten, so the current library stays in use until the destination is empty or gone. Changing this field alone does not stop a listening engine |
| `autoClassify` | `true` | After a meeting stops (recording or import), the minutes model reads the dialogue and sets a title, project and tags when the meeting has none; what the user typed is never replaced. Up to three attempts per meeting |
| `autoDiarize` | `true` | Run speaker separation automatically after the meeting stops (when the model is installed) and regroup the dialogue by speaker. Off leaves turns grouped by recording track (我 / 对方) until you run it by hand |
| `voiceprintMatching` | `false` | Optional live matching of new captions against saved voiceprints; enrollment is always manual and this switch does not create profiles |
| `expectedSpeakers` | `0` | Fallback for legacy single-track meetings. On the first upgraded load the old value moves into the microphone count and this field is zero in the effective settings; editing the microphone count retires it too |
| `meetingLanguage` | `auto` | Meeting language: `auto` for multilingual meetings (detected per line), `zh` / `ja` / `en` lock it to one language |
| `overlayEnabled` | `false` | Show the floating captions window. Off by default: the record is the dialogue, not live captions. turning it off only hides the overlay — recording, transcription, translation and minutes still run. Takes effect immediately |
| `overlayScale` | `1` | Overlay scale (0.6-1.5); lower it on small screens |
| `overlayDrag` | `false` | Make the overlay draggable; this turns off click-through |
| `overlayLines` | `3` | Number of overlay rows (2-5); more rows keep more captions eligible for live translation |
| `asrEngine` | `sensevoice` | Speech recognition engine: `sensevoice` runs the local ONNX model; `openai-http` sends each VAD segment to an OpenAI-compatible transcription server |
| `asrBaseUrl` | `http://127.0.0.1:8000` | Base URL of the transcription server for `openai-http` (omlx, LM Studio, vLLM, ...). http or https only. A service root, `/v1` URL or full transcription URL is accepted, including query parameters. |
| `asrModel` | empty | Concrete model name sent to the server, picked from the discovered catalogue or entered as a custom override. Empty asks the API `/models` endpoint once and picks the first speech-capable entry. |
| `asrTimeoutSeconds` | `60` | Per-segment request timeout for `openai-http` (5-600 s). A server that is down fails fast; this bounds one that accepts and never answers |

`auto` means the first model in the DSH catalogue; pick a concrete model in the dropdown to override it.

## Recognition engine

Both engines segment with the Silero VAD, so the "Speech recognition (required)" download is still needed with `openai-http`; it then fetches only the 2 MB VAD file instead of the 232 MB SenseVoice model. Each segment goes out as a 16 kHz mono WAV in one `POST {API}/audio/transcriptions` request (where `{API}` normalizes a service root to `/v1`, keeps a `/v1` URL, or uses the full transcription endpoint's directory) (`file`, `model`, `language` unless `auto`, `response_format=json`) and the answer's `text` and `language` become the caption. Requests are serialised so captions land in segment order, and `stop` waits for the queue (at most 30 s) before the meeting is sealed. The engine, address and model can be changed while a meeting is recording; the next caption uses the new one. `/state` reports `recognition: {engine, ready, reason, baseUrl, model}` and the page gates Start on it. “Test connection” (`POST /recognition/test`) lists the models the server offers and which one would be picked.

Refinement is a second pass through the same recogniser: after the meeting stops (or on “Refine”), every caption's audio span is sent again, one request per caption, with `refinePrompt` as the server's `prompt` field followed by the previous line as context. The answer is attached as `refined` beside the unchanged `text` after the usual hallucination and length-ratio filters, so a refined line is a variant of the original and never replaces it. It therefore needs `asrEngine: 'openai-http'`; under SenseVoice “Refine” is unavailable and `/state` reports `refine: false`.
