import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ServiciosEspecialesService } from './servicios-especiales.service.js';
import { DecisionesService } from '../../common/permisos/decisiones.service.js';
import { abrirEntorno, type Entorno } from '../../../test/integracion/entorno.js';

/**
 * Integración con la base real: una OT de servicios especiales puede tener varios servicios (una fila por servicio),
 * igual que en servicios generales. Las filas extra llevan el código de la primera más «-S2», «-S3»…
 */
describe('ServiciosEspecialesService — varios servicios en la misma OT (base real)', () => {
  let env: Entorno;
  let service: ServiciosEspecialesService;
  let a1: any;
  let pulidor: any;
  let insumo: any;
  let coordinador: any;
  let n = 0;

  const dto = (extra: Record<string, unknown> = {}) =>
    ({
      ordenTrabajoOT: `${env.marca}-ot-multi-${++n}`,
      tipoServicio: 'x',
      operadorId: pulidor.id,
      agenciaId: a1.id,
      vehiculoInfo: { placa: 'MUL-1001' },
      recetaInsumos: [{ insumoId: insumo.id, cantidad: 0 }],
      ...extra,
    }) as any;
  const filas = async (ot: string) => {
    const lista = await env.prisma.servicioEspecial.findMany({ where: { ordenTrabajoOT: ot.toUpperCase() }, orderBy: { codigoSE: 'asc' } });
    lista.forEach((f) => env.rastrear('ServicioEspecial', f.id));
    return lista;
  };

  beforeAll(async () => {
    env = await abrirEntorno();
    service = new ServiciosEspecialesService(env.prisma as never, new DecisionesService(env.prisma as never));
    const region = await env.region('R1');
    a1 = await env.agencia('A1', { regionId: region.id });
    await env.prisma.agencia.update({ where: { id: a1.id }, data: { tieneServiciosEspeciales: true } });
    pulidor = await env.usuario('pulidor', 'PULIDOR', { regionId: region.id });
    coordinador = await env.actor((await env.usuario('coord', 'COORD_SERVICIOS_ESPECIALES', { regionId: region.id })).id);
    insumo = await env.insumo('KIT');
    await env.stock({ insumoId: insumo.id, tipoUbicacion: 'PULIDOR_MOVIL', pulidorId: pulidor.id, cantidad: 50 });
  });

  afterAll(async () => {
    await env.cerrar();
  });

  /** Servicio especial con receta (la creación exige una) que usa el insumo del kit del pulidor. */
  const conReceta = async (codigo: string) => {
    const c = await env.catalogo(codigo, { categoria: 'ESPECIAL', precio: 10 });
    const ins = await env.prisma.insumo.findUniqueOrThrow({ where: { id: insumo.id }, select: { unidadMedidaId: true } });
    await env.prisma.recetaInsumo.create({ data: { catalogoServicioId: c.id, insumoId: insumo.id, cantidadUsada: 1, unidadConsumoId: ins.unidadMedidaId } });
    return c;
  };
  const catalogo = async (codigo: string) => {
    const c = await conReceta(codigo);
    await env.precios(a1.id, [c.id]);
    return c;
  };

  it('con servicioCatalogoIds crea una fila por servicio en la misma OT', async () => {
    const [c1, c2, c3] = [await catalogo('MULTI-A'), await catalogo('MULTI-B'), await catalogo('MULTI-C')];
    const d = dto({ servicioCatalogoIds: [c1.id, c2.id, c3.id] });
    const creados = await service.createMultiple(d, coordinador.id, coordinador);
    expect(creados).toHaveLength(3);
    const lista = await filas(d.ordenTrabajoOT);
    expect(lista.map((f) => f.codigoSE).sort()).toEqual([d.ordenTrabajoOT.toUpperCase(), `${d.ordenTrabajoOT.toUpperCase()}-S2`, `${d.ordenTrabajoOT.toUpperCase()}-S3`]);
    expect(lista.map((f) => f.servicioCatalogoId).sort()).toEqual([c1.id, c2.id, c3.id].sort());
    expect(new Set(lista.map((f) => f.operadorId))).toEqual(new Set([pulidor.id]));
  });

  it('agregar después otro servicio a la misma OT suma una fila más', async () => {
    const [c1, c2] = [await catalogo('MULTI-D'), await catalogo('MULTI-E')];
    const d = dto({ servicioCatalogoId: c1.id, tipoServicio: c1.nombre });
    await service.create(d, coordinador.id, coordinador);
    await service.create({ ...d, servicioCatalogoId: c2.id, tipoServicio: c2.nombre }, coordinador.id, coordinador);
    expect(await filas(d.ordenTrabajoOT)).toHaveLength(2);
  });

  it('repetir el mismo servicio en la OT se rechaza', async () => {
    const c = await catalogo('MULTI-F');
    const d = dto({ servicioCatalogoId: c.id, tipoServicio: c.nombre });
    await service.create(d, coordinador.id, coordinador);
    await expect(service.create(d, coordinador.id, coordinador)).rejects.toThrow(/ya está registrado en la OT/);
    expect(await filas(d.ordenTrabajoOT)).toHaveLength(1);
  });

  it('una OT de otro vehículo no admite el servicio', async () => {
    const [c1, c2] = [await catalogo('MULTI-G'), await catalogo('MULTI-H')];
    const d = dto({ servicioCatalogoId: c1.id, tipoServicio: c1.nombre });
    await service.create(d, coordinador.id, coordinador);
    await expect(
      service.create({ ...d, servicioCatalogoId: c2.id, tipoServicio: c2.nombre, vehiculoInfo: { placa: 'OTR-2002' } }, coordinador.id, coordinador),
    ).rejects.toThrow(/mismo vehículo/);
  });

  it('si un servicio falla (sin precio en la agencia), no queda ninguna fila de la OT', async () => {
    const bueno = await catalogo('MULTI-I');
    const sinPrecio = await conReceta('MULTI-J');
    const d = dto({ servicioCatalogoIds: [bueno.id, sinPrecio.id] });
    await expect(service.createMultiple(d, coordinador.id, coordinador)).rejects.toThrow(/no tiene precio en esta agencia/);
    expect(await filas(d.ordenTrabajoOT)).toHaveLength(0);
  });
});
