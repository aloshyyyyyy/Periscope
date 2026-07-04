"""
relay/speaker.py — Speaker (TTS) relay.

Speaker is a text-to-speech actuator.
The 'text' field is included in start() body; the Bridge plays TTS audio
on the phone. stop() must be called explicitly to release the lock.
No heartbeat route exposed — the TTS play is brief enough that the
browser calls stop immediately once it receives start confirmation.
"""

from fastapi import APIRouter, Depends
from auth import verify_token
from relay.bridge_client import bridge_get, bridge_post

router = APIRouter(prefix="/api/speaker", tags=["speaker"])

_SENSOR = "speaker"


@router.post("/start")
async def start(body: dict, _: None = Depends(verify_token)):
    """
    Expected body from browser:
    { "text": "Hello from J7 Hub!" }
    """
    return await bridge_post(
        f"/sensor/{_SENSOR}/start",
        {"consumer_app": "periscope", "text": body.get("text", "")},
    )


@router.get("/read")
async def read(session_id: str, _: None = Depends(verify_token)):
    # Returns null — included for protocol completeness
    return await bridge_get(f"/sensor/{_SENSOR}/read", params={"session_id": session_id})


@router.post("/stop")
async def stop(body: dict, _: None = Depends(verify_token)):
    return await bridge_post(f"/sensor/{_SENSOR}/stop", body)

# No /heartbeat route — speaker sessions are expected to be short-lived
