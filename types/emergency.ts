export type PairingStatus = 'pending' | 'active' | 'expired' | 'revoked' | string;

export type SessionStatus =
  | 'pending'
  | 'accepted'
  | 'connecting'
  | 'connected'
  | 'ended'
  | 'cancelled'
  | 'failed'
  | string;

export type SessionType = 'help' | 'emergency' | 'call' | string;

export type EmergencyRiskLevel = 'LOW' | 'MEDIUM' | 'HIGH';

export type EmergencyTriggerSource =
  | 'button'
  | 'triple_tap'
  | 'voice'
  | 'hazard'
  | 'hardware'
  | 'manual';

export interface PairingSummary {
  id: string;
  blind_user_id: string;
  assistant_user_id?: string | null;
  status: PairingStatus;
  pairing_code?: string | null;
  invite_code?: string | null;
  blind_user_name?: string | null;
  assistant_user_name?: string | null;
  accepted_at?: string | null;
  created_at?: string | null;
}

export interface PairingUnlinkResponse {
  unlinked: boolean;
  count: number;
  pairings: PairingSummary[];
}

export interface AssistanceSession {
  id: string;
  blind_user_id: string;
  assistant_user_id?: string | null;
  blind_user_name?: string | null;
  assistant_user_name?: string | null;
  alert_id?: string | null;
  status: SessionStatus;
  session_type: SessionType;
  latitude?: number | null;
  longitude?: number | null;
  location_accuracy?: number | null;
  created_at: string;
  accepted_at?: string | null;
  connected_at?: string | null;
  last_location_at?: string | null;
  ended_at?: string | null;
}

export interface EmergencyAlert {
  id: string;
  blind_user_id: string;
  assistant_user_id?: string | null;
  session_id?: string | null;
  blind_user_name?: string | null;
  assistant_user_name?: string | null;
  alert_type: string;
  risk_level: EmergencyRiskLevel;
  status: string;
  latitude?: number | null;
  longitude?: number | null;
  accuracy?: number | null;
  message?: string | null;
  trigger_source?: EmergencyTriggerSource | string;
  delivery_status?: Record<string, unknown>;
  contacts_notified: number;
  contacts_failed: number;
  assistant_notified: boolean;
  created_at: string;
  acknowledged_at?: string | null;
}

export interface EmergencyDispatchResponse {
  alert_id: string;
  session_id?: string | null;
  sent_to: string[];
  failed_to: string[];
  assistant_notified: boolean;
  push_notified: boolean;
  websocket_notified: boolean;
  assistant_delivery_state: string;
  paired_assistant_count: number;
  already_open: boolean;
  delivery_status: Record<string, unknown>;
  status: string;
  alert?: EmergencyAlert | null;
  session?: AssistanceSession | null;
}

export interface AlertDismissResponse {
  alert_id: string;
  status: 'dismissed';
  dismissed_at: string;
}

export interface EmergencyCallClearResponse {
  call_id: string;
  status: 'cleared';
  cleared_at: string;
  alert_ids: string[];
}

export interface AssistantHistoryClearResponse {
  status: 'cleared';
  cleared_at: string;
  cleared_session_ids: string[];
  dismissed_alert_ids: string[];
  preserved_alert_ids: string[];
}

export interface IncomingEmergency {
  alert: EmergencyAlert | null;
  session: AssistanceSession | null;
  source: 'realtime' | 'push';
  received_at: string;
  call_kind: 'emergency' | 'help' | 'call';
  caller_name?: string | null;
}

export interface RealtimeLocationUpdate {
  type: 'location.update';
  session_id: string;
  user_id: string;
  latitude: number;
  longitude: number;
  accuracy?: number | null;
  source?: 'foreground' | 'background' | 'manual' | string;
  timestamp: string;
}

export interface RealtimeEnvelope {
  type: string;
  event?: string;
  message?: string;
  alert?: EmergencyAlert;
  session?: AssistanceSession;
  session_id?: string;
  alert_id?: string;
  alert_ids?: string[];
  call_id?: string;
  user_id?: string;
  target_user_id?: string;
  from_user_id?: string;
  latitude?: number;
  longitude?: number;
  accuracy?: number | null;
  source?: string;
  timestamp?: string;
  [key: string]: unknown;
}
