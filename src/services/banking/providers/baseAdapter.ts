// src/services/banking/providers/baseAdapter.ts
// Shared HTTP helper for provider adapters. Real provider calls are proxied
// through Supabase Edge Functions (which hold the server-side secrets); the
// browser only ever calls the Edge Functions with a session token.
import { supabase } from '@/lib/supabase'
import {
  AdapterOptions,
  BankingError,
  ProviderName,
  ProviderResult,
} from './types'

export class BaseAdapter {
  public readonly name: ProviderName
  protected readonly baseUrl: string
  protected readonly fetch: (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>

  constructor(name: ProviderName, options: AdapterOptions = {}) {
    this.name = name
    this.baseUrl = options.baseUrl ?? ''
    this.fetch = options.fetch ?? defaultFetch
  }

  protected async post<T>(path: string, body: unknown): Promise<ProviderResult<T>> {
    try {
      const res = await this.fetch(`${this.baseUrl}${path}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      })
      if (!res.ok) {
        const err = (await res.json().catch(() => ({}))) as { message?: string }
        return {
          ok: false,
          error: {
            code: 'provider_error',
            message: err.message || `HTTP ${res.status}`,
            provider: this.name,
            retryable: res.status >= 500,
          } as BankingError,
        }
      }
      const json = (await res.json()) as T
      return { ok: true, data: json }
    } catch (err) {
      return {
        ok: false,
        error: {
          code: 'network_error',
          message: err instanceof Error ? err.message : 'Unknown error',
          provider: this.name,
          retryable: true,
        } as BankingError,
      }
    }
  }

  protected async get<T>(path: string): Promise<ProviderResult<T>> {
    try {
      const res = await this.fetch(`${this.baseUrl}${path}`, {
        method: 'GET',
        headers: { 'Content-Type': 'application/json' },
      })
      if (!res.ok) {
        const err = (await res.json().catch(() => ({}))) as { message?: string }
        return {
          ok: false,
          error: {
            code: 'provider_error',
            message: err.message || `HTTP ${res.status}`,
            provider: this.name,
            retryable: res.status >= 500,
          } as BankingError,
        }
      }
      const json = (await res.json()) as T
      return { ok: true, data: json }
    } catch (err) {
      return {
        ok: false,
        error: {
          code: 'network_error',
          message: err instanceof Error ? err.message : 'Unknown error',
          provider: this.name,
          retryable: true,
        } as BankingError,
      }
    }
  }
}

async function defaultFetch(input: RequestInfo | URL, init: RequestInit = {}): Promise<Response> {
  const { data: { session } } = await supabase.auth.getSession()
  const headers: Record<string, string> = {}
  if (init.headers) {
    if (init.headers instanceof Headers) {
      init.headers.forEach((value, key) => { headers[key] = value })
    } else if (Array.isArray(init.headers)) {
      for (const [key, value] of init.headers) { headers[key] = value }
    } else {
      Object.assign(headers, init.headers as Record<string, string>)
    }
  }
  if (session?.access_token) {
    headers['Authorization'] = `Bearer ${session.access_token}`
  }
  return fetch(input, { ...init, headers })
}
