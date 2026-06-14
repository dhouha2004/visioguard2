export type CameraPictureProfile =
  | 'balanced'
  | 'environment_realtime'
  | 'navigation_realtime'
  | 'ocr';

type CameraPictureSizeSource = {
  getAvailablePictureSizesAsync?: () => Promise<string[]>;
};

type ParsedPictureSize = {
  aspect: number;
  height: number;
  pixels: number;
  raw: string;
  width: number;
};

type PictureProfileTarget = {
  aspect: number;
  maxPixels: number;
  maxWidth: number;
  minPixels: number;
  minWidth: number;
  targetPixels: number;
};

const NAMED_SIZE_APPROXIMATIONS: Record<string, { width: number; height: number }> = {
  cif: { width: 352, height: 288 },
  high: { width: 1280, height: 720 },
  low: { width: 352, height: 288 },
  medium: { width: 640, height: 480 },
  photo: { width: 1920, height: 1080 },
  vga: { width: 640, height: 480 },
};

const PROFILE_TARGETS: Record<CameraPictureProfile, PictureProfileTarget> = {
  balanced: {
    aspect: 4 / 3,
    maxPixels: 1280 * 960,
    maxWidth: 1440,
    minPixels: 640 * 480,
    minWidth: 720,
    targetPixels: 960 * 720,
  },
  environment_realtime: {
    aspect: 4 / 3,
    maxPixels: 1280 * 960,
    maxWidth: 1280,
    minPixels: 640 * 480,
    minWidth: 640,
    targetPixels: 960 * 720,
  },
  navigation_realtime: {
    aspect: 4 / 3,
    maxPixels: 960 * 720,
    maxWidth: 960,
    minPixels: 352 * 288,
    minWidth: 352,
    targetPixels: 640 * 480,
  },
  ocr: {
    aspect: 4 / 3,
    maxPixels: 1920 * 1440,
    maxWidth: 1920,
    minPixels: 960 * 720,
    minWidth: 960,
    targetPixels: 1280 * 960,
  },
};

function parsePictureSize(value: string): ParsedPictureSize | null {
  const normalized = value.trim();
  if (!normalized) {
    return null;
  }

  const directMatch = normalized.match(/^(\d+)\s*x\s*(\d+)$/i);
  if (directMatch) {
    const width = Number(directMatch[1]);
    const height = Number(directMatch[2]);
    if (Number.isFinite(width) && Number.isFinite(height) && width > 0 && height > 0) {
      return {
        aspect: width / height,
        height,
        pixels: width * height,
        raw: normalized,
        width,
      };
    }
  }

  const named = NAMED_SIZE_APPROXIMATIONS[normalized.toLowerCase()];
  if (!named) {
    return null;
  }

  return {
    aspect: named.width / named.height,
    height: named.height,
    pixels: named.width * named.height,
    raw: normalized,
    width: named.width,
  };
}

function scorePictureSize(size: ParsedPictureSize, target: PictureProfileTarget): number {
  const pixelPenalty = Math.abs(size.pixels - target.targetPixels) / target.targetPixels;
  const minWidthPenalty =
    size.width < target.minWidth ? ((target.minWidth - size.width) / target.minWidth) * 2.8 : 0;
  const maxWidthPenalty =
    size.width > target.maxWidth ? ((size.width - target.maxWidth) / target.maxWidth) * 1.4 : 0;
  const minPixelPenalty =
    size.pixels < target.minPixels
      ? ((target.minPixels - size.pixels) / target.minPixels) * 2.2
      : 0;
  const maxPixelPenalty =
    size.pixels > target.maxPixels
      ? ((size.pixels - target.maxPixels) / target.maxPixels) * 1.3
      : 0;
  const aspectPenalty = Math.abs(size.aspect - target.aspect) * 0.6;

  return (
    pixelPenalty +
    minWidthPenalty +
    maxWidthPenalty +
    minPixelPenalty +
    maxPixelPenalty +
    aspectPenalty
  );
}

export function selectCameraPictureSize(
  availableSizes: string[],
  profile: CameraPictureProfile
): string | null {
  const parsedSizes = availableSizes
    .map(parsePictureSize)
    .filter((value): value is ParsedPictureSize => Boolean(value));

  if (!parsedSizes.length) {
    return null;
  }

  const target = PROFILE_TARGETS[profile];
  const bestSize = parsedSizes.reduce((best, current) => {
    if (!best) {
      return current;
    }

    return scorePictureSize(current, target) < scorePictureSize(best, target) ? current : best;
  }, parsedSizes[0]);

  return bestSize?.raw ?? null;
}

export async function resolveCameraPictureSize(
  source: CameraPictureSizeSource | null | undefined,
  profile: CameraPictureProfile
): Promise<string | null> {
  if (!source?.getAvailablePictureSizesAsync) {
    return null;
  }

  try {
    const availableSizes = await source.getAvailablePictureSizesAsync();
    return selectCameraPictureSize(availableSizes, profile);
  } catch {
    return null;
  }
}
