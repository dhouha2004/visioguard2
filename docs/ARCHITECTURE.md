# VisioGuard - Architecture Document

## 1. Overview
VisioGuard is a mobile accessibility app for blind and low-vision users, featuring AI-powered scene understanding, OCR, voice navigation, hazard detection, emergency calling, and live assistant pairing.

## 2. Architecture Decisions

### 2.1 State Management: Zustand
- Minimal boilerplate
- TypeScript-first
- Easy AsyncStorage persistence
- Good fit for Expo Router

### 2.2 Routing: Expo Router
- File-based navigation
- Deep linking support
- Shared layouts for role-specific experiences

### 2.3 Localization
- Multi-language support for French, English, and Arabic
- RTL-aware rendering and spoken feedback

### 2.4 AI Stack
| Feature | Model / Approach | Notes |
| --- | --- | --- |
| OCR | Tesseract + EasyOCR fallback | Multi-language text extraction |
| Speech-to-Text | faster-whisper | CPU-friendly transcription |
| Object Detection | YOLOv8n | Lightweight hazard and scene cues |
| Scene Captioning | BLIP-base | Structured scene descriptions |
| Color Detection | OpenCV | Fast dominant-color detection |
| Expiry Parsing | OCR + regex pipeline | Locale-aware date parsing |
| Hazard Detection | Vision heuristics + AI | Extensible safety pipeline |

### 2.5 Backend
- FastAPI + Uvicorn
- SQLAlchemy 2 async models and Alembic migrations
- JWT auth with refresh tokens
- MinIO / S3-compatible media storage
- WebSocket realtime relay for assistance and emergency events

## 3. Repository Structure
```text
visioguard/
|-- app/                # Expo Router screens
|-- components/         # Shared UI and runtime bootstrap
|-- hooks/              # React hooks, including emergency calling
|-- services/           # Client-side API, realtime, location, emergency services
|-- stores/             # Zustand stores
|-- i18n/               # Localized strings and helpers
|-- services/api/       # FastAPI backend
|   |-- app/api/        # Route handlers
|   |-- app/core/       # Config, database, security
|   |-- app/models/     # SQLAlchemy models
|   |-- app/schemas/    # Pydantic schemas
|   |-- app/services/   # Business logic
|   `-- tests/          # Backend tests
`-- docs/               # Project documentation
```

## 4. Emergency Call Design
- Native WebRTC voice calling runs in Android and iOS development builds via `react-native-webrtc`.
- Expo Go is not supported for WebRTC because the feature requires custom native code.
- Emergency call lifecycle:
  `pending -> accepted -> connecting -> connected -> ended|failed|cancelled`
- Realtime signaling uses:
  `webrtc.ready`, `webrtc.offer`, `webrtc.answer`, `webrtc.ice-candidate`, `webrtc.restart`, and `webrtc.hangup`
- Push-to-talk, image sharing, and live location remain available as fallback assistance tools.
- Production reliability depends on dynamic TURN/STUN credentials from Twilio Network Traversal Service, with Google STUN fallback only for degraded local testing.

## 5. Privacy and Security
- JWT access and refresh token flow
- Permission-gated camera, microphone, and location access
- Temporary media storage with expiration
- Private-mode controls for sharing with the paired assistant only
- Validation on all API inputs
- Avoid logging sensitive payload contents beyond operational diagnostics

## 6. Accessibility
- Spoken feedback for key actions
- Haptic confirmation for critical actions
- Large touch targets
- Screen-reader labels on interactive controls
- Triple-tap emergency trigger for blind mode
- High-contrast and font scaling support
