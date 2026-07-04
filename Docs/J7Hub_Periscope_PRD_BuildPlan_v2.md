# J7 Hub — Periscope
## PRD, Architecture, Build Rules & Phased Build Plan (v2.0)

**Version:** 2.0 — supersedes v1.0
**Project:** J7 Hub
**Component:** Periscope — sensor control panel (dashboard client)
**Runs in:** Debian (proot), as the second deployed J7 Hub application
**Depends on:** Sensor Bridge (see companion handover document — must exist and be reachable before Periscope is built)
**Last Updated:** July 2026

**Changelog from v1.0:**
- Camera rescoped: one-shot capture, not MJPEG live stream (Bridge does not support streaming in v1; Camera Mode 2 deferred to a future version)
- Microphone rescoped: press-to-record / press-to-stop (PTT), not a live level meter + separate record button
- Fingerprint card removed entirely (hardware capability skipped at the Bridge level — Android 14 blocks `termux-fingerprint`)
- Added four cards not present in v1.0: Battery, Wi-Fi, Speaker (TTS), Vibration
- Replaced WebSocket-based live delivery with plain interval polling (300–500ms) for continuous sensors — smaller surface area than originally assumed made WebSockets unnecessary overhead
- Sensor Bridge is now directly reachable over Tailscale (not localhost-only) — does not change Periscope's own design, since Periscope still talks to the Bridge over loopback, but is noted here for completeness
- Card states formalized: Idle / Active / In Use / Unavailable, plus a distinct page-level "Bridge unreachable" banner
- Save/download behavior scoped explicitly to Camera and Microphone only — no other sensor gets a save/record affordance
- Heartbeat cadence locked to the Bridge's actual numbers: 5s heartbeat, 15s reap, 30min hard cap, PTT mic exempt from heartbeat entirely
- Visual direction defined: dense, high-contrast bento/widget-tile grid (reference mockup provided by user), not a generic "health-tracker card" look

---

# Table of Contents

1. Purpose & Scope
2. Position in the J7 Hub Stack
3. Goals
4. Non-Goals
5. Visual & Interaction Design
6. Per-Sensor Card Specification
7. Card States & Error Handling
8. Architecture
9. Authentication Model
10. Concurrency & Multi-Sensor Handling
11. Live Data Delivery — Polling Model
12. Recording — Client-Side Capture (Camera & Microphone Only)
13. Battery Safety (Periscope's Side)
14. Folder Structure
15. Build Rules (for the coding agent)
16. Phased Build Plan
17. Setup & Deployment Instructions
18. Testing Checklist
19. Known Constraints & Caveats

---

# 1. Purpose & Scope

Periscope is the human-facing control panel for every sensor and actuator on the J7 Prime. It's reachable from anywhere over Tailscale, on both desktop and mobile, and lets you see and control all sensors from one page.

Periscope itself does **not** talk to hardware. It is a thin client of the Sensor Bridge. Its job is: serve the UI, hold the bearer-token auth boundary for remote access, relay browser requests to the Bridge, and relay sensor data back to the browser.

---

# 2. Position in the J7 Hub Stack

```
Browser (laptop or phone, anywhere via Tailscale)
   │  HTTPS/WSS over Tailscale, with bearer token
   ▼
Periscope (FastAPI + Uvicorn, Debian, port 8001)
   │  plain HTTP, localhost only, shared-secret header
   ▼
Sensor Bridge (Termux, port 7000 — also independently reachable over Tailscale directly, on 0.0.0.0, for non-Periscope clients)
   │
   ▼
Actual hardware (Termux:API)
```

Note: the Bridge being reachable directly over Tailscale (for other tools, IoT devices, etc.) is orthogonal to Periscope's design. Periscope always talks to the Bridge over `127.0.0.1`, exactly as before.

Periscope sits alongside any other J7 Hub apps inside `/root/j7hub/`, in its own tmux pane, its own port, started from `start-j7.sh`.

---

# 3. Goals

- One page, mobile-and-desktop friendly, showing every sensor at once.
- Multiple sensors usable simultaneously (camera + accelerometer + mic, etc.), since the Bridge already supports this via per-resource locking.
- Lightweight: no frontend framework, no build step, no heavy JS, no WebSocket infrastructure — static HTML/CSS/vanilla JS only, plain `fetch` polling for anything live.
- Manual, optional, client-side saving for Camera and Microphone only — nothing recorded or downloaded unless explicitly pressed.
- Reachable securely from anywhere via Tailscale + bearer token.
- Dense, high-contrast, tile-based visual language — closer to a phone widget board than a generic dashboard.

# 4. Non-Goals

- Periscope does not implement its own sensor logic — that's entirely the Bridge's job.
- Periscope does not store recordings or images anywhere on the phone, even temporarily.
- No charts/graphs for motion-type data — plain live-updating numbers only.
- No live camera/mic streaming preview — capture is one-shot (camera) or full-clip (microphone), matching what the Bridge actually provides.
- Save/download is not offered on Battery, Wi-Fi, GPS, Accelerometer, Proximity, Orientation, Flashlight, Speaker, or Vibration cards — only Camera and Microphone.

---

# 5. Visual & Interaction Design

### 5.1 Reference direction

Dense bento-style grid of tiles, mixed sizes (some square, some wide, some pill/circular for simple toggles), high contrast — near-black and near-white tiles with a single red accent reserved for "active/recording/alert" states. Bold, minimal sans-serif type, no decorative iconography beyond what's functionally necessary. This mirrors the reference mockup provided directly to the coding agent — Periscope should read like a phone control-center widget board, not a SaaS admin dashboard.

### 5.2 Layout

Single page. A responsive grid of tiles — one tile per sensor/actuator — stacking to a single column on narrow mobile widths, multi-column (auto-fit, following the reference grid's mixed-size tile logic) on wider viewports. No sub-pages; everything visible and usable from the same screen at once.

### 5.3 Tile sizing by function

- **Simple actuators** (flashlight, vibration) → small square or pill tile, single tap toggles/fires.
- **Text-input actuator** (speaker) → slightly wider tile to accommodate the text field.
- **One-shot read-outs** (battery, GPS, Wi-Fi) → medium tile, value shown large and legible, small "Refresh" affordance.
- **Continuous numeric feeds** (accelerometer, proximity, orientation) → medium tile, numbers update in place, Start/Stop control.
- **Camera** → larger tile (wide or 2x1), holds the captured image preview + Snap + Save.
- **Microphone** → medium tile, holds recording indicator + inline audio player + Save once stopped.

### 5.4 Color language

- Neutral (near-black / near-white) as the base for Idle state.
- Red reserved specifically for "Active/Recording" and "Unavailable/Error" — visually distinct enough between the two that a glance tells you which (e.g. solid red fill for active/recording vs. red outline or muted red for unavailable — exact treatment left to the coding agent's judgement against the reference image, but the two must never look identical).
- No gradients, no drop shadows beyond minimal depth cues — keep it flat and fast to render on the phone's own CPU.

---

# 6. Per-Sensor Card Specification

| Sensor | Type | Primary Control | Live Data | Save/Download |
|---|---|---|---|---|
| Flashlight | Actuator | Single on/off toggle | None | No |
| Vibration | Actuator | Fire button + duration (presets: 500ms/1s/2s, or free input) | None | No |
| Speaker (TTS) | Actuator | Text input + Speak button | None | No |
| Battery | One-shot read | Refresh button | Percentage, status, health, temp | No |
| Wi-Fi | One-shot read | Refresh button | SSID, signal, nearby networks | No |
| GPS | One-shot read | Refresh button | Lat/long, accuracy | No |
| Accelerometer | Continuous loop | Start/Stop | x/y/z, polling every 300–500ms | No |
| Proximity | Continuous loop | Start/Stop | Distance (cm), polling every 300–500ms | No |
| Orientation | Continuous loop | Start/Stop | Current state (0–3), polling every 300–500ms | No |
| Camera | One-shot capture | Open → Snap → Close | Captured JPEG shown inline | **Yes** |
| Microphone | PTT record | Record → Stop | "Recording…" indicator only, no live meter | **Yes** |

---

# 7. Card States & Error Handling

Every card has exactly one of four states at any time:

1. **Idle** — no active session, ready to start.
2. **Active** — session open, live data flowing or actuator engaged (e.g. flashlight on, mic recording).
3. **In Use** — the Bridge returned `409 Conflict`, meaning another client holds the lock on this sensor. Visually distinct from Unavailable (this is a temporary, expected condition, not an error).
4. **Unavailable** — the Bridge returned an error (typically `500`) on `/start` or `/read`, usually because the underlying hardware toggle is off (GPS disabled, Wi-Fi off, etc.) or the Termux command failed. Show the Bridge's error message in plain text where available, rather than a generic failure. No automatic retry loop — the card sits in this state until the user manually retries.

### 7.1 Isolation

State changes, errors, and polling failures on one card must never affect any other card. Each card's logic (its session ID, its polling timer, its heartbeat, its state) is fully self-contained.

### 7.2 Bridge-down vs. sensor-down

These are different failure modes and must be surfaced differently:

- **Individual sensor unavailable** (Bridge is up, this one sensor errored) → that one card goes Unavailable, everything else keeps working normally.
- **Bridge entirely unreachable** (network-level failure, not an HTTP error from the Bridge) → a single page-level banner at the top of the dashboard, rather than 11 cards independently discovering and displaying the same root problem. Individual cards can simply go dim/inactive while the banner is showing.

---

# 8. Architecture

### 8.1 Backend role

Periscope's FastAPI backend has three jobs only:

1. Serve the static frontend (single HTML page + CSS + JS).
2. Enforce bearer-token auth on every API route.
3. Relay — translate browser requests into Bridge calls, and return Bridge responses to the browser, including the base64 image/audio payloads for Camera and Microphone.

It does not implement any sensor logic, and does not log or store sensor data.

### 8.2 Live data delivery

Plain HTTP polling from the browser, not WebSockets (see Section 11 for full rationale). Periscope's backend routes simply proxy individual `/read` calls to the Bridge on demand — no persistent connection state to manage on the backend at all, which keeps the backend genuinely thin.

### 8.3 Session relationship to the Bridge

Each "Start" press in the browser causes Periscope to call the Bridge's `start` endpoint, store the returned `session_id` client-side (in JS state, not the backend), and use it for subsequent `/read`, `/heartbeat/{session_id}`, and `/stop` calls. Since there's no persistent backend connection per sensor (no WebSocket), the browser itself is responsible for holding the session_id and driving the heartbeat/polling cadence — Periscope's backend is a stateless relay per-request.

---

# 9. Authentication Model

- Every Periscope API route requires a valid bearer token.
- Token is entered once in the browser (simple prompt or small login screen) and stored for the session — not re-typed on every page load within that session.
- The Bridge's own shared-secret is held server-side by Periscope only, never exposed to the browser.
- The Bridge itself being separately reachable over Tailscale (for other tools) does not change this — Periscope always uses its own loopback path to the Bridge with the Bridge's secret injected server-side.

---

# 10. Concurrency & Multi-Sensor Handling

- Periscope imposes no locking of its own beyond what the Bridge already enforces.
- If two different sensors are requested at once, both proceed independently — no shared state between cards.
- If the same sensor is requested by two different browser tabs/sessions, Periscope surfaces the Bridge's `409` as the "In Use" state (Section 7), not a silent failure.
- Each card's polling/relay logic is isolated in its own JS module/closure — a crash or stall in one card must not affect any other.

---

# 11. Live Data Delivery — Polling Model

v1.0 specified WebSockets for anything continuously updating. That assumption no longer holds, because the actual set of continuously-updating sensors turned out to be small (accelerometer, proximity, orientation only — camera and mic are one-shot/PTT, not streams).

**Decision: plain interval polling, not WebSockets.**

- Each "continuous loop" card runs its own `setInterval` calling `fetch()` against Periscope's relay `/read` endpoint for that sensor, at a fixed **300–500ms interval**.
- Polling only runs while that card is in the Active state — starts on Start, stops immediately on Stop or on card/tab teardown.
- Alongside the read poll, the same card independently sends a heartbeat to the Bridge every **5 seconds** (see Section 13) to keep the session alive — this is a second, slower interval, separate from the fast read-poll.
- Rationale: removes an entire class of infrastructure (WS connection lifecycle, reconnect handling, async WS support in the backend) for a feature surface that's now only 3 sensors. Matches the project's standing "as lightweight as possible" requirement better than WebSockets would have.

---

# 12. Recording — Client-Side Capture (Camera & Microphone Only)

This is explicitly limited to these two sensors — no other card gets a save/download button.

- **Camera:** Snap triggers a single `/read` call, the returned base64 JPEG is rendered inline in the tile. A **Save** button converts that base64 into a downloadable file via a standard browser download (blob URL + `<a download>`), saved to whatever device is viewing the page. No server-side involvement in saving — purely client-side.
- **Microphone:** Stop returns the complete base64-encoded audio clip in one response (per the PTT model). It's rendered as an inline `<audio>` player so it can be reviewed before deciding whether to keep it. A **Save** button downloads it the same way as camera — blob URL, client-side only.
- The phone itself never writes either payload to disk at any point — it only ever exists in Termux's flash-backed tmp scratch space transiently on the Bridge side (per the Bridge's own zero-persistent-storage discipline), and in browser memory on the Periscope/client side until saved or discarded.
- Saving is always a manual, explicit button press. No auto-save, ever.

---

# 13. Battery Safety (Periscope's Side)

- While a card has an active session, its own JS drives a heartbeat to the Bridge (via Periscope's relay) every **5 seconds**, matching the Bridge's 15-second reap window with comfortable margin.
- **Exception:** Microphone sessions do not heartbeat at all, matching the Bridge's `requires_heartbeat = False` exemption for PTT recording.
- If the browser tab closes, loses connection, or the user navigates away mid-session, the frontend must detect this (`beforeunload` / `visibilitychange`) and either proactively call `/stop` or simply stop heartbeating and let the Bridge's own 15-second watchdog reap it — either is acceptable, but heartbeating must not continue past that point under any circumstance.
- All sessions are subject to the Bridge's hard 30-minute cap regardless of anything Periscope does — Periscope doesn't need to separately enforce this, just be aware a long-running card may get reaped externally and should handle that gracefully (treat a subsequent `404 Session not found` as "session ended, return to Idle," not as an error to alarm on).
- Periscope never polls or heartbeats a sensor no one has actively started. No background activity when idle.

---

# 14. Folder Structure

```
/root/j7hub/
└── Periscope/             (port 8001)
    ├── main.py
    ├── auth.py             (bearer token check)
    ├── relay/
    │   ├── camera.py
    │   ├── microphone.py
    │   ├── flashlight.py
    │   ├── vibration.py
    │   ├── speaker.py
    │   ├── battery.py
    │   ├── wifi.py
    │   ├── gps.py
    │   ├── accelerometer.py
    │   ├── proximity.py
    │   └── orientation.py
    ├── static/
    │   ├── index.html
    │   ├── style.css
    │   └── app.js
    ├── venv/
    └── ...
```

Note: no `fingerprint.py` (removed — hardware unsupported). No WebSocket handling module needed anywhere in this tree (removed per Section 11).

---

# 15. Build Rules (for the coding agent)

1. No frontend framework, no build step. Plain HTML/CSS/JS served as static files.
2. No charting library, no WebSocket library. Live numeric data is plain text updated via `setInterval` + `fetch`.
3. Every API route must check the bearer token before doing anything else.
4. Periscope must never write sensor content to disk — relay only, no buffering to files.
5. Each sensor's relay module follows the same interface (thin passthrough to the Bridge, injecting the Bridge's own secret server-side) so frontend logic stays generic across cards.
6. Single dedicated worker process for Periscope.
7. Recording/saving logic lives entirely in `app.js` / the browser — the backend has no recording code at all, and is not aware saving even happened.
8. Handle Bridge `409` (in use) and `5xx`/network-unreachable (unavailable/Bridge-down) as distinct, clearly different UI states per Section 7 — never a silent failure or a generic "error" for both.
9. Visual design should follow the reference mockup provided directly by the user — dense tile grid, high contrast, red reserved for active/error states. Do not default to a generic card-and-shadow dashboard look.
10. Use the exact cadences specified: 300–500ms read-poll for continuous sensors, 5s heartbeat, no heartbeat at all for microphone sessions.

---

# 16. Phased Build Plan

### Phase 1 — Skeleton & Auth
- [ ] Create folder structure under `/root/j7hub/Periscope/`
- [ ] Minimal FastAPI app serving static `index.html`
- [ ] Bearer token middleware/dependency, applied to all routes
- [ ] Confirm reachable over Tailscale at `http://<tailscale-ip>:8001`

### Phase 2 — Bridge Connectivity
- [ ] Implement a small Bridge client helper (calls `http://127.0.0.1:7000`, injects the Bridge's shared secret)
- [ ] Wire `/status` passthrough to confirm Periscope ↔ Bridge connectivity end to end
- [ ] Implement generic relay pattern for start/read/stop/heartbeat, reused across all relay modules

### Phase 3 — Tile Grid Shell
- [ ] Build the responsive tile grid layout per Section 5, static placeholder tiles first (no live data)
- [ ] Apply visual language from the reference mockup (contrast, tile sizing, red accent usage)
- [ ] Mobile + desktop layout pass

### Phase 4 — Simple Actuators & One-Shot Reads
- [ ] Flashlight: toggle
- [ ] Vibration: fire + duration input
- [ ] Speaker: text input + Speak
- [ ] Battery, Wi-Fi, GPS: Refresh button + plain-text readout

### Phase 5 — Continuous Sensors
- [ ] Accelerometer, Proximity, Orientation: Start/Stop, 300–500ms polling, 5s heartbeat
- [ ] Verify all three can run simultaneously without interference

### Phase 6 — Camera
- [ ] Open/Snap/Close flow, inline JPEG preview
- [ ] Save button (client-side blob download)

### Phase 7 — Microphone
- [ ] Record/Stop flow, no heartbeat, inline audio player on stop
- [ ] Save button (client-side blob download)

### Phase 8 — States & Resilience
- [ ] Implement all four card states (Idle/Active/In Use/Unavailable) across every card
- [ ] Implement page-level Bridge-unreachable banner, distinct from per-card Unavailable
- [ ] Tab-close/disconnect detection stops heartbeats immediately
- [ ] Verify two+ sensors running concurrently don't interfere in the UI

### Phase 9 — Deployment Integration
- [ ] Add Periscope startup to `start-j7.sh`, own tmux pane
- [ ] Confirm boot-to-reachable end-to-end over Tailscale

---

# 17. Setup & Deployment Instructions

**Step 1 — Confirm the Sensor Bridge is running first**
```bash
curl http://127.0.0.1:7000/status
```
Don't proceed until this returns successfully.

**Step 2 — Create the app folder**
```bash
proot-distro login debian
mkdir -p /root/j7hub/Periscope
cd /root/j7hub/Periscope
python3 -m venv venv
source venv/bin/activate
pip install fastapi uvicorn
```
(No `websockets` dependency needed — removed per Section 11.)

**Step 3 — Place the code**
Build out `main.py`, `auth.py`, `relay/`, and `static/` per Section 14.

**Step 4 — Set the bearer token**
```bash
export PERISCOPE_TOKEN="your-token-here"
```

**Step 5 — Run it manually first, to verify**
```bash
uvicorn main:app --host 0.0.0.0 --port 8001
```

**Step 6 — Verify from another device over Tailscale**
Browse to `http://<tailscale-ip>:8001`, enter the bearer token, confirm the dashboard loads and shows all tiles.

**Step 7 — Wire into the J7 Runtime**
```bash
tmux new-window -t j7 -n periscope "cd /root/j7hub/Periscope && source venv/bin/activate && uvicorn main:app --host 0.0.0.0 --port 8001"
```

**Step 8 — Reboot test**
Restart the phone, then confirm the `periscope` tmux window is present and reachable without manual steps.

---

# 18. Testing Checklist

- [ ] Dashboard loads on both desktop and mobile browsers without layout breaking
- [ ] Every card correctly shows Idle/Active/In Use/Unavailable as appropriate
- [ ] Starting two different sensors at once works without either blocking the other
- [ ] Starting the same sensor from two different browser tabs surfaces "In Use" clearly
- [ ] Closing the browser tab mid-session results in the sensor stopping (verify via Bridge usage log)
- [ ] Camera Snap + Save produces a valid, viewable JPEG on the viewing device
- [ ] Microphone Record + Stop + Save produces a valid, playable audio file on the viewing device
- [ ] Turning off GPS/Wi-Fi on the phone and hitting Refresh correctly shows Unavailable, not a crash
- [ ] Killing the Bridge process entirely shows the page-level banner, not 11 broken cards
- [ ] Access without a valid bearer token is rejected on every route
- [ ] Continuous sensors (accelerometer/proximity/orientation) poll at 300–500ms and stop cleanly on Stop
- [ ] Microphone sessions confirmed to never send heartbeats

---

# 19. Known Constraints & Caveats

- Periscope's usefulness is entirely dependent on the Bridge being up — if the Bridge is down, the page-level banner should make this immediately obvious, not leave the user guessing why nothing loads.
- Browser-based save/download quality depends on what the viewing browser supports for blob downloads — should be universal on any modern browser, but not something Periscope controls beyond standard web APIs.
- No live camera/mic preview streaming exists in this version — camera is single-frame, mic is full-clip-on-stop. Any future "video mode" (Camera Mode 2 / streaming) is a v3+ consideration, not in scope here.
- Because there's no charting, motion data is presented as raw numbers only, by design.
- The visual density of the reference mockup (many small tiles) needs to remain legible at mobile widths — the coding agent should prioritize readability over strictly matching tile density if the two conflict on a small screen.
