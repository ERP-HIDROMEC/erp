// ============================================================
// ERP HIDROMEC — Motor de flujo de caja proyectado (flujo.js)
// Lo usan Caja › Calendario y Dashboard › Flujo de caja, así las dos
// pantallas calculan exactamente lo mismo.
//   const D = await FlujoMotor.traer();
//   const ev = FlujoMotor.eventos(D, params, empresaId, hastaISO);
// Cada evento: { fecha, cat, monto (+ entra / − sale), desc, sub, atrasado, empresa_id }
// ============================================================
var FlujoMotor = (function () {
  const dia = (f, d) => { const x = new Date(f + 'T12:00:00'); x.setDate(x.getDate() + Number(d || 0)); return x.toISOString().slice(0, 10); };
  const hoyISO = () => (typeof hoy === 'function' ? hoy() : new Date().toISOString().slice(0, 10));
  const fF = f => (typeof fmtF === 'function' ? fmtF(f) : f);
  const pad = n => String(n).padStart(2, '0');
  // Feriados nacionales (los trasladables 2027 son aproximados)
  const FERIADOS = new Set(['2026-12-08','2026-12-25','2027-01-01','2027-02-08','2027-02-09','2027-03-24','2027-03-26','2027-04-02','2027-05-01','2027-05-25','2027-06-17','2027-06-20','2027-07-09','2027-08-16','2027-10-11','2027-11-22','2027-12-08','2027-12-25','2028-01-01']);
  const habil = f => { const d = new Date(f + 'T12:00:00').getDay(); return d !== 0 && d !== 6 && !FERIADOS.has(f); };
  const nHabilTras = (f, n) => { let x = f, c = 0; while (c < n) { x = dia(x, 1); if (habil(x)) c++; } return x; };
  // Día de pago de un compromiso en el mes ym según su regla
  function fechaPago(ym, c, ult) {
    if (c.regla_dia === 'ultimo_habil') { let x = `${ym}-${pad(ult)}`; while (!habil(x)) x = dia(x, -1); return x; }
    if (c.regla_dia === 'habil_3') return nHabilTras(dia(`${ym}-01`, -1), 3);
    if (c.regla_dia === 'habil_3_tras_15') return nHabilTras(`${ym}-15`, 3);
    let x = `${ym}-${pad(Math.min(c.dia_mes || 1, ult))}`;
    while (!habil(x)) x = dia(x, 1);   // si cae feriado o fin de semana, se paga el hábil siguiente
    return x;
  }
  const REGLAS = { '': 'Día fijo', ultimo_habil: 'Último día hábil', habil_3: '3er día hábil del mes', habil_3_tras_15: '3er día hábil después del 15' };

  const CATS = {
    cobranzas: { label: 'Cobranza de facturas', tipo: 'ing' },
    cartera: { label: 'Cheques en cartera', tipo: 'ing' },
    remitos: { label: 'Remitos sin facturar', tipo: 'ing' },
    presupuestos: { label: 'Presupuestos confirmados', tipo: 'ing' },
    cheques: { label: 'Cheques emitidos', tipo: 'egr' },
    proveedores: { label: 'Proveedores', tipo: 'egr' },
    sueldos: { label: 'Sueldos', tipo: 'egr' },
    cargas: { label: 'Cargas sociales y sindicatos', tipo: 'egr' },
    impuestos: { label: 'Impuestos', tipo: 'egr' },
    planes: { label: 'Planes AFIP', tipo: 'egr' },
    gastos: { label: 'Gastos fijos (tarjetas, seguros, servicios)', tipo: 'egr' },
  };

  async function traer() {
    const q = async (t, sel = '*', f) => { let x = db.from(t).select(sel); if (f) x = f(x); return await traerTodo(x); };
    const [saldos, fci, deuda, cartera, chq, prov, demora, rem, comp, planes, pres, agui, usd] = await Promise.all([
      q('v_saldos_cuentas'),
      q('caja_fci', 'empresa_id,tipo,monto'),
      q('v_deuda_clientes', '*', x => x.order('factura_id')),
      q('v_cheques_cartera', '*', x => x.order('id')),
      q('v_cheques_a_debitar', '*', x => x.order('id')),
      q('v_deuda_proveedores', '*', x => x.order('egreso_id')),
      q('v_demora_clientes'),
      q('v_remitos_a_facturar', '*', x => x.order('remito_id')),
      q('v_compromisos_fijos', '*', x => x.order('orden').order('id')),
      q('planes_pago_afip', 'empresa_id,descripcion,nro_plan,cuota_actual,monto_cuota,fecha_vencimiento', x => x.eq('pagado', false).order('id')),
      q('presupuestos', 'id,empresa_id,cliente_id,cliente_nombre,numero,descripcion,precio_venta,moneda,estado,fecha_entrega_comprometida,clientes(nombre)', x => x.eq('activo', true).in('estado', ['confirmada', 'aprobada', 'en_produccion']).order('id')),
      q('sueldos', 'empresa_id,periodo', x => x.eq('tipo', 'aguinaldo').gte('periodo', String(new Date().getFullYear() - 1)).order('id')),
      db.from('facturas_emitidas').select('tipo_cambio').eq('moneda', 'USD').not('tipo_cambio', 'is', null).order('fecha_emision', { ascending: false }).limit(1),
    ]);
    return { saldos, fci, deuda, cartera, chq, prov, demora, rem, comp, planes, pres, agui, tc: Number(usd?.data?.[0]?.tipo_cambio || 0) };
  }

  // Plata disponible hoy (bancos + FCI) y saldo mínimo
  function saldoInicial(D, emp) {
    const ss = D.saldos.filter(s => !emp || s.empresa_id === emp);
    const bancos = ss.reduce((s, c) => s + Number(c.saldo_actual || 0), 0);
    const fci = Math.max(0, D.fci.filter(r => !emp || r.empresa_id === emp).reduce((s, r) => s + (r.tipo === 'rescate' ? -1 : 1) * Number(r.monto || 0), 0));
    const minimo = ss.reduce((s, c) => s + Number(c.saldo_minimo || 0), 0);
    return { bancos, fci, total: bancos + fci, minimo, sinSaldo: ss.filter(s => !s.saldo_origen).length };
  }

  // P: { demoraExtra, sinPago, aumento (0.1 = 10 %), remitos, presupuestos, tc, usarDemora, provSinFecha }
  function eventos(D, P, emp, hasta) {
    P = Object.assign({ demoraExtra: 0, sinPago: '', aumento: 0, remitos: true, presupuestos: false, tc: 0, usarDemora: true, provSinFecha: true }, P || {});
    const h = hoyISO(), ev = [];
    const okEmp = r => !emp || r.empresa_id === emp;
    const fechaEv = f => (!f || f < h) ? h : f;
    const dem = {}, plazo = {};
    D.demora.forEach(d => { dem[d.empresa_id + '|' + d.cliente_id] = d.demora_dias; plazo[d.empresa_id + '|' + d.cliente_id] = d.plazo_dias; });
    const demoraDe = r => (P.usarDemora ? Math.max(0, Math.min(90, dem[r.empresa_id + '|' + r.cliente_id] || 0)) : 0) + P.demoraExtra;
    const excluido = r => P.sinPago && r.cliente_id === P.sinPago;
    const push = e => { if (e.fecha <= hasta) ev.push(e); };

    // ── Entra
    D.deuda.filter(okEmp).forEach(r => {
      if (excluido(r) || Number(r.saldo_ars) <= 0) return;
      const base = r.fecha_cobro_estimada || dia(r.fecha_emision, 30);
      const f = dia(base, demoraDe(r));
      push({ fecha: fechaEv(f), cat: 'cobranzas', monto: Number(r.saldo_ars), atrasado: f < h, empresa_id: r.empresa_id,
        desc: `${r.cliente || '—'} · FC ${r.numero_factura || ''}`, sub: `vencía ${fF(base)}${demoraDe(r) ? ` · +${demoraDe(r)} días de demora` : ''}` });
    });
    D.cartera.filter(okEmp).forEach(r => {
      if (excluido(r)) return;
      push({ fecha: fechaEv(r.fecha_vencimiento), cat: 'cartera', monto: Number(r.monto), atrasado: r.fecha_vencimiento < h, empresa_id: r.empresa_id,
        desc: `Cheque ${r.numero || ''} · ${r.cliente || r.titular || ''}`, sub: `${r.banco || ''} · vence ${fF(r.fecha_vencimiento)}` });
    });
    if (P.remitos) D.rem.filter(okEmp).forEach(r => {
      if (excluido(r)) return;
      const pl = plazo[r.empresa_id + '|' + r.cliente_id] ?? 30;
      push({ fecha: dia(dia(h, 7), pl + demoraDe(r)), cat: 'remitos', monto: Number(r.total_con_iva), empresa_id: r.empresa_id,
        desc: `${r.cliente || '—'} · Remito ${r.numero_formateado || ''}`, sub: `sin facturar hace ${r.dias_sin_facturar} días · se supone factura en 7 días + ${pl} de plazo` });
    });
    if (P.presupuestos) D.pres.filter(okEmp).forEach(r => {
      if (excluido(r)) return;
      let m = Number(r.precio_venta || 0); if (r.moneda === 'USD') m *= (P.tc || D.tc || 0);
      if (!m) return;
      const ent = r.fecha_entrega_comprometida && r.fecha_entrega_comprometida > h ? r.fecha_entrega_comprometida : dia(h, 30);
      push({ fecha: dia(ent, 30 + demoraDe(r)), cat: 'presupuestos', monto: m * 1.21, empresa_id: r.empresa_id,
        desc: `${r.clientes?.nombre || r.cliente_nombre || '—'} · ${r.numero || ''}`, sub: `${r.estado} · entrega ${fF(ent)} + 30 días` });
    });

    // ── Sale
    D.chq.filter(okEmp).forEach(r => push({ fecha: fechaEv(r.fecha_vencimiento), cat: 'cheques', monto: -Number(r.monto), atrasado: r.fecha_vencimiento < h, empresa_id: r.empresa_id,
      desc: `Cheque ${r.numero || ''} · ${r.titular || ''}`, sub: `debita ${fF(r.fecha_vencimiento)}${r.cuenta_numero ? ' · cta ' + r.cuenta_numero : ''}` }));
    D.prov.filter(okEmp).forEach(r => {
      if (Number(r.saldo) <= 0) return;
      if (!r.fecha_vencimiento_pago && !P.provSinFecha) return;
      const f = r.fecha_vencimiento_pago || dia(r.fecha_egreso, 30);
      push({ fecha: fechaEv(f), cat: 'proveedores', monto: -Number(r.saldo), atrasado: f < h, empresa_id: r.empresa_id,
        desc: `${r.proveedor || 'Sin proveedor'} · ${r.numero_factura || 's/n'}`, sub: r.fecha_vencimiento_pago ? `programado ${fF(f)}` : `sin fecha: se supone 30 días (${fF(f)})` });
    });
    D.planes.filter(okEmp).forEach(r => push({ fecha: fechaEv(r.fecha_vencimiento), cat: 'planes', monto: -Number(r.monto_cuota), atrasado: r.fecha_vencimiento < h, empresa_id: r.empresa_id,
      desc: `Plan ${r.nro_plan || ''} · cuota ${r.cuota_actual || ''}`, sub: r.descripcion || '' }));

    // Compromisos fijos: sueldos, cargas, impuestos y gastos que se repiten
    const mesHoy = h.slice(0, 7);
    const paso = { mensual: 1, bimestral: 2, trimestral: 3, semestral: 6, anual: 12 };
    const comps = D.comp.filter(c => c.activo !== false && okEmp(c));
    for (let m0 = new Date(mesHoy + '-15T12:00:00'); m0.toISOString().slice(0, 10) <= hasta; m0.setMonth(m0.getMonth() + 1)) {
      const ym = m0.toISOString().slice(0, 7), mm = ym.slice(5), ult = new Date(m0.getFullYear(), m0.getMonth() + 1, 0).getDate();
      comps.forEach(c => {
        if (c.desde && ym < c.desde.slice(0, 7)) return;
        if (c.hasta && ym > c.hasta.slice(0, 7)) return;
        const st = paso[c.frecuencia || 'mensual'];
        if (st > 1) { const base = (c.desde || h).slice(0, 7); const dif = (Number(ym.slice(0, 4)) - Number(base.slice(0, 4))) * 12 + Number(mm) - Number(base.slice(5)); if (dif % st) return; }
        let monto = Number(c.monto_calculado || 0);
        if (!monto) return;
        const ajustes = [];
        if (ym !== mesHoy && P.aumento && ['sueldos', 'cargas'].includes(c.categoria)) { monto *= (1 + P.aumento); ajustes.push(`+${Math.round(P.aumento * 100)} %`); }
        if (c.ajuste_sac && (mm === '01' || mm === '07')) { monto *= 1.5; ajustes.push('incluye cargas del aguinaldo'); }
        const f = fechaPago(ym, c, ult);
        if (ym === mesHoy && f < h) return;   // ya pasó este mes: se supone pagado
        const base = c.monto_auto ? (c.meses_base ? `promedio ${c.meses_base}` : 'sin historial: monto cargado') : 'monto fijo cargado';
        push({ fecha: f, cat: c.categoria === 'gastos' || !CATS[c.categoria] ? 'gastos' : c.categoria, monto: -monto, empresa_id: c.empresa_id, compromiso_id: c.id,
          desc: c.concepto, sub: [c.regla_dia ? REGLAS[c.regla_dia] : null, base, ...ajustes].filter(Boolean).join(' · ') });
      });
      // Aguinaldo en junio y diciembre (medio sueldo de cada concepto marcado)
      if (mm === '06' || mm === '12') {
        const porEmp = {};
        comps.filter(c => c.aguinaldo).forEach(c => { porEmp[c.empresa_id] = (porEmp[c.empresa_id] || 0) + Number(c.monto_calculado || 0); });
        Object.entries(porEmp).forEach(([e, sue]) => {
          if (D.agui.some(a => a.empresa_id === e && a.periodo === ym)) return;
          let f = mm === '12' ? `${ym}-18` : `${ym}-30`;
          const atr = f < h; if (atr) f = h;
          push({ fecha: f, cat: 'sueldos', monto: -(sue / 2) * (ym === mesHoy ? 1 : 1 + P.aumento), atrasado: atr, empresa_id: e,
            desc: `Aguinaldo ${mm === '12' ? 'diciembre' : 'junio'}`, sub: 'estimado: medio sueldo (todavía no está cargado en Sueldos)' });
        });
      }
    }
    return ev.sort((a, b) => a.fecha.localeCompare(b.fecha));
  }

  return { traer, eventos, saldoInicial, CATS, dia, habil, fechaPago, REGLAS };
})();
