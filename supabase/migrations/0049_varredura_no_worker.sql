-- ============================================================
-- 0049_varredura_no_worker.sql — o que varrer deixa de ser argumento de linha de comando
--
-- A varredura do Keepa rodava como script local (`docs/sourcing/buscar-keepa.mjs --ramos ...`).
-- Isso amarra 1,7 dia de recarga de token ao PC do dono ficar ligado: o processo dorme 10 minutos
-- por vez esperando o bucket, e qualquer suspensão da máquina mata a corrida.
--
-- No worker o desenho muda: cron a cada 15 minutos que gasta o saldo disponível e SAI. Sem sono,
-- sem processo longo. O estado já vivia no banco — `src_searches.filtros_hash` diz o que já foi
-- feito —, então cada execução recalcula o plano e pula o que já existe. A vazão é idêntica: o
-- gargalo sempre foi a recarga de 1 token/min, nunca o agendamento.
--
-- O que faltava era o PLANO. `--ramos` e `--excluir` não existem num cron, então viram linhas
-- aqui. Ganho colateral: mudar o que varrer passa a ser um `update` no SQL Editor, sem deploy.
-- ============================================================

create table if not exists src_sweep (
  tenant_id   uuid not null references tenants(id),
  raiz        text not null,              -- nome da raiz, como em src_categories.name (depth = 1)
  ordem       integer not null default 0, -- menor primeiro; é a ordem de prioridade do dono
  excluir     text[] not null default '{}',
  ativo       boolean not null default true,
  criado_em   timestamptz not null default now(),
  primary key (tenant_id, raiz)
);

comment on table  src_sweep       is 'O que a varredura do Keepa deve cobrir. Uma linha por raiz. Lido pelo job `sourcing` a cada execucao.';
comment on column src_sweep.ordem is 'Prioridade. O job varre na ordem crescente, entao a primeira raiz termina antes da segunda comecar.';
comment on column src_sweep.excluir is
  'Nomes de categoria a pular, em qualquer nivel do caminho. O corte e na DESCIDA: excluir um no tira a subarvore inteira dele.';
comment on column src_sweep.ativo is 'false pausa a raiz sem apagar a configuracao.';

alter table src_sweep enable row level security;

drop policy if exists src_sweep_rw on src_sweep;
create policy src_sweep_rw on src_sweep
  for all to authenticated
  using (tenant_id = current_tenant_id())
  with check (tenant_id = current_tenant_id());

grant select, insert, update, delete on src_sweep to authenticated, service_role;

-- A seleção do dono em 16/09, na ordem que ele pediu. Saúde vai SEM `Medicamentos e Remédios` e
-- sem `Vitaminas, Minerais e Suplementos`: os dois nós não estavam na seleção dele e entraram por
-- engano na primeira corrida — 3.555 ASINs tiveram de ser apagados de `src_searches` depois.
insert into src_sweep (tenant_id, raiz, ordem, excluir) values
  (default_tenant_id(), 'Saúde e Bem-Estar', 1, array['Medicamentos e Remédios', 'Vitaminas, Minerais e Suplementos']),
  (default_tenant_id(), 'Bebês',             2, '{}'),
  (default_tenant_id(), 'Pet Shop',          3, '{}')
on conflict (tenant_id, raiz) do update
  set ordem = excluded.ordem, excluir = excluded.excluir, ativo = true;

-- Os parâmetros da varredura ficam em `settings`, junto dos outros do sourcing (0046), para poder
-- ajustar sem deploy. Os valores são os medidos em 15 e 16/09 — ver o cabeçalho da 0048.
alter table settings
  add column if not exists src_corte_produtos integer not null default 25000,
  add column if not exists src_max_ids_busca  integer not null default 50;

comment on column settings.src_corte_produtos is
  'Se o no cabe neste tanto de produtos BRUTOS, a busca le ele e nao os filhos; e o mesmo teto para a soma de um pacote. 25.000 x 31% = 7.750, com folga ate o teto de 10.000 do /query.';
comment on column settings.src_max_ids_busca is
  'Teto de categorias por busca. Limite do proprio categories_include do Keepa: 50.';
