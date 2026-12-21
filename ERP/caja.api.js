// ============================================================
// API — Caja: movimientos + cheques (flujo) + FCI
// Módulos que la usan: caja, index
// Nota: getCheques/crearCheque están en egresos.api.js
//   porque compras también los usa. Acá solo el flujo de caja.
// ============================================================

const CajaAPI = (() => {

  // ── Resumen KPIs ─────────────────────────────────────────────

  async function getResumenCaja(empresaId) {
    let qMov = db.from('caja_movimientos').select('tipo,origen,monto,empresa_id,fecha');
    let qFci = db.from('caja_fci').select('tipo,monto,empresa_id');
    if (empresaId) { qMov = qMov.eq('empresa_id', empresaId); qFci = qFci.eq('empresa_id', empresaId); }
    // Paginado: antes se sumaban solo 1000 movimientos y el saldo quedaba mal
    const [movimientos, fci] = await Promise.all([
      traerTodo(qMov.order('id', { ascending: true })),
      traerTodo(qFci.order('id', { ascending: true })),
    ]);
    return { movimientos, fci };
  }

  // ── Movimientos ──────────────────────────────────────────────

  async function getMovimientos(filtros = {}) {
    let q = db.from('caja_movimientos')
      .select('*,empresas(nombre)')
      .order('fecha', { ascending: false });

    if (filtros.empresaId)  q = q.eq('empresa_id', filtros.empresaId);
    if (filtros.tipo)       q = q.eq('tipo', filtros.tipo);
    if (filtros.fechaDesde) q = q.gte('fecha', filtros.fechaDesde);
    if (filtros.fechaHasta) q = q.lte('fecha', filtros.fechaHasta);

    return await traerTodo(q.order('id', { ascending: true }));
  }

  async function getMovimientosParaExportar(empresaId, fechaDesde, fechaHasta) {
    const { data, error } = await db.from('caja_movimientos')
      .select('fecha,descripcion,monto')
      .eq('empresa_id', empresaId)
      .gte('fecha', fechaDesde)
      .lte('fecha', fechaHasta)
      .order('fecha');
    if (error) throw error;
    return data || [];
  }

  async function registrarMovimiento(payload) {
    const { error } = await db.from('caja_movimientos').insert(payload);
    if (error) throw error;
  }

  async function registrarMovimientos(rows) {
    const { error } = await db.from('caja_movimientos').insert(rows);
    if (error) throw error;
  }

  async function eliminarMovimiento(id) {
    const { error } = await db.from('caja_movimientos').delete().eq('id', id);
    if (error) throw error;
  }

  // ── Flujo de caja proyectado ─────────────────────────────────
  // Consolida: facturas por cobrar + egresos pendientes +
  //            cheques en cartera + cheques emitidos
  async function getFlujoCajaProyectado(empresaId, fechaDesde, fechaHasta) {
    let qF = db.from('facturas_emitidas')
      .select('monto_total,monto_total_ars,monto_nc_acumulado,monto_cobrado,fecha_cobro_estimada,empresa_id,clientes(nombre),empresas(nombre)')
      .not('estado', 'in', '("cobrada","anulada")')
      .neq('tipo', 'NC')
      .lte('fecha_cobro_estimada', fechaHasta)
      .order('fecha_cobro_estimada');
    let qE = db.from('egresos')
      .select('monto,monto_pagado,fecha_egreso,fecha_vencimiento_pago,empresa_id,descripcion,proveedores(nombre),empresas(nombre)')
      .eq('pagado', false)
      .order('fecha_egreso');
    let qCR = db.from('cheques')
      .select('monto,fecha_vencimiento,empresa_id,titular,numero,empresas(nombre)')
      .in('tipo', ['recibido','cartera'])
      .eq('estado', 'pendiente')
      .lte('fecha_vencimiento', fechaHasta)
      .order('fecha_vencimiento');
    let qCE = db.from('cheques')
      .select('monto,fecha_vencimiento,empresa_id,titular,numero,empresas(nombre)')
      .eq('tipo', 'emitido')
      .eq('estado', 'pendiente')
      .lte('fecha_vencimiento', fechaHasta)
      .order('fecha_vencimiento');
    if (empresaId) { qF=qF.eq('empresa_id',empresaId); qE=qE.eq('empresa_id',empresaId); qCR=qCR.eq('empresa_id',empresaId); qCE=qCE.eq('empresa_id',empresaId); }
    const [
      { data: porCobrar },
      { data: porPagar },
      { data: chqCartera },
      { data: chqEmitidos },
    ] = await Promise.all([qF, qE, qCR, qCE]);
    return {
      porCobrar:   porCobrar   || [],
      porPagar:    (porPagar || []).filter(r => (r.fecha_vencimiento_pago || r.fecha_egreso) <= fechaHasta),
      chqCartera:  chqCartera  || [],
      chqEmitidos: chqEmitidos || [],
    };
  }

  // ── FCI (Fondos Comunes de Inversión) ────────────────────────

  async function getFCI(filtros = {}) {
    let q = db.from('caja_fci')
      .select('*,empresas(nombre)')
      .order('fecha', { ascending: false });

    if (filtros.empresaId) q = q.eq('empresa_id', filtros.empresaId);

    return await traerTodo(q.order('id', { ascending: true }));
  }

  async function registrarFCI(payload) {
    const { error } = await db.from('caja_fci').insert(payload);
    if (error) throw error;
  }

  async function eliminarFCI(id) {
    const { error } = await db.from('caja_fci').delete().eq('id', id);
    if (error) throw error;
  }

  // ── Pago de egreso desde caja ────────────────────────────────
  // (actualiza el egreso y genera el movimiento de caja)
  async function pagarEgresoConMovimiento(egresoId, payloadEgreso, movimientoCaja) {
    const [{ error: e1 }, { error: e2 }] = await Promise.all([
      db.from('egresos').update(payloadEgreso).eq('id', egresoId),
      db.from('caja_movimientos').insert(movimientoCaja),
    ]);
    if (e1) throw e1;
    if (e2) throw e2;
  }

  // ── API pública ──────────────────────────────────────────────
  return {
    getResumenCaja,
    getMovimientos,
    getMovimientosParaExportar,
    registrarMovimiento,
    registrarMovimientos,
    eliminarMovimiento,
    getFlujoCajaProyectado,
    getFCI,
    registrarFCI,
    eliminarFCI,
    pagarEgresoConMovimiento,
  };
})();
