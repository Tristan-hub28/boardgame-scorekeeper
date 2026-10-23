-- Additive import support. Existing business history and scoring are untouched.
alter table public.scorekeeper_state add column instance_id uuid not null default gen_random_uuid();

create table public.import_batches (
  request_id uuid primary key,
  request_hash text not null check (request_hash ~ '^[0-9a-f]{64}$'),
  source_hash text not null check (source_hash ~ '^[0-9a-f]{64}$'),
  session_hash text not null check (session_hash ~ '^[0-9a-f]{64}$'),
  expected_revision bigint not null check (expected_revision >= 0),
  committed_revision bigint not null,
  result_data jsonb not null check (jsonb_typeof(result_data) = 'object'),
  committed_at timestamptz not null default now(),
  check (committed_revision in (expected_revision, expected_revision + 1))
);
create table public.import_items (
  request_id uuid not null references public.import_batches(request_id) on delete restrict,
  item_key text not null check (length(item_key) between 1 and 160),
  kind text not null check (kind in ('player', 'scheme', 'room', 'membership', 'config', 'round')),
  decision text not null check (decision in ('keep', 'replace', 'skip', 'add')),
  classification text not null check (classification in ('new', 'duplicate', 'conflict', 'suspected')),
  before_data jsonb,
  source_data jsonb not null,
  after_data jsonb,
  primary key (request_id, item_key)
);
create trigger import_batches_immutable before update or delete on public.import_batches
  for each row execute function scorekeeper_private.reject_history_change();
create trigger import_items_immutable before update or delete on public.import_items
  for each row execute function scorekeeper_private.reject_history_change();
alter table public.import_batches enable row level security;
alter table public.import_items enable row level security;
revoke all on public.import_batches, public.import_items from public, anon, authenticated, service_role;
grant select, insert on public.import_batches, public.import_items to service_role;
