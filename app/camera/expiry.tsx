import { Redirect, useLocalSearchParams } from 'expo-router';

export default function ExpiryScreen() {
  const { language } = useLocalSearchParams<{ language?: string | string[] }>();
  const resolvedLanguage = Array.isArray(language) ? language[0] : language;
  const query = resolvedLanguage
    ? `mode=expiry_check&captureOnAnyTap=false&language=${encodeURIComponent(resolvedLanguage)}`
    : 'mode=expiry_check&captureOnAnyTap=false';

  return <Redirect href={`/camera/ocr?${query}` as any} />;
}
