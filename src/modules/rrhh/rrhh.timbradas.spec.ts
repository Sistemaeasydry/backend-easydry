import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { BadRequestException } from '@nestjs/common';
import { TimbradasService } from './timbradas.service.js';
import { HorariosService } from './horarios.service.js';
import { abrirEntorno, type Entorno } from '../../../test/integracion/entorno.js';

/**
 * Integración con la base real: timbradas. El almacenamiento es un doble (la prueba no sube nada al bucket) que aplica la misma
 * regla de carpeta que el real: la foto debe estar en `rrhh/timbradas/<usuario>/`.
 * El reloj se simula solo en `Date`, porque la hora de la marca la pone el servidor.
 */
const QUITO = { latitud: -0.1807, longitud: -78.4678 };
const M = 1 / 111_320;
const aMetros = (m: number) => ({ latitud: QUITO.latitud + m * M, longitud: QUITO.longitud });
/** 08:30 y 15:30 en Ecuador (UTC-5), un lunes fijo y lejano. Con el horario por defecto (08:00 a 17:00) y la ventana de 2 h, ambas hacen marca (la salida se marca de 15:00 a 19:00). */
const OCHO_Y_MEDIA = new Date('2031-03-10T13:30:00Z');
const TRES_Y_MEDIA = new Date('2031-03-10T20:30:00Z');
let fotos = 0;

describe('TimbradasService (base real)', () => {
  let env: Entorno;
  let service: TimbradasService;
  const ids: Record<string, string> = {};
  const actores: Record<string, any> = {};
  const marcas: Record<string, any> = {};
  let agencia: { id: string; nombre: string };
  let agenciaSinUbicacion: { id: string };
  let otraAgencia: { id: string };
  let bodega: { id: string; nombre: string };
  const storage = {
    inspectEvidence: vi.fn(async (url: string, opts?: { prefix: string }) => {
      if (opts && !url.startsWith(opts.prefix)) throw new BadRequestException('La evidencia no pertenece a la carpeta de esta máquina.');
      return { key: url, kind: 'IMAGEN', mimeType: 'image/jpeg', sizeBytes: 1000 };
    }),
  };

  /** Una foto nueva de cámara de esta persona (clave única). */
  const foto = (clave: string) => `rrhh/timbradas/${ids[clave]}/2031-03/foto-${++fotos}.jpg`;
  const marcar = (clave: string, extra: Record<string, unknown> = {}) =>
    service.registrar({ fotoUrl: foto(clave), origen: 'APP', ...aMetros(20), precisionM: 15, ...extra } as never, actores[clave]);
  const a = (hora: Date) => vi.setSystemTime(hora);

  beforeAll(async () => {
    env = await abrirEntorno();
    service = new TimbradasService(env.prisma as never, storage as never, env.notificaciones(), new HorariosService(env.prisma as never, env.notificaciones()));

    const region = await env.region('RRHH');
    agencia = await env.agencia('rrhh-a', { regionId: region.id });
    agenciaSinUbicacion = await env.agencia('rrhh-sin', { regionId: region.id });
    otraAgencia = await env.agencia('rrhh-otra');
    bodega = await env.bodega('rrhh-b', { regionId: region.id });
    await env.prisma.agencia.update({ where: { id: agencia.id }, data: { ...QUITO, radioTimbradaM: 100 } });
    await env.prisma.bodega.update({ where: { id: bodega.id }, data: { latitud: QUITO.latitud - 0.1, longitud: QUITO.longitud, radioTimbradaM: 80 } });

    const crear = async (clave: string, rol: string, opts: Record<string, unknown> = {}) => {
      ids[clave] = (await env.usuario(clave, rol, opts)).id;
    };
    await crear('lavador', 'LAVADOR', { agenciaId: agencia.id, regionId: region.id });
    await crear('lavador2', 'LAVADOR', { agenciaId: agencia.id, regionId: region.id });
    await crear('lavadorSinUb', 'LAVADOR', { agenciaId: agenciaSinUbicacion.id, regionId: region.id });
    await crear('lavadorOtra', 'LAVADOR', { agenciaId: otraAgencia.id });
    await crear('lavadorSinAgencia', 'LAVADOR');
    await crear('asistente', 'ASISTENTE_BODEGA', { bodegaId: bodega.id, regionId: region.id });
    await crear('tecnico', 'TECNICO', { regionId: region.id });
    await crear('lider', 'LIDER', { agenciaId: agencia.id, regionId: region.id });
    await crear('supervisor', 'SUPERVISOR', { regionId: region.id });
    await crear('coordBodega', 'COORD_BODEGA', { bodegaId: bodega.id });
    await crear('coordMant', 'COORD_MANTENIMIENTO', { regionId: region.id });
    await crear('coordEsp', 'COORD_SERVICIOS_ESPECIALES', { regionId: region.id });
    await crear('pulidor', 'PULIDOR', { agenciaId: agencia.id, regionId: region.id });
    await crear('admin', 'ADMIN');
    await crear('superAdmin', 'SUPER_ADMIN');
    await crear('aprobador', 'APROBADOR', { agenciaId: agencia.id, regionId: region.id });
    for (const clave of Object.keys(ids)) actores[clave] = await env.actor(ids[clave]);
    // Las casillas de timbrada las trae el rol: la base local aún no las tiene, así que se fijan aquí. El APROBADOR timbra sin obligación.
    for (const clave of Object.keys(actores)) {
      if (clave === 'admin' || clave === 'superAdmin') continue; // conservan las capacidades de su rol en la base (timbrada voluntaria)
      const voluntaria = clave === 'aprobador';
      actores[clave].roleDetails = { ...actores[clave].roleDetails, capacidades: voluntaria ? ['rrhh.timbrar'] : ['rrhh.timbrar', 'rrhh.timbrada.obligatoria'] };
    }
    vi.useFakeTimers({ toFake: ['Date'] });
  });

  afterAll(async () => {
    vi.useRealTimers();
    await env.prisma.timbrada.deleteMany({ where: { userId: { in: Object.values(ids) } } });
    await env.prisma.horarioPersona.deleteMany({ where: { userId: { in: Object.values(ids) } } });
    await env.cerrar();
  });

  afterEach(() => a(OCHO_Y_MEDIA));

  it('la entrada de las 08:30 dentro del radio queda verificada con su distancia', async () => {
    a(OCHO_Y_MEDIA);
    const r = await marcar('lavador');
    marcas.entrada = r;
    expect(r).toMatchObject({ tipo: 'ENTRADA', verificacion: 'VERIFICADA', radioM: 100, sitio: { tipo: 'AGENCIA', nombre: agencia.nombre } });
    expect(r.distanciaM).toBeGreaterThan(19);
    expect(r.distanciaM).toBeLessThan(21);
    const fila = await env.prisma.timbrada.findUniqueOrThrow({ where: { id: r.id } });
    expect(fila).toMatchObject({ userId: ids.lavador, origen: 'APP', agenciaId: agencia.id, bodegaId: null, precisionM: 15 });
    expect(fila.fechaDia.toISOString().slice(0, 10)).toBe('2031-03-10');
    expect(fila.marcadaEn.toISOString()).toBe(OCHO_Y_MEDIA.toISOString());
  });

  it('la segunda marca del día es la Salida y no hay una tercera', async () => {
    a(TRES_Y_MEDIA);
    const r = await marcar('lavador');
    expect(r.tipo).toBe('SALIDA');
    await expect(marcar('lavador')).rejects.toThrow('Ya registraste tu entrada y tu salida de hoy.');
    const dia = await env.prisma.timbrada.findMany({ where: { userId: ids.lavador }, orderBy: { marcadaEn: 'asc' } });
    expect(dia.map((t) => t.tipo)).toEqual(['ENTRADA', 'SALIDA']);
  });

  it('al pasar la medianoche de Ecuador empieza un día nuevo', async () => {
    a(new Date('2031-03-11T13:30:00Z'));
    const r = await marcar('lavador');
    expect(r.tipo).toBe('ENTRADA');
    const fila = await env.prisma.timbrada.findUniqueOrThrow({ where: { id: r.id } });
    expect(fila.fechaDia.toISOString().slice(0, 10)).toBe('2031-03-11');
  });

  it('lejos del radio se rechaza con la distancia y no queda registrada', async () => {
    a(OCHO_Y_MEDIA);
    await expect(marcar('lavador2', aMetros(300))).rejects.toMatchObject({ response: { codigo: 'LEJOS', message: expect.stringMatching(/Estás a 300 m de .* 100 m o menos/) } });
    expect(await env.prisma.timbrada.count({ where: { userId: ids.lavador2 } })).toBe(0);
  });

  it('una lectura de GPS demasiado vaga se rechaza aunque esté cerca', async () => {
    await expect(marcar('lavador2', { precisionM: 250 })).rejects.toMatchObject({ response: { codigo: 'PRECISION' } });
    await expect(marcar('lavador2', { precisionM: undefined })).rejects.toMatchObject({ response: { codigo: 'PRECISION' } });
    expect(await env.prisma.timbrada.count({ where: { userId: ids.lavador2 } })).toBe(0);
  });

  it('sin ubicación se rechaza para quien debe validarla', async () => {
    await expect(marcar('lavador2', { latitud: undefined, longitud: undefined })).rejects.toMatchObject({ response: { codigo: 'FALTA_UBICACION' } });
  });

  it('la misma foto no sirve para dos marcas', async () => {
    const compartida = foto('lavador2');
    await service.registrar({ fotoUrl: compartida, origen: 'WEB', ...aMetros(10), precisionM: 20 } as never, actores.lavador2);
    a(TRES_Y_MEDIA);
    await expect(service.registrar({ fotoUrl: compartida, origen: 'WEB', ...aMetros(10), precisionM: 20 } as never, actores.lavador2)).rejects.toThrow(/ya se usó/);
  });

  it('la foto debe ser de la carpeta de quien timbra', async () => {
    a(OCHO_Y_MEDIA);
    await expect(
      service.registrar({ fotoUrl: `rrhh/timbradas/${ids.lavador}/2031-03/ajena.jpg`, origen: 'APP', ...aMetros(10), precisionM: 10 } as never, actores.lavadorSinUb),
    ).rejects.toThrow();
  });

  it('una evidencia que no es imagen no sirve como foto', async () => {
    storage.inspectEvidence.mockResolvedValueOnce({ key: 'x', kind: 'VIDEO', mimeType: 'video/mp4', sizeBytes: 10 } as never);
    await expect(service.registrar({ fotoUrl: `rrhh/timbradas/${ids.lavadorSinUb}/x.mp4`, origen: 'APP' } as never, actores.lavadorSinUb)).rejects.toThrow('debe ser una foto');
  });

  it('con la agencia fija sin ubicación, igual timbra en otra agencia con ubicación de su región', async () => {
    a(OCHO_Y_MEDIA);
    const r = await marcar('lavadorSinUb');
    expect(r).toMatchObject({ verificacion: 'VERIFICADA', sitio: { tipo: 'AGENCIA', nombre: agencia.nombre } });
  });

  it('el personal de agencia (lavador, líder…) timbra en cualquier agencia con ubicación de su región, no solo en la suya', async () => {
    a(OCHO_Y_MEDIA);
    // la agencia fija del líder y la del lavadorSinUb son distintas: aquí marca en la que tiene ubicación de su misma región
    const r = await marcar('lavadorSinUb');
    expect(r.sitio.nombre).toBe(agencia.nombre);
    expect(r.sitio.nombre).not.toBe('rrhh-sin');
  });

  it('con agencia fija pero sin región, vale su propia agencia aunque no tenga región', async () => {
    a(OCHO_Y_MEDIA);
    const enOtra = { latitud: QUITO.latitud + 0.3, longitud: QUITO.longitud };
    await env.prisma.agencia.update({ where: { id: otraAgencia.id }, data: { ...enOtra, radioTimbradaM: 100 } });
    try {
      const r = await marcar('lavadorOtra', { ...enOtra, precisionM: 10 });
      expect(r).toMatchObject({ verificacion: 'VERIFICADA', sitio: { tipo: 'AGENCIA' } });
    } finally {
      await env.prisma.agencia.update({ where: { id: otraAgencia.id }, data: { latitud: null, longitud: null } });
    }
  });

  it('el personal de bodega (administración) timba en su bodega y también en cualquier agencia con ubicación', async () => {
    a(OCHO_Y_MEDIA);
    const enBodega = { latitud: QUITO.latitud - 0.1, longitud: QUITO.longitud };
    const r = await marcar('asistente', { ...enBodega, precisionM: 10 });
    expect(r).toMatchObject({ verificacion: 'VERIFICADA', radioM: 100, sitio: { tipo: 'BODEGA', nombre: bodega.nombre } });
    const fila = await env.prisma.timbrada.findUniqueOrThrow({ where: { id: r.id } });
    expect(fila).toMatchObject({ bodegaId: bodega.id, agenciaId: null });
    // al ser de administración, en una agencia con ubicación también vale
    a(TRES_Y_MEDIA);
    const enAgencia = await marcar('asistente', { ...QUITO, precisionM: 10 });
    expect(enAgencia).toMatchObject({ tipo: 'SALIDA', sitio: { tipo: 'AGENCIA' } });
    // y lejos de todos los sitios no vale
    a(new Date('2031-03-11T20:30:00Z'));
    await expect(marcar('asistente', { latitud: QUITO.latitud + 1, longitud: QUITO.longitud, precisionM: 10 })).rejects.toMatchObject({ response: { codigo: 'LEJOS' } });
  });

  it('quien no tiene agencia asignada no puede timbrar', async () => {
    a(OCHO_Y_MEDIA);
    await expect(marcar('lavadorSinAgencia')).rejects.toMatchObject({ response: { codigo: 'SIN_REFERENCIA', message: expect.stringContaining('no se puede validar tu timbrada') } });
    expect(await env.prisma.timbrada.count({ where: { userId: ids.lavadorSinAgencia } })).toBe(0);
  });

  it('los demás roles timbran dentro del radio de cualquier agencia con ubicación, aunque no sea la suya', async () => {
    a(OCHO_Y_MEDIA);
    const r = await service.registrar({ fotoUrl: foto('tecnico'), origen: 'WEB', ...aMetros(80), precisionM: 20 } as never, actores.tecnico);
    expect(r).toMatchObject({ verificacion: 'VERIFICADA', radioM: 100, sitio: { tipo: 'AGENCIA' } });
    const fila = await env.prisma.timbrada.findUniqueOrThrow({ where: { id: r.id } });
    expect(fila.agenciaId).not.toBeNull();
    expect(fila.bodegaId).toBeNull();
    // lejos de toda agencia, sin ubicación o con GPS vago, no vale
    a(TRES_Y_MEDIA);
    await expect(service.registrar({ fotoUrl: foto('tecnico'), origen: 'WEB', latitud: 10, longitud: 20, precisionM: 20 } as never, actores.tecnico)).rejects.toMatchObject({ response: { codigo: 'LEJOS' } });
    await expect(service.registrar({ fotoUrl: foto('tecnico'), origen: 'WEB' } as never, actores.tecnico)).rejects.toMatchObject({ response: { codigo: 'FALTA_UBICACION' } });
    await expect(marcar('supervisor', { precisionM: 5000 })).rejects.toMatchObject({ response: { codigo: 'PRECISION' } });
  });

  it('el líder, el backup y el auxiliar se validan en su agencia, no en otra', async () => {
    a(OCHO_Y_MEDIA);
    const enOtraAgencia = { latitud: QUITO.latitud + 0.5, longitud: QUITO.longitud };
    await env.prisma.agencia.update({ where: { id: otraAgencia.id }, data: { ...enOtraAgencia } });
    try {
      await expect(marcar('lider', { ...enOtraAgencia, precisionM: 10 })).rejects.toMatchObject({ response: { codigo: 'LEJOS' } });
      // el supervisor, en cambio, vale en cualquier agencia
      expect(await marcar('supervisor', { ...enOtraAgencia, precisionM: 10 })).toMatchObject({ verificacion: 'VERIFICADA' });
    } finally {
      await env.prisma.agencia.update({ where: { id: otraAgencia.id }, data: { latitud: null, longitud: null } });
    }
  });

  it('El APROBADOR timbra sin obligación: sin ventana, la primera marca es Entrada y la segunda Salida', async () => {
    a(new Date('2031-03-12T16:30:00Z')); // 11:30: fuera de toda ventana, pero para quien no está obligado no hay ventana
    const estado = await service.estado(actores.aprobador);
    expect(estado).toMatchObject({ obligatoria: false, ventanas: null, tipoActual: 'ENTRADA', puedeTimbrar: true });
    expect(await marcar('aprobador')).toMatchObject({ tipo: 'ENTRADA', verificacion: 'VERIFICADA' });
    a(new Date('2031-03-12T20:30:00Z'));
    expect(await marcar('aprobador')).toMatchObject({ tipo: 'SALIDA' });
    await expect(marcar('aprobador')).rejects.toThrow('Ya registraste tu entrada y tu salida de hoy.');
    expect(await service.estado(actores.lavador)).toMatchObject({ obligatoria: true });
    // Su día queda «Registrado»: solo la hora de las marcas y los minutos respecto a su horario, sin atraso ni alertas.
    const mias = await service.mias({ desde: '2031-03-12', hasta: '2031-03-12' }, actores.aprobador);
    expect(mias.evaluacion).toEqual([expect.objectContaining({ dia: '2031-03-12', estado: 'REGISTRADO', entradaReal: '11:30', salidaReal: '15:30', minutosEntrada: 210 })]);
    // Sin marcas, el día aparece como «No obligatorio timbrar» (ya pasó: el reloj de la prueba avanza un día).
    a(new Date('2031-03-14T16:30:00Z'));
    const sinMarcas = await service.mias({ desde: '2031-03-13', hasta: '2031-03-13' }, actores.aprobador);
    expect(sinMarcas.evaluacion).toEqual([expect.objectContaining({ dia: '2031-03-13', estado: 'NO_OBLIGATORIO' })]);
  });

  it('estado: la hora del servidor, lo marcado hoy y si hay que mandar ubicación', async () => {
    a(TRES_Y_MEDIA);
    const conUbicacion = await service.estado(actores.lavador);
    // el lavador ya marcó su entrada y su salida: hoy no le queda otra marca
    expect(conUbicacion).toMatchObject({ dia: '2031-03-10', tipoActual: null, puedeTimbrar: false, exigeUbicacion: true, precisionMaxM: 120, toleranciaMin: 10, ventanaMin: 120, horario: { trabaja: true, entrada: '08:00', salida: '17:00' } });
    expect(conUbicacion.ventanas).toEqual({ entrada: { desde: '00:00', hasta: '23:59' }, salida: { desde: '00:00', hasta: '23:59' } });
    expect(await service.estado(actores.lavador2)).toMatchObject({ tipoActual: 'SALIDA', puedeTimbrar: true });
    expect(conUbicacion.marcasHoy.map((m) => m.tipo)).toEqual(['ENTRADA', 'SALIDA']);
    expect(conUbicacion.sitios).toEqual([]);
    expect(conUbicacion.modo).toBe('CUALQUIER_AGENCIA');
    expect(await service.estado(actores.asistente)).toMatchObject({ modo: 'CUALQUIER_AGENCIA', exigeUbicacion: true });
    expect(await service.estado(actores.tecnico, 'WEB')).toMatchObject({ modo: 'CUALQUIER_AGENCIA', exigeUbicacion: true, radioM: 100, sitios: [] });
    // sin una agencia o bodega con ubicación contra la cual validar, hoy no puede timbrar
    expect(await service.estado(actores.lavadorSinAgencia)).toMatchObject({ puedeTimbrar: false, motivoBloqueo: expect.stringContaining('no se puede validar tu timbrada') });
  });

  it('mias devuelve solo mis marcas', async () => {
    const r = await service.mias({ desde: '2031-03-01', hasta: '2031-03-31' }, actores.lavador);
    expect(r.filas.length).toBe(3);
    expect(new Set(r.filas.map((f) => f.userId))).toEqual(new Set([ids.lavador]));
    expect(r.filas.every((f) => f.sitio?.nombre === agencia.nombre)).toBe(true);
  });

  it('un rango de más de 93 días o invertido se rechaza', async () => {
    await expect(service.mias({ desde: '2031-01-01', hasta: '2031-06-30' }, actores.lavador)).rejects.toThrow(/93 días/);
    await expect(service.mias({ desde: '2031-03-10', hasta: '2031-03-01' }, actores.lavador)).rejects.toThrow(/inicial/);
  });

  it('equipo: el líder ve solo su agencia; el supervisor, su región; el administrador, todo', async () => {
    const rango = { desde: '2031-03-01', hasta: '2031-03-31' };
    const lider = await service.equipo(rango, actores.lider);
    const idsLider = new Set(lider.filas.map((f) => f.userId));
    expect(idsLider.has(ids.lavador)).toBe(true);
    expect(idsLider.has(ids.lavadorSinUb)).toBe(false); // otra agencia de la misma región
    expect(idsLider.has(ids.lavadorOtra)).toBe(false);

    const sup = await service.equipo(rango, actores.supervisor);
    const idsSup = new Set(sup.filas.map((f) => f.userId));
    expect(idsSup.has(ids.lavador)).toBe(true);
    // el lavador de la otra agencia de su región no pudo timbrar (sin ubicación), pero sí es de su alcance
    expect(sup.personas.map((p) => p.id)).toContain(ids.lavadorSinUb);
    // el regional ve solo a los de las agencias (lavadores, líderes, backups, auxiliares), no al personal de bodega ni de mantenimiento
    expect(sup.personas.map((p) => p.id)).not.toContain(ids.asistente);
    expect(sup.personas.map((p) => p.id)).not.toContain(ids.tecnico);
    expect(sup.personas.map((p) => p.id)).not.toContain(ids.pulidor);

    await marcar('lavadorOtra', { ...QUITO }).catch(() => undefined); // otra agencia sin ubicación: no se puede timbrar
    const admin = await service.equipo(rango, actores.admin);
    expect(admin.personas.length).toBeGreaterThan(sup.personas.length);
    const soloUno = await service.equipo({ ...rango, userId: ids.lavador }, actores.admin);
    expect(new Set(soloUno.filas.map((f) => f.userId))).toEqual(new Set([ids.lavador]));
  });

  it('equipo: una persona inactiva no sale en la lista ni en la evaluación', async () => {
    const rango = { desde: '2031-03-01', hasta: '2031-03-31' };
    await env.prisma.user.update({ where: { id: ids.lavadorSinUb }, data: { estado: 0 } });
    try {
      const r = await service.equipo(rango, actores.admin);
      expect(r.personas.map((p) => p.id)).not.toContain(ids.lavadorSinUb);
      expect(r.evaluacion.map((e: any) => e.userId ?? e.id)).not.toContain(ids.lavadorSinUb);
      expect(r.personas.map((p) => p.id)).toContain(ids.lavador);
    } finally {
      await env.prisma.user.update({ where: { id: ids.lavadorSinUb }, data: { estado: 1 } });
    }
  });

  it('equipo: cada coordinación ve solo a su gente y a sí misma, no a todo el personal', async () => {
    const rango = { desde: '2031-03-01', hasta: '2031-03-31' };
    const de = async (clave: string) => new Set((await service.equipo(rango, actores[clave])).personas.map((p) => p.id));

    const bodegaEq = await de('coordBodega');
    expect(bodegaEq).toEqual(new Set([ids.coordBodega, ids.asistente]));

    const mantEq = await de('coordMant');
    expect(mantEq).toEqual(new Set([ids.coordMant, ids.tecnico]));

    const espEq = await de('coordEsp');
    expect(espEq).toEqual(new Set([ids.coordEsp, ids.pulidor]));

    const supEq = await de('supervisor');
    expect(supEq.has(ids.supervisor)).toBe(true);
    expect(supEq.has(ids.lider)).toBe(true);
    expect(supEq.has(ids.lavador)).toBe(true);
    expect(supEq.has(ids.coordBodega)).toBe(false);
  });

  it('se timbra a cualquier hora: la primera es la entrada y la segunda la salida, aunque las dos sean antes del mediodía', async () => {
    try {
      a(new Date('2031-03-10T11:30:00Z')); // 06:30, antes de las 08:00 de su horario
      expect(await marcar('lider')).toMatchObject({ tipo: 'ENTRADA', alerta: 'Timbraste antes de tu hora de entrada (08:00): 90 min antes.' });
      a(new Date('2031-03-10T16:30:00Z')); // 11:30
      expect(await marcar('lider')).toMatchObject({ tipo: 'SALIDA', alerta: null });
      await expect(marcar('lider')).rejects.toMatchObject({ response: { codigo: 'YA_REGISTRADA' } });
      const r = await service.mias({ desde: '2031-03-10', hasta: '2031-03-10' }, actores.lider);
      // El tiempo se cuenta desde la hora real de cada marca.
      expect(r.evaluacion).toEqual([expect.objectContaining({ puntualidadEntrada: 'MUY_ANTES', puntualidadSalida: 'MUY_ANTES', horasReales: 5 })]);
    } finally {
      await env.prisma.timbrada.deleteMany({ where: { userId: ids.lider } });
    }
  });

  it('una primera marca por la tarde es la entrada, sin alerta de hora temprana', async () => {
    try {
      a(TRES_Y_MEDIA);
      expect(await marcar('lider')).toMatchObject({ tipo: 'ENTRADA', alerta: null });
    } finally {
      await env.prisma.timbrada.deleteMany({ where: { userId: ids.lider } });
    }
  });

  it('en un día libre también se puede timbrar', async () => {
    const dias = Array.from({ length: 7 }, (_, i) => ({ trabaja: i !== 0, entrada: '08:00', salida: '15:00' })); // lunes libre
    const version = await env.prisma.horarioPersona.create({ data: { userId: ids.lider, vigenteDesde: new Date('2031-03-01T00:00:00Z'), dias, motivo: 'prueba', actorId: ids.admin } });
    try {
      a(OCHO_Y_MEDIA);
      expect(await service.estado(actores.lider)).toMatchObject({ puedeTimbrar: true, tipoActual: 'ENTRADA', horario: { trabaja: false } });
      expect(await marcar('lider')).toMatchObject({ tipo: 'ENTRADA', alerta: null });
    } finally {
      await env.prisma.timbrada.deleteMany({ where: { userId: ids.lider } });
      await env.prisma.horarioPersona.delete({ where: { id: version.id } });
    }
  });


  it('la evaluación del día compara las marcas con el horario: atraso, salida anticipada y las dos cifras de horas', async () => {
    a(TRES_Y_MEDIA);
    const r = await service.mias({ desde: '2031-03-09', hasta: '2031-03-10' }, actores.lavador);
    expect(r.evaluacion.map((e) => [e.dia, e.estado])).toEqual([['2031-03-09', 'SIN_MARCA'], ['2031-03-10', 'ATRASO']]);
    expect(r.evaluacion[1]).toMatchObject({ observaciones: ['ATRASO', 'SALIDA_ANTICIPADA'], entradaReal: '08:30', salidaReal: '15:30', minutosEntrada: 30, minutosSalida: -90, horasReales: 6, horasDentroHorario: 6 });
  });

  it('un día anterior a los ajustes no se evalúa', async () => {
    const r = await service.mias({ desde: '2025-01-01', hasta: '2025-01-02' }, actores.lavador);
    expect(r.evaluacion.every((e) => e.estado === 'SIN_HORARIO')).toBe(true);
  });

  it('nadie puede editar ni borrar una timbrada desde el servicio', () => {
    const publicos = Object.getOwnPropertyNames(TimbradasService.prototype).filter((n) => n !== 'constructor');
    expect(publicos.filter((n) => /editar|actualizar|borrar|eliminar|update|delete/i.test(n))).toEqual([]);
  });
});
