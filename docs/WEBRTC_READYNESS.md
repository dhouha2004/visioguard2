# WebRTC Readiness Guide

This project now exposes two signaling paths:

- `/ws/events`: the authenticated realtime channel used by the emergency call flow in the mobile app
- `/webrtc/ws/{room_id}`: a dedicated room-based signaling endpoint for direct WebRTC testing

## Room Signaling Endpoints

- `GET /webrtc`
  Returns server status, the allowed message types, and the active room list.
- `GET /webrtc/rooms`
  Returns the active room IDs and current participant counts.
- `WS /webrtc/ws/{room_id}`
  Joins a 1-on-1 room for raw WebRTC signaling.

The room signaling server forwards these message types between peers:

- `offer`
- `answer`
- `ice-candidate`
- `hangup`
- `restart`

The server also emits these messages on its own:

- `joined`
- `ready`
- `peer-disconnected`
- `error`

## Local Bring-Up

1. Start the FastAPI backend.

```bash
cd services/api
uvicorn app.main:app --host 0.0.0.0 --port 8000 --reload
```

2. Point the mobile app at the backend in `C:\Users\zaine\Desktop\recovery\.env.local`.

Recommended for local development:

```env
EXPO_PUBLIC_API_URL=auto
```

If you need to pin the host manually, replace it with your current LAN IP from `ipconfig`, then restart Expo so Metro picks up the new value.

The realtime `/ws/events` channel and the room-based `/webrtc/ws/{room_id}` endpoint both use this same base URL on the client side.

3. Install dependencies and build a native Android development app.

```bash
cd C:\Users\zaine\Desktop\recovery
npm install
npm run android
```

Use a native development build for WebRTC testing. Expo Go is not sufficient because `react-native-webrtc` requires native modules.

4. Configure Twilio Network Traversal Service in `C:\Users\zaine\Desktop\recovery\services\api\.env`.

Example:

```env
TWILIO_ACCOUNT_SID=ACxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx
TWILIO_AUTH_TOKEN=your-auth-token
TWILIO_NTS_TTL_SECONDS=3600
WEBRTC_ICE_SERVERS_JSON=[{"urls":["stun:stun.l.google.com:19302"]}]
```

`/assist/call-config` now requests short-lived TURN/STUN credentials from Twilio and returns `iceServers` plus `iceTransportPolicy: "all"`. If the Twilio API is unavailable, the backend falls back to the Google STUN server above, which is enough for same-network testing but not reliable for mobile-network emergency calling.

## Raw Room Test Flow

Use the room-based endpoint when you want to validate signaling itself without pairing or emergency-session rules.

1. Connect device A to `ws://192.168.1.231:8000/webrtc/ws/test-room`
2. Connect device B to the same room
3. Device A receives `{"type":"joined","role":"caller",...}`
4. Device B receives `{"type":"joined","role":"callee",...}`
5. Both devices receive `{"type":"ready",...}`
6. Caller sends an SDP `offer`
7. Callee sends an SDP `answer`
8. Both peers exchange `ice-candidate` messages until the connection reaches `connected`

## Emergency Call Test Flow

Use the existing emergency UX for end-to-end validation.

1. Pair the blind user and assistant accounts
2. Start the backend and Metro on the same LAN
3. Install the Android development build on both devices
4. Trigger the emergency flow from device 1
5. Accept the request from device 2
6. Watch the in-app debug logs for:
   - socket connection
   - `webrtc.ready`
   - `webrtc.offer`
   - `webrtc.answer`
   - `webrtc.ice-candidate`
   - peer connection state transitions

## What Still Needs To Be Done For Production

- Rotate and store Twilio credentials in a secret manager for production deployments
- Run the backend behind HTTPS and WSS
- Use a single ASGI worker for in-memory room testing, or move room state to Redis before horizontal scaling
- Validate Android behavior on:
  - same Wi-Fi
  - different networks
  - weak mobile data
  - app backgrounded
  - phone locked
  - app reopened after interruption
- Confirm the Android manifest includes every permission your release target needs for background audio and microphone use
- Keep the new `/webrtc/rooms` debug endpoint restricted or disabled outside development

## Recommended Real-Device Validation Matrix

- Device 1 and device 2 on the same Wi-Fi
- Device 1 on Wi-Fi and device 2 on mobile data
- One device switching networks during the call
- One device locked during the active call
- One device reopening the app after a temporary disconnect

If any of these fail, capture the logs from the in-app Call Debug panel and the FastAPI server logs together. That will show whether the failure happened before signaling, during SDP exchange, during ICE gathering, or after peer connection setup.
