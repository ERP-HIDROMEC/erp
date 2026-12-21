# ERP Hidromec — guía para Claude

ERP web de Hidromec S.R.L. (y Placemem). HTML + JavaScript puro, sin build ni framework. Backend: Supabase (Postgres + Auth + Storage). Publicado en Vercel desde este repo (carpeta `ERP/`): cada push a `main` se publica.

## Estructura
- `ERP/*.html`: una página por módulo (remitos, facturas, compras, caja, presupuestos, contratos, proyectos, empleados, recibos, impuestos, informes, syh, clientes, index = dashboard, login).
- `ERP/*.api.js`: capa de datos por módulo (`RemitosAPI`, `FacturasAPI`, ...). Las páginas cargan los `.api.js` con `<script src>`.
- `ERP/erp-utils.js`: cliente Supabase (`db`), formatos (`fmt`, `fmtF`, `hoy`), `toast`, `confirmar`, `registrarAuditoria`, `traerTodo`.
- `ERP/erp-sidebar.js`, `ERP/erp-layout.css`: menú y estilos comunes.
- `sql/`: scripts que se corren a mano en el SQL Editor de Supabase (no se publican).

## Reglas
- Hablar con el usuario en español (Argentina).
- Supabase devuelve como máximo 1000 filas por consulta: para listados sin límite usar `traerTodo(q.order('id'))`, y filtrar por fecha/empresa en la consulta, no en memoria.
- Empresas: Hidromec `a1000000-0000-0000-0000-000000000001`, Placemem `a2000000-0000-0000-0000-000000000002`.
- Antes de commitear: chequear sintaxis de los JS (`node --check`) y de los `<script>` de cada HTML tocado.
- Un cambio de base de datos va como archivo nuevo en `sql/` y se le explica al usuario que lo corra en Supabase; no asumir que ya está corrido.
- Commits chicos y con mensaje claro en español. Mostrar el diff y pedir OK antes de hacer push.
- No crear archivos duplicados (`*_api.js`, `* - copia.js`, backups): git ya guarda el historial.
- Remitos: la numeración usa el talonario CAI (`talonarios_cai`); nunca inventar números de remito.
- Presupuestos: reglas de carga en la skill `presupuestos-hidromec`.
- No redeclarar en las páginas nombres globales de `erp-utils.js` (`fmtNum`, `exportarExcel`, `hoy`, `fmt`, `fmtF`, `toast`, `confirmar`, `traerTodo`...): rompe la página con "Identifier has already been declared".
- Finanzas: reglas y consultas en la skill `finanzas-hidromec` (copia en `_no_subir/skills/`). Vistas: v_saldos_cuentas, v_cheques_a_debitar, v_cheques_cartera, v_deuda_clientes, v_deuda_proveedores, v_demora_clientes, v_remitos_a_facturar, v_egresos_fijos_patron.
- Órdenes de pago: el número sale siempre de la RPC `get_next_op_nro` (atómica); no calcular el máximo a mano.
- Roadmap y decisiones: doc `claude/roadmap-erp.md` del proyecto "ERP HIDROMEC" en claude.ai.
