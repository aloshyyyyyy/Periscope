"""
relay/camera.py — Camera relay.

One-shot capture flow:
  start()  → acquires lock, stores config (camera_id)
  read()   → triggers capture, returns base64 JPEG in response.data.image_base64
  stop()   → releases lock

Heartbeat is required while the session is open (between start and stop),
since the user might take a while to decide whether to snap or close.
Camera ID: "0" = back-facing (default), "1" = front-facing.
"""

from fastapi import APIRouter, Depends
from auth import verify_token
from relay.bridge_client import bridge_get, bridge_post

router = APIRouter(prefix="/api/camera", tags=["camera"])

_SENSOR = "camera"


@router.post("/start")
async def start(body: dict, _: None = Depends(verify_token)):
    """
    Expected body from browser:
    { "camera_id": "0" }  (optional; defaults to back-facing)
    """
    camera_id = body.get("camera_id", "0")
    return await bridge_post(
        f"/sensor/{_SENSOR}/start",
        {"consumer_app": "periscope", "camera_id": camera_id},
    )


@router.get("/read")
async def read(session_id: str, _: None = Depends(verify_token)):
    """Triggers a capture. Response contains data.image_base64 (JPEG)."""
    return await bridge_get(f"/sensor/{_SENSOR}/read", params={"session_id": session_id})


@router.post("/stop")
async def stop(body: dict, _: None = Depends(verify_token)):
    return await bridge_post(f"/sensor/{_SENSOR}/stop", body)


@router.post("/heartbeat/{session_id}")
async def heartbeat(session_id: str, _: None = Depends(verify_token)):
    """Keep the camera session alive while the user decides to snap or close."""
    return await bridge_post(f"/heartbeat/{session_id}")
