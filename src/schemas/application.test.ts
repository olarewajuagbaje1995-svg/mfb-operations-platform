import { describe, expect, it } from 'vitest'
import { applicationSchema, trackSchema, complaintSchema } from './application'

describe('applicationSchema — valid submissions', () => {
  it('accepts a complete valid application', () => {
    const result = applicationSchema.safeParse({
      full_name: 'Adebayo Ogunlesi',
      phone: '+2348030000000',
      email: 'adebayo@example.com',
      address: '12 Allen Avenue, Ikeja, Lagos',
      customer_type: 'salaried',
      employer_or_business: 'TechCo Ltd',
      monthly_income: 250000,
      monthly_expenses: 120000,
      loan_product_id: '991bda5e-18f1-41fd-9b2f-70f55039ab29',
      requested_amount: 500000,
      requested_term_months: 12,
      purpose: 'Working capital for inventory',
      consent_given: true,
    })
    expect(result.success).toBe(true)
    if (result.success) {
      expect(result.data.monthly_income).toBe(250000) // coerced to number
      expect(result.data.consent_given).toBe(true)
    }
  })

  it('accepts optional email as empty string', () => {
    const result = applicationSchema.safeParse({
      full_name: 'Adebayo Ogunlesi',
      phone: '+2348030000000',
      email: '',
      address: '12 Allen Avenue, Ikeja, Lagos',
      customer_type: 'self_employed',
      monthly_income: 250000,
      loan_product_id: '991bda5e-18f1-41fd-9b2f-70f55039ab29',
      requested_amount: 500000,
      requested_term_months: 12,
      purpose: 'Working capital for inventory',
      consent_given: true,
    })
    expect(result.success).toBe(true)
  })
})

describe('applicationSchema — invalid submissions', () => {
  const base = {
    full_name: 'Adebayo Ogunlesi',
    phone: '+2348030000000',
    address: '12 Allen Avenue, Ikeja, Lagos',
    customer_type: 'salaried' as const,
    monthly_income: 250000,
    loan_product_id: '991bda5e-18f1-41fd-9b2f-70f55039ab29',
    requested_amount: 500000,
    requested_term_months: 12,
    purpose: 'Working capital for inventory',
    consent_given: true,
  }

  it('rejects a name shorter than 2 characters', () => {
    expect(applicationSchema.safeParse({ ...base, full_name: 'A' }).success).toBe(false)
  })

  it('rejects an invalid phone number', () => {
    expect(applicationSchema.safeParse({ ...base, phone: '0803' }).success).toBe(false)
  })

  it('rejects negative income', () => {
    expect(applicationSchema.safeParse({ ...base, monthly_income: -1000 }).success).toBe(false)
  })

  it('rejects a non-positive requested amount', () => {
    expect(applicationSchema.safeParse({ ...base, requested_amount: 0 }).success).toBe(false)
  })

  it('rejects missing consent', () => {
    expect(applicationSchema.safeParse({ ...base, consent_given: false }).success).toBe(false)
  })

  it('rejects a non-UUID loan product id', () => {
    expect(
      applicationSchema.safeParse({ ...base, loan_product_id: 'not-a-uuid' }).success
    ).toBe(false)
  })
})

describe('trackSchema', () => {
  it('accepts a valid reference and 12-character code', () => {
    expect(trackSchema.safeParse({ reference: 'MFB-123456', code: 'ABCDEFGHIJKL' }).success).toBe(true)
  })
  it('rejects a tracking code that is not 12 characters', () => {
    expect(trackSchema.safeParse({ reference: 'MFB-123456', code: 'SHORT' }).success).toBe(false)
  })
})

describe('complaintSchema', () => {
  it('accepts a valid complaint', () => {
    expect(
      complaintSchema
        .safeParse({
          full_name: 'Adebayo Ogunlesi',
          phone: '+2348030000000',
          subject: 'Overcharged',
          description: 'I was charged more than the agreed repayment amount.',
        })
        .success
    ).toBe(true)
  })
  it('rejects a description shorter than 10 characters', () => {
    expect(
      complaintSchema
        .safeParse({
          full_name: 'Adebayo Ogunlesi',
          phone: '+2348030000000',
          subject: 'X',
          description: 'too short',
        })
        .success
    ).toBe(false)
  })
})
