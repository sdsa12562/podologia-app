import { getDb } from './db';
import type { AuthenticatedRequestUser } from './types';

export type AuditModule =
  | 'auth'
  | 'patients'
  | 'visits'
  | 'podograma'
  | 'appointments'
  | 'inventory'
  | 'billing'
  | 'documents';

export interface LogActivityInput {
  user?: AuthenticatedRequestUser | null;
  module: AuditModule;
  action: string;
  entityType?: string | null;
  entityId?: number | null;
  summary: string;
  details?: Record<string, unknown> | null;
}

/**
 * Records a timestamped activity entry in SQLite `activity_logs` for administrator audit visibility.
 * Never throws so auditing cannot break a clinical transaction.
 */
export function logActivity(input: LogActivityInput): void {
  try {
    const db = getDb();
    db.prepare(
      `INSERT INTO activity_logs (
        user_id, username, user_name, user_role,
        module, action, entity_type, entity_id, summary, details_json
      ) VALUES (
        @user_id, @username, @user_name, @user_role,
        @module, @action, @entity_type, @entity_id, @summary, @details_json
      )`
    ).run({
      user_id: input.user?.id ?? null,
      username: input.user?.username ?? null,
      user_name: input.user?.nombre_completo ?? 'Sistema',
      user_role: input.user?.role ?? null,
      module: input.module,
      action: input.action,
      entity_type: input.entityType ?? null,
      entity_id: input.entityId ?? null,
      summary: input.summary,
      details_json: input.details ? JSON.stringify(input.details) : null,
    });
  } catch (err) {
    console.warn('[audit] Failed to persist activity log:', err);
  }
}
