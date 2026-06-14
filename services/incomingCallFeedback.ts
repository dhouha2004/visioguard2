import { createAudioPlayer, setAudioModeAsync } from 'expo-audio';
import { Platform } from 'react-native';

const INCOMING_CALL_TONE = require('../assets/audio/incoming-call.wav');

let incomingCallPlayer: ReturnType<typeof createAudioPlayer> | null = null;
let incomingCallRingtoneActive = false;

async function ensureIncomingCallPlayer() {
  if (!incomingCallPlayer) {
    incomingCallPlayer = createAudioPlayer(INCOMING_CALL_TONE, {
      keepAudioSessionActive: true,
    });
    incomingCallPlayer.loop = true;
    incomingCallPlayer.volume = 1;
  }

  return incomingCallPlayer;
}

export async function startIncomingCallRingtone(): Promise<void> {
  if (Platform.OS === 'web' || incomingCallRingtoneActive) {
    return;
  }

  try {
    await setAudioModeAsync({
      allowsRecording: false,
      playsInSilentMode: true,
      shouldPlayInBackground: false,
      shouldRouteThroughEarpiece: false,
      interruptionMode: 'duckOthers',
    });

    const player = await ensureIncomingCallPlayer();
    try {
      await player.seekTo(0);
    } catch {
      // The first playback can race the async asset load on some devices.
    }
    player.play();
    incomingCallRingtoneActive = true;
  } catch {
    incomingCallRingtoneActive = false;
  }
}

export async function stopIncomingCallRingtone(): Promise<void> {
  incomingCallRingtoneActive = false;

  if (!incomingCallPlayer) {
    return;
  }

  try {
    incomingCallPlayer.pause();
    await incomingCallPlayer.seekTo(0);
  } catch {
    // Best-effort stop/reset.
  }
}
