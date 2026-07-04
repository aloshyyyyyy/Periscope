import os
import httpx
from fastapi import HTTPException

# On the phone (production): leave unset — defaults to co-located loopback.
# On Mac (local testing): set BRIDGE_URL=http://<phone-tailscale-ip>:7000
BRIDGE_BASE = os.environ.get("BRIDGE_URL", "http://127.0.0.1:7000")

_BRIDGE_SECRET = None  # lazy-loaded from env on first call

# Use a global client for connection pooling and better performance.
# 30-second timeout allows long-running commands (like TTS speaker) to finish
_client = httpx.AsyncClient(timeout=30.0)


def _get_bridge_headers() -> dict:
    global _BRIDGE_SECRET
    if _BRIDGE_SECRET is None:
        secret = os.environ.get("BRIDGE_SECRET", "")
        if not secret:
            raise HTTPException(
                status_code=500,
                detail="BRIDGE_SECRET is not configured on the server.",
            )
        _BRIDGE_SECRET = secret
    return {
        "X-Sensor-Bridge-Secret": _BRIDGE_SECRET,
        "Content-Type": "application/json",
    }


async def bridge_post(path: str, body: dict | None = None) -> dict:
    """
    POST to the Bridge. Passes Bridge error responses (4xx/5xx) through
    unchanged. Raises 502 only on a network-level failure (Bridge unreachable).
    """
    headers = _get_bridge_headers()
    try:
        resp = await _client.post(
            f"{BRIDGE_BASE}{path}",
            json=body or {},
            headers=headers,
        )
    except (httpx.ConnectError, httpx.TimeoutException, OSError) as exc:
        raise HTTPException(
            status_code=502,
            detail=f"Sensor Bridge is unreachable: {exc}",
        ) from exc

    # Pass Bridge's status code straight to the browser
    if not resp.is_success:
        raise HTTPException(status_code=resp.status_code, detail=resp.json())
    return resp.json()


async def bridge_get(path: str, params: dict | None = None) -> dict:
    """
    GET from the Bridge. Same error-handling contract as bridge_post.
    """
    headers = _get_bridge_headers()
    try:
        resp = await _client.get(
            f"{BRIDGE_BASE}{path}",
            params=params or {},
            headers=headers,
        )
    except (httpx.ConnectError, httpx.TimeoutException, OSError) as exc:
        raise HTTPException(
            status_code=502,
            detail=f"Sensor Bridge is unreachable: {exc}",
        ) from exc

    if not resp.is_success:
        raise HTTPException(status_code=resp.status_code, detail=resp.json())
    return resp.json()
