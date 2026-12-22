-- 0088 — teste A/B de preço em anúncio próprio.
--
-- Anúncio próprio = o listing traz item_name e bullet_point (o vendedor controla o conteúdo).
-- Oferta em catálogo alheio só tem atributos de oferta. A tag fica em sku_map.own_listing;
-- own_listing_source = auto (job listings) ou manual (a tela).
--
-- Teste sequencial: metade da duração no preço A, metade no preço B. No fim o worker
-- devolve o preço original. Pedidos usam o horário; sessões usam o meio-dia de São Paulo
-- porque o tráfego da Amazon é diário.

alter table sku_map add column if not exists own_listing boolean not null default false;
alter table sku_map add column if not exists own_listing_source text not null default 'auto';
alter table sku_map add column if not exists own_listing_checked_at timestamptz;

do $$
begin
  if not exists (
    select 1 from pg_constraint
    where conname = 'sku_map_own_listing_source'
      and conrelid = 'public.sku_map'::regclass
  ) then
    alter table sku_map
      add constraint sku_map_own_listing_source
      check (own_listing_source in ('auto', 'manual'));
  end if;
end $$;

create table if not exists ab_tests (
  id                   bigint generated always as identity primary key,
  tenant_id            uuid not null references tenants(id),
  seller_sku           text not null,
  asin                 text,
  duration_days        int not null,
  price_a              numeric(12,2) not null,
  price_b              numeric(12,2) not null,
  original_price       numeric(12,2),
  status               text not null default 'queued',
  phase_a_started_at   timestamptz,
  phase_b_started_at   timestamptz,
  ended_at             timestamptz,
  last_set_price       numeric(12,2),
  last_set_at          timestamptz,
  paused_reason        text,
  requested_action     text,
  winner               text,
  applied_price        numeric(12,2),
  note                 text,
  created_at           timestamptz not null default now(),
  updated_at           timestamptz not null default now(),
  constraint ab_tests_sku_fk foreign key (tenant_id, seller_sku) references sku_map (tenant_id, seller_sku),
  constraint ab_tests_duration check (duration_days between 2 and 60),
  constraint ab_tests_prices check (price_a > 0 and price_b > 0 and price_a <> price_b),
  constraint ab_tests_status check (status in ('queued', 'running_a', 'running_b', 'paused', 'done', 'cancelled')),
  constraint ab_tests_action check (requested_action is null or requested_action in ('pause', 'resume', 'cancel')),
  constraint ab_tests_winner check (winner is null or winner in ('a', 'b', 'original'))
);

create index if not exists ab_tests_tenant_status_idx on ab_tests (tenant_id, status, created_at desc);
create index if not exists ab_tests_sku_idx on ab_tests (tenant_id, seller_sku);

create unique index if not exists ab_tests_one_open_idx
  on ab_tests (tenant_id, seller_sku)
  where status in ('queued', 'running_a', 'running_b', 'paused');

create table if not exists ab_test_events (
  id           bigint generated always as identity primary key,
  tenant_id    uuid not null references tenants(id),
  test_id      bigint not null references ab_tests(id),
  at           timestamptz not null default now(),
  event        text not null,
  status       text,
  set_price    numeric(12,2),
  note         text
);
create index if not exists ab_test_events_test_idx on ab_test_events (tenant_id, test_id, at desc);
create index if not exists ab_test_events_tenant_idx on ab_test_events (tenant_id, at desc);

alter table ab_tests enable row level security;
alter table ab_test_events enable row level security;

drop policy if exists ab_tests_tenant_select on ab_tests;
create policy ab_tests_tenant_select on ab_tests
  for select to authenticated
  using (tenant_id = (select current_tenant_id()));

drop policy if exists ab_tests_tenant_insert on ab_tests;
create policy ab_tests_tenant_insert on ab_tests
  for insert to authenticated
  with check (
    tenant_id = (select current_tenant_id())
    and exists (
      select 1 from sku_map m
      where m.tenant_id = ab_tests.tenant_id
        and m.seller_sku = ab_tests.seller_sku
        and m.own_listing
    )
  );

drop policy if exists ab_tests_tenant_update on ab_tests;
create policy ab_tests_tenant_update on ab_tests
  for update to authenticated
  using (tenant_id = (select current_tenant_id()))
  with check (tenant_id = (select current_tenant_id()));

drop policy if exists ab_test_events_tenant_select on ab_test_events;
create policy ab_test_events_tenant_select on ab_test_events
  for select to authenticated
  using (tenant_id = (select current_tenant_id()));

revoke all on ab_tests from public, anon, authenticated;
revoke all on ab_test_events from public, anon, authenticated;
grant select, insert, update on ab_tests to authenticated;
grant select on ab_test_events to authenticated;
grant select, insert, update, delete on ab_tests to service_role;
grant select, insert, update, delete on ab_test_events to service_role;
grant usage, select on sequence ab_tests_id_seq to authenticated, service_role;
grant usage, select on sequence ab_test_events_id_seq to service_role;

-- kelogel_dips nasceu só para o worker (0083), sem policy. A tela precisa ver o conflito.
drop policy if exists kelogel_dips_tenant_select on kelogel_dips;
create policy kelogel_dips_tenant_select on kelogel_dips
  for select to authenticated
  using (tenant_id = (select current_tenant_id()));
grant select on kelogel_dips to authenticated;

create or replace view v_ab_eligible
with (security_invoker = true) as
select
  m.tenant_id,
  m.seller_sku,
  m.asin,
  m.title,
  m.image_url,
  m.brand,
  m.status,
  m.own_listing,
  m.own_listing_source,
  coalesce(p.my_price, m.price) as my_price,
  p.my_is_buybox,
  s.units30,
  s.revenue30,
  s.gross_margin30,
  s.sessions,
  s.conversion,
  cov.stock_total,
  cov.days_left,
  exists (
    select 1 from ab_tests t
    where t.tenant_id = m.tenant_id and t.seller_sku = m.seller_sku
      and t.status in ('queued', 'running_a', 'running_b', 'paused')
  ) as teste_aberto,
  exists (
    select 1 from price_cycles c
    where c.tenant_id = m.tenant_id and c.seller_sku = m.seller_sku
      and c.enabled and c.phase not in ('paused', 'done')
  ) as ciclo_preco,
  exists (
    select 1 from kelogel_dips k
    where k.tenant_id = m.tenant_id and k.seller_sku = m.seller_sku and k.enabled
  ) as kelogel_ativo
from sku_map m
left join sku_pricing p on p.tenant_id = m.tenant_id and p.seller_sku = m.seller_sku
left join v_product_summary_30d s on s.tenant_id = m.tenant_id and s.seller_sku = m.seller_sku
left join v_stock_coverage cov on cov.tenant_id = m.tenant_id and cov.seller_sku = m.seller_sku
where m.own_listing;

grant select on v_ab_eligible to authenticated, service_role;

create or replace view v_ab_sku_tags
with (security_invoker = true) as
select
  m.tenant_id, m.seller_sku, m.asin, m.title, m.image_url, m.brand, m.status,
  m.own_listing, m.own_listing_source, m.own_listing_checked_at,
  coalesce(p.my_price, m.price) as my_price
from sku_map m
left join sku_pricing p on p.tenant_id = m.tenant_id and p.seller_sku = m.seller_sku;

grant select on v_ab_sku_tags to authenticated, service_role;

create or replace view v_ab_test_results
with (security_invoker = true) as
with fases as (
  select
    t.*,
    t.phase_a_started_at as a_inicio,
    coalesce(t.phase_b_started_at, t.ended_at, now()) as a_fim,
    t.phase_b_started_at as b_inicio,
    case when t.phase_b_started_at is null then null else coalesce(t.ended_at, now()) end as b_fim
  from ab_tests t
),
vendas as (
  select
    f.id as test_id,
    'a'::text as fase,
    coalesce(sum(g.quantity), 0) as unidades,
    coalesce(sum(g.net_revenue), 0) as receita,
    coalesce(sum(g.gross_margin), 0) as margem,
    count(g.order_item_id) as pedidos
  from fases f
  left join v_order_item_margin_cached g
    on g.tenant_id = f.tenant_id
   and g.seller_sku = f.seller_sku
   and f.a_inicio is not null
   and g.purchase_date >= f.a_inicio
   and g.purchase_date < f.a_fim
  group by f.id
  union all
  select
    f.id,
    'b',
    coalesce(sum(g.quantity), 0),
    coalesce(sum(g.net_revenue), 0),
    coalesce(sum(g.gross_margin), 0),
    count(g.order_item_id)
  from fases f
  left join v_order_item_margin_cached g
    on g.tenant_id = f.tenant_id
   and g.seller_sku = f.seller_sku
   and f.b_inicio is not null
   and g.purchase_date >= f.b_inicio
   and g.purchase_date < f.b_fim
  group by f.id
),
trafego as (
  select
    f.id as test_id,
    'a'::text as fase,
    coalesce(sum(d.sessions), 0) as sessoes,
    coalesce(sum(d.page_views), 0) as page_views,
    coalesce(sum(d.ordered_units), 0) as unidades_trafego
  from fases f
  left join traffic_daily d
    on d.tenant_id = f.tenant_id
   and d.asin = f.asin
   and f.a_inicio is not null
   and ((d.date + time '12:00') at time zone 'America/Sao_Paulo') >= f.a_inicio
   and ((d.date + time '12:00') at time zone 'America/Sao_Paulo') < f.a_fim
  group by f.id
  union all
  select
    f.id,
    'b',
    coalesce(sum(d.sessions), 0),
    coalesce(sum(d.page_views), 0),
    coalesce(sum(d.ordered_units), 0)
  from fases f
  left join traffic_daily d
    on d.tenant_id = f.tenant_id
   and d.asin = f.asin
   and f.b_inicio is not null
   and ((d.date + time '12:00') at time zone 'America/Sao_Paulo') >= f.b_inicio
   and ((d.date + time '12:00') at time zone 'America/Sao_Paulo') < f.b_fim
  group by f.id
)
select
  f.tenant_id,
  f.id,
  f.seller_sku,
  f.asin,
  m.title,
  m.image_url,
  f.duration_days,
  f.price_a,
  f.price_b,
  f.original_price,
  f.status,
  f.phase_a_started_at,
  f.phase_b_started_at,
  f.ended_at,
  f.paused_reason,
  f.requested_action,
  f.winner,
  f.applied_price,
  f.note,
  f.created_at,
  f.last_set_price,
  va.unidades as a_unidades,
  va.receita as a_receita,
  va.margem as a_margem,
  va.pedidos as a_pedidos,
  ta.sessoes as a_sessoes,
  case when ta.sessoes > 0 then va.unidades::numeric / ta.sessoes end as a_conversao,
  vb.unidades as b_unidades,
  vb.receita as b_receita,
  vb.margem as b_margem,
  vb.pedidos as b_pedidos,
  tb.sessoes as b_sessoes,
  case when tb.sessoes > 0 then vb.unidades::numeric / tb.sessoes end as b_conversao
from fases f
left join sku_map m on m.tenant_id = f.tenant_id and m.seller_sku = f.seller_sku
left join vendas va on va.test_id = f.id and va.fase = 'a'
left join vendas vb on vb.test_id = f.id and vb.fase = 'b'
left join trafego ta on ta.test_id = f.id and ta.fase = 'a'
left join trafego tb on tb.test_id = f.id and tb.fase = 'b';

grant select on v_ab_test_results to authenticated, service_role;
