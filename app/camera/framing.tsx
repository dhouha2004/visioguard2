import { hapticFeedback, speak } from '@/services/accessibility';
import { useSettingsStore } from '@/stores/settingsStore';
import { STANDARD_BUTTON_HEIGHT, STANDARD_ICON_BUTTON_SIZE } from '@/utils/buttonSizing';
import { FontAwesome5 } from '@expo/vector-icons';
import { CameraView, useCameraPermissions } from 'expo-camera';
import { Redirect, router, useLocalSearchParams } from 'expo-router';
import React, { useCallback, useEffect, useRef } from 'react';
import { useTranslation } from '@/i18n/LanguageContext';
import { Pressable, StyleSheet, Text, TouchableOpacity, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';

/**
 * BF2: Voice-guided camera framing.
 * Provides spoken guidance to help users frame the camera properly.
 * Also serves as entry point for intent-based voice commands (BF12).
 */
export default function CameraFramingScreen() {
  const { t } = useTranslation();
  const { mode } = useLocalSearchParams<{ mode?: string }>();
  const language = useSettingsStore((s) => s.settings.language);
  const [permission, requestPermission] = useCameraPermissions();
  const cameraRef = useRef<CameraView>(null);
  const captureLockRef = useRef(false);

  useEffect(() => {
    if (mode === 'expiry') {
      return;
    }

    if (!permission?.granted) {
      requestPermission();
    }
  }, [mode, permission, requestPermission]);

  useEffect(() => {
    if (mode === 'expiry') {
      return;
    }

    // Initial voice guidance
    speak(t('camera.captureAnywhereHint'), language);
  }, [language, mode, t]);

  const capturePhoto = useCallback(async () => {
    if (!cameraRef.current || captureLockRef.current) return;
    captureLockRef.current = true;

    try {
      await hapticFeedback('medium');
      const photo = await cameraRef.current.takePictureAsync({
        quality: mode === 'expiry' ? 0.85 : 0.8,
      });
      if (photo) {
        void speak(t('camera.analyzing'), language);

        // Route based on mode
        switch (mode) {
          case 'ocr':
            router.push(`/camera/ocr?imageUri=${encodeURIComponent(photo.uri)}`);
            break;
          case 'scene':
            router.push(`/camera/scene?imageUri=${encodeURIComponent(photo.uri)}`);
            break;
          case 'expiry':
            router.push(
              `/camera/ocr?mode=expiry_check&captureOnAnyTap=false&language=${encodeURIComponent(language)}`
            );
            break;
          case 'hazard':
            router.push(`/camera/hazard?imageUri=${encodeURIComponent(photo.uri)}`);
            break;
          default:
            // Intent mode - user will speak command after capture
            router.push(`/camera/scene?imageUri=${encodeURIComponent(photo.uri)}`);
        }
      }
    } catch {
      await hapticFeedback('error');
      await speak(t('common.error'), language);
    } finally {
      captureLockRef.current = false;
    }
  }, [mode, language, t]);

  if (mode === 'expiry') {
    return (
      <Redirect
        href={
          `/camera/ocr?mode=expiry_check&captureOnAnyTap=false&language=${encodeURIComponent(language)}` as any
        }
      />
    );
  }

  if (!permission?.granted) {
    return (
      <SafeAreaView style={styles.container}>
        <View style={styles.permissionContainer}>
          <FontAwesome5 name="camera" size={48} color="#666" />
          <Text style={styles.permissionText}>{t('permissions.required')}</Text>
          <TouchableOpacity
            style={styles.grantButton}
            onPress={requestPermission}
            accessibilityLabel={t('permissions.grant')}
          >
            <Text style={styles.grantButtonText}>{t('permissions.grant')}</Text>
          </TouchableOpacity>
        </View>
      </SafeAreaView>
    );
  }

  return (
    <View style={styles.container}>
      <CameraView
        ref={cameraRef}
        style={styles.camera}
        facing="back"
      >
        <Pressable
          style={StyleSheet.absoluteFill}
          onPress={() => {
            void capturePhoto();
          }}
          accessibilityRole="button"
          accessibilityLabel={t('camera.tapAnywhereToCapture')}
          accessibilityHint={t('camera.captureAnywhereHint')}
        />

        <SafeAreaView pointerEvents="box-none" style={styles.overlay}>
          {/* Back button */}
          <TouchableOpacity
            style={styles.backButton}
            onPress={() => router.back()}
            accessibilityLabel={t('common.back')}
          >
            <FontAwesome5 name="arrow-left" size={20} color="#FFF" />
          </TouchableOpacity>

          {/* Guidance text */}
          <View style={styles.guidanceContainer}>
            <Text style={styles.guidanceText}>
              {t('camera.goodFrame')}
            </Text>
            <Text style={styles.guidanceHint}>
              {t('camera.tapAnywhereToCapture')}
            </Text>
          </View>

          {/* Capture button */}
          <View style={styles.captureContainer}>
            <TouchableOpacity
              style={styles.captureButton}
              onPress={capturePhoto}
              accessibilityLabel={t('camera.capture')}
            >
              <View style={styles.captureInner} />
            </TouchableOpacity>
          </View>
        </SafeAreaView>
      </CameraView>
    </View>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: '#000' },
  camera: { flex: 1 },
  overlay: { flex: 1, justifyContent: 'space-between', padding: 16 },
  backButton: {
    backgroundColor: 'rgba(0,0,0,0.5)',
    borderRadius: STANDARD_ICON_BUTTON_SIZE / 2,
    width: STANDARD_ICON_BUTTON_SIZE,
    height: STANDARD_ICON_BUTTON_SIZE,
    justifyContent: 'center',
    alignItems: 'center',
  },
  guidanceContainer: {
    backgroundColor: 'rgba(0,0,0,0.7)',
    borderRadius: 12,
    padding: 16,
    alignSelf: 'center',
  },
  guidanceText: { color: '#FFF', fontSize: 18, textAlign: 'center', fontWeight: '600' },
  guidanceHint: { color: '#D1D5DB', fontSize: 14, textAlign: 'center', marginTop: 8 },
  captureContainer: { alignItems: 'center', marginBottom: 20 },
  captureButton: {
    width: 80,
    height: 80,
    borderRadius: 40,
    borderWidth: 4,
    borderColor: '#FFF',
    justifyContent: 'center',
    alignItems: 'center',
  },
  captureInner: {
    width: 64,
    height: 64,
    borderRadius: 32,
    backgroundColor: '#FFF',
  },
  permissionContainer: {
    flex: 1,
    backgroundColor: '#0A0A1A',
    justifyContent: 'center',
    alignItems: 'center',
    gap: 16,
  },
  permissionText: { color: '#CCC', fontSize: 16 },
  grantButton: {
    backgroundColor: '#0066FF',
    borderRadius: 12,
    paddingHorizontal: 24,
    minHeight: STANDARD_BUTTON_HEIGHT,
    justifyContent: 'center',
  },
  grantButtonText: { color: '#FFF', fontSize: 16, fontWeight: 'bold' },
});
