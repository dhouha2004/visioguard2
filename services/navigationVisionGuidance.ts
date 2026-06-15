import type { NavigationStep } from '@/services/navigationService';
import type { AppLanguage } from '@/stores/settingsStore';
import type {
  EnvironmentRiskLevel,
  VisionEnvironmentAnalysisResult,
  VisionEnvironmentEntity,
  VisionEnvironmentHazard,
} from '@/services/visionApi';

export type NavigationVisionTone = 'clear' | 'warning' | 'danger';
export type NavigationDangerSeverity = 'clear' | 'low' | 'medium' | 'high';

export type NavigationVisionGuidance = {
  alertType: string;
  assistantAlertNeeded: boolean;
  dedupeKey: string;
  detailText: string;
  dangerDescription: string;
  environmentDescription: string;
  headline: string;
  haptic: 'error' | 'warning' | null;
  interrupt: boolean;
  riskLevel: EnvironmentRiskLevel;
  routeInstruction: string;
  severity: NavigationDangerSeverity;
  spokenText: string;
  tone: NavigationVisionTone;
};

export type NavigationVisionRouteContext = {
  continueInstruction?: string | null;
  distanceToStepMeters?: number | null;
  nextStep?: NavigationStep | null;
  recentlyDangerous?: boolean;
  routeInstruction?: string | null;
};

type NavigationVisionCopy = {
  aiEyesActive: string;
  aiEyesLabel: string;
  aiEyesScanning: string;
  aiVisionUnavailable: string;
  cameraAnalysisLabel: string;
  constructionZoneAhead: string;
  crosswalkAhead: string;
  dangerAhead: string;
  dangerousObjectAhead: string;
  doNotContinueForward: string;
  fireDetectedNearby: string;
  highDanger: string;
  holeAhead: string;
  mediumDanger: string;
  moveBack: string;
  moveSlightlyLeft: string;
  moveSlightlyRight: string;
  movingDangerAhead: string;
  obstacleAhead: string;
  onYourLeft: string;
  onYourRight: string;
  pathClear: string;
  pathBlocked: string;
  personAhead: string;
  safeToContinue: string;
  safetyStatusLabel: string;
  sidewalkObstacleAhead: string;
  stairsAhead: string;
  straightAhead: string;
  stopAndWait: string;
  stopDangerDetected: string;
  then: string;
  vehicleAhead: string;
  wallAhead: string;
  warningPrefix: string;
};

type DirectionBias = 'center' | 'left' | 'right' | 'unknown';

const VISION_COPY: Record<AppLanguage, NavigationVisionCopy> = {
  ar: {
    aiEyesActive: '\u0627\u0644\u0631\u0624\u064a\u0629 \u0627\u0644\u0630\u0643\u064a\u0629 \u062c\u0627\u0647\u0632\u0629',
    aiEyesLabel: 'AI eyes',
    aiEyesScanning: '\u062c\u0627\u0631\u064d \u062a\u062d\u0644\u064a\u0644 \u0627\u0644\u0644\u0642\u0637\u0629',
    aiVisionUnavailable: 'AI vision is unavailable. GPS guidance remains active.',
    cameraAnalysisLabel: '\u0627\u0641\u062d\u0635 \u0627\u0644\u0622\u0646',
    constructionZoneAhead: 'Construction zone ahead',
    crosswalkAhead: 'Crosswalk ahead',
    dangerAhead: 'Danger ahead',
    dangerousObjectAhead: 'Dangerous object ahead',
    doNotContinueForward: 'Do not continue forward',
    fireDetectedNearby: 'Fire detected nearby',
    highDanger: 'High danger',
    holeAhead: 'Hole ahead',
    mediumDanger: 'Medium danger',
    moveBack: 'Move back',
    moveSlightlyLeft: 'Move slightly left',
    moveSlightlyRight: 'Move slightly right',
    movingDangerAhead: 'Moving danger ahead',
    obstacleAhead: 'Obstacle ahead',
    onYourLeft: 'On your left',
    onYourRight: 'On your right',
    pathClear: 'Path is clear',
    pathBlocked: 'Path blocked',
    personAhead: 'Person ahead',
    safeToContinue: 'Safe to continue',
    safetyStatusLabel: 'Safety status',
    sidewalkObstacleAhead: 'Sidewalk obstacle ahead',
    stairsAhead: 'Stairs ahead',
    straightAhead: 'Straight ahead',
    stopAndWait: 'Stop and wait',
    stopDangerDetected: '\u062a\u0645 \u0627\u0643\u062a\u0634\u0627\u0641 \u062e\u0637\u0631. \u062a\u0648\u0642\u0641 \u0641\u0648\u0631\u0627',
    then: 'Then',
    vehicleAhead: 'Vehicle ahead',
    wallAhead: 'Wall ahead',
    warningPrefix: '\u062a\u062d\u0630\u064a\u0631',
  },
  en: {
    aiEyesActive: 'AI vision ready',
    aiEyesLabel: 'AI eyes',
    aiEyesScanning: 'Analyzing capture',
    aiVisionUnavailable: 'AI vision is unavailable. GPS guidance remains active.',
    cameraAnalysisLabel: 'Scan now',
    constructionZoneAhead: 'Construction zone ahead',
    crosswalkAhead: 'Crosswalk ahead',
    dangerAhead: 'Danger ahead',
    dangerousObjectAhead: 'Dangerous object ahead',
    doNotContinueForward: 'Do not continue forward',
    fireDetectedNearby: 'Fire detected nearby',
    highDanger: 'High danger',
    holeAhead: 'Hole ahead',
    mediumDanger: 'Medium danger',
    moveBack: 'Move back',
    moveSlightlyLeft: 'Move slightly left',
    moveSlightlyRight: 'Move slightly right',
    movingDangerAhead: 'Moving danger ahead',
    obstacleAhead: 'Obstacle ahead',
    onYourLeft: 'On your left',
    onYourRight: 'On your right',
    pathClear: 'Path is clear',
    pathBlocked: 'Path blocked',
    personAhead: 'Person ahead',
    safeToContinue: 'Safe to continue',
    safetyStatusLabel: 'Safety status',
    sidewalkObstacleAhead: 'Sidewalk obstacle ahead',
    stairsAhead: 'Stairs ahead',
    straightAhead: 'Straight ahead',
    stopAndWait: 'Stop and wait',
    stopDangerDetected: 'Danger detected. Stop immediately',
    then: 'Then',
    vehicleAhead: 'Vehicle ahead',
    wallAhead: 'Wall ahead',
    warningPrefix: 'Warning',
  },
  fr: {
    aiEyesActive: 'Vision IA prete',
    aiEyesLabel: 'Yeux IA',
    aiEyesScanning: 'Analyse de la capture',
    aiVisionUnavailable: "La vision IA est indisponible. Le guidage GPS reste actif.",
    cameraAnalysisLabel: 'Scanner maintenant',
    constructionZoneAhead: 'Zone de travaux devant',
    crosswalkAhead: 'Passage pieton devant',
    dangerAhead: 'Danger devant',
    dangerousObjectAhead: 'Objet dangereux devant',
    doNotContinueForward: 'Ne continuez pas tout droit',
    fireDetectedNearby: 'Feu detecte a proximite',
    highDanger: 'Danger grave',
    holeAhead: 'Trou devant',
    mediumDanger: 'Danger moyen',
    moveBack: 'Reculez',
    moveSlightlyLeft: 'Decalez-vous legerement a gauche',
    moveSlightlyRight: 'Decalez-vous legerement a droite',
    movingDangerAhead: 'Danger mobile devant',
    obstacleAhead: 'Obstacle devant',
    onYourLeft: 'Sur votre gauche',
    onYourRight: 'Sur votre droite',
    pathClear: 'Le chemin est degage',
    pathBlocked: 'Passage bloque',
    personAhead: 'Personne devant',
    safeToContinue: 'Vous pouvez reprendre',
    safetyStatusLabel: 'Etat de securite',
    sidewalkObstacleAhead: 'Obstacle sur le trottoir',
    stairsAhead: 'Escaliers devant',
    straightAhead: 'Droit devant',
    stopAndWait: 'Arretez-vous et attendez',
    stopDangerDetected: 'Danger detecte. Arretez-vous immediatement',
    then: 'Puis',
    vehicleAhead: 'Vehicule devant',
    wallAhead: 'Mur devant',
    warningPrefix: 'Attention',
  },
};

const VEHICLE_KEYWORDS = [
  'vehicle',
  'car',
  'truck',
  'bus',
  'van',
  'motorcycle',
  'bike',
  'bicycle',
  'scooter',
  'train',
];
const FIRE_KEYWORDS = ['fire', 'flame', 'smoke', 'burning', 'heat'];
const STAIRS_KEYWORDS = ['stairs', 'stair', 'steps', 'step', 'escalator'];
const HOLE_KEYWORDS = ['hole', 'pit', 'drop', 'drop off', 'ditch', 'gap', 'drain', 'trench'];
const WALL_KEYWORDS = ['wall', 'barrier', 'fence', 'gate', 'door', 'glass'];
const PEOPLE_KEYWORDS = [
  'person',
  'people',
  'pedestrian',
  'man',
  'woman',
  'child',
  'crowd',
  'human',
];
const CONSTRUCTION_KEYWORDS = [
  'construction',
  'construction zone',
  'road work',
  'roadwork',
  'work zone',
  'worksite',
  'work site',
  'worker',
  'workers',
  'scaffold',
  'scaffolding',
  'debris',
  'excavator',
  'barrier tape',
];
const SIDEWALK_KEYWORDS = ['sidewalk', 'pavement', 'curb', 'trottoir'];
const MOVING_DANGER_KEYWORDS = ['moving', 'approaching', 'coming', 'fast'];
const CROSSWALK_KEYWORDS = ['crosswalk', 'zebra', 'pedestrian crossing', 'crossing'];
const OBSTACLE_KEYWORDS = ['obstacle', 'pole', 'cable', 'wire', 'trash', 'cone', 'block'];
const BLOCKING_PATH_KEYWORDS = [
  'blocked path',
  'blocking path',
  'blocking the path',
  'blocking part of the path',
  'blocking the center path',
  'partially blocked',
  'fully blocked',
  'completely blocked',
  'in the way',
  'in the path',
  'no clear path',
  'path blocked',
  'walking corridor blocked',
  'walking corridor',
  'walking lane blocked',
  'extends into the walking corridor',
  'narrows the path',
  'narrowed path',
  'narrow passage',
];
const COLLISION_RISK_KEYWORDS = [
  'collision risk',
  'risk of collision',
  'could collide',
  'collision ahead',
  'approaching',
  'approach',
  'coming toward',
  'coming towards',
  'moving toward',
  'moving towards',
  'reversing',
  'crossing the path',
  'fast pedestrian',
  'fast moving',
];
const CLEAR_PATH_KEYWORDS = ['clear path', 'path is clear', 'open path', 'walkway clear'];
const DANGEROUS_OBJECT_KEYWORDS = [
  'knife',
  'blade',
  'sharp',
  'broken glass',
  'glass shard',
  'metal bar',
  'tool',
  'electric',
  'exposed wire',
];
const HIGH_DANGER_KEYWORDS = [
  'danger detected',
  'fire',
  'smoke',
  'flame',
  'burning',
  'large hole',
  'big hole',
  'deep hole',
  'drop off',
  'drop-off',
  'fall risk',
  'open stair edge',
  'open stairwell',
  'major obstacle',
  'large obstacle',
  'major blockage',
  'major hazard',
  'immediate danger',
];
const FALL_RISK_KEYWORDS = [
  'fall risk',
  'drop off',
  'drop-off',
  'open stair edge',
  'open stairwell',
  'descending',
  'edge',
  'hole',
  'pit',
  'trench',
];
const MAJOR_OBSTACLE_KEYWORDS = [
  'major obstacle',
  'large obstacle',
  'major blockage',
  'fully blocked',
  'completely blocked',
  'large hole',
  'deep hole',
];
const GENERIC_CONTEXT_OBJECT_KEYWORDS = [
  'bag',
  'bed',
  'book',
  'bottle',
  'chair',
  'computer',
  'cup',
  'desk',
  'laptop',
  'phone',
  'plant',
  'sofa',
  'table',
  'television',
  'tv',
];
const IMMEDIATE_PATH_KEYWORDS = ['ahead', 'center', 'centre', 'close', 'front', 'immediate', 'near'];

function normalizeText(value: string): string {
  return value
    .normalize('NFKD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function includesAny(text: string, patterns: readonly string[]): boolean {
  return patterns.some((pattern) => text.includes(pattern));
}

function getRiskRank(level: EnvironmentRiskLevel): number {
  switch (level) {
    case 'critical':
      return 4;
    case 'high':
      return 3;
    case 'medium':
      return 2;
    case 'low':
      return 1;
    default:
      return 0;
  }
}

function getDirectionBias(value: string): DirectionBias {
  const normalized = normalizeText(value);
  if (!normalized) {
    return 'unknown';
  }

  if (normalized.includes('left')) {
    return 'left';
  }
  if (normalized.includes('right')) {
    return 'right';
  }
  if (
    normalized.includes('center') ||
    normalized.includes('ahead') ||
    normalized.includes('front')
  ) {
    return 'center';
  }
  return 'unknown';
}

function isImmediatePathDescriptor(value: string): boolean {
  return includesAny(normalizeText(value), IMMEDIATE_PATH_KEYWORDS);
}

function isWalkingPathCue(value: string): boolean {
  const normalized = normalizeText(value);
  if (!normalized) {
    return false;
  }

  const bias = getDirectionBias(normalized);
  return isImmediatePathDescriptor(normalized) && bias !== 'left' && bias !== 'right';
}

function getEntryCueText(
  entry: VisionEnvironmentEntity | VisionEnvironmentHazard | null | undefined
): string {
  if (!entry) {
    return '';
  }

  if ('type' in entry) {
    return [entry.type, entry.position, entry.reason].filter(Boolean).join(' ');
  }

  return [entry.name, entry.position, entry.distance].filter(Boolean).join(' ');
}

function isEntryInWalkingPath(
  entry: VisionEnvironmentEntity | VisionEnvironmentHazard | null | undefined
): boolean {
  return isWalkingPathCue(getEntryCueText(entry));
}

function isLikelyMovingCollisionThreat(
  entry: VisionEnvironmentEntity | VisionEnvironmentHazard | null | undefined
): boolean {
  return includesAny(
    normalizeText(getEntryCueText(entry)),
    [...MOVING_DANGER_KEYWORDS, ...COLLISION_RISK_KEYWORDS]
  );
}

function getRiskLevelFromRank(rank: number): EnvironmentRiskLevel {
  if (rank >= 4) {
    return 'critical';
  }

  if (rank >= 3) {
    return 'high';
  }

  if (rank >= 2) {
    return 'medium';
  }

  if (rank >= 1) {
    return 'low';
  }

  return 'none';
}

function joinSentences(parts: Array<string | null | undefined>): string {
  return parts
    .map((value) => (value ?? '').trim())
    .filter(Boolean)
    .join('. ')
    .replace(/\.\./g, '.')
    .trim();
}

function findFirstMatchingEntity(
  entries: VisionEnvironmentEntity[],
  patterns: readonly string[]
): VisionEnvironmentEntity | null {
  return (
    entries.find((entry) =>
      includesAny(
        normalizeText([entry.name, entry.position, entry.distance].filter(Boolean).join(' ')),
        patterns
      )
    ) ?? null
  );
}

function isLikelyNavigationalObstacle(entry: VisionEnvironmentEntity | null): boolean {
  if (!entry) {
    return false;
  }

  const normalized = normalizeText([entry.name, entry.position, entry.distance].join(' '));
  if (!normalized) {
    return false;
  }

  if (
    includesAny(normalized, [
      ...OBSTACLE_KEYWORDS,
      ...SIDEWALK_KEYWORDS,
      ...WALL_KEYWORDS,
      ...STAIRS_KEYWORDS,
      ...HOLE_KEYWORDS,
      ...DANGEROUS_OBJECT_KEYWORDS,
    ])
  ) {
    return true;
  }

  if (includesAny(normalized, GENERIC_CONTEXT_OBJECT_KEYWORDS)) {
    return false;
  }

  return isImmediatePathDescriptor(normalized);
}

function findFirstMatchingHazard(
  entries: VisionEnvironmentHazard[],
  patterns: readonly string[]
): VisionEnvironmentHazard | null {
  return (
    entries.find((entry) =>
      includesAny(
        normalizeText([entry.type, entry.position, entry.reason].filter(Boolean).join(' ')),
        patterns
      )
    ) ?? null
  );
}

function findCrosswalk(result: VisionEnvironmentAnalysisResult) {
  return (
    findFirstMatchingEntity(result.objects, CROSSWALK_KEYWORDS) ||
    findFirstMatchingEntity(result.obstacles, CROSSWALK_KEYWORDS) ||
    findFirstMatchingHazard(result.hazards, CROSSWALK_KEYWORDS)
  );
}

function getMovementCue(
  bias: DirectionBias,
  riskRank: number,
  copy: NavigationVisionCopy
): string | null {
  if (riskRank >= 3 && bias === 'center') {
    return null;
  }

  if (bias === 'left') {
    return copy.moveSlightlyRight;
  }

  if (bias === 'right') {
    return copy.moveSlightlyLeft;
  }

  return null;
}

function getProtectionCue(
  alertType: string,
  bias: DirectionBias,
  riskRank: number,
  pathBlocked: boolean,
  copy: NavigationVisionCopy
): string | null {
  if (alertType === 'vehicle' || alertType === 'moving_danger') {
    return copy.stopAndWait;
  }

  if (alertType === 'fire') {
    if (bias === 'left') {
      return copy.moveSlightlyRight;
    }
    if (bias === 'right') {
      return copy.moveSlightlyLeft;
    }
    return copy.moveBack;
  }

  if (alertType === 'hole' || alertType === 'dangerous_object') {
    if (bias === 'left') {
      return copy.moveSlightlyRight;
    }
    if (bias === 'right') {
      return copy.moveSlightlyLeft;
    }
    return copy.moveBack;
  }

  if (alertType === 'stairs') {
    return getMovementCue(bias, riskRank, copy) ?? copy.doNotContinueForward;
  }

  if (pathBlocked && (bias === 'center' || bias === 'unknown')) {
    return riskRank >= 3 ? copy.moveBack : copy.doNotContinueForward;
  }

  if (riskRank >= 3 && (bias === 'center' || bias === 'unknown')) {
    return copy.doNotContinueForward;
  }

  return getMovementCue(bias, riskRank, copy);
}

function getPositionCue(
  bias: DirectionBias,
  alertType: string,
  copy: NavigationVisionCopy
): string | null {
  if (alertType === 'clear') {
    return null;
  }

  switch (bias) {
    case 'left':
      return copy.onYourLeft;
    case 'right':
      return copy.onYourRight;
    case 'center':
      return copy.straightAhead;
    default:
      return null;
  }
}

function getImmediateRouteCue(
  routeContext: NavigationVisionRouteContext,
  copy: NavigationVisionCopy,
  riskRank: number
): string | null {
  const routeInstruction = routeContext.routeInstruction?.trim();
  const continueInstruction = routeContext.continueInstruction?.trim();
  const recentlyDangerous = routeContext.recentlyDangerous ?? false;
  const distanceToStep = routeContext.distanceToStepMeters ?? Number.POSITIVE_INFINITY;
  if (riskRank >= 3) {
    return null;
  }

  if (routeInstruction && distanceToStep <= 12) {
    return routeInstruction;
  }

  if (routeInstruction && distanceToStep <= 24) {
    return `${copy.then} ${routeInstruction.toLowerCase()}`;
  }

  if (continueInstruction) {
    return continueInstruction;
  }

  if (routeInstruction && recentlyDangerous) {
    return routeInstruction;
  }

  return null;
}

function cueAlreadyCovered(primaryCue: string, secondaryCue: string): boolean {
  const normalizedPrimaryCue = normalizeText(primaryCue);
  const normalizedSecondaryCue = normalizeText(secondaryCue);
  return Boolean(normalizedPrimaryCue && normalizedSecondaryCue)
    && normalizedPrimaryCue.includes(normalizedSecondaryCue);
}

function buildSeverityCue(
  severity: NavigationDangerSeverity,
  copy: NavigationVisionCopy
): string | null {
  switch (severity) {
    case 'high':
      return copy.highDanger;
    case 'medium':
      return copy.mediumDanger;
    default:
      return null;
  }
}

function buildDetailText(result: VisionEnvironmentAnalysisResult): string {
  return [result.summary, result.recommendedAction].filter(Boolean).join(' ').trim();
}

function buildEnvironmentDescription(result: VisionEnvironmentAnalysisResult): string {
  const summary = result.summary.trim();
  const spokenAlert = result.spokenAlert.trim();
  return summary || spokenAlert;
}

function buildDangerDescription(result: VisionEnvironmentAnalysisResult): string {
  if (getRiskRank(result.riskLevel) < 2) {
    return '';
  }

  const firstHazard = result.hazards[0];
  if (firstHazard) {
    return [firstHazard.type, firstHazard.position, firstHazard.reason]
      .filter(Boolean)
      .join(' ')
      .trim();
  }

  const firstObstacle = result.obstacles[0];
  if (firstObstacle) {
    return [firstObstacle.name, firstObstacle.position, firstObstacle.distance]
      .filter(Boolean)
      .join(' ')
      .trim();
  }

  return result.recommendedAction.trim();
}

type GuidanceCueSource = {
  distance: string;
  label: string;
  position: string;
};

function createCueSourceFromEntity(entry: VisionEnvironmentEntity | null): GuidanceCueSource | null {
  if (!entry) {
    return null;
  }

  const label = entry.name.trim();
  if (!label) {
    return null;
  }

  return {
    distance: entry.distance,
    label,
    position: entry.position,
  };
}

function createCueSourceFromHazard(entry: VisionEnvironmentHazard | null): GuidanceCueSource | null {
  if (!entry) {
    return null;
  }

  const label = entry.type.trim() || entry.reason.trim();
  if (!label) {
    return null;
  }

  return {
    distance: '',
    label,
    position: entry.position,
  };
}

function buildCueSourceContextText(source: GuidanceCueSource | null): string {
  if (!source) {
    return '';
  }

  return [source.label, source.position, source.distance].filter(Boolean).join(' ');
}

function isCueSourceInWalkingPath(source: GuidanceCueSource | null): boolean {
  return source ? isWalkingPathCue(buildCueSourceContextText(source)) : false;
}

function isCueSourceImmediate(source: GuidanceCueSource | null): boolean {
  return source ? isImmediatePathDescriptor(buildCueSourceContextText(source)) : false;
}

function getCueSourceBias(source: GuidanceCueSource | null): DirectionBias {
  if (!source) {
    return 'unknown';
  }

  return getDirectionBias([source.position, source.distance].filter(Boolean).join(' '));
}

function findPrimaryObjectCueSource(
  result: VisionEnvironmentAnalysisResult
): GuidanceCueSource | null {
  const entry =
    result.objects.find((candidate) => {
      const normalized = normalizeText(
        [candidate.name, candidate.position, candidate.distance].filter(Boolean).join(' ')
      );
      return Boolean(normalized)
        && (
          isImmediatePathDescriptor(normalized)
          || getDirectionBias(candidate.position) !== 'unknown'
          || includesAny(normalized, [
            ...VEHICLE_KEYWORDS,
            ...FIRE_KEYWORDS,
            ...STAIRS_KEYWORDS,
            ...HOLE_KEYWORDS,
            ...WALL_KEYWORDS,
            ...PEOPLE_KEYWORDS,
            ...OBSTACLE_KEYWORDS,
            ...GENERIC_CONTEXT_OBJECT_KEYWORDS,
          ])
        );
    }) ??
    result.objects[0] ??
    null;

  return createCueSourceFromEntity(entry);
}

function findSpecificCueSource(
  result: VisionEnvironmentAnalysisResult,
  alertType: string
): GuidanceCueSource | null {
  const crosswalk = findCrosswalk(result);
  const firstRelevantObstacle =
    createCueSourceFromEntity(result.obstacles[0] ?? null) ||
    createCueSourceFromHazard(result.hazards[0] ?? null) ||
    findPrimaryObjectCueSource(result);

  switch (alertType) {
    case 'fire':
      return (
        createCueSourceFromHazard(findFirstMatchingHazard(result.hazards, FIRE_KEYWORDS)) ||
        createCueSourceFromEntity(findFirstMatchingEntity(result.obstacles, FIRE_KEYWORDS)) ||
        createCueSourceFromEntity(findFirstMatchingEntity(result.objects, FIRE_KEYWORDS))
      );
    case 'crosswalk':
      return crosswalk
        ? 'type' in crosswalk
          ? createCueSourceFromHazard(crosswalk)
          : createCueSourceFromEntity(crosswalk)
        : null;
    case 'vehicle':
      return (
        createCueSourceFromHazard(findFirstMatchingHazard(result.hazards, VEHICLE_KEYWORDS)) ||
        createCueSourceFromEntity(findFirstMatchingEntity(result.obstacles, VEHICLE_KEYWORDS)) ||
        createCueSourceFromEntity(findFirstMatchingEntity(result.objects, VEHICLE_KEYWORDS))
      );
    case 'moving_danger':
      return (
        createCueSourceFromHazard(findFirstMatchingHazard(result.hazards, MOVING_DANGER_KEYWORDS)) ||
        createCueSourceFromHazard(findFirstMatchingHazard(result.hazards, VEHICLE_KEYWORDS)) ||
        createCueSourceFromEntity(findFirstMatchingEntity(result.obstacles, VEHICLE_KEYWORDS)) ||
        createCueSourceFromEntity(findFirstMatchingEntity(result.objects, VEHICLE_KEYWORDS))
      );
    case 'stairs':
      return (
        createCueSourceFromHazard(findFirstMatchingHazard(result.hazards, STAIRS_KEYWORDS)) ||
        createCueSourceFromEntity(findFirstMatchingEntity(result.obstacles, STAIRS_KEYWORDS)) ||
        createCueSourceFromEntity(findFirstMatchingEntity(result.objects, STAIRS_KEYWORDS))
      );
    case 'hole':
      return (
        createCueSourceFromHazard(findFirstMatchingHazard(result.hazards, HOLE_KEYWORDS)) ||
        createCueSourceFromEntity(findFirstMatchingEntity(result.obstacles, HOLE_KEYWORDS))
      );
    case 'dangerous_object':
      return (
        createCueSourceFromHazard(findFirstMatchingHazard(result.hazards, DANGEROUS_OBJECT_KEYWORDS)) ||
        createCueSourceFromEntity(findFirstMatchingEntity(result.obstacles, DANGEROUS_OBJECT_KEYWORDS)) ||
        createCueSourceFromEntity(findFirstMatchingEntity(result.objects, DANGEROUS_OBJECT_KEYWORDS))
      );
    case 'construction':
      return (
        createCueSourceFromHazard(findFirstMatchingHazard(result.hazards, CONSTRUCTION_KEYWORDS)) ||
        createCueSourceFromEntity(findFirstMatchingEntity(result.obstacles, CONSTRUCTION_KEYWORDS)) ||
        createCueSourceFromEntity(findFirstMatchingEntity(result.objects, CONSTRUCTION_KEYWORDS))
      );
    case 'wall':
      return (
        createCueSourceFromHazard(findFirstMatchingHazard(result.hazards, WALL_KEYWORDS)) ||
        createCueSourceFromEntity(findFirstMatchingEntity(result.obstacles, WALL_KEYWORDS)) ||
        createCueSourceFromEntity(findFirstMatchingEntity(result.objects, WALL_KEYWORDS))
      );
    case 'sidewalk':
      return (
        createCueSourceFromHazard(findFirstMatchingHazard(result.hazards, SIDEWALK_KEYWORDS)) ||
        createCueSourceFromEntity(findFirstMatchingEntity(result.obstacles, SIDEWALK_KEYWORDS))
      );
    case 'person':
      return (
        createCueSourceFromHazard(findFirstMatchingHazard(result.hazards, PEOPLE_KEYWORDS)) ||
        createCueSourceFromEntity(findFirstMatchingEntity(result.obstacles, PEOPLE_KEYWORDS)) ||
        createCueSourceFromEntity(findFirstMatchingEntity(result.objects, PEOPLE_KEYWORDS))
      );
    case 'obstacle':
      return firstRelevantObstacle;
    case 'danger':
      return (
        createCueSourceFromHazard(result.hazards[0] ?? null) ||
        createCueSourceFromEntity(result.obstacles[0] ?? null) ||
        findPrimaryObjectCueSource(result)
      );
    case 'clear':
      return findPrimaryObjectCueSource(result);
    default:
      return firstRelevantObstacle;
  }
}

function buildSpecificSceneCue(
  result: VisionEnvironmentAnalysisResult,
  alertType: string,
  copy: NavigationVisionCopy
): string | null {
  const source = findSpecificCueSource(result, alertType);
  if (!source) {
    return null;
  }

  const label = source.label.trim().replace(/[.!?]+$/g, '');
  if (!label) {
    return null;
  }

  const positionCue = getPositionCue(
    getDirectionBias([source.position, source.distance].filter(Boolean).join(' ')),
    alertType,
    copy
  );

  if (!positionCue) {
    return label;
  }

  const normalizedLabel = normalizeText(label);
  const normalizedPositionCue = normalizeText(positionCue);
  if (!normalizedPositionCue || normalizedLabel.includes(normalizedPositionCue)) {
    return label;
  }

  return `${label} ${positionCue.toLowerCase()}`.trim();
}

function buildObstacleBias(result: VisionEnvironmentAnalysisResult): DirectionBias {
  const firstObstacle = result.obstacles[0];
  if (firstObstacle) {
    return getDirectionBias(firstObstacle.position);
  }

  const firstHazard = result.hazards[0];
  if (firstHazard) {
    return getDirectionBias(firstHazard.position);
  }

  const firstObject = result.objects[0];
  if (firstObject) {
    return getDirectionBias(firstObject.position);
  }

  return getDirectionBias(result.summary);
}

function buildResultContextText(result: VisionEnvironmentAnalysisResult): string {
  const entityText = [...result.hazards, ...result.obstacles, ...result.objects]
    .map((entry) =>
      'type' in entry
        ? [entry.type, entry.position, entry.reason].filter(Boolean).join(' ')
        : [entry.name, entry.position, entry.distance].filter(Boolean).join(' ')
    )
    .join(' ');

  return normalizeText(
    [result.summary, result.spokenAlert, result.recommendedAction, entityText].filter(Boolean).join(' ')
  );
}

function isPathBlocked(result: VisionEnvironmentAnalysisResult): boolean {
  const normalized = buildResultContextText(result);
  if (!normalized) {
    return false;
  }

  return includesAny(normalized, BLOCKING_PATH_KEYWORDS) && !includesAny(normalized, CLEAR_PATH_KEYWORDS);
}

type GuidanceTemplate = {
  alertType: string;
  baseCue: string;
  bias: DirectionBias;
};

type NavigationRiskContext = {
  collisionRisk: boolean;
  explicitHazardRisk: boolean;
  fallRisk: boolean;
  highDanger: boolean;
  majorObstacle: boolean;
  pathBlocked: boolean;
  source: GuidanceCueSource | null;
  sourceImmediate: boolean;
  sourceInWalkingPath: boolean;
  sourceSideOnly: boolean;
};

function buildNavigationRiskContext(
  result: VisionEnvironmentAnalysisResult,
  alertType: string,
  pathBlocked: boolean
): NavigationRiskContext {
  const normalizedContext = buildResultContextText(result);
  const source = findSpecificCueSource(result, alertType);
  const sourceBias = getCueSourceBias(source);
  const sourceInWalkingPath = isCueSourceInWalkingPath(source);
  const sourceImmediate = isCueSourceImmediate(source);
  const collisionRisk = includesAny(normalizedContext, COLLISION_RISK_KEYWORDS);
  const highDanger = includesAny(normalizedContext, HIGH_DANGER_KEYWORDS);
  const fallRisk = includesAny(normalizedContext, FALL_RISK_KEYWORDS);
  const majorObstacle = includesAny(normalizedContext, MAJOR_OBSTACLE_KEYWORDS);
  const explicitHazardRisk = result.hazards.some((hazard) => getRiskRank(hazard.severity) >= 2);
  const sourceSideOnly =
    (sourceBias === 'left' || sourceBias === 'right') &&
    !sourceInWalkingPath &&
    !sourceImmediate &&
    !pathBlocked &&
    !collisionRisk;

  return {
    collisionRisk,
    explicitHazardRisk,
    fallRisk,
    highDanger,
    majorObstacle,
    pathBlocked,
    source,
    sourceImmediate,
    sourceInWalkingPath,
    sourceSideOnly,
  };
}

function resolveEffectiveRiskRank(
  alertType: string,
  detectedRiskRank: number,
  riskContext: NavigationRiskContext
): number {
  switch (alertType) {
    case 'fire':
    case 'moving_danger':
      return Math.max(detectedRiskRank, 3);
    case 'vehicle':
      if (riskContext.collisionRisk || riskContext.highDanger) {
        return Math.max(detectedRiskRank, 3);
      }
      if (
        riskContext.pathBlocked ||
        riskContext.sourceInWalkingPath ||
        (detectedRiskRank >= 2 &&
          riskContext.explicitHazardRisk &&
          !riskContext.sourceSideOnly &&
          (riskContext.sourceImmediate || riskContext.sourceInWalkingPath))
      ) {
        return Math.max(detectedRiskRank, 2);
      }
      return 0;
    case 'stairs':
      if (
        riskContext.fallRisk &&
        (riskContext.pathBlocked ||
          riskContext.sourceInWalkingPath ||
          riskContext.sourceImmediate ||
          detectedRiskRank >= 3)
      ) {
        return Math.max(detectedRiskRank, 3);
      }
      if (
        riskContext.pathBlocked ||
        riskContext.sourceInWalkingPath ||
        (detectedRiskRank >= 2 &&
          !riskContext.sourceSideOnly &&
          (riskContext.sourceImmediate || riskContext.explicitHazardRisk))
      ) {
        return Math.max(detectedRiskRank, 2);
      }
      return 0;
    case 'hole':
      if (
        riskContext.pathBlocked ||
        riskContext.sourceInWalkingPath ||
        riskContext.fallRisk ||
        riskContext.highDanger ||
        detectedRiskRank >= 3
      ) {
        return Math.max(detectedRiskRank, 3);
      }
      return 0;
    case 'dangerous_object':
      if (
        riskContext.pathBlocked ||
        riskContext.sourceInWalkingPath ||
        riskContext.sourceImmediate ||
        riskContext.highDanger
      ) {
        return riskContext.highDanger ? Math.max(detectedRiskRank, 3) : Math.max(detectedRiskRank, 2);
      }
      return 0;
    case 'construction':
    case 'wall':
    case 'sidewalk':
    case 'person':
    case 'obstacle':
      if (
        riskContext.collisionRisk ||
        riskContext.pathBlocked ||
        riskContext.sourceInWalkingPath
      ) {
        return riskContext.highDanger || riskContext.majorObstacle
          ? Math.max(detectedRiskRank, 3)
          : Math.max(detectedRiskRank, 2);
      }
      if (
        detectedRiskRank >= 2 &&
        riskContext.explicitHazardRisk &&
        !riskContext.sourceSideOnly &&
        (riskContext.sourceImmediate || riskContext.highDanger)
      ) {
        return riskContext.highDanger || riskContext.majorObstacle
          ? Math.max(detectedRiskRank, 3)
          : Math.max(detectedRiskRank, 2);
      }
      return 0;
    case 'danger':
      if (
        riskContext.collisionRisk ||
        riskContext.pathBlocked ||
        riskContext.highDanger ||
        riskContext.explicitHazardRisk
      ) {
        return riskContext.highDanger || detectedRiskRank >= 3
          ? Math.max(detectedRiskRank, 3)
          : Math.max(detectedRiskRank, 2);
      }
      return 0;
    case 'crosswalk':
    case 'clear':
      return 0;
    default:
      return detectedRiskRank >= 2 && (riskContext.pathBlocked || riskContext.explicitHazardRisk)
        ? Math.max(detectedRiskRank, 2)
        : 0;
  }
}

function resolveGuidanceTemplate(
  result: VisionEnvironmentAnalysisResult,
  copy: NavigationVisionCopy
): GuidanceTemplate {
  const obstacleBias = buildObstacleBias(result);
  const pathBlocked = isPathBlocked(result);
  const detectedRiskRank = getRiskRank(result.riskLevel);

  const fireHazard =
    findFirstMatchingHazard(result.hazards, FIRE_KEYWORDS) ||
    findFirstMatchingEntity(result.obstacles, FIRE_KEYWORDS) ||
    findFirstMatchingEntity(result.objects, FIRE_KEYWORDS);
  if (fireHazard) {
    return {
      alertType: 'fire',
      baseCue: copy.fireDetectedNearby,
      bias: getDirectionBias(fireHazard.position),
    };
  }

  const vehicleHazard =
    findFirstMatchingHazard(result.hazards, VEHICLE_KEYWORDS) ||
    findFirstMatchingEntity(result.obstacles, VEHICLE_KEYWORDS) ||
    findFirstMatchingEntity(result.objects, VEHICLE_KEYWORDS);
  if (
    vehicleHazard &&
    (
      isLikelyMovingCollisionThreat(vehicleHazard) ||
      (detectedRiskRank >= 3 && (pathBlocked || isEntryInWalkingPath(vehicleHazard)))
    )
  ) {
    return {
      alertType: 'vehicle',
      baseCue: copy.vehicleAhead,
      bias: getDirectionBias(vehicleHazard.position),
    };
  }

  const movingDanger = findFirstMatchingHazard(result.hazards, MOVING_DANGER_KEYWORDS);
  if (movingDanger) {
    return {
      alertType: 'moving_danger',
      baseCue: copy.movingDangerAhead,
      bias: getDirectionBias(movingDanger.position),
    };
  }

  const stairsHazard =
    findFirstMatchingHazard(result.hazards, STAIRS_KEYWORDS) ||
    findFirstMatchingEntity(result.obstacles, STAIRS_KEYWORDS) ||
    findFirstMatchingEntity(result.objects, STAIRS_KEYWORDS);
  if (stairsHazard && (pathBlocked || detectedRiskRank >= 2 || isEntryInWalkingPath(stairsHazard))) {
    return {
      alertType: 'stairs',
      baseCue: copy.stairsAhead,
      bias: getDirectionBias(stairsHazard.position),
    };
  }

  const holeHazard =
    findFirstMatchingHazard(result.hazards, HOLE_KEYWORDS) ||
    findFirstMatchingEntity(result.obstacles, HOLE_KEYWORDS);
  if (holeHazard && (pathBlocked || detectedRiskRank >= 2 || isEntryInWalkingPath(holeHazard))) {
    return {
      alertType: 'hole',
      baseCue: copy.holeAhead,
      bias: getDirectionBias(holeHazard.position),
    };
  }

  const dangerousObjectHazard =
    findFirstMatchingHazard(result.hazards, DANGEROUS_OBJECT_KEYWORDS) ||
    findFirstMatchingEntity(result.obstacles, DANGEROUS_OBJECT_KEYWORDS) ||
    findFirstMatchingEntity(result.objects, DANGEROUS_OBJECT_KEYWORDS);
  if (dangerousObjectHazard) {
    return {
      alertType: 'dangerous_object',
      baseCue: copy.dangerousObjectAhead,
      bias: getDirectionBias(dangerousObjectHazard.position),
    };
  }

  const constructionHazard =
    findFirstMatchingHazard(result.hazards, CONSTRUCTION_KEYWORDS) ||
    findFirstMatchingEntity(result.obstacles, CONSTRUCTION_KEYWORDS) ||
    findFirstMatchingEntity(result.objects, CONSTRUCTION_KEYWORDS);
  if (constructionHazard && (pathBlocked || detectedRiskRank >= 2)) {
    return {
      alertType: 'construction',
      baseCue: pathBlocked ? copy.pathBlocked : copy.constructionZoneAhead,
      bias: getDirectionBias(constructionHazard.position),
    };
  }

  const wallHazard =
    findFirstMatchingHazard(result.hazards, WALL_KEYWORDS) ||
    findFirstMatchingEntity(result.obstacles, WALL_KEYWORDS) ||
    findFirstMatchingEntity(result.objects, WALL_KEYWORDS);
  if (wallHazard && (pathBlocked || detectedRiskRank >= 2)) {
    return {
      alertType: 'wall',
      baseCue: pathBlocked ? copy.pathBlocked : copy.wallAhead,
      bias: getDirectionBias(wallHazard.position),
    };
  }

  const sidewalkHazard =
    findFirstMatchingHazard(result.hazards, SIDEWALK_KEYWORDS) ||
    findFirstMatchingEntity(result.obstacles, SIDEWALK_KEYWORDS);
  if (sidewalkHazard && (pathBlocked || detectedRiskRank >= 2)) {
    return {
      alertType: 'sidewalk',
      baseCue: pathBlocked ? copy.pathBlocked : copy.sidewalkObstacleAhead,
      bias: getDirectionBias(sidewalkHazard.position),
    };
  }

  const personHazard =
    findFirstMatchingHazard(result.hazards, PEOPLE_KEYWORDS) ||
    findFirstMatchingEntity(result.obstacles, PEOPLE_KEYWORDS) ||
    findFirstMatchingEntity(result.objects, PEOPLE_KEYWORDS);
  if (personHazard && (pathBlocked || getRiskRank(result.riskLevel) >= 2)) {
    return {
      alertType: 'person',
      baseCue: pathBlocked ? copy.pathBlocked : copy.personAhead,
      bias: getDirectionBias(personHazard.position),
    };
  }

  const obstacleHazard =
    findFirstMatchingHazard(result.hazards, OBSTACLE_KEYWORDS) ||
    findFirstMatchingEntity(result.obstacles, OBSTACLE_KEYWORDS) ||
    (isLikelyNavigationalObstacle(result.obstacles[0] ?? null) ? result.obstacles[0] : null) ||
    null;
  if (obstacleHazard && (pathBlocked || detectedRiskRank >= 2)) {
    return {
      alertType: 'obstacle',
      baseCue: pathBlocked ? copy.pathBlocked : copy.obstacleAhead,
      bias: getDirectionBias(obstacleHazard.position),
    };
  }

  if (findCrosswalk(result)) {
    return {
      alertType: 'crosswalk',
      baseCue: copy.crosswalkAhead,
      bias: obstacleBias,
    };
  }

  if (detectedRiskRank >= 3) {
    return {
      alertType: 'danger',
      baseCue: copy.dangerAhead,
      bias: obstacleBias,
    };
  }

  if (detectedRiskRank >= 2) {
    return {
      alertType: 'danger',
      baseCue: copy.dangerAhead,
      bias: obstacleBias,
    };
  }

  return {
    alertType: 'clear',
    baseCue: copy.pathClear,
    bias: obstacleBias,
  };
}

export function getNavigationVisionCopy(language: AppLanguage): NavigationVisionCopy {
  return VISION_COPY[language] ?? VISION_COPY.en;
}

export function getNavigationVisionRiskRank(level: EnvironmentRiskLevel): number {
  return getRiskRank(level);
}

export function buildNavigationVisionGuidance(
  result: VisionEnvironmentAnalysisResult,
  options: {
    language: AppLanguage;
    routeContext?: NavigationVisionRouteContext;
  }
): NavigationVisionGuidance {
  const copy = getNavigationVisionCopy(options.language);
  const detectedRiskRank = getRiskRank(result.riskLevel);
  const recentlyDangerous = options.routeContext?.recentlyDangerous ?? false;
  const { alertType, baseCue, bias } = resolveGuidanceTemplate(result, copy);
  const pathBlocked = isPathBlocked(result);
  const riskContext = buildNavigationRiskContext(result, alertType, pathBlocked);
  const effectiveRiskRank = resolveEffectiveRiskRank(alertType, detectedRiskRank, riskContext);

  const movementCue = getMovementCue(bias, effectiveRiskRank, copy);
  const protectionCue = getProtectionCue(
    alertType,
    bias,
    effectiveRiskRank,
    pathBlocked,
    copy
  );
  const routeCue = getImmediateRouteCue(options.routeContext ?? {}, copy, effectiveRiskRank);
  const environmentDescription = buildEnvironmentDescription(result);
  const normalizedRiskLevel = getRiskLevelFromRank(effectiveRiskRank);
  const dangerDescription =
    effectiveRiskRank >= 2
      ? buildDangerDescription({
          ...result,
          riskLevel: normalizedRiskLevel,
        })
      : '';
  const recommendedActionCue = result.recommendedAction.trim();
  const severity: NavigationDangerSeverity =
    effectiveRiskRank >= 3
      ? 'high'
      : effectiveRiskRank === 2
        ? 'medium'
        : 'clear';
  const positionCue = getPositionCue(bias, alertType, copy);
  const severityCue = buildSeverityCue(severity, copy);
  const specificSceneCue = buildSpecificSceneCue(result, alertType, copy);
  const actionCue =
    severity === 'clear'
      ? null
      : recommendedActionCue &&
          (protectionCue === copy.doNotContinueForward || protectionCue === null)
        ? recommendedActionCue
        : protectionCue ?? movementCue ?? recommendedActionCue;

  let headline = specificSceneCue || baseCue;
  if (effectiveRiskRank >= 3) {
    headline = joinSentences([copy.stopDangerDetected, specificSceneCue || baseCue]);
  } else if (severity === 'clear') {
    headline = recentlyDangerous ? copy.safeToContinue : copy.pathClear;
    if (specificSceneCue && !cueAlreadyCovered(headline, specificSceneCue)) {
      headline = joinSentences([headline, specificSceneCue]);
    }
  }

  const repeatedBaseCue = Boolean(specificSceneCue) || cueAlreadyCovered(headline, baseCue);
  const repeatedPositionCue = positionCue ? cueAlreadyCovered(headline, positionCue) : true;
  const spokenText =
    severity === 'high'
      ? joinSentences([
          headline,
          repeatedBaseCue ? null : baseCue,
          repeatedPositionCue ? null : positionCue,
          actionCue,
        ])
      : severity === 'medium'
      ? joinSentences([
          copy.warningPrefix,
          headline,
          repeatedBaseCue ? null : baseCue,
          repeatedPositionCue ? null : positionCue,
          actionCue,
          routeCue,
        ])
      : joinSentences([headline, routeCue]);
  const spokenFallback =
    severity !== 'clear'
      ? spokenText || headline || severityCue || copy.aiEyesActive
      : spokenText || headline || routeCue || copy.pathClear;
  const detailText = joinSentences([
    headline,
    buildDetailText(result),
    routeCue && !cueAlreadyCovered(headline, routeCue) ? routeCue : null,
  ]);

  return {
    alertType,
    assistantAlertNeeded: severity === 'medium' || severity === 'high',
    dangerDescription,
    dedupeKey: normalizeText(
      [
        spokenText || spokenFallback,
        normalizedRiskLevel,
      ].join(' ')
    ),
    detailText: detailText || environmentDescription || result.spokenAlert || headline,
    environmentDescription,
    headline,
    haptic: effectiveRiskRank >= 3 ? 'error' : effectiveRiskRank >= 2 ? 'warning' : null,
    interrupt: effectiveRiskRank >= 2,
    riskLevel: normalizedRiskLevel,
    routeInstruction: routeCue ?? '',
    severity,
    spokenText: spokenText || spokenFallback,
    tone: effectiveRiskRank >= 3 ? 'danger' : effectiveRiskRank === 2 ? 'warning' : 'clear',
  };
}
