// Phase 4 — Deterministic restart recovery orchestrator.
//
// On application start this replays the append-only journal (source of truth)
// and reconciles it with the SQLite derived cache. It:
//   1. Reads + validates the journal (strict; corruption is reported, fail-closed);
//   2. Reconstructs the latest known state per instruction;
//   3. Detects incomplete / corrupt records;
//   4. Reports UNCERTAIN attempts (never converts them to NOT_EXECUTED);
//   5. Records recovery findings;
//   6. Is idempotent: replaying the same journal twice changes nothing.
//
// It never dispatches a purchase and never contacts Deriv.

import { State } from '../states.mjs';
import { reconstructStatesFromJournal, detectInconsistencies } from './journalRecovery.mjs';

export function recoverOnStartup({ journal, store }) {
  const findings = [];
  let journalClean = true;
  let states = new Map();

  // 1-2. Strict journal read + state reconstruction. Corruption fails closed.
  try {
    states = reconstructStatesFromJournal(journal);
  } catch (err) {
    journalClean = false;
    findings.push({ type: 'journal_corruption', detail: String(err.message || err) });
  }

  // 3. Integrity (non-raising view for diagnostics).
  let integrity = { clean: journalClean, problemCount: 0, problems: [] };
  try { integrity = journal.integrityStatus(); } catch { /* ignore */ }

  // Recover journal-only UNSAFE states into findings; never invent success.
  const uncertain = [];
  for (const [instructionId, s] of states) {
    if (s.uncertain || s.state === State.EXECUTION_UNCERTAIN) {
      uncertain.push({ instruction_id: instructionId, contract_id: s.contractId || null });
      findings.push({ type: 'uncertain_attempt', instruction_id: instructionId });
    }
  }

  // 4. Inconsistencies between journal and store (reported, never auto-fixed).
  for (const f of detectInconsistencies({ journal, store })) findings.push(f);

  return {
    journal_clean: integrity.clean !== false && journalClean,
    integrity,
    instruction_count: states.size,
    uncertain_attempts: uncertain,
    findings,
    // The recovery result NEVER authorizes a retry of an uncertain instruction.
    retry_authorized: false,
  };
}

export default { recoverOnStartup };
