import { describe, expect, it, vi } from 'vitest';
import { ServiciosEspecialesService } from './servicios-especiales.service.js';
import { relevoPendiente, repartirReceta, segundosTrabajados } from './relevo-especial.js';

const COORD = { id: 'coord', name: 'Ana', lastname: 'Vera', regionId: 'r1', role: { namerol: 'COORD_SERVICIOS_ESPECIALES', capacidades: ['funcion.coord_especiales', 'especiales.reasignar'], ambito: 'REGION' } };
const ADMIN = { id: 'admin', name: 'Adm', role: { namerol: 'ADMIN', capacidades: ['funcion.administrador', 'especiales.reasignar'], ambito: 'NACIONAL' } };

const receta = [
  { insumoId: 'i1', insumoNombre: 'Pasta', unidadMedida: 'ml', cantidad: 100, cantidadSugerida: 100 },
  { insumoId: 'i2', insumoNombre: 'Cera', unidadMedida: 'ml', cantidad: 40, cantidadSugerida: 40 },
];

const servicio = (extra: Record<string, unknown> = {}) => ({
  id: 'OT-1',
  codigoSE: 'OT-1',
  estado: 'Pausado',
  version: 3,
  tipoServicio: 'Pulido',
  placa: 'ABC-1',
  regionId: 'r1',
  agenciaId: null,
  operadorId: 'p1',
  operadoresAsignados: [{ operadorId: 'p1' }, { operadorId: 'apoyo' }],
  fechaInicio: new Date('2026-12-10T13:00:00Z'),
  fechaUltimaPausa: new Date('2026-12-10T14:00:00Z'),
  tiempoPausaTotalSeg: 0,
  videoInicialUrl: 'https://s3/inicio.mp4',
  recetaInsumos: receta,
  historialPausas: [{ id: 'c1', fechaInicio: '2026-12-10T14:00:00Z', fechaFin: null, videoPausaUrl: 'https://s3/pausa.mp4' }],
  ...extra,
});

function armar(item: any) {
  const kardex: any[] = [];
  const consumos: any[] = [];
  const cambios: any[] = [];
  const tx: any = {
    $queryRaw: vi.fn(),
    insumo: { findUnique: vi.fn(async ({ where }: any) => ({ id: where.id, nombre: where.id, codigoSKU: where.id, costoUnitarioUSD: 0, stockMinimoAgencia: 0 })) },
    stockUbicacion: {
      findFirst: vi.fn(async () => ({ id: 's' })),
      update: vi.fn(async () => ({ cantidadActual: 500 })),
    },
    kardexMovimiento: {
      findFirst: vi.fn(async () => null),
      create: vi.fn(async ({ data }: any) => {
        const fila = { id: `k${kardex.length + 1}`, ...data };
        kardex.push(fila);
        return fila;
      }),
    },
    consumoServicioEspecial: { create: vi.fn(async ({ data }: any) => consumos.push(data)) },
    servicioEspecial: { updateMany: vi.fn(async (a: any) => (cambios.push(a), { count: 1 })) },
    servicioEspecialOperador: { deleteMany: vi.fn(), createMany: vi.fn(async (a: any) => cambios.push(a)) },
  };
  const prisma: any = {
    $transaction: vi.fn(async (f: any) => f(tx)),
    servicioEspecial: { findFirst: vi.fn(async () => item), findUnique: vi.fn(async () => item), update: vi.fn() },
    user: {
      findMany: vi.fn(async () => [{ id: 'p1', name: 'Juan', lastname: 'Paz', regionId: 'r1' }]),
      findFirst: vi.fn(async () => ({ id: 'p2', name: 'Luis', lastname: 'Mora', regionId: 'r1', agenciaId: null })),
    },
    stockUbicacion: {
      findMany: vi.fn(async () => [
        { insumoId: 'i1', cantidadActual: 500, insumo: { codigoSKU: 'i1', nombre: 'Pasta' } },
        { insumoId: 'i2', cantidadActual: 500, insumo: { codigoSKU: 'i2', nombre: 'Cera' } },
      ]),
    },
    alertaStock: { findFirst: vi.fn(async () => null), create: vi.fn() },
  };
  return { service: new ServiciosEspecialesService(prisma), prisma, tx, kardex, consumos, cambios };
}

const dto = { id: 'OT-1', nuevoOperadorId: 'p2', porcentaje: 50, insumos: [{ insumoId: 'i1', cantidadAnterior: 70 }] };

describe('reparto de la receta en un relevo', () => {
  it('sin cantidad explícita reparte según el avance y lo restante queda para el nuevo', () => {
    const r = repartirReceta(receta, 25, 0);
    expect(r.consumidoAnterior.map((i) => i.cantidad)).toEqual([25, 10]);
    expect(r.recetaRestante.map((i) => i.cantidad)).toEqual([75, 30]);
  });

  it('en un segundo relevo reparte solo lo pendiente desde el avance anterior', () => {
    const r = repartirReceta([{ insumoId: 'i1', cantidad: 50 }], 75, 50);
    expect(r.detalle[0]).toMatchObject({ pendiente: 50, anterior: 25, nuevo: 25 });
  });

  it('no permite que el anterior haya usado más de lo pendiente ni insumos ajenos a la receta', () => {
    expect(() => repartirReceta(receta, 50, 0, [{ insumoId: 'i1', cantidadAnterior: 101 }])).toThrow(/no puede haber usado más/);
    expect(() => repartirReceta(receta, 50, 0, [{ insumoId: 'x', cantidadAnterior: 1 }])).toThrow(/no está en la receta/);
  });

  it('el tiempo trabajado del que sale no incluye las pausas', () => {
    expect(segundosTrabajados(servicio({ tiempoPausaTotalSeg: 600 }))).toBe(3000);
  });
});

describe('relevar al pulidor de un servicio en pausa', () => {
  it('descuenta al anterior lo usado, deja lo restante al nuevo y conserva las evidencias', async () => {
    const t = armar(servicio());
    await t.service.relevar(dto, COORD);

    expect(t.kardex.map((k) => [k.ubicacionId, k.cantidad])).toEqual([['PULIDOR_p1', -70], ['PULIDOR_p1', -20]]);
    const data = t.cambios[0].data;
    expect(data.operadorId).toBe('p2');
    expect(data.recetaInsumos.map((i: any) => i.cantidad)).toEqual([30, 20]);
    expect(data.historialPausas[0].videoPausaUrl).toBe('https://s3/pausa.mp4');
    expect(data.historialPausas[0].relevos[0]).toMatchObject({ porcentaje: 50, anteriorId: 'p1', nuevoId: 'p2', tiempoTrabajadoSeg: 3600, kardexIds: ['k1', 'k2'] });
    expect(data).not.toHaveProperty('estado');
    expect(data).not.toHaveProperty('videoInicialUrl');
    // El anterior sale de los asignados (no se le cuenta el servicio); el apoyo se queda.
    expect(t.cambios[1].data.map((a: any) => a.operadorId)).toEqual(['p2', 'apoyo']);
  });

  it('solo el coordinador de servicios especiales, ni siquiera un administrador', async () => {
    await expect(armar(servicio()).service.relevar(dto, ADMIN)).rejects.toThrow(/Solo el coordinador/);
  });

  it('solo mientras está en pausa', async () => {
    const t = armar(servicio({ estado: 'En Proceso' }));
    await expect(t.service.relevar(dto, COORD)).rejects.toThrow(/está en pausa/);
    expect(t.kardex).toHaveLength(0);
  });

  it('la reasignación corriente no vale para un servicio en pausa', async () => {
    await expect(armar(servicio()).service.reasignar({ id: 'OT-1', operadorId: 'p2' }, COORD)).rejects.toThrow(/Relevar pulidor/);
  });

  it('tras el relevo no se finaliza sin que el nuevo quite la pausa', async () => {
    const item = servicio({ operadorId: 'p2', historialPausas: [{ id: 'c1', fechaFin: null, relevos: [{ anteriorId: 'p1', kardexIds: ['k1'] }] }] });
    expect(relevoPendiente(item)).toBe(true);
    await expect(armar(item).service.completar({ id: 'OT-1' }, { id: 'p2', role: { namerol: 'PULIDOR', capacidades: [] } })).rejects.toThrow(/quitar la pausa/);
  });

  it('al finalizar descuenta al nuevo solo lo restante, aunque ya exista el descuento del anterior', async () => {
    const item = servicio({
      estado: 'Completado',
      operadorId: 'p2',
      recetaInsumos: [{ insumoId: 'i1', cantidad: 30 }, { insumoId: 'i2', cantidad: 0 }],
      historialPausas: [{ id: 'c1', fechaFin: 'x', relevos: [{ anteriorId: 'p1', kardexIds: ['k-anterior'] }] }],
    });
    const t = armar(item);
    await t.service.descontarKitPulidorSiPendiente('OT-1');
    expect(t.tx.kardexMovimiento.findFirst.mock.calls[0][0].where.id).toEqual({ notIn: ['k-anterior'] });
    expect(t.kardex.map((k) => [k.ubicacionId, k.cantidad])).toEqual([['PULIDOR_p2', -30]]);
  });
});
