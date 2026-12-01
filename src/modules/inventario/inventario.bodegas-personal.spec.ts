import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { InventarioService } from './inventario.service.js';
import { abrirEntorno, type Entorno } from '../../../test/integracion/entorno.js';

/**
 * Integración con la base real: cada bodega, la central incluida, tiene sus coordinadores y asistentes, que se agregan y se quitan
 * desde la propia bodega.
 */
describe('Personal de una bodega (base real)', () => {
  let env: Entorno;
  let svc: InventarioService;
  let regional: { id: string };
  let central: { id: string; regionId: string | null };
  const ids: Record<string, string> = {};

  beforeAll(async () => {
    env = await abrirEntorno();
    svc = Object.create(InventarioService.prototype);
    (svc as any).prisma = env.prisma;

    const otra = await env.region('bod-costa');
    regional = await env.bodega('regional', { regionId: otra.id });
    // Solo puede haber una bodega central: se usa la real y no se modifica.
    central = await env.prisma.bodega.findFirstOrThrow({ where: { tipo: 'CENTRAL' }, select: { id: true, regionId: true } });
    ids.coord = (await env.usuario('coord', 'COORD_BODEGA')).id;
    ids.asistente = (await env.usuario('asistente', 'ASISTENTE_BODEGA', { bodegaId: regional.id, regionId: otra.id })).id;
    ids.lavador = (await env.usuario('lavador', 'LAVADOR')).id;
  });

  afterAll(async () => {
    await env.cerrar();
  });

  it('un asistente puede pasar a la bodega central y toma la región de esa bodega', async () => {
    const r = await svc.asignarPersonalBodega({ bodegaId: central.id, usuarioId: ids.asistente, accion: 'ASIGNAR' });
    expect(r.asistentes.map((p) => p.id)).toEqual([ids.asistente]);
    const u = await env.prisma.user.findUniqueOrThrow({ where: { id: ids.asistente } });
    expect(u).toMatchObject({ bodegaId: central.id, regionId: central.regionId, agenciaId: null });
    // ya no figura en la bodega regional
    expect((await svc.personalBodega(regional.id)).asistentes).toEqual([]);
  });

  it('un coordinador se agrega a cualquier bodega y se puede quitar', async () => {
    const puesto = await svc.asignarPersonalBodega({ bodegaId: regional.id, usuarioId: ids.coord, accion: 'ASIGNAR' });
    expect(puesto.coordinadores.map((p) => p.id)).toEqual([ids.coord]);
    expect(puesto.candidatosCoordinador.some((p) => p.id === ids.coord)).toBe(false);
    const sin = await svc.asignarPersonalBodega({ bodegaId: regional.id, usuarioId: ids.coord, accion: 'QUITAR' });
    expect(sin.coordinadores).toEqual([]);
    expect((await env.prisma.user.findUniqueOrThrow({ where: { id: ids.coord } })).bodegaId).toBeNull();
  });

  it('un asistente no se deja sin bodega y solo se asignan coordinadores o asistentes', async () => {
    await expect(svc.asignarPersonalBodega({ bodegaId: central.id, usuarioId: ids.asistente, accion: 'QUITAR' })).rejects.toThrow(/otra/);
    await expect(svc.asignarPersonalBodega({ bodegaId: central.id, usuarioId: ids.lavador, accion: 'ASIGNAR' })).rejects.toThrow(/coordinadores y asistentes/);
    await expect(svc.asignarPersonalBodega({ bodegaId: 'no-existe', usuarioId: ids.coord, accion: 'ASIGNAR' })).rejects.toThrow(/no encontrada/);
  });
});
