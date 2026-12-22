-- Reparto del costo de Oficina por obra.
-- YA APLICADO en Supabase el 22/12/2026 (migraciones reparto_oficina y
-- reparto_oficina_costos_confirmados). No hace falta volver a correrlo.
-- Las personas, los costos y los ajustes por cliente se cargan en las tablas,
-- no en este archivo, porque el repositorio es público.

create table public.oficina_personas (
  id uuid primary key default gen_random_uuid(),
  nombre text not null unique,
  empleado_id uuid references public.empleados(id),
  proveedor_id uuid references public.proveedores(id),
  tarea text,
  peso_gente numeric not null default 0,
  peso_compras numeric not null default 0,
  peso_facturacion numeric not null default 0,
  peso_comprobantes numeric not null default 0,
  costo_mensual_fijo numeric,           -- si se completa, reemplaza al costo calculado
  cargas_pct numeric not null default 0.3738,
  sueldo_bruto_piso numeric,            -- bruto mínimo cuando el mes quedó incompleto
  activo boolean not null default true,
  created_at timestamptz not null default now(),
  check (peso_gente+peso_compras+peso_facturacion+peso_comprobantes = 1)
);

create table public.oficina_ajustes (   -- factor por cliente y criterio (1 = sin cambio)
  id uuid primary key default gen_random_uuid(),
  cliente_id uuid not null references public.clientes(id),
  base text not null check (base in ('gente','compras','facturacion','comprobantes')),
  factor numeric not null check (factor >= 0),
  motivo text,
  created_at timestamptz not null default now(),
  unique (cliente_id, base)
);

alter table public.oficina_personas enable row level security;
alter table public.oficina_ajustes enable row level security;
create policy oficina_personas_admin on public.oficina_personas for all to authenticated using (es_admin_general()) with check (es_admin_general());
create policy oficina_ajustes_admin on public.oficina_ajustes for all to authenticated using (es_admin_general()) with check (es_admin_general());
revoke all on public.oficina_personas, public.oficina_ajustes from anon;

alter table public.egresos add column frente_id uuid references public.frentes(id);
create index egresos_frente_id_idx on public.egresos(frente_id) where frente_id is not null;

create function public.reparto_oficina(p_mes date)
returns table (mes date, persona text, empresa_id uuid, frente_id uuid, obra text, cliente_id uuid, pct numeric, costo numeric, costo_persona numeric, origen_costo text, base_usada text)
language sql stable security invoker set search_path = public
as $$
with m as (select date_trunc('month',p_mes)::date ini, (date_trunc('month',p_mes)+interval '1 month')::date fin),
pd as ( -- días-persona por obra: parte cargado o, si no hay, asignación
  select distinct p.fecha, h.empleado_id, p.frente_id from partes_diarios p join parte_horas h on h.parte_id=p.id, m
  where p.fecha>=m.ini and p.fecha<m.fin and h.presente and h.empleado_id is not null
  union
  select a.fecha, a.empleado_id, a.frente_id from asignaciones a, m
  where a.fecha>=m.ini and a.fecha<m.fin and a.fecha<=current_date
    and not exists (select 1 from partes_diarios p where p.fecha=a.fecha and p.frente_id=a.frente_id)
),
obras as (
  select f.*, coalesce((select count(*) from pd where pd.frente_id=f.id),0)::numeric dias
  from frentes f where f.activo and f.tipo in ('contrato','presupuesto')
),
cob as ( -- qué parte del personal y de las compras tiene obra
  select
   (select count(distinct pd.empleado_id) from pd join empleados e on e.id=pd.empleado_id where e.activo and e.tipo_contrato='convenio')::numeric
     / nullif((select count(*) from empleados where activo and tipo_contrato='convenio'),0) gente,
   (select count(e.frente_id)::numeric/nullif(count(*),0) from egresos e, m where e.fecha_egreso>=m.ini and e.fecha_egreso<m.fin) compras
),
fac as ( -- facturación de los últimos 3 meses, sin facturas entre las dos empresas
  select f.empresa_id, f.cliente_id,
    greatest(sum(case when f.tipo='NC' then -1 else 1 end * abs(coalesce(f.monto_neto,0)) * case when f.moneda='USD' then f.tipo_cambio else 1 end),0) neto,
    count(*)::numeric n
  from facturas_emitidas f join clientes c on c.id=f.cliente_id, m
  where f.fecha_emision >= m.ini - interval '2 months' and f.fecha_emision < m.fin
    and f.estado<>'anulada' and c.nombre !~* 'hidromec|placemem'
  group by 1,2
),
fac_obra as ( -- si el cliente tiene varias obras, se divide por días-persona
  select x.empresa_id, x.cliente_id, o.id frente_id,
    x.neto * coalesce(o.parte,1) neto, x.n * coalesce(o.parte,1) n
  from fac x left join lateral (
    select ob.id, case when sum(ob.dias) over ()>0 then ob.dias/sum(ob.dias) over ()
      else case when row_number() over (order by ob.orden, ob.created_at)=1 then 1 else 0 end end parte
    from obras ob where ob.cliente_id=x.cliente_id) o on true
),
crudo as (
  select 'gente' base, empresa_id, cliente_id, id frente_id, dias valor from obras
  union all
  select 'compras', o.empresa_id, o.cliente_id, o.id, count(*)::numeric from egresos e join obras o on o.id=e.frente_id, m
    where e.fecha_egreso>=m.ini and e.fecha_egreso<m.fin group by 2,3,4
  union all select 'facturacion', empresa_id, cliente_id, frente_id, neto from fac_obra
  union all select 'comprobantes', empresa_id, cliente_id, frente_id, n from fac_obra
),
elegida as ( -- con menos del 80 % de datos se usa facturación
  select b.base, case when b.base='gente' and coalesce(cob.gente,0)<0.8 then 'facturacion'
                      when b.base='compras' and coalesce(cob.compras,0)<0.8 then 'facturacion' else b.base end usada
  from (values ('gente'),('compras'),('facturacion'),('comprobantes')) b(base), cob
),
ajustado as (
  select e.base, e.usada, c.empresa_id, c.cliente_id, c.frente_id, c.valor*coalesce(a.factor,1) valor
  from elegida e join crudo c on c.base=e.usada
  left join oficina_ajustes a on a.cliente_id=c.cliente_id and a.base=e.base
),
partes as (
  select *, valor/nullif(sum(valor) over (partition by base),0) pct from ajustado
),
costos as (
  select p.*, coalesce(p.costo_mensual_fijo, r.t, greatest(s.t,p.sueldo_bruto_piso*(s.t/nullif(s.t,0)))*(1+p.cargas_pct), greatest(u.t,p.sueldo_bruto_piso)*(1+p.cargas_pct)) costo,
    case when p.costo_mensual_fijo is not null then 'fijo' when r.t is not null then 'recibo'
         when s.t is not null then 'sueldo + cargas' when u.t is not null then 'estimado (sueldo de '||u.ult||')' else 'sin costo' end origen
  from oficina_personas p cross join m
  left join lateral (select sum(costo_empleador) t from recibos_sueldo where empleado_id=p.empleado_id and periodo=to_char(m.ini,'YYYY-MM')) r on true
  left join lateral (select sum(monto_bruto) t from sueldos where empleado_id=p.empleado_id and periodo=to_char(m.ini,'YYYY-MM') and tipo in ('mensual','vacaciones')) s on true
  left join lateral (select percentile_cont(0.5) within group (order by t)::numeric t, max(periodo) ult from
     (select periodo, sum(monto_bruto) t from sueldos where empleado_id=p.empleado_id and periodo<to_char(m.ini,'YYYY-MM') and tipo in ('mensual','vacaciones') group by 1 order by 1 desc limit 3) q) u on true
  where p.activo
)
select m.ini, c.nombre, pa.empresa_id, pa.frente_id, coalesce(f.nombre, cl.nombre), pa.cliente_id,
  round(100*sum(pa.pct*w.peso),2), round(sum(pa.pct*w.peso)*c.costo,2), round(c.costo,2), c.origen,
  string_agg(distinct pa.usada, ' + ')
from costos c cross join m
cross join lateral (values ('gente',c.peso_gente),('compras',c.peso_compras),('facturacion',c.peso_facturacion),('comprobantes',c.peso_comprobantes)) w(base,peso)
join partes pa on pa.base=w.base and w.peso>0 and pa.pct>0
left join frentes f on f.id=pa.frente_id
left join clientes cl on cl.id=pa.cliente_id
group by m.ini, c.nombre, pa.empresa_id, pa.frente_id, f.nombre, cl.nombre, pa.cliente_id, c.costo, c.origen
$$;
revoke all on function public.reparto_oficina(date) from public, anon;
grant execute on function public.reparto_oficina(date) to authenticated, service_role;

create view public.v_reparto_oficina with (security_invoker=true) as
select r.* from generate_series(date '2026-11-01', date_trunc('month',current_date), interval '1 month') g(d)
cross join lateral public.reparto_oficina(g.d::date) r;
create view public.v_costo_oficina_obra with (security_invoker=true) as
select mes, empresa_id, frente_id, obra, cliente_id, sum(costo) costo_oficina
from public.v_reparto_oficina group by 1,2,3,4,5;
revoke all on public.v_reparto_oficina, public.v_costo_oficina_obra from anon;
