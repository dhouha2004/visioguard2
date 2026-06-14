import { useAppStore } from '@/stores/appStore';
import React from 'react';
import { useTranslation } from '@/i18n/LanguageContext';
import { FlatList, StyleSheet, Text, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';

export default function HistoryScreen() {
  const { t } = useTranslation();
  const sessions = useAppStore((s) => s.sessions);

  return (
    <SafeAreaView style={styles.container}>
      <Text style={styles.title}>{t('home.recentActivity')}</Text>

      {sessions.length === 0 ? (
        <View style={styles.empty}>
          <Text style={styles.emptyText}>{t('dashboard.noSessions')}</Text>
        </View>
      ) : (
        <FlatList
          data={sessions}
          keyExtractor={(item) => item.id}
          renderItem={({ item }) => (
            <View style={styles.card}>
              <Text style={styles.cardType}>{item.session_type}</Text>
              <Text style={styles.cardStatus}>{item.status}</Text>
              <Text style={styles.cardDate}>{new Date(item.created_at).toLocaleString()}</Text>
            </View>
          )}
        />
      )}
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: '#0A0A1A', padding: 16 },
  title: { fontSize: 24, fontWeight: 'bold', color: '#FFF', marginBottom: 16 },
  empty: { flex: 1, justifyContent: 'center', alignItems: 'center' },
  emptyText: { color: '#666', fontSize: 16 },
  card: {
    backgroundColor: '#1A1A2E',
    borderRadius: 12,
    padding: 16,
    marginBottom: 12,
    borderLeftWidth: 4,
    borderLeftColor: '#0066FF',
  },
  cardType: { color: '#0066FF', fontSize: 16, fontWeight: 'bold' },
  cardStatus: { color: '#CCC', fontSize: 14, marginTop: 4 },
  cardDate: { color: '#666', fontSize: 12, marginTop: 4 },
});
