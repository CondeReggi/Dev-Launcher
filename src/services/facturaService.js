'use strict';

/**
 * Generacion de Facturas.
 *
 * Port 1:1 del proyecto de consola C:\Users\YOUR_USER\source\repos\DistMayoristaGlp
 * (DistMayoristaGlp/Services/PedidoProcessor.cs + Helpers/CalculoHelper.cs).
 *
 * Dado un PedidoId, lee el pedido (con su Cliente y sus ItemPedidos) y todos los
 * Productos de la base SQL Server `DistMayoristaGlp`, calcula para cada item
 * (con Cantidad > 0) los mismos importes que el helper C# y genera:
 *   - un UPDATE por ItemPedido,
 *   - un INSERT en [dbo].[Facturas] con los totales acumulados,
 *   - (si el pedido esta "Anulado") un UPDATE del Estado del pedido a 'Facturado'.
 *
 * La logica de calculo, los redondeos (incluido el redondeo bancario de
 * Math.Round(x, 0) de .NET, que usa MidpointRounding.ToEven) y los formatos de
 * cada columna (F6/F9/F10/F11/F13/F15) se replican EXACTAMENTE. No cambiar el
 * orden de las columnas ni las precisiones: son load-bearing para que el SQL
 * generado coincida byte a byte con el de la app original.
 *
 * Config (connection string + prefijo de factura) vive en la seccion `factura`
 * de la config efectiva (sendQr.config.js + overrides), editable desde el modal
 * de Configuracion (pestaña "Factura"), igual que el resto de la app.
 */

const fs = require('fs');
const path = require('path');
const { app } = require('electron');
const configService = require('./configService');
const logger = require('../utils/logger');

/* ------------------------------ Constantes del helper C# ------------------------------ */

const IVA_PORCENTAJE = 0.22;
const PERCEPCION_IVA = 0.35;
const URSEA = 0.002;

/* ------------------------------ Redondeo bancario (.NET Math.Round ToEven) ------------------------------ */

/**
 * Replica `Math.Round(x, 0)` de .NET, que por defecto usa MidpointRounding.ToEven
 * (redondeo bancario). NO es lo mismo que `Math.round` de JS, que redondea el .5
 * hacia +infinito. Solo difieren en el caso exacto de .5, pero se replica para ser
 * fiel al comportamiento original (positivos y negativos por igual).
 */
function roundHalfToEven(x) {
  const floor = Math.floor(x);
  const frac = x - floor;
  if (frac < 0.5) return floor;
  if (frac > 0.5) return floor + 1;
  // Exactamente .5 -> al par mas cercano.
  return (floor % 2 === 0) ? floor : floor + 1;
}

/* ------------------------------ Calculo por item (CalculoHelper.CalcularTodo) ------------------------------ */

function calcularTodo(precioProducto, cantidad, bonificacionBase, descuentoCliente) {
  const importeAux = precioProducto * cantidad;
  // Mismo orden de evaluacion que el C# (izquierda a derecha, * y / con igual
  // precedencia): ((bonificacionBase * descuento) / 100) * cantidad. Agrupar
  // distinto puede diferir en el ultimo bit de punto flotante.
  const bonificacion = bonificacionBase * descuentoCliente / 100 * cantidad;
  const importeNeto = importeAux - bonificacion;
  const iva = importeNeto * IVA_PORCENTAJE;
  const percepcionIVA = IVA_PORCENTAJE * (PERCEPCION_IVA * bonificacion);
  const percepcionUrsea = URSEA * bonificacion;
  const totalSinRedondeo = importeNeto + iva + percepcionIVA + percepcionUrsea;
  const suma = importeNeto + iva + percepcionIVA + percepcionUrsea; // CalcularRedondeo recalcula la suma
  const redondeo = suma - roundHalfToEven(suma);
  const total = importeNeto + iva + percepcionIVA + percepcionUrsea - redondeo;

  return {
    importeAuxiliar: importeAux,
    bonificacion,
    importeNeto,
    iva,
    percepcionIVA,
    percepcionURSEA: percepcionUrsea,
    redondeo,
    totalSinRedondeo,
    total
  };
}

/* ------------------------------ Formateo (ToString("FN") con separador ".") ------------------------------ */

// `culturaDecimalConComa` en el original: InvariantCulture con separador decimal "."
// y sin separador de miles. toFixed() cumple ambas cosas (siempre "." y sin grupos).
function f(value, decimals) {
  return Number(value).toFixed(decimals);
}

// `{totalFinal}` se escribe sin formato: default double.ToString(). En .NET Core y
// en V8 el default es la representacion "shortest round-trippable", que coincide.
function raw(value) {
  return String(value);
}

/* ------------------------------ Opciones de redondeo (SolicitarRedondeo) ------------------------------ */

// Variantes de redondeo aplicables al totalRedondeo acumulado (todas las combinaciones
// de +/- sobre (1 +/- redondeo) y sobre el propio redondeo). `t` = totalRedondeo.
const REDONDEO_OPTIONS = [
  { id: '1', label: '1 - redondeo',           apply: (t) => 1 - t },
  { id: '2', label: '-(1 - redondeo)',        apply: (t) => -(1 - t) },
  { id: '3', label: '1 + redondeo',           apply: (t) => 1 + t },
  { id: '4', label: '-(1 + redondeo)',        apply: (t) => -(1 + t) },
  { id: '5', label: 'redondeo (sin cambios)', apply: (t) => t },
  { id: '6', label: '-redondeo',              apply: (t) => -t }
];

function applyRedondeoOption(totalRedondeo, opcion) {
  const found = REDONDEO_OPTIONS.find((o) => o.id === String(opcion));
  // Opcion invalida -> mantiene el valor original (identidad), como el default del C#.
  return found ? found.apply(totalRedondeo) : totalRedondeo;
}

/* ------------------------------ SQL Server (base DistMayoristaGlp) ------------------------------ */

// `mssql` se carga lazy (dep pesado: arrastra tedious), igual que en el resto de los
// servicios que pegan a SQL Server (mediosPagoService, plexoRefundService).
let sql = null;
function loadSqlModule() {
  if (!sql) sql = require('mssql');
  return sql;
}

let pool = null;
let poolKey = null;

function getFacturaConfig() {
  let cfg = {};
  try { cfg = configService.getEffective() || {}; } catch (_) { cfg = {}; }
  return cfg.factura || {};
}

async function getPool() {
  const cfg = getFacturaConfig();
  const cs = cfg.connectionString;
  if (!cs) {
    throw new Error(
      'No hay connection string configurada para Facturas (Configuracion -> pestaña "Factura" -> connectionString).'
    );
  }
  if (pool && poolKey === cs) return pool;
  if (pool) {
    try { await pool.close(); } catch (_) { /* ignore */ }
    pool = null;
  }
  const m = loadSqlModule();
  pool = await new m.ConnectionPool(cs).connect();
  pool.on('error', (e) => logger.error('mssql (factura) pool error:', e && e.message));
  poolKey = cs;
  return pool;
}

// Cabecera del pedido + cliente. Formatea la fecha en SQL (CONVERT 121 = "yyyy-mm-dd
// hh:mi:ss.mmm") para que coincida con el "yyyy-MM-dd HH:mm:ss.fff" del C# sin depender
// de como el driver interprete la zona horaria del datetime.
const QUERY_PEDIDO = `
  SELECT
    p.Id                                        AS Id,
    p.NumeroPedidoSap                           AS NumeroPedidoSap,
    p.PosicionSap                               AS PosicionSap,
    p.Circuito                                  AS Circuito,
    p.ClienteId                                 AS ClienteId,
    p.Estado                                    AS Estado,
    CONVERT(varchar(23), p.FechaFinalizado, 121) AS FechaFinalizadoStr,
    c.Nombre                                    AS ClienteNombre,
    c.Descuento                                 AS Descuento
  FROM Pedidos p
  INNER JOIN Clientes c ON c.Id = p.ClienteId
  WHERE p.Id = @id;
`;

// Items del pedido con Cantidad > 0, con LEFT JOIN a Productos: si el producto no
// existe (Precio null) se reporta y se saltea, igual que el foreach del C#.
const QUERY_ITEMS = `
  SELECT
    ip.Id             AS ItemId,
    ip.Cantidad       AS Cantidad,
    ip.ProductoId     AS ProductoId,
    ip.PosicionSap    AS PosicionSap,
    pr.Id             AS ProductoEncontrado,
    pr.Material       AS Material,
    pr.Descripcion    AS Descripcion,
    pr.Precio         AS Precio,
    pr.BonificacionBase AS BonificacionBase
  FROM ItemPedidos ip
  LEFT JOIN Productos pr ON pr.Id = ip.ProductoId
  WHERE ip.PedidoId = @id AND ip.Cantidad > 0
  ORDER BY ip.Id;
`;

// Grilla inicial: busca pedidos por DireccionEntrega (LIKE). Replica la query pedida
// por el usuario: SELECT id, DireccionEntrega, Estado, FechaFinalizado FROM Pedidos
// WHERE DireccionEntrega LIKE '%<term>%' ORDER BY id DESC. Se limita a TOP para no
// traer sets enormes; el termino va parametrizado (sin riesgo de inyeccion).
// Opciones de limite (TOP) elegibles desde la UI antes de buscar; default 50.
const SEARCH_TOP_OPTIONS = [10, 50, 100, 200];
const SEARCH_TOP_DEFAULT = 50;
const QUERY_SEARCH = `
  SELECT TOP (@top)
    p.Id                                         AS Id,
    p.DireccionEntrega                           AS DireccionEntrega,
    p.Estado                                     AS Estado,
    CONVERT(varchar(23), p.FechaFinalizado, 121) AS FechaFinalizadoStr
  FROM Pedidos p
  WHERE p.DireccionEntrega LIKE @term
  ORDER BY p.Id DESC;
`;

async function searchPedidos(termRaw, topRaw, log) {
  const term = String(termRaw == null ? '' : termRaw).trim();
  if (!term) {
    throw new Error('Ingresa un texto para buscar por Direccion de entrega.');
  }

  let top = parseInt(topRaw, 10);
  if (!SEARCH_TOP_OPTIONS.includes(top)) top = SEARCH_TOP_DEFAULT;

  const cfg = getFacturaConfig();
  const timeout = cfg.requestTimeoutMs || 30000;

  log && log('info', `Buscando pedidos (TOP ${top}) con DireccionEntrega LIKE '%${term}%'...`);

  const p = await getPool();
  const m = loadSqlModule();
  const req = p.request();
  req.timeout = timeout;
  req.input('top', m.Int, top);
  req.input('term', m.NVarChar, '%' + term + '%');

  let result;
  try {
    result = await req.query(QUERY_SEARCH);
  } catch (e) {
    logger.error('SQL factura searchPedidos fallo:', e && e.message);
    throw new Error('Consulta de pedidos a SQL Server fallo: ' + (e && e.message ? e.message : String(e)));
  }

  const rows = (result && result.recordset) || [];
  const pedidos = rows.map((r) => ({
    id: r.Id,
    direccionEntrega: r.DireccionEntrega,
    estado: r.Estado,
    fechaFinalizadoStr: r.FechaFinalizadoStr
  }));

  const truncated = pedidos.length === top;
  log && log(pedidos.length ? 'success' : 'warn',
    `${pedidos.length} pedido(s) encontrados${truncated ? ` (limitado a ${top}, subi el limite o refina la busqueda)` : ''}.`);

  return { term, top, truncated, pedidos };
}

function parsePedidoId(pedidoIdRaw) {
  const pedidoId = parseInt(String(pedidoIdRaw == null ? '' : pedidoIdRaw).trim(), 10);
  if (!Number.isInteger(pedidoId) || pedidoId <= 0) {
    throw new Error('El PedidoId debe ser un numero entero positivo.');
  }
  return pedidoId;
}

/* ------------------------------ Overrides manuales (datos de calculo editables) ------------------------------ */

/**
 * El usuario puede, desde el wizard, cambiar los datos de entrada del calculo:
 *   - el cliente (=> cambia el Descuento base y el ClienteId del INSERT),
 *   - el Descuento % a mano (pisa el del cliente),
 *   - por item: Precio, Cantidad y BonificacionBase.
 *
 * Forma:
 *   {
 *     cliente:   { id, nombre, descuento } | null,
 *     descuento: number | null,
 *     items:     { [itemId]: { precio?, cantidad?, bonificacionBase? } }
 *   }
 *
 * Los overrides solo afectan al calculo y al SQL generado; nunca se escriben en
 * Productos / Clientes / ItemPedidos.Cantidad (el UPDATE de ItemPedidos mantiene
 * sus columnas originales, que no incluyen Cantidad).
 */
function toNum(v) {
  if (v === null || v === undefined || v === '') return null;
  const n = typeof v === 'number' ? v : Number(String(v).replace(',', '.'));
  return Number.isFinite(n) ? n : NaN;
}

function normalizeOverrides(raw) {
  const o = raw && typeof raw === 'object' ? raw : {};
  const out = { cliente: null, descuento: null, items: {} };

  if (o.cliente && o.cliente.id != null && o.cliente.id !== '') {
    const id = parseInt(o.cliente.id, 10);
    if (!Number.isInteger(id) || id <= 0) throw new Error('ClienteId invalido en los datos modificados.');
    const d = toNum(o.cliente.descuento);
    out.cliente = {
      id,
      nombre: o.cliente.nombre == null ? '' : String(o.cliente.nombre),
      descuento: Number.isNaN(d) ? null : d
    };
  }

  const desc = toNum(o.descuento);
  if (Number.isNaN(desc)) throw new Error('El Descuento ingresado no es un numero valido.');
  out.descuento = desc;

  const items = o.items && typeof o.items === 'object' ? o.items : {};
  for (const key of Object.keys(items)) {
    const it = items[key] || {};
    const entry = {};
    for (const field of ['precio', 'cantidad', 'bonificacionBase']) {
      const n = toNum(it[field]);
      if (n === null) continue;
      if (Number.isNaN(n)) throw new Error(`Item ${key}: "${field}" no es un numero valido.`);
      if (field === 'cantidad' && n <= 0) throw new Error(`Item ${key}: la cantidad debe ser mayor a 0.`);
      if (field === 'precio' && n < 0) throw new Error(`Item ${key}: el precio no puede ser negativo.`);
      entry[field] = n;
    }
    if (Object.keys(entry).length) out.items[String(key)] = entry;
  }
  return out;
}

/**
 * Calculo puro (sin DB) a partir de los datos base leidos de la base + overrides.
 * Es la UNICA ruta de calculo: la usan getPedido, recalc (vista, sin DB) y build.
 *
 * @param {object} base  { pedido, rows } tal como lo devuelve fetchBase()
 * @param {object} overridesRaw  ver normalizeOverrides
 */
function computeFromBase(base, overridesRaw, log) {
  if (!base || !base.pedido || !Array.isArray(base.rows)) {
    throw new Error('Datos base del pedido invalidos: volve a abrir el pedido.');
  }
  const ov = normalizeOverrides(overridesRaw);
  const bp = base.pedido;
  const changes = [];

  const descuentoOriginal = Number(bp.descuento);
  let clienteId = bp.clienteId;
  let clienteNombre = bp.clienteNombre;
  let descuentoCliente = descuentoOriginal;

  if (ov.cliente && ov.cliente.id !== bp.clienteId) {
    clienteId = ov.cliente.id;
    clienteNombre = ov.cliente.nombre || `Cliente ${ov.cliente.id}`;
    if (ov.cliente.descuento != null) descuentoCliente = ov.cliente.descuento;
    changes.push(`Cliente: ${bp.clienteId} (${bp.clienteNombre}) -> ${clienteId} (${clienteNombre})`);
  }

  let descuento = descuentoCliente;
  if (ov.descuento != null && ov.descuento !== descuentoCliente) {
    descuento = ov.descuento;
  }
  if (descuento !== descuentoOriginal) {
    changes.push(`Descuento: ${descuentoOriginal}% -> ${descuento}%`);
  }

  const pedido = {
    ...bp,
    clienteId,
    clienteNombre,
    descuento,
    clienteIdOriginal: bp.clienteId,
    clienteNombreOriginal: bp.clienteNombre,
    descuentoOriginal,
    descuentoCliente
  };

  const items = [];
  const skipped = [];
  const totals = {
    totalIva: 0,
    totalPercepcionIva: 0,
    totalPercepcionUrsea: 0,
    totalBonificacion: 0,
    totalImporteNeto: 0,
    totalImporteAuxiliar: 0,
    totalRedondeo: 0,
    totalFinal: 0,
    totalSinRedondeo: 0
  };

  for (const row of base.rows) {
    if (!row.productoEncontrado) {
      log && log('warn', `Producto ${row.productoId} no encontrado en la base.`);
      skipped.push({ itemId: row.itemId, productoId: row.productoId });
      continue;
    }

    const original = {
      precio: Number(row.precio),
      cantidad: Number(row.cantidad),
      bonificacionBase: Number(row.bonificacionBase)
    };
    const o = ov.items[String(row.itemId)] || {};
    const precio = o.precio != null ? o.precio : original.precio;
    const cantidad = o.cantidad != null ? o.cantidad : original.cantidad;
    const bonifBase = o.bonificacionBase != null ? o.bonificacionBase : original.bonificacionBase;
    const modified = {
      precio: precio !== original.precio,
      cantidad: cantidad !== original.cantidad,
      bonificacionBase: bonifBase !== original.bonificacionBase
    };
    if (modified.precio) changes.push(`Item ${row.itemId} (${row.material}) Precio: ${original.precio} -> ${precio}`);
    if (modified.cantidad) changes.push(`Item ${row.itemId} (${row.material}) Cantidad: ${original.cantidad} -> ${cantidad}`);
    if (modified.bonificacionBase) changes.push(`Item ${row.itemId} (${row.material}) BonificacionBase: ${original.bonificacionBase} -> ${bonifBase}`);

    const c = calcularTodo(precio, cantidad, bonifBase, descuento);

    items.push({
      itemId: row.itemId,
      productoId: row.productoId,
      material: row.material,
      descripcion: row.descripcion,
      cantidad,
      precio,
      bonificacionBase: bonifBase,
      original,
      modified,
      ...c
    });

    totals.totalIva += c.iva;
    totals.totalPercepcionIva += c.percepcionIVA;
    totals.totalPercepcionUrsea += c.percepcionURSEA;
    totals.totalBonificacion += c.bonificacion;
    totals.totalImporteNeto += c.importeNeto;
    totals.totalImporteAuxiliar += c.importeAuxiliar;
    totals.totalRedondeo += c.redondeo;
    totals.totalFinal += c.total;
    totals.totalSinRedondeo += c.totalSinRedondeo;
  }

  return { pedido, items, skipped, totals, changes, base };
}

/**
 * Lee de la base la cabecera del pedido (+ cliente) y sus items con los datos del
 * producto. Devuelve los datos "crudos" que despues consume computeFromBase.
 */
async function fetchBase(pedidoIdRaw, log) {
  const pedidoId = parsePedidoId(pedidoIdRaw);
  const cfg = getFacturaConfig();
  const timeout = cfg.requestTimeoutMs || 30000;

  log && log('info', `Buscando el pedido ${pedidoId} en la base DistMayoristaGlp...`);

  const p = await getPool();
  const m = loadSqlModule();

  const reqPedido = p.request();
  reqPedido.timeout = timeout;
  reqPedido.input('id', m.Int, pedidoId);

  let pedidoRes;
  try {
    pedidoRes = await reqPedido.query(QUERY_PEDIDO);
  } catch (e) {
    logger.error('SQL factura getPedido fallo:', e && e.message);
    throw new Error('Consulta del pedido a SQL Server fallo: ' + (e && e.message ? e.message : String(e)));
  }

  const pedidoRow = pedidoRes && pedidoRes.recordset && pedidoRes.recordset[0];
  if (!pedidoRow) {
    throw new Error(`Pedido no encontrado (Id = ${pedidoId}).`);
  }

  const reqItems = p.request();
  reqItems.timeout = timeout;
  reqItems.input('id', m.Int, pedidoId);

  let itemsRes;
  try {
    itemsRes = await reqItems.query(QUERY_ITEMS);
  } catch (e) {
    logger.error('SQL factura getItems fallo:', e && e.message);
    throw new Error('Consulta de items a SQL Server fallo: ' + (e && e.message ? e.message : String(e)));
  }

  const descuento = Number(pedidoRow.Descuento);
  const pedido = {
    id: pedidoRow.Id,
    numeroPedidoSap: pedidoRow.NumeroPedidoSap,
    posicionSap: pedidoRow.PosicionSap,
    circuito: pedidoRow.Circuito,
    clienteId: pedidoRow.ClienteId,
    clienteNombre: pedidoRow.ClienteNombre,
    descuento,
    estado: pedidoRow.Estado,
    fechaFinalizadoStr: pedidoRow.FechaFinalizadoStr
  };

  log && log('info', `Pedido ${pedido.id} | Cliente ${pedido.clienteId} | Descuento: ${descuento}%`);

  const rows = ((itemsRes && itemsRes.recordset) || []).map((r) => ({
    itemId: r.ItemId,
    productoId: r.ProductoId,
    productoEncontrado: r.ProductoEncontrado != null,
    material: r.Material,
    descripcion: r.Descripcion,
    cantidad: r.Cantidad == null ? null : Number(r.Cantidad),
    precio: r.Precio == null ? null : Number(r.Precio),
    bonificacionBase: r.BonificacionBase == null ? null : Number(r.BonificacionBase)
  }));

  return { pedido, rows };
}

function logModelSummary(model, log) {
  if (!log) return;
  if (model.changes && model.changes.length) {
    log('warn', `Calculando con ${model.changes.length} dato(s) modificado(s) a mano: ${model.changes.join(' | ')}`);
  }
  if (!model.items.length) {
    log('warn', 'El pedido no tiene items facturables (Cantidad > 0 con producto valido).');
  } else {
    log('success', `${model.items.length} item(s) calculados. Total final: ${raw(model.totals.totalFinal)}.`);
  }
}

/**
 * Si el usuario eligio otro cliente, se relee de la base (fuente autoritativa del
 * nombre y del Descuento) antes de calcular: no se confia en lo que manda la vista.
 */
async function resolveClienteOverride(overridesRaw) {
  const ov = overridesRaw && typeof overridesRaw === 'object' ? { ...overridesRaw } : {};
  if (!ov.cliente || ov.cliente.id == null || ov.cliente.id === '') return ov;
  const id = parseInt(ov.cliente.id, 10);
  if (!Number.isInteger(id) || id <= 0) throw new Error('ClienteId invalido en los datos modificados.');
  const c = await getCliente(id);
  if (!c) throw new Error(`El cliente ${id} no existe en la base.`);
  ov.cliente = { id: c.id, nombre: c.nombre, descuento: c.descuento };
  return ov;
}

/**
 * Lee el pedido y calcula todos los importes por item + los totales acumulados.
 * Espejo del cuerpo de `ProcesarPedidoAsync` (sin la parte interactiva/consola).
 * `overrides` opcional (ver normalizeOverrides).
 */
async function computeModel(pedidoIdRaw, log, overrides) {
  const base = await fetchBase(pedidoIdRaw, log);
  const ov = await resolveClienteOverride(overrides);
  const model = computeFromBase(base, ov, log);
  logModelSummary(model, log);
  return model;
}

/** Recalculo sin tocar la base: la vista manda los datos base que ya tiene + overrides. */
function recalc(base, overrides) {
  return computeFromBase(base, overrides, null);
}

/* ------------------------------ Clientes (para cambiar el cliente del calculo) ------------------------------ */

const QUERY_CLIENTES = `
  SELECT c.Id AS Id, c.Nombre AS Nombre, c.Descuento AS Descuento
  FROM Clientes c
  ORDER BY c.Nombre;
`;

async function listClientes(log) {
  const cfg = getFacturaConfig();
  const p = await getPool();
  const req = p.request();
  req.timeout = cfg.requestTimeoutMs || 30000;
  let res;
  try {
    res = await req.query(QUERY_CLIENTES);
  } catch (e) {
    logger.error('SQL factura listClientes fallo:', e && e.message);
    throw new Error('Consulta de clientes a SQL Server fallo: ' + (e && e.message ? e.message : String(e)));
  }
  const list = ((res && res.recordset) || []).map((r) => ({
    id: r.Id, nombre: r.Nombre, descuento: Number(r.Descuento)
  }));
  log && log('info', `${list.length} cliente(s) disponibles.`);
  return list;
}

async function getCliente(id) {
  const cfg = getFacturaConfig();
  const p = await getPool();
  const m = loadSqlModule();
  const req = p.request();
  req.timeout = cfg.requestTimeoutMs || 30000;
  req.input('id', m.Int, id);
  const res = await req.query('SELECT Id, Nombre, Descuento FROM Clientes WHERE Id = @id;');
  const r = res && res.recordset && res.recordset[0];
  return r ? { id: r.Id, nombre: r.Nombre, descuento: Number(r.Descuento) } : null;
}

/* ------------------------------ Generacion del SQL ------------------------------ */

// UPDATE por ItemPedido (ObtenerUpdate). InvariantCulture (separador "."), todo F10.
// ImporteNeto en el update = ImporteNeto + Bonificacion (== importe auxiliar), igual que el C#.
function buildUpdate(item, pedidoId) {
  return (
    'UPDATE ItemPedidos SET ' +
    `Total = ${f(item.totalSinRedondeo, 10)}, ` +
    `Bonificacion = ${f(item.bonificacion, 10)}, ` +
    `ImporteNeto = ${f(item.importeNeto + item.bonificacion, 10)}, ` +
    `Iva = ${f(item.iva, 10)}, ` +
    `PercepcionIva = ${f(item.percepcionIVA, 10)}, ` +
    `PercepcionUrsea = ${f(item.percepcionURSEA, 10)}, ` +
    `Redondeo = ${f(item.redondeo, 10)} ` +
    `WHERE Id = ${item.itemId} AND PedidoId = ${pedidoId};`
  );
}

// INSERT en [dbo].[Facturas] (GenerarInsertFacturaFormateado). El orden de columnas,
// el mapeo (OJO: [ImporteNeto] recibe totalImporteAuxiliar; [CantidadFacturada] recibe
// totalSinRedondeo) y las precisiones son EXACTAS respecto del C#. No tocar.
function buildInsert(pedido, numeroCompleto, totals, redondeoAplicado) {
  return (
    'INSERT INTO [dbo].[Facturas] \n' +
    '([PedidoSap], [PosicionSap], [Iva], [PercepcionIva], [PercepcionUrsea], [Redondeo], [CantidadFacturada], [Bonificacion], [ImporteNeto], [Total], [Numero], [Fecha], [Estado], [Circuito], [ClienteId], [PedidoId]) VALUES \n' +
    '(\n' +
    `\t${pedido.numeroPedidoSap},\n` +
    `\t${pedido.posicionSap},\n` +
    `\t${f(totals.totalIva, 10)},\n` +
    `\t${f(totals.totalPercepcionIva, 11)},\n` +
    `\t${f(totals.totalPercepcionUrsea, 13)},\n` +
    `\t${f(redondeoAplicado, 15)},\n` +
    `\t${f(totals.totalSinRedondeo, 9)},\n` +
    `\t${f(totals.totalBonificacion, 10)},\n` +
    `\t${f(totals.totalImporteAuxiliar, 6)},\n` +
    `\t${raw(totals.totalFinal)},\n` +
    `\t'${numeroCompleto}',\n` +
    `\t'${pedido.fechaFinalizadoStr}',\n` +
    "\t'0',\n" +
    `\t'${pedido.circuito}',\n` +
    `\t${pedido.clienteId},\n` +
    `\t${pedido.id}\n);`
  );
}

/**
 * Genera todo el SQL para la factura del pedido: recomputa desde la base (lectura
 * fresca, como cada corrida de la consola), aplica la opcion de redondeo elegida y
 * arma UPDATES + INSERT (+ UPDATE de estado si el pedido esta "Anulado").
 *
 * @param {{pedidoId: number|string, numeroFactura: string, redondeoOption: string}} opts
 */
async function buildFactura(opts, log) {
  opts = opts || {};
  const numeroInput = String(opts.numeroFactura == null ? '' : opts.numeroFactura).trim();
  if (!numeroInput) {
    throw new Error('Ingresa el numero de la factura.');
  }
  const redondeoOption = String(opts.redondeoOption || '5');

  const model = await computeModel(opts.pedidoId, log, opts.overrides);
  const { pedido, items, totals } = model;

  if (!items.length) {
    throw new Error('El pedido no tiene items facturables: no hay nada para generar.');
  }

  const cfg = getFacturaConfig();
  const prefijo = typeof cfg.prefijoFactura === 'string' && cfg.prefijoFactura ? cfg.prefijoFactura : '211 A ';
  const numeroCompleto = prefijo + numeroInput;

  const redondeoAplicado = applyRedondeoOption(totals.totalRedondeo, redondeoOption);
  log && log('info',
    `Redondeo: opcion ${redondeoOption} · totalRedondeo=${totals.totalRedondeo} -> aplicado=${redondeoAplicado}.`);

  const updates = items.map((it) => buildUpdate(it, pedido.id));
  const insertFactura = buildInsert(pedido, numeroCompleto, totals, redondeoAplicado);

  let updateEstadoPedido = null;
  if (pedido.estado === 'Anulado') {
    updateEstadoPedido = `UPDATE Pedidos SET Estado = 'Facturado' WHERE Id = ${pedido.id};`;
    log && log('info', 'El pedido esta "Anulado": se incluye el UPDATE de Estado a "Facturado".');
  }

  log && log('success', `SQL generado para la factura "${numeroCompleto}".`);

  return {
    ...model,
    prefijoFactura: prefijo,
    numeroCompleto,
    redondeoOption,
    redondeoAplicado,
    updates,
    insertFactura,
    updateEstadoPedido
  };
}

/* ------------------------------ Historial local de scripts generados ------------------------------ */

/**
 * Trazabilidad puramente local de los scripts YA generados por buildFactura: esta
 * seccion nunca ejecuta nada contra la base, solo guarda un registro de que se generó
 * tal script para tal pedido (util para reconstruir "que se corrio y cuando" ya que el
 * tool en si mismo no modifica produccion). Persistencia: JSON plano en
 * `userData/factura-historial.json`, mismo patron que deudasService.
 */
const MAX_HISTORY = 200;

const historyFilePath = () => path.join(app.getPath('userData'), 'factura-historial.json');

function loadHistory() {
  try {
    const p = historyFilePath();
    if (!fs.existsSync(p)) return [];
    const raw = fs.readFileSync(p, 'utf8');
    if (!raw.trim()) return [];
    const data = JSON.parse(raw);
    return Array.isArray(data) ? data : [];
  } catch (_) {
    return [];
  }
}

function persistHistory(list) {
  const p = historyFilePath();
  const tmp = p + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(list, null, 2), 'utf8');
  fs.renameSync(tmp, p);
}

function getHistory() {
  return loadHistory();
}

function recordHistory(entry) {
  const list = loadHistory();
  list.unshift({ id: Date.now().toString(36) + Math.random().toString(36).slice(2, 8), ts: Date.now(), ...entry });
  if (list.length > MAX_HISTORY) list.length = MAX_HISTORY;
  persistHistory(list);
  return list;
}

function clearHistory() {
  persistHistory([]);
  return [];
}

// Concatena UPDATES + INSERT + (opcional) UPDATE de estado en un solo bloque de texto,
// igual al "Copiar todo el SQL" del wizard. Se usa tanto para guardar en el historial
// como para el boton "Guardar .sql".
function formatFullSql(result) {
  const parts = [];
  // Solo si hubo datos modificados a mano: deja constancia en el script (sin overrides
  // el SQL queda byte a byte igual al de la app original).
  if (result.changes && result.changes.length) {
    parts.push('-- OJO: calculado con datos modificados a mano (no se guardan en Productos/Clientes/ItemPedidos.Cantidad):\n' +
      result.changes.map((c) => '--   ' + c).join('\n'));
  }
  if (result.updates && result.updates.length) parts.push('-- UPDATES:\n' + result.updates.join('\n'));
  if (result.insertFactura) parts.push('-- INSERT FACTURA:\n' + result.insertFactura);
  if (result.updateEstadoPedido) parts.push('-- UPDATE ESTADO PEDIDO:\n' + result.updateEstadoPedido);
  return parts.join('\n\n');
}

/* ------------------------------ Config publica (para el resumen de la vista) ------------------------------ */

function maskConnectionString(cs) {
  if (!cs) return '';
  return String(cs).replace(/(Password|Pwd)\s*=\s*[^;]*/gi, '$1=****');
}

function parseCsField(cs, keys) {
  const s = String(cs || '');
  for (const k of keys) {
    const rx = new RegExp(`(?:^|;)\\s*${k}\\s*=\\s*([^;]*)`, 'i');
    const mm = s.match(rx);
    if (mm) return mm[1].trim();
  }
  return '';
}

function getInfo() {
  const cfg = getFacturaConfig();
  const cs = cfg.connectionString || '';
  return {
    configured: !!cs,
    server: parseCsField(cs, ['Server', 'Data Source']),
    database: parseCsField(cs, ['Database', 'Initial Catalog']),
    prefijoFactura: typeof cfg.prefijoFactura === 'string' && cfg.prefijoFactura ? cfg.prefijoFactura : '211 A ',
    connectionMasked: maskConnectionString(cs),
    requestTimeoutMs: cfg.requestTimeoutMs || 30000
  };
}

async function shutdown() {
  if (pool) {
    try { await pool.close(); } catch (_) { /* ignore */ }
    pool = null;
    poolKey = null;
  }
}

module.exports = {
  // API principal
  getInfo,
  searchPedidos,
  getPedido: computeModel,
  recalc,
  listClientes,
  buildFactura,
  shutdown,
  // Historial local de scripts generados (no toca la base)
  getHistory,
  recordHistory,
  clearHistory,
  formatFullSql,
  // Exportados para tests / reutilizacion
  calcularTodo,
  roundHalfToEven,
  applyRedondeoOption,
  REDONDEO_OPTIONS
};
