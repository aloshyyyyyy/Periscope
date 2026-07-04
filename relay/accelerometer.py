"""
relay/accelerometer.py — Accelerometer relay.

Continuous loop sensor. The browser polls read() every 400ms and sends
a heartbeat to /heartbeat/{session_id} every 5 seconds while active.
"""

from fastapi import APIRouter, Depends
from auth import verify_token
from relay.bridge_client import bridge_get, bridge_post

router = APIRouter(prefix="/api/accelerometer", tags=["accelerometer"])

_SENSOR = "accelerometer"


@router.post("/start")
async def start(_: None = Depends(verify_token)):
    return await bridge_post(f"/sensor/{_SENSOR}/start", {"consumer_app": "periscope"})


@router.get("/read")
async def read(session_id: str, _: None = Depends(verify_token)):
    return await bridge_get(f"/sensor/{_SENSOR}/read", params={"session_id": session_id})


@router.post("/stop")
async def stop(body: dict, _: None = Depends(verify_token)):
    return await bridge_post(f"/sensor/{_SENSOR}/stop", body)


@router.post("/heartbeat/{session_id}")
async def heartbeat(session_id: str, _: None = Depends(verify_token)):
    return await bridge_post(f"/heartbeat/{session_id}")
