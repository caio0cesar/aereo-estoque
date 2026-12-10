-- ============================================================
-- ESTOQUE AÉREO — Schema e RLS consolidados (v3)
-- APLICADO no Supabase em 2026-12-10, verificado com pg_policies:
-- 18 policies, sem policies antigas de Admin / Autenticados gerenciam.
-- Pode rodar mais de uma vez no SQL Editor, com backup antes:
-- usa IF NOT EXISTS / DROP POLICY IF EXISTS / CREATE OR REPLACE.
-- ============================================================
-- Base: os 7 arquivos do SQL Editor enviados por Caio em
-- 2026-12-09 (Pocket storage, Operators Screens, Profiles Base,
-- Add slot index to boxes, Roles Aéreo, Fix infinite recursion,
-- Estoque Aéreo Completo) + o rascunho v2.
--
-- Conflitos encontrados entre os 7 arquivos, resolvidos aqui:
-- 1. handle_new_user aparece em 3 versões: cria 'looker' com
--    sector_id (Profiles Base), cria 'operator' sem sector_id
--    (Add slot index / Estoque Completo). Versão final: cria
--    'endfielder', com nome e sector_id do cadastro.
-- 2. is_admin aparece em 2 versões: procura role='admin'
--    (Fix infinite recursion, não existe mais) e procura
--    role='endministrator' (Roles Aéreo / Completo). Versão
--    final: is_admin é apelido de endministrator.
-- 3. Boxes: Profiles Base usa can_edit_box (operator só no
--    próprio setor); v2 e Roles Aéreo usam is_operator;
--    Fix infinite recursion e Completo deixam qualquer
--    logado mexer. Versão final: can_edit_box, que é a mais
--    restritiva e a que o Caio já tinha no Profiles Base.
-- 4. "Endministrator vê todos perfis": Operators Screens
--    cria FOR ALL; Roles Aéreo recria só FOR SELECT.
--    Versão final: SELECT para ver, e uma policy separada
--    "Endministrator gerencia perfis" só para UPDATE, para
--    ninguém mudar a própria role.
-- 5. "Todos leem setores": Profiles Base usa USING (true),
--    para o dropdown de setores funcionar antes do login;
--    os outros usam auth.uid() IS NOT NULL. Versão final:
--    USING (true), como no Profiles Base.
-- 6. Roles Aéreo e Completo ainda usam 'looker' no check.
--    Versão final: 'endfielder', como já foi aplicado no
--    código do app (commit 76eb849b).
-- 7. Estoque Aéreo Completo é CREATE TABLE do zero, não
--    ALTER. Aqui só se usa ALTER / CREATE IF NOT EXISTS,
--    para não apagar dados.
-- 8. Fix infinite recursion, se rodado depois dos outros,
--    desfaz a proteção. NÃO rodar ele depois desta v3.
--
-- Regra final, igual ao código do app:
-- - endfielder: só lê.
-- - operator: lê + mexe em caixas do próprio setor.
-- - pro-operator: operator + criar/editar produtos.
-- - endministrator: tudo + estrutura (setor, corredor,
--   bay, andar) + gerenciar usuários e roles.
-- Corredor/bay/andar continuam só endministrator.
-- ============================================================

-- ---------- Funções auxiliares (evitam recursão) ----------
create or replace function public.is_admin()
returns boolean as $$
  select exists (
    select 1 from public.profiles
    where id = auth.uid() and role = 'endministrator'
  );
$$ language sql security definer stable;

create or replace function public.is_endministrator()
returns boolean as $$
  select exists (
    select 1 from public.profiles
    where id = auth.uid() and role = 'endministrator'
  );
$$ language sql security definer stable;

create or replace function public.is_pro_operator()
returns boolean as $$
  select exists (
    select 1 from public.profiles
    where id = auth.uid() and role in ('endministrator', 'pro-operator')
  );
$$ language sql security definer stable;

create or replace function public.is_operator()
returns boolean as $$
  select exists (
    select 1 from public.profiles
    where id = auth.uid() and role in ('endministrator', 'pro-operator', 'operator')
  );
$$ language sql security definer stable;

-- Operator só edita caixas do próprio setor (do Profiles Base);
-- pro-operator e endministrator editam tudo.
create or replace function public.can_edit_box(p_floor_id uuid)
returns boolean as $$
  select
    public.is_pro_operator()
    or (
      exists (select 1 from public.profiles where id = auth.uid() and role = 'operator')
      and exists (
        select 1 from public.floors f
        join public.bays b on b.id = f.bay_id
        join public.corridors c on c.id = b.corridor_id
        join public.profiles p on p.id = auth.uid()
        where f.id = p_floor_id and c.sector_id = p.sector_id
      )
    );
$$ language sql security definer stable;

-- ---------- profiles: colunas e roles ----------
alter table public.profiles
  add column if not exists sector_id uuid references public.sectors on delete set null;

-- Migra roles antigas, antes de trocar o check.
update public.profiles set role = 'endfielder' where role = 'looker';
update public.profiles set role = 'endministrator' where role = 'admin';
update public.profiles set role = 'operator' where role = 'colaborador';

alter table public.profiles
  drop constraint if exists profiles_role_check;
alter table public.profiles
  add constraint profiles_role_check
  check (role in ('endfielder', 'operator', 'pro-operator', 'endministrator'));
-- O default da tabela, se ainda for 'operator', fica como
-- estava; o trigger abaixo é quem define a role inicial.

-- ---------- boxes: campos do Poké ----------
alter table public.boxes
  add column if not exists poke_by uuid references public.profiles(id),
  add column if not exists poke_by_name text;

-- ---------- change_requests (do Operators Screens) ----------
create table if not exists public.change_requests (
  id uuid default gen_random_uuid() primary key,
  user_id uuid references auth.users on delete cascade not null,
  type text not null check (type in ('name', 'sector', 'role')),
  current_value text not null,
  requested_value text not null,
  status text not null default 'pending' check (status in ('pending', 'approved', 'rejected')),
  created_at timestamptz default now()
);

-- ---------- RLS: liga em todas ----------
alter table public.profiles enable row level security;
alter table public.sectors enable row level security;
alter table public.corridors enable row level security;
alter table public.bays enable row level security;
alter table public.floors enable row level security;
alter table public.boxes enable row level security;
alter table public.products enable row level security;
alter table public.change_requests enable row level security;

-- ---------- profiles ----------
drop policy if exists "Usuário vê próprio perfil" on public.profiles;
drop policy if exists "Admin vê todos perfis" on public.profiles;
drop policy if exists "Endministrator vê todos perfis" on public.profiles;
drop policy if exists "Endministrator gerencia perfis" on public.profiles;
create policy "Usuário vê próprio perfil" on public.profiles
  for select using (auth.uid() = id);
create policy "Endministrator vê todos perfis" on public.profiles
  for select using (public.is_endministrator());
-- Só endministrator atualiza perfil/role. Ninguém muda a
-- própria role; pedido vai por change_requests.
create policy "Endministrator gerencia perfis" on public.profiles
  for update using (public.is_endministrator())
  with check (public.is_endministrator());

-- ---------- setores ----------
-- USING (true) para o dropdown funcionar antes do login.
drop policy if exists "Todos leem setores" on public.sectors;
drop policy if exists "Admin gerencia setores" on public.sectors;
drop policy if exists "Endministrator gerencia setores" on public.sectors;
create policy "Todos leem setores" on public.sectors
  for select using (true);
create policy "Endministrator gerencia setores" on public.sectors
  for all using (public.is_endministrator())
  with check (public.is_endministrator());

-- ---------- corredores ----------
drop policy if exists "Todos leem corredores" on public.corridors;
drop policy if exists "Admin gerencia corredores" on public.corridors;
drop policy if exists "Endministrator gerencia corredores" on public.corridors;
create policy "Todos leem corredores" on public.corridors
  for select using (auth.uid() is not null);
create policy "Endministrator gerencia corredores" on public.corridors
  for all using (public.is_endministrator())
  with check (public.is_endministrator());

-- ---------- bays ----------
drop policy if exists "Todos leem bays" on public.bays;
drop policy if exists "Admin gerencia bays" on public.bays;
drop policy if exists "Endministrator gerencia bays" on public.bays;
create policy "Todos leem bays" on public.bays
  for select using (auth.uid() is not null);
create policy "Endministrator gerencia bays" on public.bays
  for all using (public.is_endministrator())
  with check (public.is_endministrator());

-- ---------- andares ----------
drop policy if exists "Todos leem andares" on public.floors;
drop policy if exists "Admin gerencia andares" on public.floors;
drop policy if exists "Endministrator gerencia andares" on public.floors;
create policy "Todos leem andares" on public.floors
  for select using (auth.uid() is not null);
create policy "Endministrator gerencia andares" on public.floors
  for all using (public.is_endministrator())
  with check (public.is_endministrator());

-- ---------- caixas ----------
drop policy if exists "Todos leem caixas" on public.boxes;
drop policy if exists "Autenticados gerenciam caixas" on public.boxes;
drop policy if exists "Operadores gerenciam caixas do seu setor" on public.boxes;
drop policy if exists "Operator gerencia caixas" on public.boxes;
create policy "Todos leem caixas" on public.boxes
  for select using (auth.uid() is not null);
create policy "Operadores gerenciam caixas do seu setor" on public.boxes
  for all using (public.can_edit_box(floor_id))
  with check (public.can_edit_box(floor_id));

-- ---------- produtos ----------
drop policy if exists "Todos leem produtos" on public.products;
drop policy if exists "Autenticados gerenciam produtos" on public.products;
drop policy if exists "Pro-operator gerencia produtos" on public.products;
create policy "Todos leem produtos" on public.products
  for select using (auth.uid() is not null);
create policy "Pro-operator gerencia produtos" on public.products
  for all using (public.is_pro_operator())
  with check (public.is_pro_operator());

-- ---------- change_requests ----------
drop policy if exists "Usuário vê próprios pedidos" on public.change_requests;
drop policy if exists "Usuário cria próprios pedidos" on public.change_requests;
drop policy if exists "Endministrator gerencia pedidos" on public.change_requests;
drop policy if exists "Usuário cria pedido" on public.change_requests;
drop policy if exists "Endministrator vê pedidos" on public.change_requests;
drop policy if exists "Endministrator decide pedidos" on public.change_requests;
create policy "Usuário vê próprios pedidos" on public.change_requests
  for select using (auth.uid() = user_id);
create policy "Usuário cria próprios pedidos" on public.change_requests
  for insert with check (auth.uid() = user_id and status = 'pending');
create policy "Endministrator gerencia pedidos" on public.change_requests
  for all using (public.is_endministrator())
  with check (public.is_endministrator());

-- ---------- perfil automático ao registrar ----------
-- Novo usuário nasce como endfielder (só vê), com nome e
-- setor do cadastro, até o endministrator dar uma role.
create or replace function public.handle_new_user()
returns trigger as $$
begin
  insert into public.profiles (id, name, role, sector_id)
  values (
    new.id,
    coalesce(new.raw_user_meta_data->>'name', new.email),
    'endfielder',
    (new.raw_user_meta_data->>'sector_id')::uuid
  );
  return new;
end;
$$ language plpgsql security definer;

drop trigger if exists on_auth_user_created on auth.users;
create trigger on_auth_user_created
  after insert on auth.users
  for each row execute procedure public.handle_new_user();

-- ============================================================
-- COMO APLICAR (não rode sem ler):
-- 1. Backup do banco no Supabase.
-- 2. Rode este arquivo no SQL Editor do Supabase.
-- 3. Depois rode a consulta de conferência:
--    select schemaname, tablename, policyname, cmd
--    from pg_policies where schemaname = 'public'
--    order by tablename, policyname;
--    e confira se não sobrou policy antiga de "Admin" ou
--    "Autenticados gerenciam".
-- 4. Teste com cada role: endfielder tenta mover caixa e
--    deve ser bloqueado; operator move caixa do próprio
--    setor, mas não de outro setor e não cria produto;
--    pro-operator cria produto, mas não cria corredor;
--    endministrator faz tudo.
-- 5. NÃO rode depois o Fix infinite recursion nem o
--    Estoque Aéreo Completo como estão, porque eles
--    desfazem essa proteção.
-- 6. Só depois, atualize o schema_final.sql no GitHub
--    com este conteúdo, para o arquivo não ficar
--    desatualizado de novo.
-- ============================================================
