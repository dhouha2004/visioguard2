# 👁️ VisioGuard Technical and Functional Specification: Environment Analysis

## 1. 🎯 Purpose - What the feature does and who it's for
Environment Analysis lets VisioGuard capture a scene, understand what is in front of the user, identify mobility-relevant risks, and return guidance that is immediately usable during movement.

This feature is designed for:
- **Blind users** who depend on fast voice-only guidance and urgent spoken safety alerts.
- **Visually impaired users** who need the same spoken guidance plus a large, high-contrast on-screen summary.
- **Navigation and scan workflows** where the user needs to understand a sidewalk, hallway, room, doorway, crossing, staircase, or obstacle before moving.

In the current project, this feature is implemented through the camera-led scene flow and live navigation safety scans:
- Mobile entry points: `app/camera/scene.tsx`, `app/navigation/route.tsx`
- Mobile API adapter: `services/visionApi.ts`
- Backend endpoint: `POST /ai/environment`
- Backend analysis logic: `services/api/app/services/ai_environment.py`

Real examples:
- "Stairs going down one meter ahead on the right."
- "A scooter is blocking part of the sidewalk. Pass on the left."
- "The path is clear for about four meters."
- "Glass door ahead. Handle on the right."

## 2. 🔄 Workflow (step by step)

### Capture / Trigger
- The user starts Environment Analysis from the home screen, a voice shortcut, or a camera workflow.
- During navigation, the same feature can run in repeated short scans to monitor the path in near real time.
- The app captures a single frame for standard analysis or smaller/faster frames for realtime guidance.

### Send to Backend
- The mobile app uploads the image file to `POST /ai/environment`.
- The request includes:
  - `file`
  - `language`
  - `user_profile` (`blind` or `low_vision`)
  - `analysis_mode` (`standard` or `realtime`)

### AI / System Processing
- The backend loads and validates the image.
- The environment service analyzes:
  - nearby objects
  - obstacles inside or near the walking path
  - hazards such as stairs, drop-offs, vehicles, smoke, fire, or blocked passages
  - positional context such as left, right, ahead, and relative distance
- The service then normalizes the final result into:
  - `summary`
  - `spoken_alert`
  - `risk_level`
  - `recommended_action`
  - `objects`
  - `obstacles`
  - `hazards`

### Result / Output
- The backend returns a structured environment payload.
- The mobile app adapts the response to the active accessibility mode.
- If the risk is medium, the app warns the user and can notify the paired assistant.
- If the risk is high or critical, the app speaks an urgent stop instruction and triggers the emergency assistance flow.

## 3. 🔍 Detailed breakdown of what the system detects or processes

- **Path obstacles**
  - Objects that interfere with safe forward movement.
  - Examples: scooter across the sidewalk, trash bin in the corridor, chair in the passage, open door into the user's path.

- **Ground and elevation hazards**
  - Hazards that can cause a fall or missed step.
  - Examples: stairs going down, curb drop, hole, trench, open stairwell, broken pavement.

- **Moving risk sources**
  - Dynamic elements that can suddenly become dangerous.
  - Examples: bicycle approaching from the left, car reversing nearby, motorcycle crossing the path, fast pedestrian collision risk.

- **Free path and orientation context**
  - Spatial guidance that helps the user know where movement is possible.
  - Examples: clear path slightly left, wall on the right, doorway ahead, railing on the left.

- **Contextual scene elements**
  - Useful scene objects that are not necessarily dangerous but help orientation.
  - Examples: building entrance, counter, bench, elevator door, crossing pole, parked car.

- **Hazard reasoning**
  - The system explains why a detection is risky instead of only naming it.
  - Examples: "front wheel extends into the walking corridor", "stairs begin immediately after the curb", "vehicle is moving toward the crossing area".

- **Risk normalization**
  - The raw analysis is normalized into one consistent decision model for the app.
  - Examples:
    - Safe scene -> `risk_level: "none"` and empty `recommended_action`
    - Partial path blockage -> `risk_level: "medium"` with a caution instruction
    - Immediate fall risk -> `risk_level: "high"` or `risk_level: "critical"` with an emergency action

## 4. 🎧 What is returned to the user

### For the Blind interface (voice only)
- A short spoken description optimized for immediate understanding.
- A danger-first phrasing when risk is present.
- A direct action instruction when movement should change.
- Haptic feedback for medium and high danger levels.

Voice examples:
- Low: "Sidewalk ahead is mostly clear. A bench is on your left."
- Medium: "Warning. Scooter blocking part of the path one meter ahead. Pass on the left."
- High: "Danger detected. Stop immediately. Stairs going down directly ahead."

### For the Visually Impaired interface (voice + screen)
- The same spoken output as blind mode.
- A large, high-contrast screen summary showing:
  - danger level
  - environment description
  - danger description
  - detected objects
  - recommended action
  - assistant or emergency status when escalation happens

Visual examples:
- Risk label: `Medium danger`
- Environment description: `Sidewalk ahead with a scooter partially blocking the center path.`
- Recommended action: `Slow down and pass on the left.`

## 5. 🚨 Danger / Risk Evaluation with 3 levels

Operational note:
- The backend normalizes `none`, `low`, `medium`, `high`, and `critical`.
- For product behavior, `none` behaves like **Low / no active danger**, and `critical` is handled as **High / emergency**.

- **Low -> actions taken**
  - Speak the scene summary only.
  - No assistant alert is required.
  - No emergency trigger is started.
  - Example: "The hallway is clear. A wall is on your right and a chair is against the left wall."

- **Medium -> actions taken + assistant alert format**
  - Trigger warning haptics.
  - Speak a caution message plus a recommended movement action.
  - Send a best-effort alert to the linked assistant with location when available.
  - Assistant alert format:
    - `Danger level: [Medium danger]. Environment description: [scene summary]. Danger description: [hazard or obstacle]. Detection time: [ISO timestamp].`
  - Example:
    - `Danger level: Medium danger. Environment description: Sidewalk partially blocked. Danger description: Scooter one meter ahead in the center path. Detection time: 2026-06-10T10:45:12Z.`

- **High -> actions taken + emergency call trigger + alert format**
  - Trigger strong emergency haptics.
  - Interrupt normal guidance and speak an urgent stop instruction.
  - Call the emergency dispatch flow with `alert_type="hazard"` and `risk_level="HIGH"`.
  - Start the emergency assistance session when pairing and dispatch are available.
  - Emergency alert format:
    - `Danger level: [High danger]. Environment description: [scene summary]. Danger description: [immediate hazard]. Detection time: [ISO timestamp].`
  - Example:
    - `Danger level: High danger. Environment description: Stairs descending begin immediately ahead. Danger description: Open stair edge directly in the walking path. Detection time: 2026-06-10T10:45:12Z.`

## 6. 🧾 Structured result returned by the AI

Example of the actual backend contract returned by `POST /ai/environment`:

```json
{
  "ok": true,
  "language": "en",
  "confidence": 0.93,
  "result": {
    "summary": "Sidewalk ahead with a scooter partially blocking the center path.",
    "spoken_alert": "Warning. Scooter blocking part of the path one meter ahead.",
    "risk_level": "medium",
    "recommended_action": "Slow down and pass on the left.",
    "objects": [
      {
        "name": "building entrance",
        "position": "right side",
        "distance": "3 meters"
      },
      {
        "name": "pedestrian",
        "position": "left side",
        "distance": "2 meters"
      }
    ],
    "obstacles": [
      {
        "name": "scooter",
        "position": "center ahead",
        "distance": "1 meter"
      }
    ],
    "hazards": [
      {
        "type": "blocked path",
        "severity": "medium",
        "position": "center ahead",
        "reason": "Front wheel extends into the walking corridor."
      }
    ]
  },
  "meta": {
    "processing_ms": 1280
  }
}
```

## 7. ✅ Expected Goal - What the feature should feel like for the user
Environment Analysis should feel like **calm, intelligent eyes** that notice what matters first, speak only what is useful, and escalate only when the situation truly requires it.

For the user, the experience should feel:
- **Fast** because the response arrives quickly enough to support movement.
- **Reliable** because important hazards are prioritized over background detail.
- **Actionable** because the output tells the user what to do next, not just what exists.
- **Accessible** because blind users receive voice-first guidance and visually impaired users receive voice plus readable on-screen context.
- **Reassuring** because the assistant and emergency escalation happen automatically only when the risk justifies it.
