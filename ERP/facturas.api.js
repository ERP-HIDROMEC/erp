// ============================================================
// API — Facturas Emitidas + Cobros + Retenciones
// Módulos que la usan: facturas, index, caja, proyectos,
//   impuestos, clientes, remitos, dedup-clientes
// ============================================================

const FacturasAPI = (() => {

  // ── Facturas emitidas ───────────────────────────────────────

  async function getFacturas(filtros = {}) {
    let q = db.from('facturas_emitidas')
      .select('*,clientes(nombre),empresas(nombre)')
      .order('fecha_emision', { ascending: false });

    if (filtros.empresaId)  q = q.eq('empresa_id', filtros.empresaId);
    if (filtros.estado)     q = q.eq('estado', filtros.estado);
    if (filtros.clienteId)  q = q.eq('cliente_id', filtros.clienteId);
    if (filtros.proyectoId) q = q.eq('proyecto_id', filtros.proyectoId);
    if (filtros.fechaDesde) q = q.gte('fecha_emision', filtros.fechaDesde);
    if (filtros.fechaHasta) q = q.lte('fecha_emision', filtros.fechaHasta);
    if (filtros.excluirAnuladas) q = q.neq('estado', 'anulada');
    if (filtros.soloVencidas) q = q.not('estado', 'in', '("cobrada","anulada")').lt('fecha_cobro_estimada', hoy());
    if (filtros.limit)      q = q.limit(filtros.limit);

    if (filtros.limit) {
      const { data, error } = await q;
      if (error) throw error;
      return data || [];
    }
    return await traerTodo(q.order('id', { ascending: true }));
  }

  async function getFacturasParaDashboard(empresaId, fechaIni, fechaFin, anioIni, anioFin) {
    const [
      { data: mesActual },
      { data: anioActual },
      { data: porCobrar },
      { data: vencidas },
    ] = await Promise.all([
      db.from('facturas_emitidas').select('monto_total,tipo,monto_nc_acumulado,moneda,tipo_cambio,monto_total_ars')
        .eq('empresa_id', empresaId).neq('estado', 'anulada')
        .gte('fecha_emision', fechaIni).lte('fecha_emision', fechaFin),
      db.from('facturas_emitidas').select('monto_total,tipo,monto_nc_acumulado,moneda,tipo_cambio,monto_total_ars')
        .eq('empresa_id', empresaId).neq('estado', 'anulada')
        .gte('fecha_emision', anioIni).lte('fecha_emision', anioFin),
      db.from('facturas_emitidas').select('monto_total,tipo,monto_nc_acumulado,moneda,tipo_cambio,monto_total_ars')
        .eq('empresa_id', empresaId).not('estado', 'in', '("cobrada","anulada")'),
      db.from('facturas_emitidas').select('id')
        .eq('empresa_id', empresaId).not('estado', 'in', '("cobrada","anulada")')
        .lt('fecha_cobro_estimada', hoy()),
    ]);
    return { mesActual: mesActual || [], anioActual: anioActual || [], porCobrar: porCobrar || [], vencidas: vencidas || [] };
  }

  async function getFacturasVencidasDetalle(limite) {
    let q = db.from('facturas_emitidas')
      .select('numero_factura,monto_total,tipo,monto_nc_acumulado,moneda,tipo_cambio,monto_total_ars,fecha_cobro_estimada,clientes(nombre),empresas(nombre)')
      .not('estado', 'in', '("cobrada","anulada")')
      .lt('fecha_cobro_estimada', hoy())
      .order('fecha_cobro_estimada');
    if (limite) q = q.limit(limite);
    const { data, error } = await q;
    if (error) throw error;
    return data || [];
  }

  async function getFacturaMensual(empresaId, fechaIni, fechaFin) {
    let q = db.from('facturas_emitidas')
      .select('monto_total,tipo,monto_nc_acumulado,moneda,tipo_cambio,monto_total_ars,fecha_emision,empresas(nombre)')
      .neq('estado', 'anulada')
      .gte('fecha_emision', fechaIni)
      .lte('fecha_emision', fechaFin)
      .order('fecha_emision');
    if (empresaId) q = q.eq('empresa_id', empresaId);
    const { data, error } = await q;
    if (error) throw error;
    return data || [];
  }

  async function getFacturasPorCliente(empresaId, fechaIni, fechaFin) {
    let q = db.from('facturas_emitidas')
      .select('monto_total,tipo,monto_nc_acumulado,moneda,tipo_cambio,monto_total_ars,clientes(nombre),empresas(nombre),empresa_id')
      .neq('estado', 'anulada')
      .gte('fecha_emision', fechaIni)
      .lte('fecha_emision', fechaFin);
    if (empresaId) q = q.eq('empresa_id', empresaId);
    const { data, error } = await q;
    if (error) throw error;
    return data || [];
  }

  async function getFacturasFlujoCaja(empresaId, fechaDesde, fechaHasta) {
    const { data, error } = await db.from('facturas_emitidas')
      .select('monto_total,fecha_cobro_estimada,clientes(nombre),empresas(nombre)')
      .eq('empresa_id', empresaId)
      .not('estado', 'in', '("cobrada","anulada")')
      .gte('fecha_cobro_estimada', fechaDesde)
      .lte('fecha_cobro_estimada', fechaHasta)
      .order('fecha_cobro_estimada');
    if (error) throw error;
    return data || [];
  }

  async function getFacturaById(id) {
    const { data, error } = await db.from('facturas_emitidas')
      .select('*')
      .eq('id', id)
      .single();
    if (error) throw error;
    return data;
  }

  async function getFacturasImpuestos(empresaId, fechaDesde, fechaHasta) {
    const { data, error } = await db.from('facturas_emitidas')
      .select('*,clientes(nombre,cuit)')
      .eq('empresa_id', empresaId)
      .neq('estado', 'anulada')
      .gte('fecha_emision', fechaDesde)
      .lte('fecha_emision', fechaHasta)
      .order('fecha_emision');
    if (error) throw error;
    return data || [];
  }

  // Verifica si ya existe una factura con ese número (para importación)
  async function existeFactura(empresaId, numeroFactura) {
    const { data } = await db.from('facturas_emitidas')
      .select('id')
      .eq('empresa_id', empresaId)
      .eq('numero_factura', numeroFactura)
      .single();
    return !!data;
  }

  // ── Mutaciones de facturas ──────────────────────────────────

  async function crearFactura(payload) {
    const clean = { ...payload };
    if (!clean.cliente_id)  clean.cliente_id  = null;
    if (!clean.proyecto_id) clean.proyecto_id = null;
    if (!clean.contrato_id) clean.contrato_id = null;
    const { data, error } = await db.from('facturas_emitidas')
      .insert(clean)
      .select()
      .single();
    if (error) throw error;
    return data;
  }

  async function actualizarFactura(id, payload) {
    // Limpiar campos uuid vacíos — Supabase no acepta string vacío como uuid
    const clean = { ...payload };
    if (!clean.cliente_id)  clean.cliente_id  = null;
    if (!clean.proyecto_id) clean.proyecto_id = null;
    if (!clean.contrato_id) clean.contrato_id = null;
    const { error } = await db.from('facturas_emitidas')
      .update(clean)
      .eq('id', id);
    if (error) throw error;
  }

  async function anularFactura(id) {
    const { error } = await db.from('facturas_emitidas')
      .update({ estado: 'anulada' })
      .eq('id', id);
    if (error) throw error;
  }

  // Aplica el monto de una NC a su factura de origen de forma atómica.
  // El RPC decide si queda 'anulada' (cubre el 100%) o 'anulada_parcial'
  // (cubre menos), y devuelve el nuevo estado + saldo pendiente.
  async function aplicarNotaCredito(facturaOrigenId, montoNC) {
    const { data, error } = await db.rpc('aplicar_nc_a_factura', {
      p_factura_id: facturaOrigenId,
      p_monto_nc: montoNC,
    });
    if (error) throw error;
    return (data && data[0]) || null; // { nuevo_estado, nuevo_acumulado, monto_total }
  }

  // Reversa: para cuando se edita una NC ya vinculada y cambia de factura
  // origen, cambia de monto, o se desvincula.
  async function revertirNotaCredito(facturaOrigenId, montoNC) {
    const { data, error } = await db.rpc('revertir_nc_a_factura', {
      p_factura_id: facturaOrigenId,
      p_monto_nc: montoNC,
    });
    if (error) throw error;
    return (data && data[0]) || null;
  }

  async function marcarFacturaCobrada(id) {
    const { error } = await db.from('facturas_emitidas')
      .update({ estado: 'cobrada' })
      .eq('id', id);
    if (error) throw error;
  }

  async function importarFacturas(rows) {
    // rows: array de objetos ya validados listos para insertar
    const { error } = await db.from('facturas_emitidas').insert(rows);
    if (error) throw error;
  }

  // ── Cobros ──────────────────────────────────────────────────

  async function getCobros(filtros = {}) {
    let q = db.from('cobros')
      .select('*,facturas_emitidas(numero_factura,clientes(nombre)),empresas(nombre)')
      .order('fecha', { ascending: false });

    if (filtros.empresaId)  q = q.eq('empresa_id', filtros.empresaId);
    if (filtros.fechaDesde) q = q.gte('fecha', filtros.fechaDesde);
    if (filtros.fechaHasta) q = q.lte('fecha', filtros.fechaHasta);

    return await traerTodo(q.order('id', { ascending: true }));
  }

  async function getCobrosParaDashboard(empresaId, fechaIni, fechaFin) {
    const { data, error } = await db.from('cobros')
      .select('monto')
      .eq('empresa_id', empresaId)
      .gte('fecha', fechaIni)
      .lte('fecha', fechaFin);
    if (error) throw error;
    return data || [];
  }

  async function registrarCobro(payload) {
    const { error } = await db.from('cobros').insert(payload);
    if (error) throw error;
  }

  // ── Retenciones ─────────────────────────────────────────────

  async function getRetenciones(filtros = {}) {
    let q = db.from('retenciones')
      .select('*,clientes(nombre),empresas(nombre)')
      .order('fecha', { ascending: false });

    if (filtros.empresaId) q = q.eq('empresa_id', filtros.empresaId);
    if (filtros.tipo)      q = q.eq('tipo', filtros.tipo);
    if (filtros.periodo)   q = q.eq('periodo', filtros.periodo);
    if (filtros.soloIIBB)  q = q.eq('tipo', 'iibb');

    return await traerTodo(q.order('id', { ascending: true }));
  }

  async function crearRetencion(payload) {
    const { error } = await db.from('retenciones').insert(payload);
    if (error) throw error;
  }

  async function crearRetenciones(rows) {
    const { error } = await db.from('retenciones').insert(rows);
    if (error) throw error;
  }

  async function eliminarRetencion(id) {
    const { error } = await db.from('retenciones').delete().eq('id', id);
    if (error) throw error;
  }

  // ── API pública ─────────────────────────────────────────────
  return {
    getFacturas,
    getFacturasParaDashboard,
    getFacturasVencidasDetalle,
    getFacturaMensual,
    getFacturasPorCliente,
    getFacturasFlujoCaja,
    getFacturaById,
    getFacturasImpuestos,
    existeFactura,
    crearFactura,
    actualizarFactura,
    anularFactura,
    aplicarNotaCredito,
    revertirNotaCredito,
    marcarFacturaCobrada,
    importarFacturas,
    getCobros,
    getCobrosParaDashboard,
    registrarCobro,
    getRetenciones,
    crearRetencion,
    crearRetenciones,
    eliminarRetencion,
  };
})();
