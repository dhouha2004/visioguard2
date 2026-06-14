# VisioGuard

Accessibility app for **blind and low-vision users** + **assistant mode**.  
AI-powered: OCR, object detection, hazard detection, expiry date extraction, voice commands.

See `docs/FEATURES.md` for the full product feature reference across blind, low-vision, and assistant experiences.
See `docs/ENVIRONMENT_ANALYSIS_SPEC.md` for the detailed Environment Analysis technical and functional specification.

## Tech Stack

| Layer | Technology |
|-------|-----------|
| Mobile | Expo (React Native, TypeScript, Expo Router) |
| Backend | FastAPI (Python 3.11+) |
| Database | SQLite (dev) / PostgreSQL (prod) via SQLAlchemy 2.0 async |
| AI | Tesseract OCR, EasyOCR, YOLOv8n, faster-whisper, OpenCV |
| State | Zustand + AsyncStorage |
| i18n | i18next (FR / EN / AR with RTL) |

## Prerequisites

- **Python 3.11+**
- **Node.js 18+** and npm
- **Tesseract OCR** installed on your system
  - Windows: [UB-Mannheim installer](https://github.com/UB-Mannheim/tesseract/wiki)
  - macOS: `brew install tesseract`
  - Linux: `sudo apt install tesseract-ocr tesseract-ocr-fra tesseract-ocr-ara`
- **Expo CLI**: `npm install -g expo-cli` (or use `npx expo`)
- An Android emulator or Android development build for WebRTC testing

## Quick Start (No Docker)

### 1. Backend Setup

```bash
cd services/api

# Create virtual environment
python -m venv .venv

# Activate (Windows)
.venv\Scripts\activate
# Activate (macOS/Linux)
source .venv/bin/activate

# Install dependencies
pip install -r requirements.txt

# Copy environment file
cp .env.example .env
# Edit .env if needed (defaults work for local dev with SQLite)

# Create models directory for AI weights
mkdir -p models

# Run database migrations (or let auto-create on startup)
alembic upgrade head

# Start the server
uvicorn app.main:app --host 0.0.0.0 --port 8000 --reload
```

The server will:
- Auto-create SQLite tables on first run
- Download YOLOv8n weights on first AI request (~6MB)
- Use local file storage (no S3/MinIO needed)

### 2. Frontend Setup

```bash
# From project root
npm install

# Start Metro
npx expo start

# Build and run the native Android app
npm run android
```

Use a native development build for assistant and emergency voice calls. **Expo Go does not support `react-native-webrtc`.**

### 3. Connect Mobile to Backend

Recommended for local development: let Expo derive the backend host automatically in `.env.local`:

```env
EXPO_PUBLIC_API_URL=auto
```

This avoids a very common failure mode where the laptop switches Wi-Fi networks and the old hardcoded LAN IP becomes unreachable.

If you prefer to pin the backend manually, use your current LAN IP instead:
```env
EXPO_PUBLIC_API_URL=http://192.168.1.231:8000
```

The app derives its WebSocket URLs from the same base URL, so `/ws/events` and `/webrtc/ws/{room_id}` automatically follow this setting.

After changing `.env.local`, restart Expo so Metro picks up the new value. If you hardcode the IP, verify it first with `ipconfig` on Windows before starting the app.

### 4. Run Tests

```bash
cd services/api
pytest -q
```

## API Endpoints

### Auth
| Method | Path | Description |
|--------|------|-------------|
| POST | `/auth/register` | Register (email, password, full_name, language, mode) |
| POST | `/auth/login` | Login → JWT tokens |
| POST | `/auth/refresh` | Refresh access token |

### Users
| Method | Path | Description |
|--------|------|-------------|
| GET | `/users/me` | Get current user profile |
| PATCH | `/users/me/settings` | Update mutable settings (language, accessibility, SOS preferences) |
| DELETE | `/users/me` | Delete account |

### AI (unified response: `{ok, language, confidence, result, meta}`)
| Method | Path | Description |
|--------|------|-------------|
| POST | `/ai/ocr` | OCR text extraction (multipart image) |
| POST | `/ai/scene` | Object/scene analysis (YOLOv8n) |
| POST | `/ai/environment` | Mobility-focused environment analysis with risk evaluation |
| POST | `/ai/expiry` | Expiry date detection + validation |
| POST | `/ai/hazard` | Fire/smoke hazard detection |
| POST | `/ai/intent` | Intent classification from text |
| POST | `/stt/transcribe` | Speech-to-text (faster-whisper) |

### Contacts
| Method | Path | Description |
|--------|------|-------------|
| GET | `/contacts` | List emergency contacts |
| POST | `/contacts` | Add contact |
| PATCH | `/contacts/{id}` | Update contact |
| DELETE | `/contacts/{id}` | Remove contact |

### Pairing (secure user pairing code)
| Method | Path | Description |
|--------|------|-------------|
| POST | `/pairing/invite` | Return the blind/low-vision user's permanent pairing code |
| POST | `/pairing/accept` | Link an assistant to a blind/low-vision user via pairing code |
| GET | `/pairing/status` | List pairings |

### Assistance Sessions
| Method | Path | Description |
|--------|------|-------------|
| POST | `/assist/sessions` | Create help/emergency session |
| GET | `/assist/sessions` | List sessions |
| PATCH | `/assist/sessions/{id}` | Update session status |
| POST | `/assist/sessions/{id}/push-to-talk` | Upload audio message |
| POST | `/assist/sessions/{id}/send-image` | Upload image |

### Alerts & Navigation
| Method | Path | Description |
|--------|------|-------------|
| POST | `/alerts/emergency` | Send emergency email to contacts |
| POST | `/navigation/route` | Get route (OSRM) |
| POST | `/navigation/location` | Update position → get guidance |

### WebSocket
| Path | Description |
|------|-------------|
| `/ws/events` | Authenticated real-time events and emergency WebRTC signaling |
| `/webrtc/ws/{room_id}` | Room-based WebRTC signaling for direct 1-on-1 testing |

See `docs/WEBRTC_READYNESS.md` for the full WebRTC bring-up and production checklist.

## UX Flow

1. **Language Selection** → FR / EN / AR (with RTL for Arabic)
2. **Mode Selection** → Blind / Low Vision / Assistant
3. **Register / Login** → Routes to correct home screen based on role
4. **Home** → Action grid (Read Text, Identify, Check Dates, Hazards, Navigate, Call)

## AI Response Contract

All AI endpoints return:
```json
{
  "ok": true,
  "language": "fr",
  "confidence": 0.85,
  "result": { "..." : "..." },
  "meta": { "processing_ms": 234 }
}
```

Errors return:
```json
{
  "ok": false,
  "error_code": "AI_OCR_FAILED",
  "message": "Human-readable message",
  "trace_id": "uuid"
}
```

## Database Schema

| Table | Key Fields |
|-------|-----------|
| `users` | id, email, hashed_password, role, full_name |
| `user_settings` | user_id, language, mode, private_mode, tts/haptics toggles |
| `emergency_contacts` | user_id, name, email, phone |
| `assistant_pairings` | blind_user_id, assistant_user_id, invite_code (6-digit), expires_at |
| `assistance_sessions` | blind_user_id, assistant_user_id, status, session_type |
| `session_messages` | session_id, sender_id, message_type, content |
| `media_assets` | user_id, s3_key, media_type, expires_at (24h TTL) |
| `locations` | user_id, lat, lng, expires_at |
| `events` | user_id, event_type, payload (audit log) |
| `notifications` | user_id, title, body, sent, read |

## Media Retention

- Images and audio stored for max **24 hours**
- APScheduler runs cleanup every hour
- Files stored locally in `services/api/media_uploads/`

## Future Upgrades

- WebRTC video calls (requires Bare React Native workflow)
- GPU-accelerated AI inference
- PostgreSQL + S3 for production deployment
