# J7 Hub — Sensor Bridge API Integration Handover Guide

This document serves as the complete integration guide for the J7 Hub frontend coding agent. It details the architecture, global constraints, security headers, session lifecycle, and exact schemas for all 11 hardware sensors exposed by the Sensor Bridge.

---

## 1. System & Security Architecture

The Sensor Bridge is a dependency-free, standard-library-only Python service running natively in the phone's Termux host layer.

* **Base URL**: `http://127.0.0.1:7000`
* **Network Binding**: Bound strictly to `127.0.0.1` (localhost). It is not exposed to external interfaces (even over Tailscale). All frontend or middleware clients (e.g. Periscope running inside the Debian proot container) communicate via loopback sharing.
* **Authentication**: Requires a shared secret on every request. You can provide this in one of two ways:
  1. Standard Bearer Authorization header: `Authorization: Bearer <SHARED_SECRET>`
  2. Custom secret header: `X-Sensor-Bridge-Secret: <SHARED_SECRET>`
* **Content-Type**: Requests with JSON bodies must specify `Content-Type: application/json`.
* **Zero Persistent Storage**: Captured data (photos, audio segments, readings) is processed in RAM or written to flash-backed `$PREFIX/tmp/` scratch space, read immediately, and deleted in a `finally` block before responding to the HTTP client. No hardware payload lingers on the device.

---

## 2. API Endpoint Directory

| Endpoint | Method | Payload Type | Description |
| :--- | :--- | :--- | :--- |
| `/status` | `GET` | None | Health check; returns server uptime, active session count, and details of all active sessions. |
| `/capabilities` | `GET` | None | Returns the list of physical sensors discovered on the device and all bridge-supported modules. |
| `/sensor/{sensor_name}/start` | `POST` | JSON Body | Acquires lock, starts the underlying hardware processes, and generates a `session_id`. |
| `/sensor/{sensor_name}/read` | `GET` | None | One-shot read or returns the latest buffered value (applicable to most sensors). |
| `/sensor/{sensor_name}/stop` | `POST` | JSON Body | Stops the underlying processes, deletes temporary files, releases the lock, and logs usage. |
| `/heartbeat/{session_id}` | `POST` | None | Watchdog heartbeat signal to keep an active session from expiring. |

---

## 3. Session Lifecycle & Watchdog Mechanics

The bridge uses a strict locking and watchdog model to prevent battery drain or camera/mic resource conflicts:

```mermaid
sequenceDiagram
    participant Client as Frontend Client (Periscope)
    participant Bridge as Sensor Bridge (localhost:7000)
    participant HW as Physical Hardware / CLI

    Client->>Bridge: POST /sensor/microphone/start
    Note over Bridge: Acquire resource lock
    Bridge->>HW: termux-microphone-record (subprocess)
    Bridge-->>Client: Returns session_id (e.g., "550e8400-e29b...")
    
    rect rgb(240, 248, 255)
        Note over Client, Bridge: Polling Heartbeat Loop (Required for all except PTT mic)
        loop Every 5 seconds
            Client->>Bridge: POST /heartbeat/<session_id>
            Bridge-->>Client: 200 OK
        end
    end

    Client->>Bridge: POST /sensor/microphone/stop { "session_id": "550e8400-e29b..." }
    Bridge->>HW: Stop record process & finalize file
    Bridge->>Bridge: Read, base64-encode, delete file in finally block
    Note over Bridge: Release resource lock
    Bridge-->>Client: Returns base64 payload
```

### 3.1 Locking Model
Only one active session can hold the lock for a given sensor at any time. If a client attempts to `/start` a sensor that is already running, the bridge returns `409 Conflict`.

### 3.2 Heartbeat Timeout (15 seconds)
To protect the phone's battery from orphaned sessions (e.g. if the user closes their browser tab), clients must send a `POST /heartbeat/{session_id}` every 5 seconds. If no heartbeat is received for **15 seconds**, the watchdog automatically reaps the session, shuts down the hardware, deletes temporary files, and releases the lock.
* **PTT Microphone Exemption**: The Push-To-Talk microphone has `requires_heartbeat = False` because recording runs continuously without client traffic during recording. It is immune to the 15-second heartbeat reap.

### 3.3 Session Hard Cap (30 minutes)
As a final fail-safe, **all** sessions have a strict 30-minute maximum duration limit. If a session runs for more than 30 minutes, it is reaped by the watchdog.
* **Microphone Hard Cap Behavior**: If the mic session is terminated by the 30-minute cap, the watchdog stops recording, deletes the partial file immediately from `$PREFIX/tmp` to respect the zero-persistent-storage pattern, and discards the audio payload. Subsequent client `/stop` calls will receive `404 Session not found`.

---

## 4. Per-Sensor Reference & Schemas

### 4.1 Camera (`camera`)
* **Type**: One-shot capture. `start()` stores config; `read()` triggers capture; `stop()` releases lock.
* **Supported Camera IDs**: `"0"` (back-facing camera, default), `"1"` (front-facing camera).
* **Start Parameters**:
  ```json
  {
    "consumer_app": "periscope",
    "camera_id": "1"
  }
  ```
* **Read Response**:
  ```json
  {
    "data": {
      "format": "jpeg",
      "camera_id": "1",
      "size_bytes": 124350,
      "image_base64": "/9j/4AAQSkZJRgABAQEASABIAAD..."
    }
  }
  ```

### 4.2 Microphone (`microphone`)
* **Type**: Push-To-Talk (PTT) continuous recording. No heartbeat required.
* **Start Parameters**:
  ```json
  {
    "consumer_app": "periscope"
  }
  ```
* **Stop Response (returns the full recorded audio segment)**:
  ```json
  {
    "status": "stopped",
    "data": "UklGRiSBAABXQVZFZm10IBAAAAABAAEAQB8AAEAfAAABAAgAZGF0YQ..."
  }
  ```

### 4.3 Flashlight (`flashlight`)
* **Type**: Simple actuator. `start()` turns the light ON; `stop()` turns the light OFF.
* **Start Parameters**:
  ```json
  {
    "consumer_app": "periscope"
  }
  ```
* **Read Response**: (Returns `null` as flashlight has no read state).

### 4.4 GPS / Location (`gps`)
* **Type**: One-shot read. `start()` is a no-op.
* **Start Parameters**:
  ```json
  {
    "consumer_app": "periscope"
  }
  ```
* **Read Response**:
  ```json
  {
    "data": {
      "latitude": 12.9716,
      "longitude": 77.5946,
      "altitude": 920.5,
      "accuracy": 15.0,
      "vertical_accuracy": 10.0,
      "bearing": 0.0,
      "speed": 0.0,
      "elapsedMs": 1420,
      "provider": "network"
    }
  }
  ```

### 4.5 Accelerometer (`accelerometer`)
* **Type**: Continuous loop. Emits `[x, y, z]` coordinates at a 200ms polling rate.
* **Read Response**:
  ```json
  {
    "data": {
      "x": -0.12456,
      "y": 9.78241,
      "z": 1.45023,
      "timestamp": "2026-07-02T19:05:00.123456"
    }
  }
  ```

### 4.6 Proximity (`proximity`)
* **Type**: Continuous loop. Emits distance from sensor in centimeters.
* **Read Response**:
  ```json
  {
    "data": {
      "distance": 8.0,
      "timestamp": "2026-07-02T19:05:00.123456"
    }
  }
  ```

### 4.7 Screen Orientation (`orientation`)
* **Type**: Event-driven loop. Emits current orientation state: `0` (portrait), `1` (landscape), `2` (reverse portrait), or `3` (reverse landscape).
* **Read Response**:
  ```json
  {
    "data": {
      "state": 0.0,
      "timestamp": "2026-07-02T19:05:00.123456"
    }
  }
  ```

### 4.8 Battery (`battery`)
* **Type**: One-shot status read.
* **Read Response**:
  ```json
  {
    "data": {
      "health": "GOOD",
      "percentage": 78,
      "plugged": "PLUGGED_AC",
      "status": "CHARGING",
      "temperature": 31.4,
      "current": 450
    }
  }
  ```

### 4.9 Wi-Fi (`wifi`)
* **Type**: One-shot network status and nearby scans.
* **Read Response**:
  ```json
  {
    "data": {
      "connection": {
        "bssid": "00:11:22:33:44:55",
        "frequency_mhz": 5240,
        "ip": "192.168.1.15",
        "link_speed_mbps": 866,
        "mac_address": "02:00:00:00:00:00",
        "network_id": 1,
        "rssi": -45,
        "ssid": "Home_WiFi"
      },
      "nearby": [
        {
          "bssid": "aa:bb:cc:dd:ee:ff",
          "ssid": "Home_WiFi",
          "rssi": -45,
          "frequency": 5240,
          "channel_width": 80
        },
        {
          "bssid": "11:22:33:44:55:66",
          "ssid": "Office_WiFi",
          "rssi": -72,
          "frequency": 2412,
          "channel_width": 20
        }
      ]
    }
  }
  ```

### 4.10 Speaker (`speaker`)
* **Type**: Text-to-Speech (TTS) actuator. Plays voice audio directly out of the phone.
* **Start Parameters**:
  ```json
  {
    "consumer_app": "periscope",
    "text": "Hello, this is a message from the J7 Hub dashboard!"
  }
  ```
* **Read Response**: (Returns `null`).

### 4.11 Vibration (`vibration`)
* **Type**: Actuator. Vibrates the phone.
* **Start Parameters**:
  ```json
  {
    "consumer_app": "periscope",
    "duration_ms": 1000
  }
  ```
* **Read Response**: (Returns `null`).

---

## 5. HTTP Error Code Reference

The bridge returns standard HTTP status codes combined with clear JSON error payloads on failure:

### 401 Unauthorized
Returned if the `Authorization` or `X-Sensor-Bridge-Secret` headers are missing, misconfigured, or incorrect.
```json
{
  "error": "Unauthorized. Invalid shared secret."
}
```

### 404 Not Found
Returned if the requested session ID does not exist, has expired, or is mismatched with the sensor name.
```json
{
  "error": "Session not found"
}
```

### 409 Conflict
Returned when attempting to `/start` a sensor that is already locked by another active session.
```json
{
  "error": "Sensor already in use"
}
```

### 400 Bad Request
Returned if the payload is malformed (e.g. missing `session_id` inside `/stop` body).
```json
{
  "error": "session_id required in body"
}
```

### 500 Internal Server Error
Returned if an underlying Termux command fails or if there is an internal bridge process exception.
```json
{
  "error": "Capture failed: Camera 2 not found on this device"
}
```
