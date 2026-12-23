# Adonis Engine

v3.0.0 — a static, GitHub Pages–compatible studio that rolls a detailed adult male persona, paints a portrait with Gemini, then drops you into a texting roleplay.

Legal adults only. Do not commit API keys.

## What it does

1. **Roll Character** — dice a trait sheet from `data/descriptors.json`, biased by an archetype (**Type**) so his body, job, voice and kinks fit together. Gemini then writes his inner life, a voice sheet with example texts, his opening message, and a structured visual prompt. Optional **character concept** (the box under Visualizer / Chat) steers vibe and job; **Settings → Fantasy** is hard canon for age, opener, heat, and who he’s texting. Each roll adds a new contact.
2. **Visualizer** — generate / iterate a photo or 3D portrait. Detail Editor is for post-roll tweaks, not the initial roll.
3. **Chat** — in-character SMS roleplay. He texts first. Selfies he sends use his portrait as a reference so the face stays the same (Gemini image models only; Imagen cannot take a reference).

### The concept box

Whatever you type next to **Roll Character** is read before the dice are thrown. It picks the closest Type, pins the traits you named (age, build, hair, body hair, style, job), and keeps a list of things the portrait must show ("ball cap", "board shorts"). Your request then outranks the rolled sheet for the portrait writer and the image model. Only the **Age lock** beats it: with an age lock set, a concept that implies another age is reinterpreted inside the locked band. The visualizer log shows what was pinned.

## Contacts

Everyone you roll is kept under **Contacts**, each with his own thread, memory and last 12 portraits (**Portraits**). Everything autosaves in this browser (IndexedDB). Opening the dossier (Settings → View Persona) lets you lock or reroll single traits, **Re-roll him** in place, and read or edit what he remembers.

Data from v2 is migrated on first load: the autosaved session, every distinct man in the old History, and each named save slot become contacts. The old records are left untouched.

## Chat controls

- **Stop** (replaces Send while he is replying) cancels the request or the bubbles still to come.
- **Opens at the newest message.** Scroll up and a round arrow appears to jump back down; a dot on it means new messages arrived.
- **Chat as PDF** (printer icon in the chat header, or Settings → Export) opens the print dialog with the whole conversation and every photo; choose "Save as PDF".
- **Regenerate** (↺ in the chat header) throws away his answer to your last message and asks again. It is also how you retry after an error.
- **Edit** (pencil) takes your last message back into the input box.
- **Memory** — only the last 40 turns are sent each time, and only your newest photo. Past that, the oldest turns are folded into short notes that stay in his prompt. The notes are editable in the dossier under *What he remembers*.
- **Clear Chat** wipes the thread and his memory of it; he opens again.

## Export

Settings → Export:

- **Card PNG / Card JSON** — Character Card V2 (`chara_card_v2`) for SillyTavern-style front-ends. The PNG is his portrait with the card embedded.
- **.txt** — Llama-3 chat-template persona.
- **Export / Import backup** — the open contact as JSON, chat included. Importing adds a new contact.

## Fantasy settings (Roll + Chat)

Set these before you roll. They persist in `localStorage` (`adonis_fantasy`).

| Control | Effect |
| --- | --- |
| **Type** | Archetype seed for the dice (`data/seeds.json`): blue-collar bear, finance shark, soft academic, and so on. *Any type* picks one at random that fits the age lock; *Chaos* rolls every trait independently, as v2 did. |
| **Age lock** | Restricts the dice age bracket, blocks “looks younger” modifiers for Prime/Daddy/Silver, and is hard canon for the portrait and psychology pass (beats a concept that implies a different age). |
| **Heat** | Slow burn / flirty / filthy — wardrobe energy on the portrait and pacing in chat. |
| **Opener** | Strangers, dating-app, wrong number, dad’s friend, professor, boss, neighbor — shapes backstory, attire, and first-message context. |
| **You** | Name, age, what he calls you, notes — canon for how he pursues you. Not drawn in the portrait. |
| **Daddy preset** | Age 36–59, dad’s friend, filthy. |

Dossier row locks and per-trait reroll still work, and locked rows beat the type. A locked age that sits outside the current age lock is ignored on the next roll.

### Editing the dice

- `data/descriptors.json` — the option list for every trait. Each fact lives in exactly one place; body summary fields are derived in `js/physique.js`, never rolled.
- `data/seeds.json` — `seeds` name option *prefixes* per trait (a seeded trait is drawn from that list about 75% of the time); `conflicts` are `[pathA, regexA, pathB, regexB]` pairs that may not both hold, e.g. a twink build with mass-monster muscle.
- `data/prompts/roleplay-system.txt` — the chat prompt template.

`npm test` checks that every seed key and conflict pattern still matches a real option.

## Setup

### Windows (local)

1. Clone the repo.
2. Double-click `launch.bat` in the root. It serves the folder on [http://localhost:8080/](http://localhost:8080/) with no terminal window and opens your browser. The server stops by itself a few seconds after you close the last Adonis tab. (Needs Python 3. With only Node.js it runs in a minimized window that you close yourself. Do **not** open `index.html` as a file.)
3. Settings → paste a Google Gemini API key.
4. Optionally set Fantasy, then **Roll Character**.

### Any OS

Serve the repo root (`py -m http.server 8080`, `python -m http.server 8080`, or `npx serve`) and open the printed localhost URL.

### GitHub Pages

Enable Pages on branch `main` / root (`/`). Relative paths work as-is.

## Stack

React 18 + Tailwind + Babel Standalone (CDN, versions pinned in `index.html`). Gemini `generateContent` from the browser. No bundler, no server of your own, no dependencies.

`js/app.jsx` is the React UI only. Logic is in plain ES modules the browser imports directly: `roll.js` (dice, seeds, conflicts), `physique.js` (derived fields, old-save migration), `depth.js` (psychology/voice pass), `prompts.js` (every prompt and export), `chat.js` (reply parsing, history window, memory), `api.js` + `gemini.js` (Gemini calls), `storage.js` (IndexedDB roster), `png.js` (card embedding).

Default text model is `gemini-2.5-flash`. A model you pick in Settings is kept; when the app picks for you it avoids Gemini 3 / Interactions-only IDs, and it falls back to a stable Flash model if Google rejects the first choice. Image errors show Google's own message; only a real safety filter offers the "rewrite it safer" retry.

## Tests

```
npm test
```

Runs `node --test` over `tests/` (Node 20+, nothing to install).
