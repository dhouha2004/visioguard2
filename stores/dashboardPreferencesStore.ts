import AsyncStorage from '@react-native-async-storage/async-storage';
import { create } from 'zustand';
import { createJSONStorage, persist } from '@/utils/zustandMiddlewareCompat';

type HiddenAlertIdsByUser = Record<string, string[]>;

const EMPTY_HIDDEN_ALERT_IDS: string[] = [];

interface DashboardPreferencesState {
  hasHydrated: boolean;
  hiddenAlertIdsByUser: HiddenAlertIdsByUser;
  setHasHydrated: (value: boolean) => void;
  hideAlertForUser: (userId: string, alertId: string) => void;
  restoreAlertForUser: (userId: string, alertId: string) => void;
  getHiddenAlertIdsForUser: (userId?: string | null) => string[];
  isAlertHiddenForUser: (userId: string | null | undefined, alertId: string) => boolean;
}

function uniqueIds(ids: string[]): string[] {
  return Array.from(new Set(ids));
}

function hiddenIdsForUser(state: DashboardPreferencesState, userId?: string | null): string[] {
  if (!userId) {
    return EMPTY_HIDDEN_ALERT_IDS;
  }

  return state.hiddenAlertIdsByUser[userId] ?? EMPTY_HIDDEN_ALERT_IDS;
}

export const useDashboardPreferencesStore = create<DashboardPreferencesState>()(
  persist(
    (set, get) => ({
      hasHydrated: false,
      hiddenAlertIdsByUser: {},

      setHasHydrated: (value) =>
        set((state) => (state.hasHydrated === value ? state : { hasHydrated: value })),

      hideAlertForUser: (userId, alertId) =>
        set((state) => {
          if (!userId) {
            return state;
          }

          const currentHiddenIds = hiddenIdsForUser(state, userId);
          if (currentHiddenIds.includes(alertId)) {
            return state;
          }

          return {
            hiddenAlertIdsByUser: {
              ...state.hiddenAlertIdsByUser,
              [userId]: uniqueIds([...currentHiddenIds, alertId]),
            },
          };
        }),

      restoreAlertForUser: (userId, alertId) =>
        set((state) => {
          if (!userId) {
            return state;
          }

          const currentHiddenIds = hiddenIdsForUser(state, userId);
          if (!currentHiddenIds.includes(alertId)) {
            return state;
          }

          return {
            hiddenAlertIdsByUser: {
              ...state.hiddenAlertIdsByUser,
              [userId]: currentHiddenIds.filter((current) => current !== alertId),
            },
          };
        }),

      getHiddenAlertIdsForUser: (userId) => hiddenIdsForUser(get(), userId),

      isAlertHiddenForUser: (userId, alertId) => hiddenIdsForUser(get(), userId).includes(alertId),
    }),
    {
      name: 'visioguard-dashboard-preferences',
      storage: createJSONStorage(() => AsyncStorage),
      partialize: (state) => ({
        hiddenAlertIdsByUser: state.hiddenAlertIdsByUser,
      }),
      onRehydrateStorage: () => (state) => {
        state?.setHasHydrated(true);
      },
    }
  )
);
