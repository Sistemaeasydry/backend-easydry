import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { BadRequestException } from '@nestjs/common';
import { TimbradasService } from './timbradas.service.js';
import { HorariosService } from './horarios.service.js';
import { PermisosSalidaService } from './permisos-salida.service.js';
import { abrirEntorno, type Entorno } from '../../../test/integracion/entorno.js';

/**
 * Integración con la base real: salida con permiso dentro de la jornada. Un martes fijo y lejano; el reloj se simula solo en `Date`.
 * Horas de Ecuador (UTC-5): 08:30 = 13:30Z, 12:30 = 17:30Z, 14:00 = 19:00Z, 15:30 = 20:30Z.
 */
const QUITO = { latitud: -0.1807, longitud: -78.4678 };
const DIA = '2031-04-08';
const a = (utc: string) => vi.setSystemTime(new Date(`${DIA}T${utc}:00Z`));
let fotos = 0;

describe('Salida con permiso (base real)', () => {
  let env: Entorno;
  let timbradas: TimbradasService;
  let permisos: PermisosSalidaService;
  const ids: Record<string, string> = {};
  const actores: Record<string, any> = {};
  const storage = { inspectEvidence: vi.fn(async (url: string) => ({ key: url, kind: 'IMAGEN', mimeType: 'image/jpeg', sizeBytes: 1000 })) };
  const marcar = (clave: string) => timbradas.registrar({ fotoUrl: `rrhh/timbradas/${ids[clave]}/2031-04/foto-${++fotos}.jpg`, origen: 'APP', ...QUITO, precisionM: 15 } as never, actores[clave]);
  const dia = (clave: string) => timbradas.mias({ desde: DIA, hasta: DIA }, actores[clave]).then((r) => r.evaluacion[0]);

  beforeAll(async () => {
    env = await abrirEntorno();
    const horarios = new HorariosService(env.prisma as never, env.notificaciones());
    timbradas = new TimbradasService(env.prisma as never, storage as never, env.notificaciones(), horarios);
    permisos = new PermisosSalidaService(env.prisma as never, env.notificaciones(), horarios);
    const region = await env.region('RRHH-PS');
    const agencia = await env.agencia('rrhh-ps-a', { regionId: region.id });
    await env.prisma.agencia.update({ where: { id: agencia.id }, data: { ...QUITO, radioTimbradaM: 100 } });
    for (const [clave, rol, opts] of [
      ['lavador', 'LAVADOR', { agenciaId: agencia.id, regionId: region.id }],
      ['sinEntrada', 'LAVADOR', { agenciaId: agencia.id, regionId: region.id }],
      ['admin', 'ADMIN', {}],
    ] as const) ids[clave] = (await env.usuario(`ps-${clave}`, rol, opts)).id;
    for (const clave of Object.keys(ids)) actores[clave] = await env.actor(ids[clave]);
    for (const clave of ['lavador', 'sinEntrada']) actores[clave].roleDetails = { ...actores[clave].roleDetails, capacidades: ['rrhh.timbrar', 'rrhh.timbrada.obligatoria'] };
    vi.useFakeTimers({ toFake: ['Date'] });
  });

  afterAll(async () => {
    vi.useRealTimers();
    const userId = { in: Object.values(ids) };
    await env.prisma.permisoSalida.deleteMany({ where: { userId } });
    await env.prisma.timbrada.deleteMany({ where: { userId } });
    await env.cerrar();
  });

  afterEach(() => a('13:30'));

  it('no se da permiso a quien aún no marcó su entrada', async () => {
    a('17:30');
    await expect(permisos.otorgar({ userId: ids.sinEntrada, desde: '12:00' }, actores.admin)).rejects.toThrow(/aún no marcó su entrada/);
  });

  it('permiso de entrada: la entrada del día pasa a la hora del permiso y llegar a esa hora no es atraso', async () => {
    a('13:10'); // 08:10, antes de que marque
    await expect(permisos.otorgarEntrada({ userId: ids.sinEntrada, hasta: '07:30' }, actores.admin)).rejects.toThrow(/posterior a su entrada/);
    await permisos.otorgarEntrada({ userId: ids.sinEntrada, hasta: '10:00' }, actores.admin);
    await expect(permisos.otorgarEntrada({ userId: ids.sinEntrada, hasta: '11:00' }, actores.admin)).rejects.toThrow(/Ya tiene un permiso de entrada/);
    a('15:05'); // 10:05
    await marcar('sinEntrada');
    const d = await dia('sinEntrada');
    expect(d.horario?.entrada).toBe('10:00');
    expect(d.puntualidadEntrada).toBe('A_TIEMPO');
    expect(d.observaciones).not.toContain('ATRASO');
    await expect(permisos.otorgarEntrada({ userId: ids.sinEntrada, hasta: '11:00' }, actores.admin)).rejects.toThrow(/ya marcó/);
  });

  it('con permiso sin regreso: las horas cuentan hasta la hora del permiso y no puede timbrar la salida', async () => {
    a('13:30');
    expect(await marcar('lavador')).toMatchObject({ tipo: 'ENTRADA' });
    a('17:30');
    await expect(permisos.otorgar({ userId: ids.lavador, desde: '08:00' }, actores.admin)).rejects.toBeInstanceOf(BadRequestException); // antes de su entrada
    await permisos.otorgar({ userId: ids.lavador, desde: '12:00', motivo: 'Cita médica' }, actores.admin);
    await expect(permisos.otorgar({ userId: ids.lavador, desde: '12:10' }, actores.admin)).rejects.toThrow(/permiso de salida abierto/);

    a('18:00');
    expect(await timbradas.estado(actores.lavador)).toMatchObject({ tipoActual: 'SALIDA', puedeTimbrar: false, motivoBloqueo: expect.stringContaining('con permiso desde las 12:00'), permisosSalida: [expect.objectContaining({ desde: '12:00', hasta: null })] });
    await expect(marcar('lavador')).rejects.toMatchObject({ response: { codigo: 'PERMISO_ABIERTO' } });
    // 08:30 a 12:00 = 3 h 30 min, y el día no sale «Incompleto»
    expect(await dia('lavador')).toMatchObject({ estado: 'ATRASO', observaciones: ['ATRASO', 'CON_PERMISO'], horasReales: 3.5, permisos: [expect.objectContaining({ desde: '12:00', hasta: null })] });
  });

  it('con regreso: se descuenta el tiempo fuera y debe timbrar su salida', async () => {
    a('19:00'); // 14:00
    const { id } = (await env.prisma.permisoSalida.findFirstOrThrow({ where: { userId: ids.lavador, anuladoEn: null } }));
    await expect(permisos.regreso({ id, hasta: '11:00' }, actores.admin)).rejects.toThrow(/posterior a la salida/);
    await expect(permisos.regreso({ id, hasta: '15:00' }, actores.admin)).rejects.toThrow(/futura/);
    await permisos.regreso({ id, hasta: '13:30' }, actores.admin);
    await expect(permisos.regreso({ id, hasta: '13:40' }, actores.admin)).rejects.toThrow(/ya tiene su regreso/);

    expect(await timbradas.estado(actores.lavador)).toMatchObject({ tipoActual: 'SALIDA', puedeTimbrar: true });
    expect(await dia('lavador')).toMatchObject({ estado: 'EN_CURSO' });
    a('20:30'); // 15:30
    expect(await marcar('lavador')).toMatchObject({ tipo: 'SALIDA' });
    // 08:30 a 15:30 = 7 h, menos lo que cubren juntos el permiso (12:00 a 13:30) y el almuerzo (13:00 a 14:00): de 12:00 a 14:00 = 2 h → 5 h
    expect(await dia('lavador')).toMatchObject({ horasReales: 5, minutosPermiso: 90, permisos: [{ id, desde: '12:00', hasta: '13:30' }] });
  });

  it('un permiso se anula: vuelve a contar el tiempo, y ya con la salida marcada no se da otro', async () => {
    a('20:30');
    await expect(permisos.otorgar({ userId: ids.lavador, desde: '15:00' }, actores.admin)).rejects.toThrow(/ya marcó su salida/);
    const { id } = await env.prisma.permisoSalida.findFirstOrThrow({ where: { userId: ids.lavador, anuladoEn: null } });
    await permisos.anular({ id }, actores.admin);
    await expect(permisos.anular({ id }, actores.admin)).rejects.toThrow(/no existe/);
    // sin permiso solo queda el almuerzo: 7 h menos 1 h
    expect(await dia('lavador')).toMatchObject({ horasReales: 6, minutosPermiso: null, permisos: [] });
  });
});
