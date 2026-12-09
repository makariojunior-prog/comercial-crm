-- Chamados entre áreas (Comercial, RH, Compras, Loja; Produção pelo módulo dela) — compartilhado pelos apps do grupo.
-- Qualquer colaborador abre um chamado para uma área. Chega aos administradores da área, que delegam a um
-- colaborador da própria área. O colaborador só vê o que foi delegado a ele; quem abriu vê o próprio chamado
-- (sem os comentários internos). Ver docs/CHAMADOS.md.
-- Chamado para a Produção não entra aqui: vai para producao_chamados por producao_abrir_chamado.
-- Idempotente. Tabelas novas (prefixo chamado*); não altera tabelas/políticas de RH, Compras, Loja, Portal nem Produção.

-- 1) Papéis por área ---------------------------------------------------------------------------------
-- Administrador da área (recebe e delega).
create or replace function public.chamado_e_gestor(p_area text, p_uid uuid default auth.uid()) returns boolean
language sql stable security definer set search_path = public as $$
  select p_uid is not null and case p_area
    when 'comercial' then exists (select 1 from public.crm_users where id = p_uid and ativo and role = 'admin')
    when 'rh'        then exists (select 1 from public.perfis where id = p_uid and role = 'admin')
    when 'compras'   then exists (select 1 from public.compras_users where id = p_uid and ativo and role = 'admin')
    when 'loja'      then exists (select 1 from public.loja_users where id = p_uid and ativo and role = 'admin')
    when 'producao'  then case when p_uid = auth.uid() then public.producao_e_gestor()    -- papéis da Produção vêm do Portal
                               else exists (select 1 from public.producao_users where id = p_uid and ativo and role in ('admin','gestor')) end
    else false end
$$;

-- Colaborador da área (pode receber chamado delegado).
create or replace function public.chamado_e_membro(p_area text, p_uid uuid default auth.uid()) returns boolean
language sql stable security definer set search_path = public as $$
  select p_uid is not null and case p_area
    when 'comercial' then exists (select 1 from public.crm_users where id = p_uid and ativo)
    when 'rh'        then exists (select 1 from public.perfis where id = p_uid and (role = 'admin' or coalesce(cardinality(paginas), 0) > 0))
    when 'compras'   then exists (select 1 from public.compras_users where id = p_uid and ativo and role <> 'recebedor')
    when 'loja'      then exists (select 1 from public.loja_users where id = p_uid and ativo)
    when 'producao'  then case when p_uid = auth.uid() then public.producao_pode_ler()
                               else exists (select 1 from public.producao_users where id = p_uid and ativo) end
    else false end
$$;

-- Quem pode abrir: membro de qualquer app do grupo.
create or replace function public.chamado_pode_abrir() returns boolean
language sql stable security definer set search_path = public as $$
  select auth.uid() is not null and (
    public.crm_is_member() or public.rh_is_member() or public.loja_is_member() or public.fin_is_member()
    or public.mkt_is_member() or public.producao_pode_ler()
    or public.compras_is_member())
$$;

create or replace function public.chamado_nome_usuario(p_uid uuid) returns text
language sql stable security definer set search_path = public as $$
  select coalesce(
    (select nullif(btrim(nome), '') from public.crm_users where id = p_uid),
    (select nullif(btrim(nome), '') from public.perfis where id = p_uid),
    (select nullif(btrim(nome), '') from public.compras_users where id = p_uid),
    (select nullif(btrim(nome), '') from public.loja_users where id = p_uid),
    (select nullif(btrim(nome), '') from public.producao_users where id = p_uid),
    (select split_part(email, '@', 1) from auth.users where id = p_uid),
    'Usuário')
$$;

-- 2) Tabelas -------------------------------------------------------------------------------------------
create sequence if not exists public.chamado_seq;

create table if not exists public.chamados (
  id uuid primary key default gen_random_uuid(),
  numero int not null unique default nextval('public.chamado_seq'),
  area text not null check (area in ('comercial','rh','compras','loja')),
  origem_app text,                                   -- app em que foi aberto
  titulo text not null,
  descricao text,
  categoria text,
  prioridade text not null default 'media' check (prioridade in ('alta','media','baixa')),
  status text not null default 'novo' check (status in ('novo','em_andamento','resolvido','cancelado')),
  prazo date,
  responsavel_id uuid,
  responsavel_nome text,
  delegado_em timestamptz,
  delegado_por_nome text,
  aberto_por_id uuid not null,
  aberto_por_nome text,
  resposta text,                                     -- devolutiva para quem abriu (obrigatória para resolver)
  resolvido_em timestamptz,
  resolvido_por_id uuid,
  resolvido_por_nome text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists chamados_area_status_idx on public.chamados (area, status, prazo);
create index if not exists chamados_responsavel_idx on public.chamados (responsavel_id) where responsavel_id is not null;
create index if not exists chamados_aberto_por_idx on public.chamados (aberto_por_id);

create table if not exists public.chamado_eventos (
  id bigint generated always as identity primary key,
  chamado_id uuid not null references public.chamados(id) on delete cascade,
  tipo text not null check (tipo in ('abertura','comentario','status','delegacao','resposta','triagem')),
  texto text,
  status_novo text,
  interno boolean not null default false,            -- interno: só administradores e responsável veem
  autor_id uuid,
  autor_nome text,
  created_at timestamptz not null default now()
);
create index if not exists chamado_eventos_idx on public.chamado_eventos (chamado_id, created_at);

create or replace function public.chamado_touch() returns trigger language plpgsql set search_path = public as $$
begin new.updated_at := now(); return new; end $$;
drop trigger if exists chamados_touch on public.chamados;
create trigger chamados_touch before update on public.chamados for each row execute function public.chamado_touch();

-- 3) Segurança: leitura por RLS, escrita só pelas funções ----------------------------------------------
alter table public.chamados enable row level security;
alter table public.chamado_eventos enable row level security;

-- Pode tratar: administrador da área ou responsável delegado.
create or replace function public.chamado_pode_tratar(p_id uuid) returns boolean
language sql stable security definer set search_path = public as $$
  select exists (select 1 from public.chamados c
                  where c.id = p_id and (c.responsavel_id = auth.uid() or public.chamado_e_gestor(c.area)))
$$;

drop policy if exists chamados_select on public.chamados;
create policy chamados_select on public.chamados for select to authenticated
  using (aberto_por_id = (select auth.uid()) or responsavel_id = (select auth.uid()) or public.chamado_e_gestor(area));

drop policy if exists chamado_eventos_select on public.chamado_eventos;
create policy chamado_eventos_select on public.chamado_eventos for select to authenticated
  using (exists (select 1 from public.chamados c where c.id = chamado_id)        -- RLS de chamados vale aqui
         and (not interno or public.chamado_pode_tratar(chamado_id)));

revoke all on public.chamados, public.chamado_eventos from public, anon, authenticated;
grant select on public.chamados, public.chamado_eventos to authenticated;
grant all on public.chamados, public.chamado_eventos to service_role;
revoke all on sequence public.chamado_seq from public, anon, authenticated;
grant usage on sequence public.chamado_seq to service_role;

-- 4) Auxiliares ----------------------------------------------------------------------------------------
create or replace function public.chamado_prazo(p_prioridade text, p_base date default current_date) returns date
language sql immutable set search_path = public as $$
  select p_base + case p_prioridade when 'alta' then 2 when 'baixa' then 10 else 5 end
$$;

create or replace function public.chamado_evento(p_id uuid, p_tipo text, p_texto text, p_status text default null, p_interno boolean default false)
returns void language plpgsql security definer set search_path = public as $$
begin
  insert into public.chamado_eventos (chamado_id, tipo, texto, status_novo, interno, autor_id, autor_nome)
  values (p_id, p_tipo, p_texto, p_status, p_interno, auth.uid(),
          case when auth.uid() is null then 'Sistema' else public.chamado_nome_usuario(auth.uid()) end);
end $$;

-- 5) Abrir ---------------------------------------------------------------------------------------------
-- Para a Produção, repassa a producao_abrir_chamado (módulo da Produção) e devolve o id de lá.
create or replace function public.chamado_abrir(
  p_area text, p_titulo text, p_descricao text default null, p_prioridade text default 'media',
  p_categoria text default null, p_origem_app text default null
) returns uuid
language plpgsql security definer set search_path = public as $$
declare v_id uuid; v_prio text;
begin
  if not public.chamado_pode_abrir() then raise exception 'Sem permissão para abrir chamado'; end if;
  if nullif(btrim(p_titulo), '') is null then raise exception 'Informe o assunto do chamado'; end if;
  v_prio := case when p_prioridade in ('alta','media','baixa') then p_prioridade else 'media' end;

  if p_area = 'producao' then
    return public.producao_abrir_chamado('outro', null, btrim(p_titulo),
      nullif(btrim(concat_ws(E'\n\n', nullif(btrim(p_descricao), ''),
        case when p_origem_app is not null then 'Aberto pelo app ' || p_origem_app end)), ''),
      null, v_prio, '{}'::uuid[], null, null);
  end if;
  if p_area not in ('comercial','rh','compras','loja') then raise exception 'Área inválida'; end if;

  insert into public.chamados (area, origem_app, titulo, descricao, categoria, prioridade, prazo, aberto_por_id, aberto_por_nome)
  values (p_area, nullif(btrim(p_origem_app), ''), btrim(p_titulo), nullif(btrim(p_descricao), ''), nullif(btrim(p_categoria), ''),
          v_prio, public.chamado_prazo(v_prio), auth.uid(), public.chamado_nome_usuario(auth.uid()))
  returning id into v_id;
  perform public.chamado_evento(v_id, 'abertura', 'Chamado aberto', 'novo');
  return v_id;
end $$;

-- 6) Tratativa -----------------------------------------------------------------------------------------
-- Colaboradores da área (para delegar). Só o administrador da área consulta.
create or replace function public.chamado_colaboradores(p_area text)
returns table (id uuid, nome text, gestor boolean)
language plpgsql stable security definer set search_path = public as $$
begin
  if not public.chamado_e_gestor(p_area) then raise exception 'Somente administradores da área'; end if;
  return query
    select u.id, coalesce(nullif(btrim(u.nome), ''), split_part(u.email, '@', 1)), public.chamado_e_gestor(p_area, u.id)
      from (
        select x.id, x.nome, x.email from public.crm_users x where p_area = 'comercial' and x.ativo
        union all select x.id, x.nome, x.email from public.perfis x
                   where p_area = 'rh' and (x.role = 'admin' or coalesce(cardinality(x.paginas), 0) > 0)
        union all select x.id, x.nome, x.email from public.compras_users x where p_area = 'compras' and x.ativo and x.role <> 'recebedor'
        union all select x.id, x.nome, x.email from public.loja_users x where p_area = 'loja' and x.ativo
      ) u
     order by 2;
end $$;

-- Delegar (ou tirar a delegação com p_responsavel = null). Só administrador; destino tem de ser da área.
create or replace function public.chamado_delegar(p_id uuid, p_responsavel uuid, p_nota text default null) returns void
language plpgsql security definer set search_path = public as $$
declare c public.chamados; v_nome text;
begin
  select * into c from public.chamados where id = p_id for update;
  if not found then raise exception 'Chamado não encontrado'; end if;
  if not public.chamado_e_gestor(c.area) then raise exception 'Somente administradores da área delegam'; end if;
  if c.status in ('resolvido','cancelado') then raise exception 'Chamado encerrado'; end if;
  if p_responsavel is not null and not public.chamado_e_membro(c.area, p_responsavel) then
    raise exception 'O responsável precisa ser colaborador da área';
  end if;
  v_nome := case when p_responsavel is null then null else public.chamado_nome_usuario(p_responsavel) end;
  update public.chamados set responsavel_id = p_responsavel, responsavel_nome = v_nome,
         delegado_em = case when p_responsavel is null then null else now() end,
         delegado_por_nome = case when p_responsavel is null then null else public.chamado_nome_usuario(auth.uid()) end
   where id = p_id;
  perform public.chamado_evento(p_id, 'delegacao',
    case when p_responsavel is null then 'Delegação removida' else 'Delegado a ' || v_nome end
      || coalesce(': ' || nullif(btrim(p_nota), ''), ''), null, true);
end $$;

-- Prioridade, prazo e categoria. Só administrador.
create or replace function public.chamado_atualizar(p_id uuid, p_prioridade text, p_prazo date, p_categoria text default null) returns void
language plpgsql security definer set search_path = public as $$
declare c public.chamados;
begin
  select * into c from public.chamados where id = p_id for update;
  if not found then raise exception 'Chamado não encontrado'; end if;
  if not public.chamado_e_gestor(c.area) then raise exception 'Somente administradores da área'; end if;
  update public.chamados set
         prioridade = case when p_prioridade in ('alta','media','baixa') then p_prioridade else prioridade end,
         prazo = p_prazo, categoria = nullif(btrim(p_categoria), '')
   where id = p_id;
  if (c.prioridade, c.prazo, c.categoria) is distinct from (coalesce(p_prioridade, c.prioridade), p_prazo, nullif(btrim(p_categoria), '')) then
    perform public.chamado_evento(p_id, 'triagem',
      'Prioridade ' || coalesce(p_prioridade, c.prioridade) || ', prazo ' || coalesce(to_char(p_prazo, 'DD/MM/YYYY'), 'sem prazo'), null, false);
  end if;
end $$;

-- Status. Administrador ou responsável; resolver exige resposta. Quem abriu pode cancelar enquanto está "novo".
create or replace function public.chamado_mudar_status(p_id uuid, p_status text, p_resposta text default null) returns void
language plpgsql security definer set search_path = public as $$
declare c public.chamados; v_resp text := nullif(btrim(p_resposta), ''); v_trata boolean; v_fecha boolean;
begin
  if p_status not in ('novo','em_andamento','resolvido','cancelado') then raise exception 'Status inválido'; end if;
  select * into c from public.chamados where id = p_id for update;
  if not found then raise exception 'Chamado não encontrado'; end if;
  v_trata := c.responsavel_id = auth.uid() or public.chamado_e_gestor(c.area);
  if not v_trata and not (p_status = 'cancelado' and c.aberto_por_id = auth.uid() and c.status = 'novo') then
    raise exception 'Sem permissão para mudar o status';
  end if;
  if p_status = 'resolvido' and (v_resp is null or length(v_resp) < 5) then
    raise exception 'Escreva a resposta para quem abriu o chamado';
  end if;
  v_fecha := p_status in ('resolvido','cancelado');
  update public.chamados set status = p_status,
         resposta = case when p_status = 'resolvido' then v_resp else resposta end,
         resolvido_em = case when v_fecha then now() else null end,
         resolvido_por_id = case when v_fecha then auth.uid() else null end,
         resolvido_por_nome = case when v_fecha then public.chamado_nome_usuario(auth.uid()) else null end
   where id = p_id;
  perform public.chamado_evento(p_id, 'status',
    case p_status when 'novo' then 'Voltou para novo' when 'em_andamento' then 'Em andamento'
                  when 'resolvido' then 'Resolvido' else 'Cancelado' end
      || case when p_status = 'cancelado' and v_resp is not null then ': ' || v_resp else '' end, p_status, false);
  if p_status = 'resolvido' then perform public.chamado_evento(p_id, 'resposta', v_resp, p_status, false); end if;
end $$;

-- Comentário. Interno só para quem trata; quem abriu comenta sempre visível.
create or replace function public.chamado_comentar(p_id uuid, p_texto text, p_interno boolean default false) returns void
language plpgsql security definer set search_path = public as $$
declare c public.chamados; v_trata boolean;
begin
  if nullif(btrim(p_texto), '') is null then raise exception 'Escreva o comentário'; end if;
  select * into c from public.chamados where id = p_id;
  if not found then raise exception 'Chamado não encontrado'; end if;
  v_trata := c.responsavel_id = auth.uid() or public.chamado_e_gestor(c.area);
  if not v_trata and c.aberto_por_id is distinct from auth.uid() then raise exception 'Sem permissão'; end if;
  perform public.chamado_evento(p_id, 'comentario', btrim(p_texto), null, v_trata and coalesce(p_interno, false));
end $$;

-- Quem abriu reabre um chamado resolvido (a resposta não resolveu).
create or replace function public.chamado_reabrir(p_id uuid, p_motivo text) returns void
language plpgsql security definer set search_path = public as $$
declare c public.chamados;
begin
  select * into c from public.chamados where id = p_id for update;
  if not found then raise exception 'Chamado não encontrado'; end if;
  if c.aberto_por_id is distinct from auth.uid() and not public.chamado_e_gestor(c.area) then raise exception 'Sem permissão'; end if;
  if c.status <> 'resolvido' then raise exception 'Só chamado resolvido pode ser reaberto'; end if;
  if nullif(btrim(p_motivo), '') is null then raise exception 'Diga por que está reabrindo'; end if;
  update public.chamados set status = case when responsavel_id is null then 'novo' else 'em_andamento' end,
         resolvido_em = null, resolvido_por_id = null, resolvido_por_nome = null,
         prazo = greatest(coalesce(prazo, current_date), public.chamado_prazo(prioridade))
   where id = p_id;
  perform public.chamado_evento(p_id, 'status', 'Reaberto: ' || btrim(p_motivo),
    case when c.responsavel_id is null then 'novo' else 'em_andamento' end, false);
end $$;

-- 7) Painel e "abertos por mim" ------------------------------------------------------------------------
-- Resumo para o card do dashboard: o que a pessoa trata na área do app e o que ela abriu (todas as áreas,
-- inclusive Produção).
create or replace function public.chamados_painel(p_area text)
returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare v_uid uuid := auth.uid(); v_gestor boolean; v jsonb; m jsonb;
begin
  if v_uid is null or not public.chamado_pode_abrir() then raise exception 'Acesso negado'; end if;
  v_gestor := public.chamado_e_gestor(p_area);

  if p_area = 'producao' then
    select jsonb_build_object(
             'novos', count(*) filter (where status = 'novo'),
             'andamento', count(*) filter (where status in ('em_analise','em_tratativa')),
             'atrasados', count(*) filter (where status in ('novo','em_analise','em_tratativa') and prazo < current_date),
             'sem_responsavel', count(*) filter (where status in ('novo','em_analise','em_tratativa') and responsavel_id is null))
      into v from public.producao_chamados
     where v_gestor or responsavel_id = v_uid;
  else
    select jsonb_build_object(
             'novos', count(*) filter (where status = 'novo'),
             'andamento', count(*) filter (where status = 'em_andamento'),
             'atrasados', count(*) filter (where status in ('novo','em_andamento') and prazo < current_date),
             'sem_responsavel', count(*) filter (where status in ('novo','em_andamento') and responsavel_id is null))
      into v from public.chamados
     where area = p_area and (v_gestor or responsavel_id = v_uid);
  end if;

  select jsonb_build_object(
           'pendentes', count(*) filter (where aberto),
           'atrasados', count(*) filter (where aberto and prazo < current_date),
           'respondidos_7d', count(*) filter (where status_final and resolvido_em >= now() - interval '7 days'))
    into m
    from (select status in ('novo','em_andamento') aberto, status = 'resolvido' status_final, prazo, resolvido_em
            from public.chamados where aberto_por_id = v_uid
          union all
          select status in ('novo','em_analise','em_tratativa'), status in ('resolvido','nao_procede'), prazo, resolvido_em
            from public.producao_chamados where aberto_por_id = v_uid and origem in ('outro','interno')) x;

  return jsonb_build_object('gestor', v_gestor, 'membro', public.chamado_e_membro(p_area), 'tratar', v, 'meus', m);
end $$;

-- Chamados que a pessoa abriu para a Produção (lista "Abertos por mim"; só dados públicos).
create or replace function public.chamados_meus_producao()
returns table (id uuid, numero int, titulo text, descricao text, prioridade text, status text, prazo date,
               responsavel_nome text, resposta text, resolvido_em timestamptz, resolvido_por_nome text, created_at timestamptz)
language plpgsql stable security definer set search_path = public as $$
begin
  if auth.uid() is null then raise exception 'Acesso negado'; end if;
  return query
    select c.id, c.numero, c.titulo, c.descricao, c.prioridade,
           case c.status when 'em_analise' then 'em_andamento' when 'em_tratativa' then 'em_andamento'
                         when 'nao_procede' then 'resolvido' else c.status end,
           c.prazo, u.nome, c.devolutiva, c.resolvido_em, c.resolvido_por_nome, c.created_at
      from public.producao_chamados c left join public.producao_users u on u.id = c.responsavel_id
     where c.aberto_por_id = auth.uid() and c.origem in ('outro','interno')
     order by c.created_at desc limit 200;
end $$;

-- 8) Permissões das funções ----------------------------------------------------------------------------
do $$
declare f text;
begin
  foreach f in array array[
    'chamado_e_gestor(text,uuid)', 'chamado_e_membro(text,uuid)', 'chamado_pode_abrir()', 'chamado_nome_usuario(uuid)',
    'chamado_pode_tratar(uuid)', 'chamado_prazo(text,date)', 'chamado_evento(uuid,text,text,text,boolean)',
    'chamado_abrir(text,text,text,text,text,text)', 'chamado_colaboradores(text)', 'chamado_delegar(uuid,uuid,text)',
    'chamado_atualizar(uuid,text,date,text)', 'chamado_mudar_status(uuid,text,text)', 'chamado_comentar(uuid,text,boolean)',
    'chamado_reabrir(uuid,text)', 'chamados_painel(text)', 'chamados_meus_producao()', 'chamado_touch()'
  ] loop
    execute format('revoke all on function public.%s from public, anon', f);
  end loop;
end $$;

grant execute on function public.chamado_e_gestor(text,uuid), public.chamado_e_membro(text,uuid), public.chamado_pode_abrir(),
  public.chamado_pode_tratar(uuid), public.chamado_abrir(text,text,text,text,text,text), public.chamado_colaboradores(text),
  public.chamado_delegar(uuid,uuid,text), public.chamado_atualizar(uuid,text,date,text), public.chamado_mudar_status(uuid,text,text),
  public.chamado_comentar(uuid,text,boolean), public.chamado_reabrir(uuid,text), public.chamados_painel(text),
  public.chamados_meus_producao()
  to authenticated;
-- chamado_evento e chamado_nome_usuario ficam só para uso interno das funções (sem execute para authenticated).
revoke execute on function public.chamado_evento(uuid,text,text,text,boolean), public.chamado_nome_usuario(uuid) from authenticated;
