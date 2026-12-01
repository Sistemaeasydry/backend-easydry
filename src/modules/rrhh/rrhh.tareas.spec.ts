import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { BadRequestException } from '@nestjs/common';
import { TareasService } from './tareas.service.js';
import { abrirEntorno, type Entorno } from '../../../test/integracion/entorno.js';

/**
 * Integración con la base real: tareas del personal. El almacenamiento es un doble (la prueba no sube nada al bucket) que aplica la
 * misma regla de carpeta que el real: los adjuntos deben estar en `rrhh/tareas/<usuario>/`.
 */
let archivos = 0;

describe('TareasService (base real)', () => {
  let env: Entorno;
  let service: TareasService;
  const ids: Record<string, string> = {};
  const actores: Record<string, any> = {};
  let agencia: { id: string };
  let otraAgencia: { id: string };
  const storage = {
    inspectEvidence: vi.fn(async (url: string, opts?: { prefix: string }) => {
      if (opts && !url.startsWith(opts.prefix)) throw new BadRequestException('La evidencia no pertenece a la carpeta de esta máquina.');
      if (url.includes('grande')) return { key: url, kind: 'IMAGEN', mimeType: 'image/jpeg', sizeBytes: 11 * 1024 * 1024 };
      return { key: url, kind: url.endsWith('.mp4') ? 'VIDEO' : 'IMAGEN', mimeType: 'image/jpeg', sizeBytes: 1000 };
    }),
  };

  const adjunto = (clave: string, ext = 'jpg') => ({ url: `rrhh/tareas/${ids[clave]}/archivo-${++archivos}.${ext}`, nombre: `archivo.${ext}` });
  const crear = (quien: string, para: string, extra: Record<string, unknown> = {}) =>
    service.crear({ titulo: 'Limpiar el área', descripcion: 'Detalle', asignadoAId: ids[para], ...extra } as never, actores[quien]);
  const completar = (id: string, quien = 'lavador', extra: Record<string, unknown> = {}) =>
    service.completar({ id, respuesta: 'Hecho', adjuntos: [adjunto(quien)], ...extra } as never, actores[quien]);
  const avisos = (tipo: string, tareaId: string) => env.prisma.notification.findMany({ where: { tipo: tipo as never, entidadId: tareaId } });

  beforeAll(async () => {
    env = await abrirEntorno();
    service = new TareasService(env.prisma as never, storage as never, env.notificaciones());

    const region = await env.region('TAR');
    const otraRegion = await env.region('TAR2');
    agencia = await env.agencia('tar-a', { regionId: region.id });
    otraAgencia = await env.agencia('tar-b', { regionId: region.id });
    const lejana = await env.agencia('tar-c', { regionId: otraRegion.id });

    const nuevo = async (clave: string, rol: string, opts: Record<string, unknown> = {}) => {
      ids[clave] = (await env.usuario(clave, rol, opts)).id;
    };
    await nuevo('lavador', 'LAVADOR', { agenciaId: agencia.id, regionId: region.id });
    await nuevo('lavador2', 'LAVADOR', { agenciaId: agencia.id, regionId: region.id });
    await nuevo('lavador3', 'LAVADOR', { agenciaId: agencia.id, regionId: region.id });
    await nuevo('lavadorVecino', 'LAVADOR', { agenciaId: otraAgencia.id, regionId: region.id });
    await nuevo('lavadorLejano', 'LAVADOR', { agenciaId: lejana.id, regionId: otraRegion.id });
    await nuevo('lavadorInactivo', 'LAVADOR', { agenciaId: agencia.id, regionId: region.id, estado: 0 });
    await nuevo('lider', 'LIDER', { agenciaId: agencia.id, regionId: region.id });
    await nuevo('liderVecino', 'LIDER', { agenciaId: otraAgencia.id, regionId: region.id });
    await nuevo('supervisor', 'SUPERVISOR', { regionId: region.id });
    await nuevo('supervisorLejano', 'SUPERVISOR', { regionId: otraRegion.id });
    await nuevo('admin', 'ADMIN');
    await nuevo('superAdmin', 'SUPER_ADMIN');
    for (const clave of Object.keys(ids)) actores[clave] = await env.actor(ids[clave]);
    // La casilla «reasignar las tareas de informe que me asignaron» la traen los roles que reciben tareas; la base local de pruebas puede no tenerla aún.
    for (const clave of Object.keys(actores)) {
      const caps: string[] = actores[clave].roleDetails.capacidades ?? [];
      if (!caps.includes('rrhh.tareas.reasignar.informe')) actores[clave].roleDetails = { ...actores[clave].roleDetails, capacidades: [...caps, 'rrhh.tareas.reasignar.informe'] };
    }
  });

  afterAll(async () => {
    await env.prisma.tareaRrhh.deleteMany({ where: { OR: [{ asignadoAId: { in: Object.values(ids) } }, { asignadoPorId: { in: Object.values(ids) } }] } });
    await env.cerrar();
  });

  describe('asignar', () => {
    it('el líder asigna a alguien de su agencia: queda Pendiente, con historial y aviso al responsable', async () => {
      const t = await crear('lider', 'lavador', { fechaLimite: '2031-06-01T12:00:00Z', adjuntos: [adjunto('lider')] });
      expect(t).toMatchObject({ estado: 'PENDIENTE', titulo: 'Limpiar el área', vencida: false, asignadoA: { id: ids.lavador }, asignadoPor: { id: ids.lider } });
      expect(t.numero).toMatch(/^TAR-\d{4}$/);
      expect(t.adjuntos).toHaveLength(1);
      expect(t.adjuntos[0].etapa).toBe('ASIGNACION');
      expect(t.historial.map((h) => h.accion)).toEqual(['ASIGNADA']);
      const aviso = await env.esperar(async () => (await avisos('TAREA_ASIGNADA', t.id))[0]);
      expect(aviso.userId).toBe(ids.lavador);
    });

    it('toda tarea necesita un responsable existente', async () => {
      await expect(service.crear({ titulo: 'Sin dueño' } as never, actores.lider)).rejects.toThrow();
      await expect(service.crear({ titulo: 'x', asignadoAId: '00000000-0000-4000-8000-000000000000' } as never, actores.lider)).rejects.toThrow(/no existe o está inactiva/);
    });

    it('el título no puede estar vacío', async () => {
      await expect(crear('lider', 'lavador', { titulo: '   ' })).rejects.toThrow('El título es obligatorio.');
    });

    it('la fecha límite debe ser válida', async () => {
      await expect(crear('lider', 'lavador', { fechaLimite: 'mañana' })).rejects.toThrow('La fecha límite no es válida.');
    });

    it('nadie se asigna una tarea a sí mismo', async () => {
      await expect(crear('lider', 'lider')).rejects.toThrow('No puedes asignarte una tarea a ti mismo.');
    });

    it('no se asigna a alguien inactivo; a un administrador sí', async () => {
      await expect(crear('supervisor', 'lavadorInactivo')).rejects.toThrow(/inactiva/);
      expect((await crear('superAdmin', 'admin')).estado).toBe('PENDIENTE');
      expect((await crear('supervisor', 'superAdmin')).estado).toBe('PENDIENTE'); // hacia arriba
    });

    it('cada quien asigna solo dentro de su alcance', async () => {
      await expect(crear('lider', 'lavadorVecino')).rejects.toThrow('Esa persona está fuera de tu alcance.'); // otra agencia
      await expect(crear('supervisor', 'lavadorLejano')).rejects.toThrow('Esa persona está fuera de tu alcance.'); // otra región
      expect((await crear('supervisor', 'lavadorVecino')).estado).toBe('PENDIENTE'); // su región
      expect((await crear('admin', 'lavadorLejano')).estado).toBe('PENDIENTE'); // todo el país
    });

    it('los adjuntos: máximo 5, 10 MB cada uno y de la carpeta de quien asigna', async () => {
      await expect(crear('lider', 'lavador', { adjuntos: Array.from({ length: 6 }, () => adjunto('lider')) })).rejects.toThrow(/Máximo 5/);
      await expect(crear('lider', 'lavador', { adjuntos: [{ url: `rrhh/tareas/${ids.lider}/grande.jpg`, nombre: 'grande.jpg' }] })).rejects.toThrow(/pesa más de 10 MB/);
      await expect(crear('lider', 'lavador', { adjuntos: [adjunto('lavador')] })).rejects.toThrow();
    });

    it('asignables: personas activas de mi alcance que reciben tareas (incluidos los administradores), sin mí', async () => {
      const delLider = (await service.asignables(actores.lider)).map((p) => p.id);
      expect(delLider).toEqual(expect.arrayContaining([ids.lavador, ids.lavador2]));
      expect(delLider).not.toContain(ids.lider);
      expect(delLider).not.toContain(ids.lavadorInactivo);
      expect(delLider).not.toContain(ids.lavadorVecino);
      const delSupervisor = (await service.asignables(actores.supervisor)).map((p) => p.id);
      expect(delSupervisor).toEqual(expect.arrayContaining([ids.lavador, ids.lavadorVecino, ids.lider]));
      expect(delSupervisor).not.toContain(ids.lavadorLejano);
      expect(delSupervisor).toEqual(expect.arrayContaining([ids.admin, ids.superAdmin]));
      const delAdmin = (await service.asignables(actores.admin)).map((p) => p.id);
      expect(delAdmin).toContain(ids.lavadorLejano);
      expect(delAdmin).not.toContain(ids.admin);
      expect(delAdmin).toContain(ids.superAdmin);
    });
  });

  describe('completar', () => {
    it('solo el responsable, con respuesta y al menos una evidencia', async () => {
      const t = await crear('lider', 'lavador');
      await expect(completar(t.id, 'lavador2')).rejects.toThrow('Solo el responsable puede completar la tarea.');
      await expect(completar(t.id, 'lavador', { adjuntos: [] })).rejects.toThrow('Adjunta al menos una evidencia.');
      await expect(completar(t.id, 'lavador', { respuesta: '  ' })).rejects.toThrow('Escribe una respuesta.');
      const hecha = await completar(t.id);
      expect(hecha).toMatchObject({ estado: 'COMPLETADA', respuesta: 'Hecho' });
      expect(hecha.completadaEn).toBeTruthy();
      expect(hecha.adjuntos.filter((a) => a.etapa === 'RESPUESTA')).toHaveLength(1);
      const aviso = await env.esperar(async () => (await avisos('TAREA_COMPLETADA', t.id))[0]);
      expect(aviso.userId).toBe(ids.lider); // le llega a quien asignó
    });

    it('no se completa dos veces', async () => {
      const t = await crear('lider', 'lavador');
      await completar(t.id);
      await expect(completar(t.id)).rejects.toThrow('Solo se puede completar una tarea Pendiente.');
    });
  });

  describe('revisar', () => {
    it('quien asignó aprueba: queda Revisada y se avisa al responsable', async () => {
      const t = await crear('lider', 'lavador');
      await completar(t.id);
      const r = await service.revisar({ id: t.id, accion: 'APROBAR' }, actores.lider);
      expect(r.estado).toBe('REVISADA');
      expect(r.revisadaEn).toBeTruthy();
      expect(r.historial.map((h) => h.accion)).toEqual(['ASIGNADA', 'COMPLETADA', 'REVISADA']);
      const aviso = await env.esperar(async () => (await avisos('TAREA_REVISADA', t.id))[0]);
      expect(aviso.userId).toBe(ids.lavador);
    });

    it('un administrador no revisa las tareas que asignó otra persona', async () => {
      const t = await crear('lider', 'lavador');
      await completar(t.id);
      for (const quien of ['admin', 'superAdmin']) {
        await expect(service.revisar({ id: t.id, accion: 'APROBAR' }, actores[quien]), quien).rejects.toThrow(/Solo quien asignó/);
      }
    });

    it('otro con permiso de asignar, que no asignó la tarea, no la revisa', async () => {
      const t = await crear('lider', 'lavador');
      await completar(t.id);
      await expect(service.revisar({ id: t.id, accion: 'APROBAR' }, actores.supervisor)).rejects.toThrow(/Solo quien asignó/);
      await expect(service.revisar({ id: t.id, accion: 'APROBAR' }, actores.liderVecino)).rejects.toThrow(/Solo quien asignó/);
      await expect(service.revisar({ id: t.id, accion: 'APROBAR' }, actores.lavador)).rejects.toThrow(/Solo quien asignó/);
    });

    it('devolver exige el motivo, vuelve a Pendiente y permite completarla otra vez', async () => {
      const t = await crear('lider', 'lavador');
      await completar(t.id);
      await expect(service.revisar({ id: t.id, accion: 'DEVOLVER' }, actores.lider)).rejects.toThrow('Escribe el motivo de la devolución.');
      const d = await service.revisar({ id: t.id, accion: 'DEVOLVER', motivo: 'Falta la foto del fondo' }, actores.lider);
      expect(d.estado).toBe('PENDIENTE');
      expect(d.completadaEn).toBeNull();
      expect(d.historial.map((h) => h.accion)).toEqual(['ASIGNADA', 'COMPLETADA', 'DEVUELTA']);
      expect(d.historial[2].detalle).toBe('Falta la foto del fondo');
      const aviso = await env.esperar(async () => (await avisos('TAREA_DEVUELTA', t.id))[0]);
      expect(aviso.mensaje).toContain('Falta la foto del fondo');
      expect((await completar(t.id)).estado).toBe('COMPLETADA');
    });

    it('solo se revisa una tarea Completada', async () => {
      const t = await crear('lider', 'lavador');
      await expect(service.revisar({ id: t.id, accion: 'APROBAR' }, actores.lider)).rejects.toThrow('Solo se puede revisar una tarea Completada.');
    });
  });

  describe('cancelar y reasignar', () => {
    it('solo una Pendiente se cancela, por quien asignó, y se avisa', async () => {
      const t = await crear('lider', 'lavador');
      await expect(service.cancelar({ id: t.id }, actores.supervisor)).rejects.toThrow(/Solo quien asignó/);
      const c = await service.cancelar({ id: t.id, motivo: 'Ya no hace falta' }, actores.lider);
      expect(c).toMatchObject({ estado: 'CANCELADA', motivoCancelacion: 'Ya no hace falta' });
      expect(c.canceladaEn).toBeTruthy();
      const aviso = await env.esperar(async () => (await avisos('TAREA_CANCELADA', t.id))[0]);
      expect(aviso.userId).toBe(ids.lavador);
      await expect(service.cancelar({ id: t.id }, actores.lider)).rejects.toThrow('Solo se puede cancelar una tarea Pendiente.');
      const completada = await crear('lider', 'lavador');
      await completar(completada.id);
      await expect(service.cancelar({ id: completada.id }, actores.lider)).rejects.toThrow('Solo se puede cancelar una tarea Pendiente.');
      const otra = await crear('lider', 'lavador');
      await expect(service.cancelar({ id: otra.id }, actores.admin)).rejects.toThrow(/Solo quien asignó/);
    });

    it('reasignar pasa la tarea a otra persona de mi alcance, deja historial y avisa a ambos', async () => {
      const t = await crear('lider', 'lavador');
      const r = await service.reasignar({ id: t.id, asignadoAId: ids.lavador2 }, actores.lider);
      expect(r.asignadoA.id).toBe(ids.lavador2);
      expect(r.estado).toBe('PENDIENTE');
      expect(r.historial.at(-1)?.accion).toBe('REASIGNADA');
      const avisosR = await env.esperar(async () => {
        const l = await avisos('TAREA_REASIGNADA', t.id);
        return l.length >= 2 ? l : null;
      });
      expect(avisosR.map((a) => a.userId).sort()).toEqual([ids.lavador, ids.lavador2].sort());
    });

    it('reasignar respeta el alcance, la misma persona y el estado', async () => {
      const t = await crear('lider', 'lavador');
      await expect(service.reasignar({ id: t.id, asignadoAId: ids.lavadorVecino }, actores.lider)).rejects.toThrow('fuera de tu alcance');
      await expect(service.reasignar({ id: t.id, asignadoAId: ids.lavador }, actores.lider)).rejects.toThrow('ya está asignada');
      await expect(service.reasignar({ id: t.id, asignadoAId: ids.lavador2 }, actores.supervisor)).rejects.toThrow(/Solo quien asignó/);
      await completar(t.id);
      await expect(service.reasignar({ id: t.id, asignadoAId: ids.lavador2 }, actores.lider)).rejects.toThrow('Solo se puede reasignar una tarea Pendiente.');
    });

    it('si el responsable se desactiva, la tarea aparece en «sin responsable activo» para reasignarla', async () => {
      const temporal = await env.usuario('se-va', 'LAVADOR', { agenciaId: agencia.id });
      const t = await crear('lider', 'lavador');
      await service.reasignar({ id: t.id, asignadoAId: temporal.id }, actores.lider);
      expect((await service.sinResponsableActivo(actores.lider)).map((x) => x.id)).not.toContain(t.id);
      await env.prisma.user.update({ where: { id: temporal.id }, data: { estado: 0 } });
      const lista = await service.sinResponsableActivo(actores.lider);
      expect(lista.map((x) => x.id)).toContain(t.id);
      expect(lista.find((x) => x.id === t.id)?.asignadoA.activo).toBe(false);
      // no se reasignan solas: siguen con el mismo responsable hasta que alguien las mueva
      expect((await service.detalle(t.id, actores.lider)).asignadoA.id).toBe(temporal.id);
      await service.reasignar({ id: t.id, asignadoAId: ids.lavador }, actores.lider);
      expect((await service.sinResponsableActivo(actores.lider)).map((x) => x.id)).not.toContain(t.id);
    });
  });

  describe('reasignar una tarea que nace de un informe', () => {
    let secuencia = 0;
    /** Una tarea de informe asignada por el líder a `para`. */
    const deInforme = async (para = 'lavador') => {
      const n = ++secuencia;
      const planId = `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
      const t = await service.crearDesdePlan({ informeId: '99999999-9999-4999-8999-999999999999', planId, titulo: `Plan ${n}`, descripcion: 'Arreglar', asignadoAId: ids[para], agencia: 'Norte' }, actores.lider);
      return t.id;
    };

    it('el responsable la pasa a otro con el motivo; el creador y el nuevo responsable reciben el aviso', async () => {
      const id = await deInforme();
      await expect(service.reasignar({ id, asignadoAId: ids.lavador2 }, actores.lavador)).rejects.toThrow('Escribe el motivo');
      const r = await service.reasignar({ id, asignadoAId: ids.lavador2, motivo: 'Hoy no estoy en la agencia' }, actores.lavador);
      expect(r.asignadoA.id).toBe(ids.lavador2);
      expect(r.historial.at(-1)).toMatchObject({ accion: 'REASIGNADA', detalle: expect.stringContaining('Motivo: Hoy no estoy en la agencia') });
      const paraCreador = await env.esperar(async () => (await avisos('TAREA_REASIGNADA', id)).find((a) => a.userId === ids.lider));
      expect(paraCreador.mensaje).toContain('Hoy no estoy en la agencia');
      expect((await avisos('TAREA_REASIGNADA', id)).some((a) => a.userId === ids.lavador2)).toBe(true);
      // quien la pasó no recibe aviso
      expect((await avisos('TAREA_REASIGNADA', id)).some((a) => a.userId === ids.lavador)).toBe(false);
    });

    it('no se le devuelve al creador y respeta el alcance', async () => {
      const id = await deInforme();
      await expect(service.reasignar({ id, asignadoAId: ids.lider, motivo: 'x' }, actores.lavador)).rejects.toThrow(/quien creó el informe/);
      await expect(service.reasignar({ id, asignadoAId: ids.lavadorLejano, motivo: 'x' }, actores.lavador)).rejects.toThrow('fuera de tu alcance');
      // la lista de destinos no incluye al creador
      expect((await service.asignables(actores.lavador, id)).map((p) => p.id)).not.toContain(ids.lider);
    });

    it('quien la recibe de él no puede volver a pasarla; el primero la corrige mientras no esté Completada', async () => {
      const id = await deInforme();
      await service.reasignar({ id, asignadoAId: ids.lavador2, motivo: 'Para que la haga él' }, actores.lavador);
      await expect(service.reasignar({ id, asignadoAId: ids.lavador3, motivo: 'Tampoco puedo' }, actores.lavador2)).rejects.toThrow(/solo la reasigna|Solo puede reasignarla/);
      // se equivocó: la corrige
      const corregida = await service.reasignar({ id, asignadoAId: ids.lavador3, motivo: 'Me equivoqué de persona' }, actores.lavador);
      expect(corregida.asignadoA.id).toBe(ids.lavador3);
      expect(corregida.historial.filter((h) => h.accion === 'REASIGNADA')).toHaveLength(2);
      // ya completada, no
      await completar(id, 'lavador3');
      await expect(service.reasignar({ id, asignadoAId: ids.lavador2, motivo: 'x' }, actores.lavador)).rejects.toThrow('Solo se puede reasignar una tarea Pendiente.');
    });

    it('quien la tuvo y quien la pasó la siguen viendo como «Reasignada», en Tareas asignadas, y no revisan', async () => {
      const id = await deInforme();
      await service.reasignar({ id, asignadoAId: ids.lavador2, motivo: 'Para que la haga él' }, actores.lavador);
      await service.reasignar({ id, asignadoAId: ids.lavador3, motivo: 'Mejor ella' }, actores.lavador);
      for (const quien of ['lavador', 'lavador2']) {
        const lista = await service.asignadas({}, actores[quien]);
        const t = lista.find((x) => x.id === id);
        expect(t, quien).toBeTruthy();
        expect(t?.reasignadaPorMi).toBe(quien === 'lavador' || quien === 'lavador2');
        expect((await service.detalle(id, actores[quien])).id).toBe(id);
      }
      // el creador la ve en las suyas, sin marca, y los demás no la ven
      expect((await service.asignadas({}, actores.lider)).find((x) => x.id === id)?.reasignadaPorMi).toBe(false);
      await expect(service.detalle(id, actores.liderVecino)).rejects.toThrow(/No tienes acceso/);
      // la revisión es solo de quien creó el informe
      await completar(id, 'lavador3');
      await expect(service.revisar({ id, accion: 'APROBAR' } as never, actores.lavador)).rejects.toThrow(/Solo quien asignó/);
      expect((await service.revisar({ id, accion: 'APROBAR' } as never, actores.lider)).estado).toBe('REVISADA');
    });

    it('el creador reasigna solo si el responsable ya no está activo, y entonces el nuevo responsable recibe de nuevo su oportunidad', async () => {
      const id = await deInforme();
      await expect(service.reasignar({ id, asignadoAId: ids.lavador2 }, actores.lider)).rejects.toThrow(/Esta tarea de informe/);
      await env.prisma.user.update({ where: { id: ids.lavador }, data: { estado: 0 } });
      try {
        const r = await service.reasignar({ id, asignadoAId: ids.lavador2 }, actores.lider);
        expect(r.asignadoA.id).toBe(ids.lavador2);
        // lavador2 es ahora el primero de la cadena: puede pasarla una vez
        const otra = await service.reasignar({ id, asignadoAId: ids.lavador3, motivo: 'Es de su zona' }, actores.lavador2);
        expect(otra.asignadoA.id).toBe(ids.lavador3);
      } finally {
        await env.prisma.user.update({ where: { id: ids.lavador }, data: { estado: 1 } });
      }
    });

    it('las tareas normales siguen como antes: solo las reasigna quien las asignó', async () => {
      const t = await crear('lider', 'lavador');
      await expect(service.reasignar({ id: t.id, asignadoAId: ids.lavador2, motivo: 'x' }, actores.lavador)).rejects.toThrow(/Solo quien asignó/);
    });
  });

  describe('quién ve qué', () => {
    it('mis tareas: solo las mías, filtrables por estado', async () => {
      const t = await crear('lider', 'lavador2');
      const mias = await service.mias({}, actores.lavador2);
      expect(mias.map((x) => x.id)).toContain(t.id);
      expect(mias.every((x) => x.asignadoA.id === ids.lavador2)).toBe(true);
      expect((await service.mias({ estado: 'REVISADA' }, actores.lavador2)).every((x) => x.estado === 'REVISADA')).toBe(true);
    });

    it('asignadas: solo las que asigné yo, sea cual sea mi rol', async () => {
      const t = await crear('lider', 'lavador');
      const delVecino = await crear('liderVecino', 'lavadorVecino');
      const delLider = (await service.asignadas({}, actores.lider)).map((x) => x.id);
      expect(delLider).toContain(t.id);
      expect(delLider).not.toContain(delVecino.id);
      for (const quien of ['supervisor', 'admin', 'superAdmin', 'lavador', 'supervisorLejano']) {
        const lista = (await service.asignadas({}, actores[quien])).map((x) => x.id);
        expect(lista, quien).not.toContain(t.id);
        expect(lista, quien).not.toContain(delVecino.id);
      }
    });

    it('todas: solo Admin y Super Admin ven las tareas de cualquier persona', async () => {
      const t = await crear('lider', 'lavador');
      const delVecino = await crear('liderVecino', 'lavadorVecino');
      for (const quien of ['admin', 'superAdmin']) {
        expect((await service.todas({}, actores[quien])).map((x) => x.id), quien).toEqual(expect.arrayContaining([t.id, delVecino.id]));
      }
      for (const quien of ['supervisor', 'lider', 'lavador']) {
        await expect(service.todas({}, actores[quien]), quien).rejects.toThrow('Solo un Admin o Super Admin');
      }
    });

    it('detalle: el responsable, quien asignó y el administrador; nadie más', async () => {
      const t = await crear('lider', 'lavador');
      for (const quien of ['lavador', 'lider', 'admin', 'superAdmin']) {
        expect((await service.detalle(t.id, actores[quien])).id, quien).toBe(t.id);
      }
      for (const quien of ['supervisor', 'lavador2', 'liderVecino', 'supervisorLejano', 'lavadorLejano']) {
        await expect(service.detalle(t.id, actores[quien]), quien).rejects.toThrow('No tienes acceso a esta tarea.');
      }
      await expect(service.detalle('00000000-0000-4000-8000-000000000000', actores.admin)).rejects.toThrow('La tarea no existe.');
    });
  });

  describe('vencidas', () => {
    it('una Pendiente con la fecha pasada se marca vencida y se avisa una sola vez a ambos', async () => {
      const t = await crear('lider', 'lavador', { fechaLimite: '2020-01-01T00:00:00Z' });
      expect(t.vencida).toBe(true);
      expect((await service.mias({ soloVencidas: true }, actores.lavador)).map((x) => x.id)).toContain(t.id);

      await service.avisarVencidas(new Date(), [t.id]);
      const lista = await env.esperar(async () => {
        const l = await avisos('TAREA_VENCIDA', t.id);
        return l.length >= 2 ? l : null;
      });
      expect(lista.map((a) => a.userId).sort()).toEqual([ids.lavador, ids.lider].sort());

      await service.avisarVencidas(new Date(), [t.id]);
      expect(await avisos('TAREA_VENCIDA', t.id)).toHaveLength(2);
    });

    it('una Completada o Cancelada con fecha pasada no es vencida ni se avisa', async () => {
      const t = await crear('lider', 'lavador', { fechaLimite: '2020-01-01T00:00:00Z' });
      await service.cancelar({ id: t.id }, actores.lider);
      await service.avisarVencidas(new Date(), [t.id]);
      expect(await avisos('TAREA_VENCIDA', t.id)).toHaveLength(0);
      expect((await service.detalle(t.id, actores.lider)).vencida).toBe(false);
    });
  });

  describe('tareas que nacen de un informe', () => {
    it('se crean desde la novedad, una sola vez, con su origen', async () => {
      const planId = `00000000-0000-4000-8000-${String(Date.now()).slice(-12).padStart(12, '0')}`;
      const datos = { informeId: '11111111-1111-4111-8111-111111111111', planId, titulo: 'Piso mojado', descripcion: 'Cerca de la bahía 2', asignadoAId: ids.lavador, agencia: 'Norte' };
      const primera = await service.crearDesdePlan(datos, actores.lider);
      const repetida = await service.crearDesdePlan(datos, actores.lider);
      expect(repetida.id).toBe(primera.id);
      const t = await service.detalle(primera.id, actores.lider);
      expect(t).toMatchObject({ titulo: 'Piso mojado', descripcion: 'Tarea generada de la agencia Norte.\nCerca de la bahía 2', estado: 'PENDIENTE', asignadoPor: { id: ids.lider } });
      expect(t.origen?.informeId).toBe(datos.informeId);
      expect(t.historial[0].detalle).toBe('Desde un informe de inspección');
    });

    it('sin descripción se usa el título, y el responsable debe estar en el alcance de quien guarda el informe', async () => {
      const t = await service.crearDesdePlan({ informeId: '11111111-1111-4111-8111-111111111111', planId: '22222222-2222-4222-8222-222222222222', titulo: 'Solo título', descripcion: '', asignadoAId: ids.lavador, agencia: 'Norte' }, actores.lider);
      expect((await service.detalle(t.id, actores.lider)).descripcion).toBe('Tarea generada de la agencia Norte.\nSolo título');
      await expect(
        service.crearDesdePlan({ informeId: '11111111-1111-4111-8111-111111111111', planId: '33333333-3333-4333-8333-333333333333', titulo: 'x', descripcion: 'y', asignadoAId: ids.lavadorLejano, agencia: 'Norte' }, actores.lider),
      ).rejects.toThrow('fuera de tu alcance');
    });

    it('avisa al responsable de cada tarea con el número del informe', async () => {
      const t = await service.crearDesdePlan({ informeId: '11111111-1111-4111-8111-111111111111', planId: '44444444-4444-4444-8444-444444444444', titulo: 'Aviso', descripcion: 'd', asignadoAId: ids.lavador2, agencia: 'Norte' }, actores.lider);
      await service.avisarTareasDeInforme([t.id], { id: '11111111-1111-4111-8111-111111111111', numero: 'INF-2031-0001' }, actores.lider);
      const aviso = await env.esperar(async () => (await avisos('TAREA_ASIGNADA', t.id))[0]);
      expect(aviso.mensaje).toContain('INF-2031-0001');
      expect(aviso.userId).toBe(ids.lavador2);
    });
  });
});
