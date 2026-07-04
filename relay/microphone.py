"""
relay/microphone.py — Microphone (PTT) relay.

Push-To-Talk recording flow:
  start()  → begins continuous recording (returns session_id)
  stop()   → stops recording, returns base64-encoded audio in response.data
             (response.data is a raw base64 string, not a nested object)

IMPORTANT: No /heartbeat route is exposed here. The PTT microphone
is explicitly exempt from heartbeat requirements (requires_heartbeat=False
on the Bridge side). Periscope enforces this at the relay level — the
browser cannot accidentally keep a mic session alive via heartbeat.

The audio format returned is WAV (termux-microphone-record default).
"""

from fastapi import APIRouter, Depends
from auth import verify_token
from relay.bridge_client import bridge_get, bridge_post

router = APIRouter(prefix="/api/microphone", tags=["microphone"])

_SENSOR = "microphone"


@router.post("/start")
async def start(_: None = Depends(verify_token)):
    return await bridge_post(f"/sensor/{_SENSOR}/start", {"consumer_app": "periscope"})


@router.get("/read")
async def read(session_id: str, _: None = Depends(verify_token)):
    # For microphone, read() is not typically polled — but included for completeness
    return await bridge_get(f"/sensor/{_SENSOR}/read", params={"session_id": session_id})


@router.post("/stop")
async def stop(body: dict, _: None = Depends(verify_token)):
    """
    Stops recording. Response: { "status": "stopped", "data": "<base64_wav>" }
    The browser decodes response.data directly as base64 audio.
    """
    return await bridge_post(f"/sensor/{_SENSOR}/stop", body)

# NO /heartbeat route — PTT mic is exempt from heartbeat by Bridge design.
# This is intentional and must not be added.
