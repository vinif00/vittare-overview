-- ============================================================
-- 0003_rls.sql — Row Level Security
-- Usuário logado só enxerga linhas do próprio tenant.
-- O worker usa a service_role key e ignora RLS.
-- ============================================================

create or replace function current_tenant_id()
returns uuid
language sql stable security definer
set search_path = public
as $$
  select tenant_id from profiles where id = auth.uid()
$$;

-- profiles: usuário lê só o próprio
alter table profiles enable row level security;
drop policy if exists profiles_self on profiles;
create policy profiles_self on profiles
  for select using (id = auth.uid());

-- tenants: leitura do próprio tenant
alter table tenants enable row level security;
drop policy if exists tenants_own on tenants;
create policy tenants_own on tenants
  for select using (id = current_tenant_id());

-- Tabelas de dados: SELECT para o tenant; UPDATE em settings/sku_map (edição pela UI)
do $$
declare t text;
begin
  foreach t in array array[
    'settings','amazon_credentials','sku_map','raw_payloads',
    'amazon_orders','amazon_order_items','financial_events','fee_estimates',
    'traffic_daily','ads_daily','inventory_snapshots','sync_runs','sync_cursors'
  ] loop
    execute format('alter table %I enable row level security', t);
    execute format('drop policy if exists %I_tenant_select on %I', t, t);
    execute format(
      'create policy %I_tenant_select on %I for select using (tenant_id = current_tenant_id())', t, t);
  end loop;
end $$;

-- Escrita pela UI apenas onde faz sentido
drop policy if exists settings_tenant_update on settings;
create policy settings_tenant_update on settings
  for update using (tenant_id = current_tenant_id()) with check (tenant_id = current_tenant_id());

drop policy if exists sku_map_tenant_update on sku_map;
create policy sku_map_tenant_update on sku_map
  for update using (tenant_id = current_tenant_id()) with check (tenant_id = current_tenant_id());

-- itens_nfe (tabela do usuário): habilite RLS se ainda não tiver, para o site poder ler
-- via anon key sem expor a outros usuários. Com um único tenant, basta permitir leitura a
-- qualquer usuário autenticado:
-- alter table itens_nfe enable row level security;
-- create policy itens_nfe_read_auth on itens_nfe for select using (auth.role() = 'authenticated');

-- Cadastro público desligado: Authentication → Providers → Email → "Enable sign ups" = OFF.
-- Ative MFA (TOTP) em Authentication → Multi-factor.
