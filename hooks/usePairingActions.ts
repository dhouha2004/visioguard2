import { useCallback, useMemo, useState } from 'react';

import { hapticFeedback } from '@/services/accessibility';
import { api } from '@/services/apiClient';
import { useAppStore } from '@/stores/appStore';
import type { PairingSummary, PairingUnlinkResponse } from '@/types/emergency';

function addPendingId(current: string[], id: string): string[] {
  return current.includes(id) ? current : [...current, id];
}

function removePendingId(current: string[], id: string): string[] {
  return current.filter((currentId) => currentId !== id);
}

export function usePairingActions() {
  const setPairings = useAppStore((state) => state.setPairings);
  const [unlinkingPairingIds, setUnlinkingPairingIds] = useState<string[]>([]);

  const unlinkPairing = useCallback(
    async (pairing: PairingSummary) => {
      setUnlinkingPairingIds((current) => addPendingId(current, pairing.id));
      try {
        const response = await api.delete<PairingUnlinkResponse>(`/pairing/${pairing.id}`);
        const nextPairings = await api.get<PairingSummary[]>('/pairing/status');
        setPairings(nextPairings);
        await hapticFeedback('success');
        return response;
      } finally {
        setUnlinkingPairingIds((current) => removePendingId(current, pairing.id));
      }
    },
    [setPairings]
  );

  return {
    unlinkPairing,
    unlinkingPairingIds: useMemo(() => new Set(unlinkingPairingIds), [unlinkingPairingIds]),
  };
}
