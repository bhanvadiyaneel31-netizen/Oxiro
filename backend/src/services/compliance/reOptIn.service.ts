import {
  optOutService,
  ReOptInDetectionResult,
  RecordReOptInParams,
} from './optOut.service';
import { IContact } from '../../models/Contact';

/**
 * ============================================================================
 * RE-OPT-IN COMPLIANCE SERVICE
 * ============================================================================
 * Provides explicit re-opt-in / resubscribe detection and state management.
 * Supported Directives: START, UNSTOP
 * Normalization: whitespace-trimmed, punctuation-stripped, uppercase.
 * False-positive protection: Conversational sentences do not trigger re-opt-in.
 * ============================================================================
 */
export class ReOptInService {
  /**
   * Detects whether an inbound message contains an explicit re-opt-in directive (START, UNSTOP).
   */
  public detectReOptIn(text?: string | null): ReOptInDetectionResult {
    return optOutService.detectReOptIn(text);
  }

  /**
   * Records an explicit re-opt-in event on the contact.
   */
  public async recordContactReOptIn(params: RecordReOptInParams): Promise<IContact | null> {
    return optOutService.recordContactReOptIn(params);
  }
}

export const reOptInService = new ReOptInService();
export * from './optOut.service';
