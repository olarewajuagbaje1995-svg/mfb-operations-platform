-- supabase/migrations/0004_webhook_events.sql
-- Phase 2 — Disbursement Management.
--
-- Durable idempotency store for banking provider webhooks. Each webhook
-- delivery is keyed by (provider, event_id) so the same event is never acted
-- on twice, even if the provider retries or the Edge Function is re-invoked.
--
-- Idempotent: safe to re-run in the Supabase SQL Editor.
--
-- Review and test-apply to a staging copy before production.

create table if not exists public.webhook_events (
  id uuid primary key default gen_random_uuid(),
  provider text not null,
  event_id text not null,
  event_type text,
  reference text,
  status text,
  amount_kobo bigint,
  provider_reference text,
  payload jsonb,
  processed_at timestamptz default now()
);

create unique index if not exists webhook_events_provider_event_id_key
  on public.webhook_events (provider, event_id);

-- Quick look-up of disbursements linked to a processed webhook.
create index if not exists webhook_events_provider_reference_idx
  on public.webhook_events (provider_reference);

-- ---------------------------------------------------------------------------
-- End of 0004
-- ---------------------------------------------------------------------------
