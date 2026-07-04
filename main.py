"""
main.py — Periscope FastAPI application entry point.

Serves the static frontend (index.html / style.css / app.js) and registers
all 11 sensor relay routers under /api/. Every relay route enforces bearer
token auth via the verify_token dependency in auth.py.

Run with:
    uvicorn main:app --host 0.0.0.0 --port 8001

Environment variables required:
    PERISCOPE_TOKEN  — bearer token that browsers must send
    BRIDGE_SECRET    — shared secret injected into every Bridge call
"""

import os

# Note: Create a .env file locally (do not commit it) by copying .env.example
def _load_env():
    if os.path.isfile(".env"):
        with open(".env") as f:
            for line in f:
                line = line.strip()
                if line and not line.startswith("#") and "=" in line:
                    k, v = line.split("=", 1)
                    os.environ.setdefault(k.strip(), v.strip())

_load_env()

from fastapi import Depends, FastAPI
from fastapi.responses import FileResponse
from fastapi.staticfiles import StaticFiles

from auth import verify_token
from relay.bridge_client import bridge_get
from relay import (
    accelerometer,
    battery,
    camera,
    flashlight,
    gps,
    microphone,
    orientation,
    proximity,
    speaker,
    vibration,
    wifi,
)

app = FastAPI(title="Periscope", docs_url=None, redoc_url=None)

# ------------------------------------------------------------------
# Static files (CSS, JS) — served without auth so the browser can
# load them after the page is returned. The index.html itself handles
# prompting for the bearer token before any API call is made.
# ------------------------------------------------------------------
app.mount("/static", StaticFiles(directory="static"), name="static")


@app.get("/", include_in_schema=False)
async def serve_index():
    return FileResponse("static/index.html")


# ------------------------------------------------------------------
# API — status passthrough (used by Bridge health monitor in the JS)
# ------------------------------------------------------------------
@app.get("/api/status")
async def status(_: None = Depends(verify_token)):
    """Proxy GET /status from the Bridge — used by the page-level health check."""
    return await bridge_get("/status")


# ------------------------------------------------------------------
# Sensor relay routers
# ------------------------------------------------------------------
app.include_router(flashlight.router)
app.include_router(vibration.router)
app.include_router(speaker.router)
app.include_router(battery.router)
app.include_router(wifi.router)
app.include_router(gps.router)
app.include_router(accelerometer.router)
app.include_router(proximity.router)
app.include_router(orientation.router)
app.include_router(camera.router)
app.include_router(microphone.router)
