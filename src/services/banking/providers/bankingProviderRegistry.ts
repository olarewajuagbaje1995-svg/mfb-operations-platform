// src/services/banking/providers/bankingProviderRegistry.ts
// Configurable provider registry. Reads non-secret provider config from
// `payment_provider_configs`, supports enabling/disabling providers and
// preferred-provider selection without auto-spamming paid APIs.
import { supabase } from '@/lib/supabase'
import { BankingProvider, ProviderName } from './types'

export class BankingProviderRegistry {
  private providers = new Map<ProviderName, BankingProvider>()
  private enabled = new Set<ProviderName>()
  private preferredProvider: ProviderName | null = null

  register(provider: ProviderName, adapter: BankingProvider, enabled = true): void {
    this.providers.set(provider, adapter)
    if (enabled) this.enabled.add(provider)
    else this.enabled.delete(provider)
  }

  async loadConfigFromDB(): Promise<void> {
    const { data, error } = await supabase
      .from('payment_provider_configs')
      .select('provider, is_enabled, supported_operations')
    if (error) throw error

    const rows = (data || []) as Array<{
      provider: string
      is_enabled: boolean
      supported_operations?: string[]
    }>

    const newlyEnabled = new Set<ProviderName>()
    for (const row of rows) {
      const provider = row.provider as ProviderName
      if (
        row.is_enabled &&
        this.providers.has(provider) &&
        Array.isArray(row.supported_operations) &&
        row.supported_operations.includes('transfer')
      ) {
        newlyEnabled.add(provider)
      }
    }
    this.enabled = newlyEnabled

    this.preferredProvider = null
    for (const candidate of ['paystack', 'flutterwave', 'monnify', 'mock'] as ProviderName[]) {
      if (this.enabled.has(candidate)) {
        this.preferredProvider = candidate
        break
      }
    }
  }

  getProvider(provider?: ProviderName): BankingProvider {
    const name = provider ?? this.preferredProvider
    if (!name) {
      throw new Error('No banking provider configured')
    }
    const adapter = this.providers.get(name)
    if (!adapter) {
      throw new Error(`Banking provider not registered: ${name}`)
    }
    if (!this.enabled.has(name)) {
      throw new Error(`Banking provider disabled: ${name}`)
    }
    return adapter
  }

  isEnabled(provider: ProviderName): boolean {
    return this.enabled.has(provider)
  }

  getPreferredProvider(): ProviderName | null {
    return this.preferredProvider
  }

  listEnabledProviders(): ProviderName[] {
    return Array.from(this.enabled)
  }
}

export const bankingProviderRegistry = new BankingProviderRegistry()
