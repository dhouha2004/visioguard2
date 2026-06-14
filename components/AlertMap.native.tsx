import { StyleSheet } from 'react-native';
import MapView, { Circle, Marker } from 'react-native-maps';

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
  const coordinate = { latitude, longitude };

  return (
    <MapView
      style={styles.map}
      region={{
        latitude,
        longitude,
        latitudeDelta: 0.01,
        longitudeDelta: 0.01,
      }}
      accessibilityLabel={accessibilityLabel}
    >
      {accuracy != null && accuracy > 0 ? (
        <Circle
          center={coordinate}
          radius={accuracy}
          strokeColor="rgba(14, 165, 233, 0.7)"
          fillColor="rgba(14, 165, 233, 0.15)"
        />
      ) : null}
      <Marker
        coordinate={coordinate}
        title={title}
        description={description}
      />
    </MapView>
  );
}

const styles = StyleSheet.create({
  map: {
    width: '100%',
    height: 220,
    borderRadius: 14,
    marginBottom: 12,
  },
});
