"""
relay/gps.py — GPS / Location relay.

GPS is a one-shot location read. start() is effectively a no-op that
acquires the lock; read() triggers a location fix and returns coordinates.
No heartbeat — session is start→read→stop.
"""

from fastapi import APIRouter, Depends
from auth import verify_token
from relay.bridge_client import bridge_get, bridge_post

router = APIRouter(prefix="/api/gps", tags=["gps"])

_SENSOR = "gps"


@router.post("/start")
async def start(_: None = Depends(verify_token)):
    return await bridge_post(f"/sensor/{_SENSOR}/start", {"consumer_app": "periscope"})


@router.get("/read")
async def read(session_id: str, _: None = Depends(verify_token)):
    return await bridge_get(f"/sensor/{_SENSOR}/read", params={"session_id": session_id})


@router.post("/stop")
async def stop(body: dict, _: None = Depends(verify_token)):
    return await bridge_post(f"/sensor/{_SENSOR}/stop", body)

# No /heartbeat — one-shot read
