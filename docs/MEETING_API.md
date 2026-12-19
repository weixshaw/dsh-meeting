# Engine API additions

This fork extends the loopback engine API. Every route except `/health` needs the
per-launch bearer token, as before. Shapes here are the contract the page and the
tests share; `tools/test-meeting-info.mjs` pins them.

## Meeting metadata

Each meeting directory may hold `meeting.json` (`MEETING_FILES.info`), written only
through the engine and replaced atomically:

```json
{ "title": "", "project": "", "tags": [], "notes": "", "updatedAt": "2026-12-20T00:00:00.000Z" }
```

| Route | Shape |
|---|---|
| `GET /meetings` | `{ meetings: Summary[] }` — `Summary` gains `info: {title, project, tags, notes, updatedAt}` (always present, empty when unset) and `title` now prefers `info.title` over the minutes heading |
| `PATCH /meetings/info` | body `{ id, title?, project?, tags?, notes? }` → `{ ok: true, info }`. Unknown id 404, a busy meeting 409. Bounds: title 200, project 100, 20 tags × 40 chars, notes 20000; strings trimmed, tags deduplicated and lower-cased only for comparison |

## Search

`GET /meetings/search?q=&project=&tag=&from=&to=&limit=`

- `q` matches caption text (raw, refined, AI-corrected), minutes text, title, project, notes and tags; case-insensitive.
- `project` and `tag` filter on exact values; `from`/`to` are ISO dates compared against `startedAt`.
- → `{ meetings: Hit[] }`, `Hit = Summary & { matches: number, snippet: string|null }`, newest first, at most `limit` (default 50). `snippet` is the first caption containing `q` with about 40 characters on each side.

## Export

`GET /meetings/export?id=&format=md|json|srt|txt` → a download:

- `Content-Disposition: attachment; filename="<id>-<slug>.<ext>"`
- `md`: title, date, duration, project and tags, speakers, transcript lines `[mm:ss] Speaker: text` (translation lines beneath when present), then the minutes when present.
- `json`: `{ id, info, meta, captions, speakers, minutes }`.
- `srt`: one cue per caption (`HH:MM:SS,mmm`).
- `txt`: plain `text` lines.

## Recognition

| Route | Shape |
|---|---|
| `POST /recognition/test` | body `{ baseUrl?, model? }` (fall back to settings) → `{ ok: true, models: [{id, model_type}], picked: string\|null, ms }` or `{ ok: false, error, ms }` with HTTP 200 so the page can show the message |
| `GET /state` | `recognition: { engine, ready, reason, baseUrl, model }` and `refine: boolean` (replaces `whisper`) |

## Refinement

With `asrEngine: 'openai-http'` the post-meeting pass re-transcribes each caption's
span through the same server with `refinePrompt` as the `prompt` field, then attaches
the result as `refined` exactly as the Whisper pass did. `POST /refine` is available
on every platform; `refine` and `refineMaxMinutes` keep their meaning.
