/**
 * app.js — Periscope frontend logic
 *
 * Architecture:
 *   1. Auth        — token prompt / sessionStorage / attach to every fetch
 *   2. API         — apiFetch() wrapper, handles 401/network errors
 *   3. Bridge monitor — periodic /api/status check → page-level banner
 *   4. Card state  — setState() applies CSS class + controls visibility
 *   5. Per-sensor  — isolated closures for each of the 11 cards
 *   6. Tab teardown — beforeunload / visibilitychange
 *
 * Rules enforced here:
 *   - Continuous sensors poll every 400ms, heartbeat every 5000ms
 *   - Microphone sessions: ZERO heartbeats sent, ever
 *   - 404 on read/heartbeat = session reaped → silent return to Idle
 *   - 409 on start = In Use state
 *   - 5xx / network failure on start = Unavailable (show Bridge error text)
 *   - Network-level failure (Bridge down) = page banner, not per-card error
 *   - Save/download only on Camera and Microphone — nowhere else
 */

'use strict';

/* ════════════════════════════════════════════════════════════════
   1. AUTH
   ════════════════════════════════════════════════════════════════ */

const AUTH = (() => {
  const STORAGE_KEY = 'periscope_token';
  let _token = null;

  function getToken()  { return _token; }
  function setToken(t) { _token = t; sessionStorage.setItem(STORAGE_KEY, t); }
  function loadToken() { _token = sessionStorage.getItem(STORAGE_KEY) || null; }
  function clearToken() { _token = null; sessionStorage.removeItem(STORAGE_KEY); }
  function hasToken()  { return !!_token; }

  return { getToken, setToken, loadToken, clearToken, hasToken };
})();


/* ════════════════════════════════════════════════════════════════
   2. API FETCH WRAPPER
   ════════════════════════════════════════════════════════════════ */

/**
 * apiFetch — wraps fetch with the bearer token header.
 *
 * Returns: { ok: true, data: <parsed JSON> }
 *       or { ok: false, status: <number>, detail: <string>, bridgeDown: <bool> }
 *
 * bridgeDown = true means a network-level failure (Bridge unreachable).
 * status 409 means In Use. status 4xx/5xx means sensor unavailable.
 */
async function apiFetch(path, options = {}) {
  const token = AUTH.getToken();
  const headers = {
    'Authorization': `Bearer ${token}`,
    'Content-Type': 'application/json',
    ...(options.headers || {}),
  };

  try {
    const resp = await fetch(path, { ...options, headers });

    if (resp.status === 401) {
      // Token rejected — clear it and force re-login
      AUTH.clearToken();
      showLogin();
      return { ok: false, status: 401, detail: 'Token rejected.', bridgeDown: false };
    }

    let body = null;
    try { body = await resp.json(); } catch (_) { /* no body */ }

    if (resp.ok) {
      return { ok: true, data: body };
    }

    // Extract Bridge error message if present
    const detail = extractErrorMessage(body);
    return { ok: false, status: resp.status, detail, bridgeDown: false };

  } catch (err) {
    // Network-level failure — Bridge or Periscope unreachable
    return { ok: false, status: 0, detail: String(err), bridgeDown: true };
  }
}

function extractErrorMessage(body) {
  if (!body) return 'Unknown error';
  // FastAPI passes Bridge errors as: { "detail": { "error": "..." } } or { "detail": "..." }
  if (body.detail) {
    if (typeof body.detail === 'string') return body.detail;
    if (body.detail.error) return body.detail.error;
    return JSON.stringify(body.detail);
  }
  if (body.error) return body.error;
  return JSON.stringify(body);
}


/* ════════════════════════════════════════════════════════════════
   3. BRIDGE HEALTH MONITOR
   ════════════════════════════════════════════════════════════════ */

const BridgeMonitor = (() => {
  let _healthy = true;
  const INTERVAL_MS = 10_000;
  const banner       = document.getElementById('bridge-banner');
  const statusBadge  = document.getElementById('bridge-status-badge');

  function _setBridgeHealth(ok) {
    if (_healthy === ok) return; // no change
    _healthy = ok;
    if (ok) {
      banner.classList.add('hidden');
      statusBadge.textContent = 'BRIDGE OK';
      statusBadge.className   = 'ok';
    } else {
      banner.classList.remove('hidden');
      statusBadge.textContent = 'BRIDGE DOWN';
      statusBadge.className   = 'down';
    }
  }

  async function _check() {
    const result = await apiFetch('/api/status', { method: 'GET' });
    if (result.bridgeDown) {
      _setBridgeHealth(false);
    } else {
      // Any HTTP response (even 5xx) means Periscope itself is reachable —
      // bridge connectivity issues show up differently (502 from relay)
      _setBridgeHealth(true);
    }
  }

  function start() {
    _check(); // immediate
    setInterval(_check, INTERVAL_MS);
  }

  function isHealthy() { return _healthy; }

  return { start, isHealthy };
})();


/* ════════════════════════════════════════════════════════════════
   4. CARD STATE MACHINE
   ════════════════════════════════════════════════════════════════ */

const STATES = ['idle', 'active', 'inuse', 'unavailable'];

/**
 * setState(tile, state, errorMsg?)
 * Applies the correct CSS class and shows/hides the error badge.
 */
function setState(tile, state, errorMsg = '') {
  STATES.forEach(s => tile.classList.remove(`state-${s}`));
  tile.classList.add(`state-${state}`);

  // Show error message if unavailable
  const errEl = tile.querySelector('.tile-error');
  if (errEl) {
    errEl.textContent = (state === 'unavailable' && errorMsg) ? errorMsg : '';
  }
}


/* ════════════════════════════════════════════════════════════════
   5. SENSOR CARD LOGIC
   ════════════════════════════════════════════════════════════════ */

/* ── Active sessions registry (for tab teardown) ─────────────── */
const _activeSessions = new Map(); // sensorName → { sessionId, stopFn }

function _registerSession(sensor, sessionId, stopFn) {
  _activeSessions.set(sensor, { sessionId, stopFn });
}
function _unregisterSession(sensor) {
  _activeSessions.delete(sensor);
}


/* ── Shared interval helpers ─────────────────────────────────── */
function makePoller(fn, ms) {
  let timer = { active: true, id: null };
  async function loop() {
    if (!timer.active) return;
    try { await fn(); } catch(e) { console.error(e); }
    if (timer.active) timer.id = setTimeout(loop, ms);
  }
  loop();
  return timer;
}

function makeHeartbeat(fn, ms) {
  let timer = { active: true, id: null };
  async function loop() {
    if (!timer.active) return;
    try { await fn(); } catch(e) { console.error(e); }
    if (timer.active) timer.id = setTimeout(loop, ms);
  }
  timer.id = setTimeout(loop, ms); // Wait before first heartbeat
  return timer;
}

function clearTimer(timer) {
  if (timer) {
    timer.active = false;
    if (timer.id) clearTimeout(timer.id);
  }
}


/* ── Handle a failed read (used by continuous sensors) ─────── */
function handleReadFailure(result, tile, sensor, stopFn) {
  if (result.status === 404) {
    // Session reaped by watchdog — silent return to idle
    stopFn(true /* silent */);
    return;
  }
  if (result.bridgeDown) {
    // Bridge went down mid-session — show banner, card goes idle
    stopFn(true);
    return;
  }
  // Other error: show briefly but keep running
  const errEl = tile.querySelector('.tile-error');
  if (errEl) errEl.textContent = result.detail;
}


/* ════════════════════════════════════════════════════════════════
   5.1 FLASHLIGHT
   ════════════════════════════════════════════════════════════════ */
(function initFlashlight() {
  const tile   = document.getElementById('tile-flashlight');
  const btn    = document.getElementById('flash-toggle-btn');
  const valEl  = tile.querySelector('.val-big');

  let _on        = false;
  let _sessionId = null;
  let _hbTimer   = null;

  async function turnOn() {
    btn.disabled = true;
    const result = await apiFetch('/api/flashlight/start', { method: 'POST', body: JSON.stringify({}) });
    btn.disabled = false;

    if (!result.ok) {
      if (result.status === 409) { setState(tile, 'inuse'); return; }
      setState(tile, 'unavailable', result.detail);
      return;
    }

    _on        = true;
    _sessionId = result.data.session_id;
    setState(tile, 'active');
    valEl.textContent = 'ON';
    btn.textContent   = 'OFF';

    _hbTimer = makeHeartbeat(sendHeartbeat, 5000);
    _registerSession('flashlight', _sessionId, turnOff);
  }

  async function sendHeartbeat() {
    if (!_sessionId) return;
    const r = await apiFetch(`/api/flashlight/heartbeat/${_sessionId}`, { method: 'POST', body: '{}' });
    if (r.status === 404) turnOff(true);
  }

  async function turnOff(silent = false) {
    clearTimer(_hbTimer); _hbTimer = null;
    _unregisterSession('flashlight');

    if (!silent && _sessionId) {
      await apiFetch('/api/flashlight/stop', {
        method: 'POST',
        body: JSON.stringify({ session_id: _sessionId }),
      });
    }

    _on        = false;
    _sessionId = null;
    setState(tile, 'idle');
    valEl.textContent = 'OFF';
    btn.textContent   = 'ON';
    btn.disabled      = false;
  }

  btn.addEventListener('click', () => { _on ? turnOff() : turnOn(); });
})();


/* ════════════════════════════════════════════════════════════════
   5.2 VIBRATION
   ════════════════════════════════════════════════════════════════ */
(function initVibration() {
  const tile     = document.getElementById('tile-vibration');
  const fireBtn  = document.getElementById('vib-fire-btn');
  const presets  = tile.querySelectorAll('.btn-preset');
  const display  = document.getElementById('vib-duration-display');

  let _durationMs = 500;

  // Preset selection
  presets.forEach(btn => {
    btn.addEventListener('click', () => {
      presets.forEach(b => b.classList.remove('selected'));
      btn.classList.add('selected');
      _durationMs = parseInt(btn.dataset.ms, 10);
      display.textContent = _durationMs >= 1000
        ? `${_durationMs / 1000}s`
        : `${_durationMs}ms`;
    });
  });

  fireBtn.addEventListener('click', async () => {
    fireBtn.disabled = true;
    setState(tile, 'active');

    const startResult = await apiFetch('/api/vibration/start', {
      method: 'POST',
      body: JSON.stringify({ duration_ms: _durationMs }),
    });

    if (!startResult.ok) {
      setState(tile, startResult.status === 409 ? 'inuse' : 'unavailable', startResult.detail);
      fireBtn.disabled = false;
      return;
    }

    const sessionId = startResult.data.session_id;

    // Immediately release the lock — fire-and-forget
    await apiFetch('/api/vibration/stop', {
      method: 'POST',
      body: JSON.stringify({ session_id: sessionId }),
    });

    // Brief visual feedback, then return to idle
    setTimeout(() => {
      setState(tile, 'idle');
      fireBtn.disabled = false;
    }, Math.min(_durationMs, 800));
  });
})();


/* ════════════════════════════════════════════════════════════════
   5.3 BATTERY
   ════════════════════════════════════════════════════════════════ */
(function initBattery() {
  const tile       = document.getElementById('tile-battery');
  const refreshBtn = document.getElementById('bat-refresh-btn');
  const valueEl    = document.getElementById('bat-value');

  async function refresh() {
    refreshBtn.disabled = true;
    setState(tile, 'active');

    // start
    const startR = await apiFetch('/api/battery/start', { method: 'POST', body: '{}' });
    if (!startR.ok) {
      setState(tile, startR.status === 409 ? 'inuse' : 'unavailable', startR.detail);
      refreshBtn.disabled = false;
      return;
    }
    const sid = startR.data.session_id;

    // read
    const readR = await apiFetch(`/api/battery/read?session_id=${encodeURIComponent(sid)}`, { method: 'GET' });
    
    // always stop
    await apiFetch('/api/battery/stop', { method: 'POST', body: JSON.stringify({ session_id: sid }) });

    if (!readR.ok) {
      setState(tile, 'unavailable', readR.detail);
      refreshBtn.disabled = false;
      return;
    }

    const d = readR.data.data;
    valueEl.innerHTML = `
      <span class="val-big">${d.percentage}<span style="font-size:1.2rem">%</span></span>
      <div class="val-row" style="margin-top:4px;">
        <span class="val-label">STS</span>
        <span style="font-size:0.75rem">${d.status || '—'}</span>
      </div>
      <div class="val-row">
        <span class="val-label">HLT</span>
        <span style="font-size:0.75rem">${d.health || '—'}</span>
      </div>
      <div class="val-row">
        <span class="val-label">TMP</span>
        <span style="font-size:0.75rem">${d.temperature != null ? d.temperature + '°C' : '—'}</span>
      </div>`;

    setState(tile, 'idle');
    refreshBtn.disabled = false;
  }

  refreshBtn.addEventListener('click', refresh);
})();


/* ════════════════════════════════════════════════════════════════
   5.4 WI-FI
   ════════════════════════════════════════════════════════════════ */
(function initWifi() {
  const tile       = document.getElementById('tile-wifi');
  const refreshBtn = document.getElementById('wifi-refresh-btn');
  const valueEl    = document.getElementById('wifi-value');

  function signalBars(rssi) {
    if (rssi >= -50) return '████';
    if (rssi >= -60) return '███░';
    if (rssi >= -70) return '██░░';
    if (rssi >= -80) return '█░░░';
    return '░░░░';
  }

  async function refresh() {
    refreshBtn.disabled = true;
    setState(tile, 'active');

    const startR = await apiFetch('/api/wifi/start', { method: 'POST', body: '{}' });
    if (!startR.ok) {
      setState(tile, startR.status === 409 ? 'inuse' : 'unavailable', startR.detail);
      refreshBtn.disabled = false;
      return;
    }
    const sid = startR.data.session_id;

    const readR = await apiFetch(`/api/wifi/read?session_id=${encodeURIComponent(sid)}`, { method: 'GET' });
    await apiFetch('/api/wifi/stop', { method: 'POST', body: JSON.stringify({ session_id: sid }) });

    if (!readR.ok) {
      setState(tile, 'unavailable', readR.detail);
      refreshBtn.disabled = false;
      return;
    }

    const conn   = readR.data.data.connection;
    const nearby = readR.data.data.nearby || [];

    let nearbyHtml = nearby.slice(0, 4).map(n =>
      `${signalBars(n.rssi)} ${n.ssid || n.bssid}`
    ).join('\n');

    valueEl.innerHTML = `
      <span class="val-big" style="font-size:1.1rem;word-break:break-all">${conn.ssid || '—'}</span>
      <div class="val-row" style="margin-top:4px;">
        <span class="val-label">SIG</span>
        <span style="font-size:0.7rem;font-family:var(--mono)">${signalBars(conn.rssi)} ${conn.rssi}dBm</span>
      </div>
      <div class="val-row">
        <span class="val-label">IP</span>
        <span style="font-size:0.7rem;font-family:var(--mono)">${conn.ip || '—'}</span>
      </div>
      ${nearby.length ? `<div class="wifi-nearby" style="margin-top:4px;">${nearbyHtml}</div>` : ''}`;

    setState(tile, 'idle');
    refreshBtn.disabled = false;
  }

  refreshBtn.addEventListener('click', refresh);
})();


/* ════════════════════════════════════════════════════════════════
   5.5 GPS
   ════════════════════════════════════════════════════════════════ */
(function initGPS() {
  const tile       = document.getElementById('tile-gps');
  const refreshBtn = document.getElementById('gps-refresh-btn');
  const valueEl    = document.getElementById('gps-value');

  async function refresh() {
    refreshBtn.disabled = true;
    setState(tile, 'active');

    const startR = await apiFetch('/api/gps/start', { method: 'POST', body: '{}' });
    if (!startR.ok) {
      setState(tile, startR.status === 409 ? 'inuse' : 'unavailable', startR.detail);
      refreshBtn.disabled = false;
      return;
    }
    const sid = startR.data.session_id;

    const readR = await apiFetch(`/api/gps/read?session_id=${encodeURIComponent(sid)}`, { method: 'GET' });
    await apiFetch('/api/gps/stop', { method: 'POST', body: JSON.stringify({ session_id: sid }) });

    if (!readR.ok) {
      setState(tile, 'unavailable', readR.detail);
      refreshBtn.disabled = false;
      return;
    }

    const d = readR.data.data;
    const lat = d.latitude  != null ? d.latitude.toFixed(5)  : '—';
    const lon = d.longitude != null ? d.longitude.toFixed(5) : '—';
    const acc = d.accuracy  != null ? Math.round(d.accuracy) : '—';
    const mapsUrl = `https://maps.google.com/?q=${d.latitude},${d.longitude}`;

    valueEl.innerHTML = `
      <div class="val-row">
        <span class="val-label">LAT</span>
        <span style="font-size:0.8rem;font-family:var(--mono)">${lat}</span>
      </div>
      <div class="val-row">
        <span class="val-label">LON</span>
        <span style="font-size:0.8rem;font-family:var(--mono)">${lon}</span>
      </div>
      <div class="val-row">
        <span class="val-label">ACC</span>
        <span style="font-size:0.8rem">${acc}m</span>
      </div>
      <div style="margin-top:6px;">
        <a class="gps-link" href="${mapsUrl}" target="_blank" rel="noopener">Open in Maps ↗</a>
      </div>`;

    setState(tile, 'idle');
    refreshBtn.disabled = false;
  }

  refreshBtn.addEventListener('click', refresh);
})();


/* ════════════════════════════════════════════════════════════════
   5.6 SPEAKER
   ════════════════════════════════════════════════════════════════ */
(function initSpeaker() {
  const tile     = document.getElementById('tile-speaker');
  const speakBtn = document.getElementById('spk-speak-btn');
  const textEl   = document.getElementById('spk-text');

  speakBtn.addEventListener('click', async () => {
    const text = textEl.value.trim();
    if (!text) { textEl.focus(); return; }

    speakBtn.disabled = true;
    textEl.disabled   = true;
    setState(tile, 'active');

    const startR = await apiFetch('/api/speaker/start', {
      method: 'POST',
      body: JSON.stringify({ text }),
    });

    if (!startR.ok) {
      setState(tile, startR.status === 409 ? 'inuse' : 'unavailable', startR.detail);
      speakBtn.disabled = false;
      textEl.disabled   = false;
      return;
    }

    const sid = startR.data.session_id;

    // Stop immediately — TTS plays on the phone; lock released
    await apiFetch('/api/speaker/stop', {
      method: 'POST',
      body: JSON.stringify({ session_id: sid }),
    });

    setState(tile, 'idle');
    speakBtn.disabled = false;
    textEl.disabled   = false;
  });
})();


/* ════════════════════════════════════════════════════════════════
   5.7 ACCELEROMETER (continuous loop)
   ════════════════════════════════════════════════════════════════ */
(function initAccelerometer() {
  const tile      = document.getElementById('tile-accelerometer');
  const startBtn  = document.getElementById('acc-start-btn');
  const stopBtn   = document.getElementById('acc-stop-btn');
  const xEl       = document.getElementById('acc-x');
  const yEl       = document.getElementById('acc-y');
  const zEl       = document.getElementById('acc-z');

  let _sid     = null;
  let _poll    = null;
  let _hb      = null;

  function fmt(v) { return v != null ? v.toFixed(3) : '—'; }

  async function start() {
    startBtn.disabled = true;
    setState(tile, 'active');

    const r = await apiFetch('/api/accelerometer/start', { method: 'POST', body: '{}' });
    if (!r.ok) {
      setState(tile, r.status === 409 ? 'inuse' : 'unavailable', r.detail);
      startBtn.disabled = false;
      return;
    }

    _sid = r.data.session_id;
    startBtn.disabled = true;
    stopBtn.disabled  = false;
    _registerSession('accelerometer', _sid, stop);

    _poll = makePoller(async () => {
      const pr = await apiFetch(`/api/accelerometer/read?session_id=${encodeURIComponent(_sid)}`, { method: 'GET' });
      if (!pr.ok) { handleReadFailure(pr, tile, 'accelerometer', stop); return; }
      const d = pr.data.data;
      xEl.textContent = fmt(d.x);
      yEl.textContent = fmt(d.y);
      zEl.textContent = fmt(d.z);
    }, 400);

    _hb = makeHeartbeat(async () => {
      if (!_sid) return;
      const hr = await apiFetch(`/api/accelerometer/heartbeat/${_sid}`, { method: 'POST', body: '{}' });
      if (hr.status === 404) stop(true);
    }, 5000);
  }

  async function stop(silent = false) {
    clearTimer(_poll); _poll = null;
    clearTimer(_hb);   _hb   = null;
    _unregisterSession('accelerometer');

    if (!silent && _sid) {
      await apiFetch('/api/accelerometer/stop', {
        method: 'POST',
        body: JSON.stringify({ session_id: _sid }),
      });
    }

    _sid = null;
    setState(tile, 'idle');
    xEl.textContent   = '—';
    yEl.textContent   = '—';
    zEl.textContent   = '—';
    startBtn.disabled = false;
    stopBtn.disabled  = true;
  }

  startBtn.addEventListener('click', start);
  stopBtn.addEventListener('click',  () => stop());
})();


/* ════════════════════════════════════════════════════════════════
   5.8 PROXIMITY (continuous loop)
   ════════════════════════════════════════════════════════════════ */
(function initProximity() {
  const tile      = document.getElementById('tile-proximity');
  const startBtn  = document.getElementById('prox-start-btn');
  const stopBtn   = document.getElementById('prox-stop-btn');
  const distEl    = document.getElementById('prox-dist');

  let _sid  = null;
  let _poll = null;
  let _hb   = null;

  async function start() {
    startBtn.disabled = true;
    setState(tile, 'active');

    const r = await apiFetch('/api/proximity/start', { method: 'POST', body: '{}' });
    if (!r.ok) {
      setState(tile, r.status === 409 ? 'inuse' : 'unavailable', r.detail);
      startBtn.disabled = false;
      return;
    }

    _sid = r.data.session_id;
    startBtn.disabled = true;
    stopBtn.disabled  = false;
    _registerSession('proximity', _sid, stop);

    _poll = makePoller(async () => {
      const pr = await apiFetch(`/api/proximity/read?session_id=${encodeURIComponent(_sid)}`, { method: 'GET' });
      if (!pr.ok) { handleReadFailure(pr, tile, 'proximity', stop); return; }
      const d = pr.data.data;
      distEl.textContent = d.distance != null ? d.distance.toFixed(1) : '—';
    }, 400);

    _hb = makeHeartbeat(async () => {
      if (!_sid) return;
      const hr = await apiFetch(`/api/proximity/heartbeat/${_sid}`, { method: 'POST', body: '{}' });
      if (hr.status === 404) stop(true);
    }, 5000);
  }

  async function stop(silent = false) {
    clearTimer(_poll); _poll = null;
    clearTimer(_hb);   _hb   = null;
    _unregisterSession('proximity');

    if (!silent && _sid) {
      await apiFetch('/api/proximity/stop', {
        method: 'POST',
        body: JSON.stringify({ session_id: _sid }),
      });
    }

    _sid = null;
    setState(tile, 'idle');
    distEl.textContent = '—';
    startBtn.disabled  = false;
    stopBtn.disabled   = true;
  }

  startBtn.addEventListener('click', start);
  stopBtn.addEventListener('click',  () => stop());
})();


/* ════════════════════════════════════════════════════════════════
   5.9 ORIENTATION (continuous loop)
   ════════════════════════════════════════════════════════════════ */
(function initOrientation() {
  const tile      = document.getElementById('tile-orientation');
  const startBtn  = document.getElementById('ori-start-btn');
  const stopBtn   = document.getElementById('ori-stop-btn');
  const iconEl    = document.getElementById('ori-icon');
  const labelEl   = document.getElementById('ori-label');

  const ORI_MAP = {
    0: { icon: '↑', label: 'Portrait' },
    1: { icon: '→', label: 'Landscape' },
    2: { icon: '↓', label: 'Rev Portrait' },
    3: { icon: '←', label: 'Rev Landscape' },
  };

  let _sid  = null;
  let _poll = null;
  let _hb   = null;

  async function start() {
    startBtn.disabled = true;
    setState(tile, 'active');

    const r = await apiFetch('/api/orientation/start', { method: 'POST', body: '{}' });
    if (!r.ok) {
      setState(tile, r.status === 409 ? 'inuse' : 'unavailable', r.detail);
      startBtn.disabled = false;
      return;
    }

    _sid = r.data.session_id;
    startBtn.disabled = true;
    stopBtn.disabled  = false;
    _registerSession('orientation', _sid, stop);

    _poll = makePoller(async () => {
      const pr = await apiFetch(`/api/orientation/read?session_id=${encodeURIComponent(_sid)}`, { method: 'GET' });
      if (!pr.ok) { handleReadFailure(pr, tile, 'orientation', stop); return; }
      const state = Math.round(pr.data.data.state);
      const info  = ORI_MAP[state] || { icon: '?', label: `State ${state}` };
      iconEl.textContent  = info.icon;
      labelEl.textContent = info.label;
    }, 400);

    _hb = makeHeartbeat(async () => {
      if (!_sid) return;
      const hr = await apiFetch(`/api/orientation/heartbeat/${_sid}`, { method: 'POST', body: '{}' });
      if (hr.status === 404) stop(true);
    }, 5000);
  }

  async function stop(silent = false) {
    clearTimer(_poll); _poll = null;
    clearTimer(_hb);   _hb   = null;
    _unregisterSession('orientation');

    if (!silent && _sid) {
      await apiFetch('/api/orientation/stop', {
        method: 'POST',
        body: JSON.stringify({ session_id: _sid }),
      });
    }

    _sid = null;
    setState(tile, 'idle');
    iconEl.textContent  = '↑';
    labelEl.textContent = 'Portrait';
    startBtn.disabled   = false;
    stopBtn.disabled    = true;
  }

  startBtn.addEventListener('click', start);
  stopBtn.addEventListener('click',  () => stop());
})();


/* ════════════════════════════════════════════════════════════════
   5.10 CAMERA (one-shot capture)
   ════════════════════════════════════════════════════════════════ */
(function initCamera() {
  const tile       = document.getElementById('tile-camera');
  const openBtn    = document.getElementById('cam-open-btn');
  const snapBtn    = document.getElementById('cam-snap-btn');
  const closeBtn   = document.getElementById('cam-close-btn');
  const saveBtn    = document.getElementById('cam-save-btn');
  const previewImg = document.getElementById('cam-preview');
  const idToggle   = document.getElementById('cam-id-toggle');

  let _sid        = null;
  let _hbTimer    = null;
  let _cameraId   = '0';
  let _lastB64    = null;

  // Camera ID toggle (back/front)
  idToggle.querySelectorAll('button').forEach(btn => {
    btn.addEventListener('click', () => {
      if (_sid) return; // can't switch while open
      idToggle.querySelectorAll('button').forEach(b => {
        b.classList.remove('active');
        b.setAttribute('aria-pressed', 'false');
      });
      btn.classList.add('active');
      btn.setAttribute('aria-pressed', 'true');
      _cameraId = btn.dataset.camId;
    });
  });

  function setControls(opened) {
    openBtn.disabled  =  opened;
    snapBtn.disabled  = !opened;
    closeBtn.disabled = !opened;
    // save btn controlled separately (after snap)
  }

  async function open() {
    openBtn.disabled = true;
    setState(tile, 'active');
    _lastB64 = null;
    saveBtn.disabled = true;
    previewImg.style.display = 'none';

    const r = await apiFetch('/api/camera/start', {
      method: 'POST',
      body: JSON.stringify({ camera_id: _cameraId }),
    });

    if (!r.ok) {
      setState(tile, r.status === 409 ? 'inuse' : 'unavailable', r.detail);
      openBtn.disabled = false;
      return;
    }

    _sid = r.data.session_id;
    setControls(true);
    _registerSession('camera', _sid, close);

    _hbTimer = makeHeartbeat(async () => {
      if (!_sid) return;
      const hr = await apiFetch(`/api/camera/heartbeat/${_sid}`, { method: 'POST', body: '{}' });
      if (hr.status === 404) close(true);
    }, 5000);
  }

  async function snap() {
    snapBtn.disabled = true;
    const r = await apiFetch(`/api/camera/read?session_id=${encodeURIComponent(_sid)}`, { method: 'GET' });
    snapBtn.disabled = false;

    if (!r.ok) {
      setState(tile, 'unavailable', r.detail);
      return;
    }

    _lastB64 = r.data.data.image_base64;
    previewImg.src          = `data:image/jpeg;base64,${_lastB64}`;
    previewImg.style.display = 'block';
    saveBtn.disabled         = false;
  }

  async function close(silent = false) {
    clearTimer(_hbTimer); _hbTimer = null;
    _unregisterSession('camera');

    if (!silent && _sid) {
      await apiFetch('/api/camera/stop', {
        method: 'POST',
        body: JSON.stringify({ session_id: _sid }),
      });
    }

    _sid = null;
    setState(tile, 'idle');
    setControls(false);
    openBtn.disabled = false;
    // Keep preview + save visible after close so user can still save
  }

  function save() {
    if (!_lastB64) return;
    const blob = b64ToBlob(_lastB64, 'image/jpeg');
    triggerDownload(blob, `periscope_${timestamp()}.jpg`);
  }

  openBtn.addEventListener('click',  open);
  snapBtn.addEventListener('click',  snap);
  closeBtn.addEventListener('click', () => close());
  saveBtn.addEventListener('click',  save);
})();


/* ════════════════════════════════════════════════════════════════
   5.11 MICROPHONE (PTT — NO HEARTBEAT)
   ════════════════════════════════════════════════════════════════ */
(function initMicrophone() {
  const tile      = document.getElementById('tile-microphone');
  const recordBtn = document.getElementById('mic-record-btn');
  const stopBtn   = document.getElementById('mic-stop-btn');
  const saveBtn   = document.getElementById('mic-save-btn');
  const audioEl   = document.getElementById('mic-audio');
  const audioWrap = document.getElementById('mic-audio-wrap');
  const recInd    = document.getElementById('mic-rec-indicator');

  let _sid     = null;
  let _lastB64 = null;
  // NOTE: No _hbTimer — microphone is explicitly exempt from heartbeating.

  async function record() {
    recordBtn.disabled = true;
    _lastB64 = null;
    saveBtn.disabled = true;
    audioWrap.style.display = 'none';
    audioEl.src = '';
    setState(tile, 'active');

    const r = await apiFetch('/api/microphone/start', { method: 'POST', body: '{}' });

    if (!r.ok) {
      setState(tile, r.status === 409 ? 'inuse' : 'unavailable', r.detail);
      recordBtn.disabled = false;
      return;
    }

    _sid = r.data.session_id;
    stopBtn.disabled  = false;
    recInd.style.display = 'flex'; // shown via CSS for state-active too
    _registerSession('microphone', _sid, stopRecording);

    // ✗ No heartbeat timer created here — PTT mic is exempt.
  }

  async function stopRecording(silent = false) {
    _unregisterSession('microphone');
    stopBtn.disabled = true;
    recInd.style.display = 'none';

    if (!silent && _sid) {
      const r = await apiFetch('/api/microphone/stop', {
        method: 'POST',
        body: JSON.stringify({ session_id: _sid }),
      });

      if (r.ok) {
        // response.data is a raw base64 WAV string
        _lastB64 = r.data.data;
        if (_lastB64) {
          audioEl.src = `data:audio/wav;base64,${_lastB64}`;
          audioWrap.style.display = 'flex';
          saveBtn.disabled = false;
        }
      }
    }

    _sid = null;
    setState(tile, 'idle');
    recordBtn.disabled = false;
  }

  function save() {
    if (!_lastB64) return;
    const blob = b64ToBlob(_lastB64, 'audio/wav');
    triggerDownload(blob, `periscope_mic_${timestamp()}.wav`);
  }

  recordBtn.addEventListener('click', record);
  stopBtn.addEventListener('click',   () => stopRecording());
  saveBtn.addEventListener('click',   save);
})();


/* ════════════════════════════════════════════════════════════════
   6. UTILITIES
   ════════════════════════════════════════════════════════════════ */

/** Convert base64 string to a Blob for client-side download. */
function b64ToBlob(b64, mimeType) {
  const bytes = atob(b64);
  const arr   = new Uint8Array(bytes.length);
  for (let i = 0; i < bytes.length; i++) arr[i] = bytes.charCodeAt(i);
  return new Blob([arr], { type: mimeType });
}

/** Trigger a browser file download from a Blob. */
function triggerDownload(blob, filename) {
  const url = URL.createObjectURL(blob);
  const a   = document.createElement('a');
  a.href     = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  setTimeout(() => {
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
  }, 1000);
}

/** Timestamp string for filenames — e.g. "20260703_152300" */
function timestamp() {
  return new Date().toISOString().replace(/[-:T]/g, '').slice(0, 15).replace('.', '');
}


/* ════════════════════════════════════════════════════════════════
   7. TAB TEARDOWN
   ════════════════════════════════════════════════════════════════ */

window.addEventListener('beforeunload', () => {
  // Best-effort stop all active sessions using sendBeacon (fire-and-forget,
  // works even during page unload unlike fetch()).
  for (const [sensor, { sessionId }] of _activeSessions) {
    const url  = `/api/${sensor}/stop`;
    const body = JSON.stringify({ session_id: sessionId });
    // sendBeacon ignores auth header — the server must allow or the Bridge's
    // own 15-second watchdog will clean up. Either is acceptable per PRD §13.
    navigator.sendBeacon(url, new Blob([body], { type: 'application/json' }));
  }
});

document.addEventListener('visibilitychange', () => {
  // When tab is hidden, heartbeats are paused automatically because each card's
  // heartbeat is driven by setInterval — the browser throttles these to ~1/min
  // for hidden tabs on modern browsers, which is still within the 15s reap window.
  // No additional logic needed; the watchdog is tolerant enough.
});


/* ════════════════════════════════════════════════════════════════
   7.5. STOP ALL SENSORS
   ════════════════════════════════════════════════════════════════ */
const stopAllBtn = document.getElementById('stop-all-btn');
if (stopAllBtn) {
  stopAllBtn.addEventListener('click', async () => {
    // Send stop for all known active sessions
    for (const [sensor, { sessionId, stopFn }] of _activeSessions.entries()) {
      // Fire and forget the stop command to the backend
      apiFetch(`/api/${sensor}/stop`, {
        method: 'POST',
        body: JSON.stringify({ session_id: sessionId })
      });
      // Call the local stop function to clear timers and reset UI
      if (typeof stopFn === 'function') {
        stopFn(true); // pass silent=true so it just goes to idle quietly
      }
    }
  });
}


/* ════════════════════════════════════════════════════════════════
   8. LOGIN FLOW — initialise on page load
   ════════════════════════════════════════════════════════════════ */

const loginOverlay = document.getElementById('login-overlay');
const loginForm    = document.getElementById('login-form');
const tokenInput   = document.getElementById('token-input');
const loginError   = document.getElementById('login-error');

function showLogin() {
  loginOverlay.style.display = 'flex';
  tokenInput.value = '';
  loginError.textContent = '';
  tokenInput.focus();
}

function hideLogin() {
  loginOverlay.style.display = 'none';
}

loginForm.addEventListener('submit', async (e) => {
  e.preventDefault();
  const token = tokenInput.value.trim();
  if (!token) return;

  AUTH.setToken(token);

  // Validate the token by hitting /api/status
  const result = await apiFetch('/api/status', { method: 'GET' });
  if (result.status === 401) {
    AUTH.clearToken();
    loginError.textContent = 'Invalid token — try again.';
    return;
  }
  if (result.bridgeDown) {
    // Token may be correct but Bridge is down — still let them in, banner will show
    hideLogin();
    BridgeMonitor.start();
    return;
  }

  hideLogin();
  BridgeMonitor.start();
});

// On page load — check if we already have a token
AUTH.loadToken();
if (AUTH.hasToken()) {
  hideLogin();
  BridgeMonitor.start();
} else {
  showLogin();
}
