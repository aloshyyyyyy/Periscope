"""
relay/vibration.py — Vibration relay.

Vibration is a one-shot fire-and-forget actuator.
The duration_ms is passed in the start body; the bridge fires the vibration
and the lock is released immediately by the browser calling stop right after.
No heartbeat route is exposed — session is intentionally short-lived.
"""

from fastapi import APIRouter, Depends
from auth import verify_token
from relay.bridge_client import bridge_get, bridge_post

router = APIRouter(prefix="/api/vibration", tags=["vibration"])

_SENSOR = "vibration"


@router.post("/start")
async def start(body: dict, _: None = Depends(verify_token)):
    """
    Expected body from browser:
    { "duration_ms": 500 | 1000 | 2000 | <custom int> }
    """
    return await bridge_post(
        f"/sensor/{_SENSOR}/start",
        {"consumer_app": "periscope", "duration_ms": body.get("duration_ms", 500)},
    )


@router.get("/read")
async def read(session_id: str, _: None = Depends(verify_token)):
    # Returns null — included for protocol completeness
    return await bridge_get(f"/sensor/{_SENSOR}/read", params={"session_id": session_id})


@router.post("/stop")
async def stop(body: dict, _: None = Depends(verify_token)):
    return await bridge_post(f"/sensor/{_SENSOR}/stop", body)

# No /heartbeat route — vibration sessions are fire-and-forget
