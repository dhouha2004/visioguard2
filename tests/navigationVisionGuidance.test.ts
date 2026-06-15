const assert = require('node:assert/strict');
const Module = require('node:module');
const path = require('node:path');

const projectRoot = path.resolve(__dirname, '..');
const originalResolveFilename = Module._resolveFilename;

Module._resolveFilename = function resolveFilename(request: string, parent: unknown, isMain: boolean, options: unknown) {
  if (request.startsWith('@/')) {
    request = path.join(projectRoot, request.slice(2));
  }

  return originalResolveFilename.call(this, request, parent, isMain, options);
};

const {
  buildNavigationVisionGuidance,
} = require(path.join(projectRoot, 'services', 'navigationVisionGuidance.ts'));

function createBaseResult() {
  return {
    model: 'test',
    objects: [],
    obstacles: [],
    provider: 'backend',
    recommendedAction: '',
    riskLevel: 'none',
    spokenAlert: '',
    summary: '',
    hazards: [],
  };
}

function runTests() {
  const safeWallGuidance = buildNavigationVisionGuidance(
    {
      ...createBaseResult(),
      summary: 'Corridor ahead. Wall on your right.',
      spokenAlert: 'Corridor ahead. Wall on your right.',
      riskLevel: 'medium',
      objects: [{ name: 'wall', position: 'right side', distance: 'near' }],
    },
    {
      language: 'en',
      routeContext: { continueInstruction: 'Continue straight.' },
    }
  );

  assert.equal(safeWallGuidance.severity, 'clear');
  assert.equal(safeWallGuidance.assistantAlertNeeded, false);

  const blockingObstacleGuidance = buildNavigationVisionGuidance(
    {
      ...createBaseResult(),
      summary: 'Scooter blocking part of the path ahead.',
      spokenAlert: 'Scooter blocking part of the path ahead.',
      riskLevel: 'medium',
      recommendedAction: 'Move slightly left.',
      obstacles: [{ name: 'scooter', position: 'center ahead', distance: '1 meter' }],
      hazards: [
        {
          type: 'blocked path',
          severity: 'medium',
          position: 'center ahead',
          reason: 'It blocks the walking corridor.',
        },
      ],
    },
    {
      language: 'en',
      routeContext: { continueInstruction: 'Continue straight.' },
    }
  );

  assert.equal(blockingObstacleGuidance.severity, 'medium');
  assert.equal(blockingObstacleGuidance.alertType, 'obstacle');
  assert.match(blockingObstacleGuidance.spokenText, /^Warning\./);
  assert.match(blockingObstacleGuidance.spokenText, /Move slightly left/i);

  const stairsGuidance = buildNavigationVisionGuidance(
    {
      ...createBaseResult(),
      summary: 'Stairs begin ahead.',
      spokenAlert: 'Stairs ahead.',
      riskLevel: 'medium',
      recommendedAction: 'Move slightly left.',
      obstacles: [{ name: 'stairs', position: 'center ahead', distance: 'near' }],
      hazards: [
        {
          type: 'stairs',
          severity: 'medium',
          position: 'center ahead',
          reason: 'Stairs begin directly ahead.',
        },
      ],
    },
    {
      language: 'en',
      routeContext: { continueInstruction: 'Continue straight.' },
    }
  );

  assert.equal(stairsGuidance.severity, 'medium');
  assert.equal(stairsGuidance.alertType, 'stairs');
  assert.match(stairsGuidance.spokenText, /^Warning\./);

  const vehicleGuidance = buildNavigationVisionGuidance(
    {
      ...createBaseResult(),
      summary: 'Crosswalk ahead. Car approaching the crossing area.',
      spokenAlert: 'Approaching vehicle ahead.',
      riskLevel: 'high',
      recommendedAction: 'Stop immediately.',
      objects: [{ name: 'crosswalk', position: 'ahead', distance: 'near' }],
      obstacles: [{ name: 'car', position: 'center ahead', distance: 'near' }],
      hazards: [
        {
          type: 'vehicle',
          severity: 'high',
          position: 'center ahead',
          reason: 'The car is approaching the crossing area.',
        },
      ],
    },
    {
      language: 'en',
      routeContext: { continueInstruction: 'Continue straight.' },
    }
  );

  assert.equal(vehicleGuidance.severity, 'high');
  assert.equal(vehicleGuidance.alertType, 'vehicle');
  assert.match(vehicleGuidance.spokenText, /^Danger detected\. Stop immediately\./);

  const fireGuidance = buildNavigationVisionGuidance(
    {
      ...createBaseResult(),
      summary: 'Flames visible ahead.',
      spokenAlert: 'Fire detected nearby.',
      riskLevel: 'high',
      recommendedAction: 'Move back.',
      hazards: [
        {
          type: 'fire',
          severity: 'high',
          position: 'center ahead',
          reason: 'Visible flames are close to the path.',
        },
      ],
    },
    {
      language: 'en',
      routeContext: { continueInstruction: 'Continue straight.' },
    }
  );

  assert.equal(fireGuidance.severity, 'high');
  assert.equal(fireGuidance.alertType, 'fire');
  assert.match(fireGuidance.spokenText, /^Danger detected\. Stop immediately\./);

  console.log('navigationVisionGuidance tests passed');
}

runTests();
