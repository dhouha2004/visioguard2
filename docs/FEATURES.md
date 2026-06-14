# VisioGuard Feature Reference

This document captures the expected product behavior for the VisioGuard mobile app across the blind, low-vision, and assistant experiences.

## Blind User Interface

### Voice Command System

- One primary microphone button is centered on the home screen.
- The user presses and holds the button while speaking.
- When the user releases the button, speech is analyzed and matched to a supported action.
- Core quick commands include `Read Text`, `Environment Analysis`, `GPS`, `Expiration Date`, and `VisioGuard`.
- If no speech is detected or the command is invalid, the app asks the user to try again with the prompt: "Please repeat your request."

### Read Text

- Opens the camera and captures text from documents, menus, signs, labels, and packaging.
- Sends the captured image to the backend OCR flow.
- Reads the extracted text aloud automatically.

### Environment Analysis

- Opening the feature launches the camera immediately.
- The app can work in a single-capture flow or a live analysis flow depending on the screen and accessibility mode.
- Each captured image is sent to the backend environment-analysis endpoint and evaluated by the vision stack.
- See `docs/ENVIRONMENT_ANALYSIS_SPEC.md` for the detailed technical and functional specification aligned with the current mobile and backend implementation.
- The analysis focuses on nearby objects, people, free path, passageways, stairs, sidewalks, obstacles, vehicles, fire, drop-offs, and other visible mobility risks.
- The backend returns a structured payload with a spoken summary, full environment description, detected objects, detected obstacles, hazards, recommended action, and a normalized danger level.
- Blind mode reads the result aloud automatically.
- Low-vision mode shows the result on screen and reads it aloud.

### Danger Severity Detection

- Low danger: safe or mostly safe scene, spoken environment description only, no danger alert, and no warning vibration.
- Medium danger: obstacle or navigation risk nearby, two warning pulses, a spoken caution, and an alert to the linked assistant when available.
- Medium danger alerts should include GPS when available, environment description, danger description, timestamp, and severity.
- High danger: urgent stop warning, strong multi-pulse vibration, emergency alert delivery, and automatic escalation into the emergency assistance flow.
- High danger alerts should include GPS when available, environment description, danger description, timestamp, and severity.

### Environment Result Payload

- The app should treat environment analysis like intelligent eyes for the user.
- The minimum result expected by the mobile client is:
- Environment description
- Detected objects and nearby obstacles
- Danger level
- Danger description when a real risk is present
- Recommended navigation action when caution is required

### Expiration Date Detection

- Captures a product image and extracts the expiration date.
- Compares the detected date with the current date.
- More than 3 days remaining: announces the remaining time with no alert.
- Less than 3 days remaining: delivers a strong warning and notifies the linked assistant.
- Expired product: delivers a strong spoken warning, continuous vibration, and assistant alerting.

### Smart GPS Navigation

- Accepts a destination by voice or text.
- Generates a route and starts spoken guidance immediately.
- Supports continuous spoken guidance such as continue straight, turn left, turn right, stop, and arrival.
- Route guidance should include distance-aware prompts whenever useful, for example continuing straight for a number of meters or turning at the next intersection.
- Keeps the camera active during navigation to detect obstacles and hazards in real time.
- Live AI vision should prioritize safety instructions over route instructions whenever a real obstacle or danger appears.
- The fused guidance can combine path-following and safety cues, for example obstacle avoidance followed by the next route instruction when it is safe to continue.
- Medium danger during navigation should trigger warning vibration, a spoken caution, and an assistant alert containing GPS location, danger description, environment description, severity, and detection time.
- High danger during navigation should trigger strong emergency vibration, urgent spoken stop instructions, assistant alerting, and emergency escalation into the live assistance call flow.

### VisioGuard AI Assistant

- Lets the user ask general questions by voice.
- Speaks the answer aloud automatically.
- Should respond in the same language or dialect used by the user whenever the speech and model stack can support it.
- Typical use cases include weather, time, general knowledge, and daily assistance.

### Assistant Calling System

- Can be triggered manually by the user.
- Can also be triggered automatically during high danger situations.
- The linked assistant receives an incoming-call style prompt and can join immediately.

## Low-Vision User Interface

- Includes all blind-mode capabilities.
- Adds large buttons, large readable text, and high contrast presentation.
- Shows AI output on screen while also reading it aloud with Text-to-Speech.
- Keeps the camera-driven environment analysis and expiration workflows available with visual status panels.

## Assistant or Caregiver Interface

### User Management

- Links to blind or low-vision users with a pairing code.
- Shows currently linked users and connection status.

### Alert Management

- Receives alerts for environmental dangers, expired or expiring products, emergencies, and navigation risks.
- Each alert should include the user name, location when available, danger description, severity, and timestamp.

### Incoming Call System

- Receives an incoming assistance request with an accept or decline action.
- Supports vibration, ringtone, or notification behavior depending on device capabilities.

### Live Assistance

- Lets the assistant join help sessions for emergencies, navigation issues, and direct support requests.

## Settings and Preferences

- Notification preferences
- Language preferences
- User profile details
- Assistance preferences
- Accessibility controls such as Text-to-Speech, haptics, contrast, and font scaling

## Current Implementation Touchpoints

- Blind home and voice shortcuts: `app/(blind)/index.tsx`, `utils/homeFeatures.ts`, `hooks/useVoiceCommandNavigation.ts`
- Low-vision home and camera-led workflows: `app/(lowvision)/index.tsx`, `components/camera/CameraScanner.tsx`
- OCR, environment, expiry, and voice-assistant backend routes: `services/api/app/api/ai.py`
- Environment analysis logic: `services/api/app/services/ai_environment.py`
- Expiration date logic: `services/api/app/services/ai_expiry.py`
- Navigation, live danger alerts, and GPS guidance: `app/navigation/route.tsx`, `services/navigationDangerAlerts.ts`, `services/api/app/api/navigation.py`
- Assistant dashboard and live support: `app/(assistant)/index.tsx`, `app/assist/session.tsx`

## Notes

- This file is intended to be the product-level reference for feature behavior.
- Architecture details remain in `docs/ARCHITECTURE.md`.
