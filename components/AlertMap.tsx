import { FontAwesome5 } from '@expo/vector-icons';
import { StyleSheet, Text, View } from 'react-native';

type AlertMapProps = {
  latitude: number;
  longitude: number;
  title: string;
  description: string;
  accessibilityLabel: string;
  accuracy?: number | null;
};

export function AlertMap({
  latitude,
  longitude,
  title,
  description,
  accessibilityLabel,
  accuracy,
}: AlertMapProps) {
  return (
    <View
      style={styles.mapFallback}
      accessible
      accessibilityRole="image"
      accessibilityLabel={accessibilityLabel}
    >
      <View style={styles.pin}>
        <FontAwesome5 name="map-marker-alt" size={28} color="#FFFFFF" />
      </View>
      <Text style={styles.title}>{title}</Text>
      <Text style={styles.description}>{description}</Text>
      <Text style={styles.coordinates}>
        {latitude.toFixed(5)}, {longitude.toFixed(5)}
      </Text>
      {accuracy != null && accuracy > 0 ? (
        <Text style={styles.accuracy}>Accuracy +/- {Math.round(accuracy)}m</Text>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  mapFallback: {
    width: '100%',
    minHeight: 220,
    borderRadius: 14,
    marginBottom: 12,
    justifyContent: 'center',
    alignItems: 'center',
    backgroundColor: '#122334',
    borderWidth: 1,
    borderColor: '#284157',
    padding: 18,
  },
  pin: {
    width: 58,
    height: 58,
    borderRadius: 29,
    justifyContent: 'center',
    alignItems: 'center',
    backgroundColor: '#DC2626',
    marginBottom: 14,
  },
  title: {
    color: '#FFFFFF',
    fontSize: 16,
    fontWeight: '800',
    textAlign: 'center',
    marginBottom: 6,
  },
  description: {
    color: '#B8C7D1',
    fontSize: 13,
    textAlign: 'center',
    lineHeight: 18,
    marginBottom: 10,
  },
  coordinates: {
    color: '#7DD3FC',
    fontSize: 13,
    fontWeight: '700',
  },
  accuracy: {
    color: '#A0B1BC',
    fontSize: 12,
    marginTop: 6,
  },
});
