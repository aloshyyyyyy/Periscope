"""
relay/battery.py — Battery relay.

Battery is a one-shot status read. start() is effectively a no-op
(acquires lock); read() returns the full battery payload.
No heartbeat route — the session is start→read→stop in one quick sequence.
"""

from fastapi import APIRouter, Depends
from auth import verify_token
from relay.bridge_client import bridge_get, bridge_post

router = APIRouter(prefix="/api/battery", tags=["battery"])

_SENSOR = "battery"


@router.post("/start")
async def start(_: None = Depends(verify_token)):
    return await bridge_post(f"/sensor/{_SENSOR}/start", {"consumer_app": "periscope"})


@router.get("/read")
async def read(session_id: str, _: None = Depends(verify_token)):
    return await bridge_get(f"/sensor/{_SENSOR}/read", params={"session_id": session_id})


@router.post("/stop")
async def stop(body: dict, _: None = Depends(verify_token)):
    return await bridge_post(f"/sensor/{_SENSOR}/stop", body)

# No /heartbeat — one-shot read, session closed immediately after
