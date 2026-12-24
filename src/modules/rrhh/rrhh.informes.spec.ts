import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { InformesInspeccionService } from '../auditorias/informes.service.js';
import { SellosService } from '../auditorias/sellos.service.js';
import { CryptoService } from '../../common/crypto/crypto.service.js';
import { TareasService } from './tareas.service.js';
import { abrirEntorno, type Entorno } from '../../../test/integracion/entorno.js';

/**
 * Integración con la base real: los planes de acción de un informe pueden tener un responsable. Al guardar el informe, cada plan con
 * responsable se vuelve una tarea Pendiente de RRHH; sin responsable no hay tarea.
 */
const PNG = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==';

describe('tareas de RRHH desde un informe de inspección (base real)', () => {
  let env: Entorno;
  let informes: InformesInspeccionService;
  let tareas: TareasService;
  const ids: Record<string, string> = {};
  const actores: Record<string, any> = {};
  let agencia: { id: string };
  const storage = {
    keyFromUrl: (url: string) => url,
    agenciaSegmentoEnAlcance: vi.fn().mockResolvedValue(true),
    inspectEvidence: vi.fn(async (key: string) => ({ key, kind: 'IMAGEN', mimeType: 'image/jpeg', sizeBytes: 10 })),
  };

  const contenido = (planes: Array<Record<string, unknown>>) => ({
    agenciaId: agencia.id, destinatarioNombre: 'Jefe de taller', asunto: 'Visita', antecedentes: 'n/a', desarrollo: 'Todo en orden',
    calificacion: 'BUENO', novedades: [{ titulo: 'Novedad sin tarea' }], actividades: [{ nombre: 'Revisión' }],
    planes: planes.map((p) => ({ fechaCompromiso: '2026-12-31', ...p })),
  });

  const informeListo = async (planes: Array<Record<string, unknown>>, quien = 'supervisor') => {
    const creado = await informes.create(contenido(planes) as never, actores[quien]);
    env.rastrear('InformeInspeccion', creado.id);
    for (const [tipo, nombre] of [['RESPONSABLE', 'Ana Ruiz'], ['JEFE_TALLER', 'Mario López'], ['LIDER_BAHIA', 'Luis Paz']]) {
      await informes.firmar({ informeId: creado.id, tipo, nombre, imagen: PNG } as never, actores[quien]);
    }
    return creado;
  };

  beforeAll(async () => {
    env = await abrirEntorno();
    const crypto = new CryptoService({ get: (k: string) => process.env[k] } as never);
    const sellos = new SellosService(env.prisma as never, crypto);
    tareas = new TareasService(env.prisma as never, storage as never, env.notificaciones());
    informes = new InformesInspeccionService(env.prisma as never, sellos, crypto, undefined, env.notificaciones(), tareas);

    const region = await env.region('inf');
    const otraRegion = await env.region('inf2');
    agencia = await env.agencia('inf-a', { regionId: region.id });
    const lejana = await env.agencia('inf-b', { regionId: otraRegion.id });
    const nuevo = async (clave: string, rol: string, opts: Record<string, unknown> = {}) => {
      ids[clave] = (await env.usuario(clave, rol, opts)).id;
      actores[clave] = await env.actor(ids[clave]);
    };
    await nuevo('supervisor', 'SUPERVISOR', { regionId: region.id });
    await nuevo('lavador', 'LAVADOR', { agenciaId: agencia.id, regionId: region.id });
    await nuevo('lavador2', 'LAVADOR', { agenciaId: agencia.id, regionId: region.id });
    await nuevo('lejano', 'LAVADOR', { agenciaId: lejana.id, regionId: otraRegion.id });
  });

  afterAll(async () => {
    await env.prisma.tareaRrhh.deleteMany({ where: { asignadoPorId: { in: Object.values(ids) } } });
    await env.cerrar();
  });

  it('el responsable del plan se guarda con el borrador y no crea la tarea todavía', async () => {
    const x = await informeListo([{ problema: 'Piso mojado', accionRequerida: 'Bahía 2', responsableId: ids.lavador }]);
    const detalle = await informes.detail(x.id, actores.supervisor);
    expect(detalle.planes[0].responsableId).toBe(ids.lavador);
    expect(await env.prisma.tareaRrhh.count({ where: { informeId: x.id } })).toBe(0);
  });

  it('al guardar el informe, cada plan con responsable se vuelve una tarea Pendiente; y sin responsable no se puede guardar', async () => {
    const x = await informeListo([
      { problema: 'Piso mojado', accionRequerida: 'Bahía 2', responsableId: ids.lavador },
      { problema: 'Sin descripción', responsableId: ids.lavador2 },
    ]);
    const guardado = await informes.guardar(x.id, actores.supervisor);
    expect(guardado.estado).toBe('GUARDADO');

    const creadas = await env.prisma.tareaRrhh.findMany({ where: { informeId: x.id }, orderBy: { titulo: 'asc' } });
    expect(creadas.map((t) => t.titulo)).toEqual(['Piso mojado', 'Sin descripción']);
    expect(creadas.every((t) => t.estado === 'PENDIENTE')).toBe(true);
    expect(creadas.every((t) => t.asignadoPorId === ids.supervisor)).toBe(true);
    expect(creadas.map((t) => t.asignadoAId).sort()).toEqual([ids.lavador, ids.lavador2].sort());
    // sin descripción se usa el título
    const nombre = (await env.prisma.agencia.findUniqueOrThrow({ where: { id: agencia.id } })).nombre;
    expect(creadas.find((t) => t.titulo === 'Sin descripción')?.descripcion).toBe(`Tarea generada de la agencia ${nombre}.
Sin descripción`);
    expect(creadas.every((t) => t.planId && !t.novedadId)).toBe(true);

    // origen visible desde la tarea
    const t = await tareas.detalle(creadas[0].id, actores.supervisor);
    expect(t.origen).toMatchObject({ informeId: x.id, numero: x.numero });

    // aviso al responsable, con el número del informe
    const aviso = await env.esperar(() => env.prisma.notification.findFirst({ where: { tipo: 'TAREA_ASIGNADA', entidadId: creadas[0].id } }));
    expect(aviso.mensaje).toContain(x.numero);
  });

  it('las fotos del plan llegan adjuntas a la tarea', async () => {
    const foto = 'agencias/inf-a/auditorias/informes/borrador/piso.jpg';
    const x = await informeListo([{ problema: 'Con foto', accionRequerida: 'x', responsableId: ids.lavador, evidenciaCumplimiento: [foto] }]);
    await informes.guardar(x.id, actores.supervisor);
    const t = await env.prisma.tareaRrhh.findFirstOrThrow({ where: { informeId: x.id }, include: { adjuntos: true } });
    expect(t.adjuntos).toMatchObject([{ key: foto, etapa: 'ASIGNACION', tipo: 'IMAGEN', nombre: 'Foto 1.jpg' }]);
  });

  it('una foto que no es evidencia de un informe impide guardar', async () => {
    const x = await informeListo([{ problema: 'Ajena', accionRequerida: 'x', responsableId: ids.lavador, evidenciaCumplimiento: ['rrhh/timbradas/otro/foto.jpg'] }]);
    await expect(informes.guardar(x.id, actores.supervisor)).rejects.toThrow('no es una evidencia');
    expect(await env.prisma.tareaRrhh.count({ where: { informeId: x.id } })).toBe(0);
  });

  it('un responsable fuera del alcance de quien guarda impide guardar el informe: no queda guardado ni se crea nada', async () => {
    const x = await informeListo([{ problema: 'Fuera de alcance', accionRequerida: 'x', responsableId: ids.lejano }]);
    await expect(informes.guardar(x.id, actores.supervisor)).rejects.toThrow('fuera de tu alcance');
    expect((await informes.detail(x.id, actores.supervisor)).estado).toBe('BORRADOR');
    expect(await env.prisma.tareaRrhh.count({ where: { informeId: x.id } })).toBe(0);
  });

  it('se puede enviar la tarea de un plan a un Admin o Super Admin, y crearla también desde Tareas', async () => {
    const admin = await env.usuario('adm-destino', 'ADMIN');
    const asignables = await tareas.asignables(actores.supervisor);
    expect(asignables.some((p) => p.id === admin.id)).toBe(true);
    expect(asignables.some((p) => p.rol === 'SUPER_ADMIN')).toBe(true);
    const x = await informeListo([{ problema: 'Para administración', accionRequerida: 'Revisar', responsableId: admin.id }]);
    await informes.guardar(x.id, actores.supervisor);
    expect(await env.prisma.tareaRrhh.count({ where: { informeId: x.id, asignadoAId: admin.id } })).toBe(1);
    const directa = await tareas.crear({ asignadoAId: admin.id, titulo: 'Directa' } as never, actores.supervisor);
    expect(directa.asignadoA.id).toBe(admin.id);
  });

  it('un plan sin responsable o sin fecha impide guardar el informe; una actividad de mantenimiento exige su máquina', async () => {
    const x = await informeListo([{ problema: 'Sin responsable', accionRequerida: 'x' }, { problema: 'Sin fecha', responsableId: ids.lavador, fechaCompromiso: null }]);
    await env.prisma.informeActividad.create({ data: { informeId: x.id, nombre: 'Mantenimiento', categoria: 'MANTENIMIENTO' } });
    await expect(informes.guardar(x.id, actores.supervisor)).rejects.toThrow(/la máquina \(solo una\) del mantenimiento de la actividad 1.*a quién se le asigna.*la fecha límite/);
    expect(await env.prisma.tareaRrhh.count({ where: { informeId: x.id } })).toBe(0);
  });

  it('las fotos de una actividad de mantenimiento van al próximo mantenimiento de la máquina; al rechazar se ocultan', async () => {
    const maquina = await env.prisma.maquinaria.create({ data: { codigo: `ZZ-INF-${Date.now()}`, nombre: 'Hidro', tipo: 'HIDROLAVADORA', agenciaId: agencia.id } });
    const programar = (fecha: string) => env.prisma.mantenimientoMaquinaria.create({ data: { maquinariaId: maquina.id, estado: 'PENDIENTE', fechaProgramada: new Date(fecha) } });
    const lejano = await programar('2027-03-01');
    const proximo = await programar('2027-01-15');
    const foto = 'agencias/inf-a/auditorias/informes/borrador/aceite.jpg';
    const x = await informeListo([]);
    await env.prisma.informeActividad.create({ data: { informeId: x.id, nombre: 'Cambio de aceite', categoria: 'MANTENIMIENTO', maquinariaIds: [maquina.id], fotos: [foto] } });
    const evidencias = () => env.prisma.evidenciaMantenimiento.findMany({ where: { mantenimiento: { maquinariaId: maquina.id }, activa: true } });
    try {
      await informes.guardar(x.id, actores.supervisor);
      expect(await evidencias()).toMatchObject([{ mantenimientoId: proximo.id, url: foto, etapa: 'INFORME', metadata: { informeId: x.id, informeNumero: x.numero } }]);
      expect((await evidencias()).some((e) => e.mantenimientoId === lejano.id)).toBe(false);

      const admin = await env.usuario('adm-rechaza', 'ADMIN');
      await informes.rechazar({ informeId: x.id, motivo: 'Corregir' } as never, await env.actor(admin.id));
      expect(await evidencias()).toEqual([]);

      for (const [tipo, nombre] of [['RESPONSABLE', 'Ana Ruiz'], ['JEFE_TALLER', 'Mario López'], ['LIDER_BAHIA', 'Luis Paz']]) {
        await informes.firmar({ informeId: x.id, tipo, nombre, imagen: PNG } as never, actores.supervisor);
      }
      await informes.guardar(x.id, actores.supervisor);
      expect(await evidencias()).toHaveLength(1);
    } finally {
      await env.prisma.maquinaria.delete({ where: { id: maquina.id } });
    }
  });

  it('al completar la tarea el plan queda completado; si la devuelven, vuelve a estar en proceso', async () => {
    const x = await informeListo([{ problema: 'Plan con tarea', accionRequerida: 'Hacerlo', responsableId: ids.lavador }]);
    await informes.guardar(x.id, actores.supervisor);
    const tarea = await env.prisma.tareaRrhh.findFirstOrThrow({ where: { informeId: x.id } });
    expect(tarea.fechaLimite).toBeTruthy();
    await env.prisma.tareaRrhh.update({ where: { id: tarea.id }, data: { estado: 'COMPLETADA' } });
    // Se simula el cierre por el servicio real: completar exige evidencia, así que se prueba el sincronizador directo.
    await (tareas as any).sincronizarPlan(tarea.planId, 'COMPLETADO', actores.lavador, tarea.titulo);
    let plan = await env.prisma.informePlanAccion.findUniqueOrThrow({ where: { id: tarea.planId as string } });
    expect(plan.estado).toBe('COMPLETADO');
    expect(plan.completadoEn).toBeTruthy();
    await (tareas as any).sincronizarPlan(tarea.planId, 'EN_PROCESO', actores.supervisor, tarea.titulo);
    plan = await env.prisma.informePlanAccion.findUniqueOrThrow({ where: { id: tarea.planId as string } });
    expect(plan.estado).toBe('EN_PROCESO');
    expect(plan.completadoEn).toBeNull();
  });

  it('quien hace el informe se asigna un plan: al completar la tarea queda finalizada y el plan completado', async () => {
    const x = await informeListo([{ problema: 'Pendiente propio', responsableId: ids.supervisor }]);
    await informes.guardar(x.id, actores.supervisor);
    const tarea = await env.prisma.tareaRrhh.findFirstOrThrow({ where: { informeId: x.id } });
    expect([tarea.asignadoAId, tarea.asignadoPorId]).toEqual([ids.supervisor, ids.supervisor]);
    const hecha = await tareas.completar({ id: tarea.id, respuesta: 'Hecho', adjuntos: [{ url: `rrhh/tareas/${ids.supervisor}/foto.jpg`, nombre: 'foto.jpg' }] } as never, actores.supervisor);
    expect(hecha.estado).toBe('REVISADA');
    expect((await informes.detail(x.id, actores.supervisor)).planes[0].estado).toBe('COMPLETADO');
  });

  it('sin permiso de asignar tareas solo se puede asignar el plan a uno mismo', async () => {
    const sinPermiso = { ...actores.supervisor, roleDetails: { ...actores.supervisor.roleDetails, capacidades: actores.supervisor.roleDetails.capacidades.filter((c: string) => !c.startsWith('rrhh.tareas.asignar')) } };
    await expect(tareas.validarResponsableDePlan(sinPermiso, ids.lavador)).rejects.toThrow(/a ti mismo/);
    await expect(tareas.validarResponsableDePlan(sinPermiso, ids.supervisor)).resolves.toBeTruthy();
    await expect(tareas.validarResponsable(sinPermiso, ids.supervisor)).rejects.toThrow(/No puedes asignarte/);
  });

  it('un borrador guarda lo que aún no tiene título, pero no se puede guardar de forma definitiva así', async () => {
    const creado = await informes.create({ ...contenido([{ problema: '', responsableId: ids.lavador }]), novedades: [{ titulo: '', descripcion: 'Solo la descripción' }], actividades: [{ nombre: '', descripcion: 'A medias' }] } as never, actores.supervisor);
    env.rastrear('InformeInspeccion', creado.id);
    expect(creado.novedades[0].descripcion).toBe('Solo la descripción');
    expect(creado.actividades[0].descripcion).toBe('A medias');
    expect(creado.planes).toHaveLength(1);
    await expect(informes.guardar(creado.id, actores.supervisor)).rejects.toThrow(/título de la novedad 1.*nombre de la actividad 1.*plan de acción 1: el problema/);
  });
});
