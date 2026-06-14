import type { NavigationPoint } from '@/services/navigationService';
import React from 'react';
import { StyleSheet, Text, View } from 'react-native';
import Svg, { Circle, Polyline } from 'react-native-svg';

type RouteVectorCardProps = {
  currentLocation?: NavigationPoint | null;
  destination: NavigationPoint;
  geometry: NavigationPoint[];
  nextWaypoint?: NavigationPoint | null;
  subtitle: string;
  title: string;
};

type CanvasPoint = {
  x: number;
  y: number;
};

const FRAME_HEIGHT = 136;
const FRAME_PADDING = 16;
const FRAME_WIDTH = 248;

function buildProjector(points: NavigationPoint[]) {
  if (!points.length) {
    return () => null;
  }

  const latitudes = points.map((point) => point.lat);
  const longitudes = points.map((point) => point.lng);
  const minLat = Math.min(...latitudes);
  const maxLat = Math.max(...latitudes);
  const minLng = Math.min(...longitudes);
  const midLat = ((minLat + maxLat) / 2) * (Math.PI / 180);

  const normalizedPoints = points.map((point) => ({
    x: (point.lng - minLng) * Math.cos(midLat),
    y: point.lat - minLat,
  }));

  const xValues = normalizedPoints.map((point) => point.x);
  const yValues = normalizedPoints.map((point) => point.y);
  const xSpan = Math.max(Math.max(...xValues) - Math.min(...xValues), 0.00001);
  const ySpan = Math.max(Math.max(...yValues) - Math.min(...yValues), 0.00001);
  const scale = Math.min(
    (FRAME_WIDTH - FRAME_PADDING * 2) / xSpan,
    (FRAME_HEIGHT - FRAME_PADDING * 2) / ySpan
  );

  const contentWidth = xSpan * scale;
  const contentHeight = ySpan * scale;
  const xInset = (FRAME_WIDTH - contentWidth) / 2;
  const yInset = (FRAME_HEIGHT - contentHeight) / 2;

  const minX = Math.min(...xValues);
  const minY = Math.min(...yValues);

  return (point: NavigationPoint): CanvasPoint => ({
    x: xInset + ((point.lng - minLng) * Math.cos(midLat) - minX) * scale,
    y: FRAME_HEIGHT - (yInset + (point.lat - minLat - minY) * scale),
  });
}

function pointToString(point: CanvasPoint | undefined) {
  return point ? `${point.x},${point.y}` : '';
}

export function RouteVectorCard({
  currentLocation,
  destination,
  geometry,
  nextWaypoint,
  subtitle,
  title,
}: RouteVectorCardProps) {
  const routePoints = geometry.length ? geometry : [destination];
  const projector = buildProjector([
    ...routePoints,
    destination,
    ...(currentLocation ? [currentLocation] : []),
    ...(nextWaypoint ? [nextWaypoint] : []),
  ]);
  const projectedRoute = routePoints.map((point) => projector(point)).filter((point): point is CanvasPoint => Boolean(point));
  const projectedCurrent = currentLocation ? projector(currentLocation) : null;
  const projectedNext = nextWaypoint ? projector(nextWaypoint) : null;
  const projectedDestination = projector(destination);
  const polylinePoints = projectedRoute.map(pointToString).filter(Boolean).join(' ');

  return (
    <View style={styles.card}>
      <Text style={styles.title}>{title}</Text>
      <Text style={styles.subtitle}>{subtitle}</Text>
      <View style={styles.vectorShell}>
        <Svg width={FRAME_WIDTH} height={FRAME_HEIGHT}>
          <Polyline
            fill="none"
            points={polylinePoints}
            stroke="#10365C"
            strokeLinecap="round"
            strokeLinejoin="round"
            strokeWidth={12}
          />
          <Polyline
            fill="none"
            points={polylinePoints}
            stroke="#3BC9F5"
            strokeLinecap="round"
            strokeLinejoin="round"
            strokeWidth={6}
          />
          {projectedDestination ? (
            <>
              <Circle cx={projectedDestination.x} cy={projectedDestination.y} fill="#0A0F1C" r={10} />
              <Circle cx={projectedDestination.x} cy={projectedDestination.y} fill="#8FD8FF" r={5} />
            </>
          ) : null}
          {projectedNext ? (
            <>
              <Circle cx={projectedNext.x} cy={projectedNext.y} fill="rgba(211, 232, 255, 0.24)" r={13} />
              <Circle cx={projectedNext.x} cy={projectedNext.y} fill="#EAF4FF" r={6} />
            </>
          ) : null}
          {projectedCurrent ? (
            <>
              <Circle cx={projectedCurrent.x} cy={projectedCurrent.y} fill="rgba(59, 130, 246, 0.22)" r={14} />
              <Circle cx={projectedCurrent.x} cy={projectedCurrent.y} fill="#2563EB" r={6} />
            </>
          ) : null}
        </Svg>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  card: {
    backgroundColor: 'rgba(8, 18, 30, 0.88)',
    borderColor: 'rgba(80, 164, 214, 0.22)',
    borderRadius: 24,
    borderWidth: 1,
    padding: 18,
  },
  subtitle: {
    color: '#94A3B8',
    fontSize: 13,
    marginBottom: 14,
  },
  title: {
    color: '#FFFFFF',
    fontSize: 16,
    fontWeight: '800',
    marginBottom: 4,
  },
  vectorShell: {
    alignItems: 'center',
    backgroundColor: 'rgba(3, 10, 18, 0.72)',
    borderRadius: 18,
    overflow: 'hidden',
    paddingVertical: 8,
  },
});
