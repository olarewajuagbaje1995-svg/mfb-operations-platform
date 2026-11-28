// src/services/accounting/acceptance.test.ts
// Phase 4 — Accounting & Reconciliation acceptance tests (Section 7.7).
//
// Covers the 16 mandatory scenarios:
//  1. balanced double-entry journal posts                       9. reversal requires a reason
//  2. unbalanced journal rejected                              10. org isolation on reversal
//  3. zero-amount journal rejected                             11. create reconciliation batch
//  4. idempotency key duplicate rejected                       12. add bank-statement + internal lines
//  5. org isolation on posting                                 13. exact match marks both lines matched
//  6. post_financial_event posts balanced two lines            14. partial match marks partially matched
//  7. reversal of a posted entry (mirror + original reversed)  15. create + resolve an exception
//  8. reversal of a non-posted entry rejected                  16. complete batch (blocked when lines /
//                                                              exceptions remain; succeeds otherwise)
//
// Supabase is mocked; the accounting RPCs are simulated in-memory so the
// double-entry balancing, reversal, immutability and reconciliation rules can
// be exercised without network, secrets or a live database.
import { describe, expect, it, vi, beforeEach } from 'vitest'

const { rpc } = vi.hoisted(() => ({
  rpc: vi.fn(),
}))

vi.mock('@/lib/supabase', () => ({
  supabase: { rpc },
}))

import {
  postJournalEntry,
  reverseJournalEntry,
  postFinancialEvent,
  createReconBatch,
  addReconLine,
  matchReconLine,
  createReconException,
  resolveReconException,
  completeReconBatch,
} from './accountingService'

// ---------------------------------------------------------------------------
// In-memory simulation of the accounting RPCs (0005_accounting_and_reconciliation.sql)
// ---------------------------------------------------------------------------

let currentAuthUser: string | null = null
const userOrgs = new Map<string, Set<string>>() // userId -> orgIds

const journals = new Map<string, any>() // id -> journal entry
const ledgerEntries: any[] = []
const idempotencyKeys = new Set<string>()

const reconBatches = new Map<string, any>()
const reconLines = new Map<string, any>()
const reconMatches: any[] = []
const reconExceptions = new Map<string, any>()

let seq = 0
function id(prefix: string): string {
  seq += 1
  return `${prefix}-${String(seq).padStart(4, '0')}`
}

function setAuthUser(userId: string | null): void {
  currentAuthUser = userId
}

function setUserOrgs(userId: string, orgs: string[]): void {
  userOrgs.set(userId, new Set(orgs))
}

function requireAuth(): void {
  if (!currentAuthUser) throw new Error('Authentication required')
}

function requireMember(orgId: string): void {
  if (!userOrgs.get(currentAuthUser ?? '')?.has(orgId)) {
    throw new Error('Unauthorized: not an active member of this organisation')
  }
}

function postJournal(
  orgId: string,
  reference: string,
  transactionDate: string,
  description: string,
  sourceType: string | null,
  sourceReference: string | null,
  idempotencyKey: string | null,
  lines: any[],
): string {
  requireMember(orgId)

  if (idempotencyKey != null && idempotencyKeys.has(idempotencyKey)) {
    throw new Error('Idempotency key already used')
  }

  let totalDebit = 0
  let totalCredit = 0
  for (const l of lines) {
    totalDebit += Number(l.debit_kobo || 0)
    totalCredit += Number(l.credit_kobo || 0)
  }
  if (totalDebit !== totalCredit) {
    throw new Error('Unbalanced journal entry')
  }
  if (totalDebit <= 0) {
    throw new Error('Journal entry must contain at least one debit or credit amount')
  }

  if (idempotencyKey != null) idempotencyKeys.add(idempotencyKey)

  const journalId = id('je')
  journals.set(journalId, {
    id: journalId,
    org_id: orgId,
    reference,
    transaction_date: transactionDate,
    description,
    source_type: sourceType,
    source_reference: sourceReference,
    idempotency_key: idempotencyKey,
    total_debit_kobo: totalDebit,
    total_credit_kobo: totalCredit,
    status: 'posted',
    created_by: currentAuthUser,
    created_at: new Date().toISOString(),
    reversed_by: null,
    reversed_at: null,
  })
  for (const l of lines) {
    ledgerEntries.push({
      id: id('le'),
      journal_entry_id: journalId,
      account_code: l.account_code,
      debit_kobo: l.debit_kobo,
      credit_kobo: l.credit_kobo,
      description: l.description ?? null,
      source_reference: sourceReference,
      created_at: new Date().toISOString(),
    })
  }
  return journalId
}

rpc.mockImplementation(async (fnName: string, params: any) => {
  requireAuth()

  // ---------------------------------------------------------------
  // post_journal_entry
  // ---------------------------------------------------------------
  if (fnName === 'post_journal_entry') {
    const {
      p_org_id, p_reference, p_transaction_date, p_description,
      p_source_type, p_source_reference, p_idempotency_key, p_lines,
    } = params
    const journalId = postJournal(
      p_org_id, p_reference, p_transaction_date, p_description,
      p_source_type, p_source_reference, p_idempotency_key, p_lines ?? [],
    )
    return { data: journalId, error: null }
  }

  // ---------------------------------------------------------------
  // reverse_journal_entry
  // ---------------------------------------------------------------
  if (fnName === 'reverse_journal_entry') {
    const { p_journal_entry_id, p_reason, p_reversed_by } = params
    if (!p_reason || p_reason.trim() === '') {
      throw new Error('A reversal reason is required')
    }

    const journal = journals.get(p_journal_entry_id)
    if (!journal) throw new Error('Journal entry not found')
    requireMember(journal.org_id)
    if (journal.status !== 'posted') {
      throw new Error(`Only posted journal entries can be reversed (current status: ${journal.status})`)
    }

    journal.status = 'reversed'
    journal.reversed_by = p_reversed_by ?? currentAuthUser
    journal.reversed_at = new Date().toISOString()

    // Mirror reversal entry: debits and credits swapped.
    postJournal(
      journal.org_id,
      `${journal.reference}-REV-${id('rev')}`,
      new Date().toISOString().slice(0, 10),
      `Reversal of ${journal.reference}: ${p_reason}`,
      'reversal',
      p_journal_entry_id,
      'REV-' + id('rev'),
      ledgerEntries
        .filter((le) => le.journal_entry_id === p_journal_entry_id)
        .map((le) => ({
          account_code: le.account_code,
          debit_kobo: le.credit_kobo,
          credit_kobo: le.debit_kobo,
          description: le.description,
        })),
    )
    return { data: null, error: null }
  }

  // ---------------------------------------------------------------
  // post_financial_event
  // ---------------------------------------------------------------
  if (fnName === 'post_financial_event') {
    const {
      p_org_id, p_amount_kobo, p_debit_account, p_credit_account,
      p_description, p_event_reference, p_idempotency_key,
    } = params
    if (p_amount_kobo == null || p_amount_kobo <= 0) {
      throw new Error('amount_kobo must be positive')
    }
    const journalId = postJournal(
      p_org_id, p_event_reference, new Date().toISOString().slice(0, 10), p_description,
      null, p_event_reference, p_idempotency_key,
      [
        { account_code: p_debit_account, debit_kobo: p_amount_kobo, credit_kobo: 0, description: p_description },
        { account_code: p_credit_account, debit_kobo: 0, credit_kobo: p_amount_kobo, description: p_description },
      ],
    )
    return { data: journalId, error: null }
  }

  // ---------------------------------------------------------------
  // create_recon_batch
  // ---------------------------------------------------------------
  if (fnName === 'create_recon_batch') {
    const { p_org_id, p_statement_date, p_source, p_opened_balance_kobo } = params
    requireMember(p_org_id)
    const batchId = id('batch')
    reconBatches.set(batchId, {
      id: batchId,
      org_id: p_org_id,
      reference: 'RECON-' + id('ref'),
      statement_date: p_statement_date,
      source: p_source,
      status: 'open',
      opened_balance_kobo: p_opened_balance_kobo,
      closing_balance_kobo: p_opened_balance_kobo,
      difference_kobo: 0,
      created_by: currentAuthUser,
      created_at: new Date().toISOString(),
      completed_by: null,
      completed_at: null,
    })
    return { data: batchId, error: null }
  }

  // ---------------------------------------------------------------
  // add_recon_line
  // ---------------------------------------------------------------
  if (fnName === 'add_recon_line') {
    const { p_batch_id, p_line_type, p_reference, p_transaction_date, p_amount_kobo, p_currency, p_description } = params
    const batch = reconBatches.get(p_batch_id)
    if (!batch) throw new Error('Reconciliation batch not found')
    requireMember(batch.org_id)
    const lineId = id('line')
    reconLines.set(lineId, {
      id: lineId,
      batch_id: p_batch_id,
      org_id: batch.org_id,
      line_type: p_line_type,
      reference: p_reference,
      transaction_date: p_transaction_date,
      amount_kobo: p_amount_kobo,
      currency: p_currency,
      description: p_description,
      status: 'unmatched',
      matched_amount_kobo: 0,
      matched_line_id: null,
      created_at: new Date().toISOString(),
    })
    return { data: lineId, error: null }
  }

  // ---------------------------------------------------------------
  // match_recon_line
  // ---------------------------------------------------------------
  if (fnName === 'match_recon_line') {
    const {
      p_batch_id, p_bank_line_id, p_internal_line_id, p_match_type,
      p_matched_amount_kobo, p_matched_by,
    } = params
    const batch = reconBatches.get(p_batch_id)
    if (!batch) throw new Error('Reconciliation batch not found')
    requireMember(batch.org_id)
    if (p_matched_amount_kobo == null || p_matched_amount_kobo <= 0) {
      throw new Error('matched_amount_kobo must be positive')
    }
    const bankLine = reconLines.get(p_bank_line_id)
    const internalLine = reconLines.get(p_internal_line_id)
    if (!bankLine || !internalLine) throw new Error('Reconciliation line not found')

    reconMatches.push({
      id: id('match'),
      batch_id: p_batch_id,
      bank_line_id: p_bank_line_id,
      internal_line_id: p_internal_line_id,
      matched_amount_kobo: p_matched_amount_kobo,
      match_type: p_match_type,
      matched_by: p_matched_by ?? currentAuthUser,
      matched_at: new Date().toISOString(),
    })

    const matchedStatus = p_match_type === 'exact' ? 'matched' : 'partially_matched'
    bankLine.status = matchedStatus
    bankLine.matched_amount_kobo = p_matched_amount_kobo
    bankLine.matched_line_id = p_internal_line_id
    internalLine.status = matchedStatus
    internalLine.matched_amount_kobo = p_matched_amount_kobo
    internalLine.matched_line_id = p_bank_line_id

    return { data: null, error: null }
  }

  // ---------------------------------------------------------------
  // create_recon_exception
  // ---------------------------------------------------------------
  if (fnName === 'create_recon_exception') {
    const { p_batch_id, p_line_id, p_exception_type, p_description } = params
    if (!p_description || p_description.trim() === '') {
      throw new Error('A description is required')
    }
    const batch = reconBatches.get(p_batch_id)
    if (!batch) throw new Error('Reconciliation batch not found')
    requireMember(batch.org_id)
    const exceptionId = id('exc')
    reconExceptions.set(exceptionId, {
      id: exceptionId,
      batch_id: p_batch_id,
      line_id: p_line_id ?? null,
      exception_type: p_exception_type,
      description: p_description,
      status: 'open',
      resolution: null,
      resolved_by: null,
      resolved_at: null,
      created_at: new Date().toISOString(),
    })
    if (p_line_id != null) {
      const line = reconLines.get(p_line_id)
      if (line) line.status = 'under_investigation'
    }
    return { data: exceptionId, error: null }
  }

  // ---------------------------------------------------------------
  // resolve_recon_exception
  // ---------------------------------------------------------------
  if (fnName === 'resolve_recon_exception') {
    const { p_exception_id, p_resolution, p_resolved_by } = params
    if (!p_resolution || p_resolution.trim() === '') {
      throw new Error('A resolution is required')
    }
    const exception = reconExceptions.get(p_exception_id)
    if (!exception) throw new Error('Reconciliation exception not found')
    const exceptionBatch = reconBatches.get(exception.batch_id)
    if (!exceptionBatch) throw new Error('Reconciliation batch not found')
    requireMember(exceptionBatch.org_id)
    exception.status = 'resolved'
    exception.resolution = p_resolution
    exception.resolved_by = p_resolved_by ?? currentAuthUser
    exception.resolved_at = new Date().toISOString()
    return { data: null, error: null }
  }

  // ---------------------------------------------------------------
  // complete_recon_batch
  // ---------------------------------------------------------------
  if (fnName === 'complete_recon_batch') {
    const { p_batch_id, p_completed_by } = params
    const batch = reconBatches.get(p_batch_id)
    if (!batch) throw new Error('Reconciliation batch not found')
    requireMember(batch.org_id)

    const openLines = Array.from(reconLines.values()).filter(
      (l) => l.batch_id === p_batch_id && l.status !== 'matched',
    )
    const openExceptions = Array.from(reconExceptions.values()).filter(
      (e) => e.batch_id === p_batch_id && e.status !== 'resolved',
    )
    if (openLines.length > 0) {
      throw new Error(`Cannot complete batch: ${openLines.length} line(s) remain unmatched`)
    }
    if (openExceptions.length > 0) {
      throw new Error(`Cannot complete batch: ${openExceptions.length} exception(s) remain unresolved`)
    }

    batch.status = 'closed'
    batch.completed_by = p_completed_by ?? currentAuthUser
    batch.completed_at = new Date().toISOString()
    return { data: null, error: null }
  }

  return { data: null, error: null }
})

// ---------------------------------------------------------------------------
// Fixtures
// ---------------------------------------------------------------------------

function seedMember(orgId: string, userId = 'maker-1'): void {
  setUserOrgs(userId, [orgId])
  setAuthUser(userId)
}

// ---------------------------------------------------------------------------
// 1–6. Journal posting
// ---------------------------------------------------------------------------

describe('1. balanced double-entry journal posts', () => {
  it('creates a posted journal with matching ledger lines when debits equal credits', async () => {
    seedMember('org-1')
    const { journalEntryId: journalId } = await postJournalEntry({
      orgId: 'org-1',
      reference: 'JE-001',
      transactionDate: '2026-11-28',
      description: 'Loan disbursement',
      sourceType: 'disbursement',
      sourceReference: 'DISB-100',
      idempotencyKey: 'idem-je-1',
      lines: [
        { accountCode: '1001', debitKobo: 50000000, creditKobo: 0 },
        { accountCode: '2001', debitKobo: 0, creditKobo: 50000000 },
      ],
    })
    expect(journalId).toMatch(/^je-/)

    const journal = journals.get(journalId)
    expect(journal.status).toBe('posted')
    expect(journal.total_debit_kobo).toBe(50000000)
    expect(journal.total_credit_kobo).toBe(50000000)
    expect(journal.idempotency_key).toBe('idem-je-1')

    const lines = ledgerEntries.filter((le) => le.journal_entry_id === journalId)
    expect(lines.length).toBe(2)
    expect(lines[0].account_code).toBe('1001')
    expect(lines[0].debit_kobo).toBe(50000000)
    expect(lines[1].account_code).toBe('2001')
    expect(lines[1].credit_kobo).toBe(50000000)
  })
})

describe('2. unbalanced journal rejected', () => {
  it('rejects a journal whose debits do not equal credits', async () => {
    seedMember('org-1')
    await expect(
      postJournalEntry({
        orgId: 'org-1',
        reference: 'JE-UNBAL',
        transactionDate: '2026-11-28',
        description: 'Unbalanced',
        lines: [
          { accountCode: '1001', debitKobo: 100000, creditKobo: 0 },
          { accountCode: '2001', debitKobo: 0, creditKobo: 50000 },
        ],
      }),
    ).rejects.toThrow(/Unbalanced journal entry/i)
  })
})

describe('3. zero-amount journal rejected', () => {
  it('rejects a journal with no debit or credit amount', async () => {
    seedMember('org-1')
    await expect(
      postJournalEntry({
        orgId: 'org-1',
        reference: 'JE-ZERO',
        transactionDate: '2026-11-28',
        description: 'Empty',
        lines: [
          { accountCode: '1001', debitKobo: 0, creditKobo: 0 },
        ],
      }),
    ).rejects.toThrow(/at least one debit or credit amount/i)
  })
})

describe('4. idempotency key duplicate rejected', () => {
  it('rejects a second posting with the same idempotency key', async () => {
    seedMember('org-1')
    await postJournalEntry({
      orgId: 'org-1',
      reference: 'JE-IDEMP',
      transactionDate: '2026-11-28',
      description: 'First',
      idempotencyKey: 'idem-dup-1',
      lines: [
        { accountCode: '1001', debitKobo: 100000, creditKobo: 0 },
        { accountCode: '2001', debitKobo: 0, creditKobo: 100000 },
      ],
    })
    await expect(
      postJournalEntry({
        orgId: 'org-1',
        reference: 'JE-IDEMP-2',
        transactionDate: '2026-11-28',
        description: 'Duplicate',
        idempotencyKey: 'idem-dup-1',
        lines: [
          { accountCode: '1001', debitKobo: 999999, creditKobo: 0 },
          { accountCode: '2001', debitKobo: 0, creditKobo: 999999 },
        ],
      }),
    ).rejects.toThrow(/Idempotency key already used/i)
  })
})

describe('5. org isolation on posting', () => {
  it('rejects an actor who is not a member of the journal organisation', async () => {
    seedMember('org-1', 'maker-1')
    await expect(
      postJournalEntry({
        orgId: 'org-2',
        reference: 'JE-ORG',
        transactionDate: '2026-11-28',
        description: 'Other org',
        lines: [
          { accountCode: '1001', debitKobo: 100000, creditKobo: 0 },
          { accountCode: '2001', debitKobo: 0, creditKobo: 100000 },
        ],
      }),
    ).rejects.toThrow(/Unauthorized/i)
  })
})

describe('6. post_financial_event posts balanced two lines', () => {
  it('creates a balanced two-line journal for a generic financial event', async () => {
    seedMember('org-1')
    const { journalEntryId: journalId } = await postFinancialEvent({
      orgId: 'org-1',
      eventType: 'expense',
      eventReference: 'EXP-1',
      amountKobo: 2500000,
      debitAccount: '5001',
      creditAccount: '1001',
      description: 'Office rent',
      idempotencyKey: 'idem-fe-1',
    })
    expect(journalId).toMatch(/^je-/)
    const journal = journals.get(journalId)
    expect(journal.total_debit_kobo).toBe(2500000)
    expect(journal.total_credit_kobo).toBe(2500000)
    const lines = ledgerEntries.filter((le) => le.journal_entry_id === journalId)
    expect(lines.length).toBe(2)
    expect(lines[0].account_code).toBe('5001')
    expect(lines[1].account_code).toBe('1001')
  })
})

// ---------------------------------------------------------------------------
// 7–10. Reversal
// ---------------------------------------------------------------------------

describe('7. reversal of a posted entry', () => {
  it('posts a mirror entry and marks the original reversed', async () => {
    seedMember('org-1')
    const { journalEntryId: journalId } = await postJournalEntry({
      orgId: 'org-1',
      reference: 'JE-REV',
      transactionDate: '2026-11-28',
      description: 'To reverse',
      idempotencyKey: 'idem-rev-1',
      lines: [
        { accountCode: '1001', debitKobo: 100000, creditKobo: 0 },
        { accountCode: '2001', debitKobo: 0, creditKobo: 100000 },
      ],
    })

    await reverseJournalEntry({
      journalEntryId: journalId,
      reason: 'Duplicate posting',
      reversedBy: 'maker-1',
    })

    const original = journals.get(journalId)
    expect(original.status).toBe('reversed')
    expect(original.reversed_by).toBe('maker-1')

    // The mirror reversal entry is the reversal journal (source_type 'reversal').
    const reversal = Array.from(journals.values()).find(
      (j) => j.source_type === 'reversal' && j.source_reference === journalId,
    )
    expect(reversal).toBeDefined()
    expect(reversal!.status).toBe('posted')
    expect(reversal!.total_debit_kobo).toBe(100000) // mirrored: original credit -> reversal debit
    expect(reversal!.total_credit_kobo).toBe(100000) // mirrored: original debit -> reversal credit
    const mirrorLines = ledgerEntries.filter((le) => le.journal_entry_id === reversal!.id)
    expect(mirrorLines.length).toBe(2)
    expect(mirrorLines[0].debit_kobo).toBe(0) // swapped
    expect(mirrorLines[0].credit_kobo).toBe(100000)
    expect(mirrorLines[1].debit_kobo).toBe(100000)
    expect(mirrorLines[1].credit_kobo).toBe(0)
  })
})

describe('8. reversal of a non-posted entry rejected', () => {
  it('rejects reversing a draft journal entry', async () => {
    seedMember('org-1')
    // Simulate a draft journal directly (bypass post, which always posts).
    const draftId = id('je')
    journals.set(draftId, {
      id: draftId,
      org_id: 'org-1',
      reference: 'JE-DRAFT',
      transaction_date: '2026-11-28',
      description: 'Draft',
      source_type: null,
      source_reference: null,
      idempotency_key: null,
      total_debit_kobo: 100000,
      total_credit_kobo: 100000,
      status: 'draft',
      created_by: 'maker-1',
      created_at: new Date().toISOString(),
      reversed_by: null,
      reversed_at: null,
    })

    await expect(
      reverseJournalEntry({ journalEntryId: draftId, reason: 'nope', reversedBy: 'maker-1' }),
    ).rejects.toThrow(/Only posted journal entries can be reversed/i)
  })
})

describe('9. reversal requires a reason', () => {
  it('rejects a reversal with an empty reason', async () => {
    seedMember('org-1')
    const { journalEntryId: journalId } = await postJournalEntry({
      orgId: 'org-1',
      reference: 'JE-REASON',
      transactionDate: '2026-11-28',
      description: 'X',
      idempotencyKey: 'idem-reason-1',
      lines: [
        { accountCode: '1001', debitKobo: 100000, creditKobo: 0 },
        { accountCode: '2001', debitKobo: 0, creditKobo: 100000 },
      ],
    })
    await expect(
      reverseJournalEntry({ journalEntryId: journalId, reason: '', reversedBy: 'maker-1' }),
    ).rejects.toThrow(/A reversal reason is required/i)
  })
})

describe('10. org isolation on reversal', () => {
  it('rejects reversal by an actor outside the journal organisation', async () => {
    seedMember('org-1', 'maker-1')
    const { journalEntryId: journalId } = await postJournalEntry({
      orgId: 'org-1',
      reference: 'JE-REV-ORG',
      transactionDate: '2026-11-28',
      description: 'X',
      idempotencyKey: 'idem-rev-org-1',
      lines: [
        { accountCode: '1001', debitKobo: 100000, creditKobo: 0 },
        { accountCode: '2001', debitKobo: 0, creditKobo: 100000 },
      ],
    })
    // Switch to a user who is not in org-1.
    setAuthUser('outsider')
    await expect(
      reverseJournalEntry({ journalEntryId: journalId, reason: 'nope', reversedBy: 'outsider' }),
    ).rejects.toThrow(/Unauthorized/i)
  })
})

// ---------------------------------------------------------------------------
// 11–16. Reconciliation
// ---------------------------------------------------------------------------

describe('11. create reconciliation batch', () => {
  it('creates an open batch with the given statement date and opened balance', async () => {
    seedMember('org-1')
    const { batchId } = await createReconBatch({
      orgId: 'org-1',
      statementDate: '2026-11-28',
      source: 'csv',
      openedBalanceKobo: 100000000,
    })
    expect(batchId).toMatch(/^batch-/)
    const batch = reconBatches.get(batchId)
    expect(batch.status).toBe('open')
    expect(batch.opened_balance_kobo).toBe(100000000)
  })
})

describe('12. add bank-statement + internal lines', () => {
  it('adds unmatched lines of both types to a batch', async () => {
    seedMember('org-1')
    const { batchId } = await createReconBatch({
      orgId: 'org-1',
      statementDate: '2026-11-28',
      openedBalanceKobo: 0,
    })
    const { lineId: bankLineId } = await addReconLine({
      batchId,
      lineType: 'bank_statement',
      reference: 'BANK-001',
      transactionDate: '2026-11-28',
      amountKobo: 500000,
    })
    const { lineId: internalLineId } = await addReconLine({
      batchId,
      lineType: 'internal_record',
      reference: 'INV-001',
      transactionDate: '2026-11-28',
      amountKobo: 500000,
    })
    expect(bankLineId).toMatch(/^line-/)
    expect(internalLineId).toMatch(/^line-/)
    const bl = reconLines.get(bankLineId)
    const il = reconLines.get(internalLineId)
    expect(bl.status).toBe('unmatched')
    expect(il.status).toBe('unmatched')
    expect(bl.line_type).toBe('bank_statement')
    expect(il.line_type).toBe('internal_record')
  })
})

describe('13. exact match marks both lines matched', () => {
  it('matches a bank line to an internal line with equal amounts', async () => {
    seedMember('org-1')
    const { batchId } = await createReconBatch({ orgId: 'org-1', statementDate: '2026-11-28' })
    const { lineId: bankLineId } = await addReconLine({
      batchId, lineType: 'bank_statement', reference: 'BANK-M1',
      transactionDate: '2026-11-28', amountKobo: 500000,
    })
    const { lineId: internalLineId } = await addReconLine({
      batchId, lineType: 'internal_record', reference: 'INV-M1',
      transactionDate: '2026-11-28', amountKobo: 500000,
    })

    await matchReconLine({
      batchId,
      bankLineId,
      internalLineId,
      matchType: 'exact',
      matchedAmountKobo: 500000,
      matchedBy: 'maker-1',
    })

    const bl = reconLines.get(bankLineId)
    const il = reconLines.get(internalLineId)
    expect(bl.status).toBe('matched')
    expect(il.status).toBe('matched')
    expect(bl.matched_line_id).toBe(internalLineId)
    expect(il.matched_line_id).toBe(bankLineId)
    expect(reconMatches.length).toBe(1)
    expect(reconMatches[0].match_type).toBe('exact')
  })
})

describe('14. partial match marks partially matched', () => {
  it('marks both lines partially matched when amounts differ', async () => {
    seedMember('org-1')
    const { batchId } = await createReconBatch({ orgId: 'org-1', statementDate: '2026-11-28' })
    const { lineId: bankLineId } = await addReconLine({
      batchId, lineType: 'bank_statement', reference: 'BANK-P1',
      transactionDate: '2026-11-28', amountKobo: 500000,
    })
    const { lineId: internalLineId } = await addReconLine({
      batchId, lineType: 'internal_record', reference: 'INV-P1',
      transactionDate: '2026-11-28', amountKobo: 800000,
    })

    await matchReconLine({
      batchId,
      bankLineId,
      internalLineId,
      matchType: 'partial',
      matchedAmountKobo: 500000,
    })

    const bl = reconLines.get(bankLineId)
    const il = reconLines.get(internalLineId)
    expect(bl.status).toBe('partially_matched')
    expect(il.status).toBe('partially_matched')
  })
})

describe('15. create + resolve an exception', () => {
  it('records an open exception and resolves it via an authorised adjustment', async () => {
    seedMember('org-1')
    const { batchId } = await createReconBatch({ orgId: 'org-1', statementDate: '2026-11-28' })
    const { lineId: bankLineId } = await addReconLine({
      batchId, lineType: 'bank_statement', reference: 'BANK-EXC',
      transactionDate: '2026-11-28', amountKobo: 500000,
    })

    const { exceptionId } = await createReconException({
      batchId,
      lineId: bankLineId,
      exceptionType: 'discrepancy',
      description: 'Amount does not match any internal record',
    })
    expect(exceptionId).toMatch(/^exc-/)
    const exc = reconExceptions.get(exceptionId)
    expect(exc.status).toBe('open')
    const line = reconLines.get(bankLineId)
    expect(line.status).toBe('under_investigation')

    await resolveReconException({
      exceptionId,
      resolution: 'Bank fee not recorded internally; adjusted.',
      resolvedBy: 'maker-1',
    })
    const resolved = reconExceptions.get(exceptionId)
    expect(resolved.status).toBe('resolved')
    expect(resolved.resolution).toBe('Bank fee not recorded internally; adjusted.')
    expect(resolved.resolved_by).toBe('maker-1')
  })
})

describe('16. complete batch', () => {
  it('blocks completion when lines or exceptions remain open, then succeeds', async () => {
    seedMember('org-1')
    const { batchId } = await createReconBatch({ orgId: 'org-1', statementDate: '2026-11-28' })
    await addReconLine({
      batchId, lineType: 'bank_statement', reference: 'BANK-OPEN',
      transactionDate: '2026-11-28', amountKobo: 100000,
    })

    // Unmatched line remains -> cannot complete.
    await expect(
      completeReconBatch({ batchId, completedBy: 'maker-1' }),
    ).rejects.toThrow(/line\(s\) remain unmatched/i)

    // Add and match the line, then an open exception -> still blocked.
    const { lineId: internalLineId } = await addReconLine({
      batchId, lineType: 'internal_record', reference: 'INV-OPEN',
      transactionDate: '2026-11-28', amountKobo: 100000,
    })
    const bankLineId = Array.from(reconLines.values()).find((l) => l.reference === 'BANK-OPEN')!.id
    await matchReconLine({
      batchId,
      bankLineId,
      internalLineId,
      matchType: 'exact',
      matchedAmountKobo: 100000,
    })
    await createReconException({
      batchId,
      exceptionType: 'discrepancy',
      description: 'Timing difference',
    })
    await expect(
      completeReconBatch({ batchId, completedBy: 'maker-1' }),
    ).rejects.toThrow(/exception\(s\) remain unresolved/i)

    // Resolve the exception -> completion succeeds.
    const exc = Array.from(reconExceptions.values()).find((e) => e.batch_id === batchId)!
    await resolveReconException({
      exceptionId: exc.id,
      resolution: 'Timing difference cleared.',
      resolvedBy: 'maker-1',
    })
    await expect(
      completeReconBatch({ batchId, completedBy: 'maker-1' }),
    ).resolves.toBeUndefined()
    expect(reconBatches.get(batchId).status).toBe('closed')
  })
})
