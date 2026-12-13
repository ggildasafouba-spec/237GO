import React, { useCallback, useEffect, useState } from 'react';
import { View, Text, StyleSheet, TouchableOpacity, FlatList, ActivityIndicator, RefreshControl, Linking } from 'react-native';
import api from '../config/api';
import { useSafeScreen } from '../hooks/useSafeScreen';
import { colors, spacing, typography } from '../theme';

interface AppNotification {
  id: string;
  title: string;
  body: string;
  type: string;
  isRead: boolean;
  createdAt: string;
}

const ICONS: Record<string, string> = {
  announcement: '📣',
  ride: '🚗',
  delivery: '📦',
  payment: '💰',
  driver: '🚕',
  merchant: '🏪',
  order: '🛒',
  sos: '🚨',
};

const URL_RE = /https?:\/\/[^\s]+/;

/** « il y a 5 min », « hier »… */
function timeAgo(iso: string): string {
  const diff = Date.now() - new Date(iso).getTime();
  const min = Math.floor(diff / 60000);
  if (min < 1) return 'à l\'instant';
  if (min < 60) return `il y a ${min} min`;
  const h = Math.floor(min / 60);
  if (h < 24) return `il y a ${h} h`;
  const d = Math.floor(h / 24);
  if (d === 1) return 'hier';
  if (d < 7) return `il y a ${d} jours`;
  return new Date(iso).toLocaleDateString('fr-FR', { day: '2-digit', month: 'short' });
}

/**
 * Notifications : toutes les annonces de l'équipe 237GO et les alertes de l'app (courses, paiements…),
 * lisibles même si les notifications du téléphone sont désactivées.
 */
export default function NotificationsScreen({ navigation }: { navigation: any }) {
  const safe = useSafeScreen();
  const [items, setItems] = useState<AppNotification[]>([]);
  const [unread, setUnread] = useState(0);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [failed, setFailed] = useState(false);

  const load = useCallback(async () => {
    try {
      const res = await api.get('/users/notifications', { params: { limit: 50 } });
      setItems(res.data?.data || []);
      setUnread(res.data?.unreadCount ?? 0);
      setFailed(false);
    } catch {
      setFailed(true);
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  }, []);

  useEffect(() => {
    load();
  }, [load]);

  const open = async (n: AppNotification) => {
    if (!n.isRead) {
      setItems((prev) => prev.map((x) => (x.id === n.id ? { ...x, isRead: true } : x)));
      setUnread((u) => Math.max(0, u - 1));
      api.patch(`/users/notifications/${n.id}/read`).catch(() => {});
    }
    // Un lien dans le message (ex. la chaîne WhatsApp) s'ouvre en touchant l'annonce
    const url = n.body.match(URL_RE)?.[0];
    if (url) Linking.openURL(url).catch(() => {});
  };

  const readAll = async () => {
    setItems((prev) => prev.map((x) => ({ ...x, isRead: true })));
    setUnread(0);
    api.patch('/users/notifications/read-all').catch(() => {});
  };

  return (
    <View style={[styles.container, safe.topBottom]}>
      <View style={styles.header}>
        <TouchableOpacity onPress={() => navigation.goBack()} accessibilityRole="button" accessibilityLabel="Retour">
          <Text style={styles.back}>←</Text>
        </TouchableOpacity>
        <Text style={styles.title}>Notifications</Text>
        {unread > 0 ? (
          <TouchableOpacity onPress={readAll} accessibilityRole="button" accessibilityLabel="Tout marquer comme lu">
            <Text style={styles.readAll}>Tout lire</Text>
          </TouchableOpacity>
        ) : (
          <View style={{ width: 60 }} />
        )}
      </View>

      {loading ? (
        <ActivityIndicator style={{ marginTop: spacing.xl }} color={colors.primary} />
      ) : (
        <FlatList
          data={items}
          keyExtractor={(n) => n.id}
          contentContainerStyle={{ paddingBottom: spacing.xl }}
          refreshControl={<RefreshControl refreshing={refreshing} onRefresh={() => { setRefreshing(true); load(); }} />}
          ListEmptyComponent={
            <View style={styles.empty}>
              <Text style={styles.emptyIcon}>{failed ? '📡' : '🔔'}</Text>
              <Text style={styles.emptyText}>
                {failed ? 'Impossible de charger les notifications. Tirez vers le bas pour réessayer.' : 'Aucune notification pour le moment.'}
              </Text>
            </View>
          }
          renderItem={({ item }) => (
            <TouchableOpacity
              style={[styles.card, !item.isRead && styles.cardUnread]}
              onPress={() => open(item)}
              accessibilityRole="button"
              accessibilityLabel={`${item.title}. ${item.body}`}
            >
              <Text style={styles.icon}>{ICONS[item.type] || '🔔'}</Text>
              <View style={{ flex: 1 }}>
                <View style={styles.cardTop}>
                  <Text style={[styles.cardTitle, !item.isRead && styles.cardTitleUnread]} numberOfLines={2}>{item.title}</Text>
                  {!item.isRead && <View style={styles.dot} />}
                </View>
                <Text style={styles.cardBody}>{item.body}</Text>
                <Text style={styles.cardTime}>{timeAgo(item.createdAt)}</Text>
              </View>
            </TouchableOpacity>
          )}
        />
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: colors.background },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: spacing.lg,
    paddingVertical: spacing.md,
  },
  back: { fontSize: 26, color: colors.text, width: 60 },
  title: { fontSize: typography.xl, fontWeight: '800', color: colors.text },
  readAll: { fontSize: typography.sm, fontWeight: '700', color: colors.primary, width: 60, textAlign: 'right' },
  card: {
    flexDirection: 'row',
    gap: spacing.md,
    backgroundColor: '#fff',
    marginHorizontal: spacing.lg,
    marginBottom: spacing.sm,
    padding: spacing.md,
    borderRadius: 14,
    borderWidth: 1,
    borderColor: colors.border,
  },
  cardUnread: { borderColor: colors.primary, backgroundColor: '#F1FAF4' },
  icon: { fontSize: 26 },
  cardTop: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: spacing.sm },
  cardTitle: { flex: 1, fontSize: typography.md, color: colors.text, fontWeight: '600' },
  cardTitleUnread: { fontWeight: '800' },
  dot: { width: 10, height: 10, borderRadius: 5, backgroundColor: colors.primary },
  cardBody: { fontSize: typography.sm, color: colors.textSecondary, marginTop: 2, lineHeight: 19 },
  cardTime: { fontSize: typography.xs, color: colors.textLight, marginTop: 6 },
  empty: { alignItems: 'center', paddingTop: spacing.xxl, paddingHorizontal: spacing.xl },
  emptyIcon: { fontSize: 48, marginBottom: spacing.md },
  emptyText: { fontSize: typography.sm, color: colors.textSecondary, textAlign: 'center' },
});
