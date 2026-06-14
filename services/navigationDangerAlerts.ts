import { api } from '@/services/apiClient';

export type NavigationDangerAlertRequest = {
  accuracy?: number | null;
  hazard_type?: string | null;
  latitude?: number | null;
  longitude?: number | null;
  message: string;
  risk_level: 'LOW' | 'MEDIUM' | 'HIGH';
  trigger_source?: 'navigation_ai' | 'hazard' | 'manual' | 'voice';
};

export type NavigationDangerAlertResponse = {
  alert_id?: string | null;
  assistant_alert_sent: boolean;
  assistant_delivery_state: string;
  created: boolean;
  paired_assistant_count: number;
  push_notified: boolean;
  suppressed: boolean;
  websocket_notified: boolean;
};

export async function sendNavigationDangerAlert(
  payload: NavigationDangerAlertRequest
): Promise<NavigationDangerAlertResponse> {
  return api.post<NavigationDangerAlertResponse>('/navigation/danger-alert', payload);
}
