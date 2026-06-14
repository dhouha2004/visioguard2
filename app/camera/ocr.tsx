import CameraScanner from '@/components/camera/CameraScanner';
import { useLocalSearchParams } from 'expo-router';

type OCRRouteParams = {
  mode?: string | string[];
};

export default function OCRScreen() {
  const { mode } = useLocalSearchParams<OCRRouteParams>();
  const resolvedMode = Array.isArray(mode) ? mode[0] : mode;
  const allowTapAnywhereCapture = resolvedMode === 'object_analysis';

  return <CameraScanner captureOnAnyTapOverride={allowTapAnywhereCapture} />;
}
