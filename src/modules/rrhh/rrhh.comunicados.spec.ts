import { describe, expect, it, vi } from 'vitest';
import { BadRequestException } from '@nestjs/common';
import { ComunicadosService, resumenAviso } from './comunicados.service.js';

const montar = (activos: string[] = ['u1', 'u2', 'u3', 'yo']) => {
  const prisma = {
    user: {
      findMany: vi.fn(async ({ where }: any) => {
        if (where.OR) return [{ id: 'u3' }, { id: 'u4' }];
        const ids: string[] | undefined = where.id?.in;
        const lista = ids ? activos.filter((a) => ids.includes(a)) : activos.filter((a) => a !== where.id?.not);
        return lista.map((id) => ({ id }));
      }),
    },
    agencia: { findMany: vi.fn(async () => [{ id: 'ag1', nombre: 'Quicentro' }]) },
    region: { findMany: vi.fn(async () => []) },
    comunicadoRrhh: {
      create: vi.fn(async () => ({ id: 'c1', numero: 1 })),
      count: vi.fn(async () => 1),
      findMany: vi.fn(),
      findUnique: vi.fn(),
      delete: vi.fn(),
    },
    comunicadoLectura: { createMany: vi.fn(async () => ({ count: 1 })) },
  };
  const notifications = { notificarUsuarios: vi.fn(async () => undefined) };
  const storage = { inspectEvidence: vi.fn(async () => ({ key: 'rrhh/tareas/yo/a.jpg', kind: 'IMAGEN', sizeBytes: 10, mimeType: 'image/jpeg' })) };
  return { prisma, notifications, storage, servicio: new ComunicadosService(prisma as never, notifications as never, storage as never) };
};

describe('RRHH · Comunicados', () => {
  it('para todo el personal notifica a todos los activos menos a quien lo publica', async () => {
    const { servicio, notifications, prisma } = montar();
    const r = await servicio.crear({ titulo: ' Aviso ', mensaje: ' Hola ', paraTodos: true }, { id: 'yo' });
    expect(r.notificados).toBe(3);
    expect(notifications.notificarUsuarios).toHaveBeenCalledWith(['u1', 'u2', 'u3'], 'Aviso', 'Hola', { comunicadoId: 'c1' }, expect.objectContaining({ tipo: 'COMUNICADO_RRHH', entidadId: 'c1' }));
    expect(prisma.comunicadoRrhh.create.mock.calls[0][0].data.destinatarios).toBeUndefined();
  });

  it('dirigido a personas guarda y notifica solo a esas', async () => {
    const { servicio, notifications, prisma } = montar();
    const r = await servicio.crear({ titulo: 'A', mensaje: 'B', paraTodos: false, userIds: ['u1', 'u2', 'u1'] }, { id: 'yo' });
    expect(r.notificados).toBe(2);
    expect(prisma.comunicadoRrhh.create.mock.calls[0][0].data.destinatarios.create).toEqual([{ userId: 'u1' }, { userId: 'u2' }]);
    expect(notifications.notificarUsuarios.mock.calls[0][0]).toEqual(['u1', 'u2']);
  });

  it('dirigido por agencia, región o rol suma a esas personas con las elegidas y guarda los criterios', async () => {
    const { servicio, notifications, prisma } = montar();
    const r = await servicio.crear({ titulo: 'A', mensaje: 'B', paraTodos: false, userIds: ['u1'], agenciaIds: ['ag1'], roles: ['LIDER'] }, { id: 'yo' });
    expect(r.notificados).toBe(3);
    const data = prisma.comunicadoRrhh.create.mock.calls[0][0].data;
    expect(data.destinatarios.create.map((d: any) => d.userId).sort()).toEqual(['u1', 'u3', 'u4']);
    expect(data.agenciaIds).toEqual(['ag1']);
    expect(data.roles).toEqual(['LIDER']);
    expect(notifications.notificarUsuarios.mock.calls[0][0].sort()).toEqual(['u1', 'u3', 'u4']);
    const donde = prisma.user.findMany.mock.calls.find((c: any) => c[0].where.OR)![0].where;
    expect(donde.estado).toBe(1);
    expect(donde.OR).toEqual(expect.arrayContaining([{ agenciaId: { in: ['ag1'] } }, { role: { namerol: { in: ['LIDER'] } } }]));
  });

  it('con una imagen la valida en la carpeta del autor y guarda su clave', async () => {
    const { servicio, prisma, storage } = montar();
    await servicio.crear({ titulo: 'A', mensaje: 'B', paraTodos: true, imagenUrl: 'https://x/rrhh/tareas/yo/a.jpg' }, { id: 'yo' });
    expect(storage.inspectEvidence).toHaveBeenCalledWith('https://x/rrhh/tareas/yo/a.jpg', expect.objectContaining({ prefix: 'rrhh/tareas/yo/' }));
    expect(prisma.comunicadoRrhh.create.mock.calls[0][0].data.imagenKey).toBe('rrhh/tareas/yo/a.jpg');
  });

  it('rechaza como imagen un archivo que no lo es', async () => {
    const { servicio, storage } = montar();
    storage.inspectEvidence.mockResolvedValueOnce({ key: 'k', kind: 'DOCUMENTO', sizeBytes: 1, mimeType: 'application/pdf' });
    await expect(servicio.crear({ titulo: 'A', mensaje: 'B', paraTodos: true, imagenUrl: 'u' }, { id: 'yo' })).rejects.toBeInstanceOf(BadRequestException);
  });

  it('los pendientes son los que le llegan, no ha visto y no escribió; visto los marca una sola vez', async () => {
    const { servicio, prisma } = montar();
    prisma.comunicadoRrhh.findMany.mockResolvedValue([]);
    await servicio.pendientes({ id: 'x' });
    const donde = prisma.comunicadoRrhh.findMany.mock.calls[0][0].where;
    expect(donde.creadoPorId).toEqual({ not: 'x' });
    expect(donde.lecturas).toEqual({ none: { userId: 'x' } });
    expect(donde.OR).toEqual([{ paraTodos: true }, { destinatarios: { some: { userId: 'x' } } }]);
    prisma.comunicadoRrhh.findMany.mockResolvedValue([{ id: 'c1' }]);
    await servicio.visto(['c1', 'c9'], { id: 'x' });
    expect(prisma.comunicadoLectura.createMany).toHaveBeenCalledWith({ data: [{ comunicadoId: 'c1', userId: 'x' }], skipDuplicates: true });
  });

  it('exige al menos una persona cuando no es para todos', async () => {
    const { servicio } = montar();
    await expect(servicio.crear({ titulo: 'A', mensaje: 'B', paraTodos: false, userIds: [] }, { id: 'yo' })).rejects.toBeInstanceOf(BadRequestException);
  });

  it('rechaza personas que ya no están activas', async () => {
    const { servicio, prisma } = montar(['u1']);
    await expect(servicio.crear({ titulo: 'A', mensaje: 'B', paraTodos: false, userIds: ['u1', 'u9'] }, { id: 'yo' })).rejects.toBeInstanceOf(BadRequestException);
    expect(prisma.comunicadoRrhh.create).not.toHaveBeenCalled();
  });

  it('el listado lo ve cualquiera y marca si le llegó', async () => {
    const { servicio, prisma } = montar();
    const base = { titulo: 'T', mensaje: 'M', creadoPorId: 'a', creadoPor: { id: 'a', name: 'Ana', lastname: 'Paz', role: { namerol: 'TALENTO_HUMANO' } }, createdAt: new Date('2026-12-09T10:00:00Z') };
    prisma.comunicadoRrhh.findMany.mockResolvedValue([
      { ...base, agenciaIds: [], regionIds: [], roles: [], id: '1', numero: 1, paraTodos: true, destinatarios: [] },
      { ...base, agenciaIds: [], regionIds: [], roles: [], id: '2', numero: 2, paraTodos: false, destinatarios: [{ userId: 'x', user: { name: 'Luis', lastname: 'Mora' } }] },
    ]);
    const r = await servicio.listar({}, { id: 'x' });
    expect(r.items.map((c) => c.paraMi)).toEqual([true, true]);
    const otro = await servicio.listar({}, { id: 'z' });
    expect(otro.items.map((c) => c.paraMi)).toEqual([true, false]);
    expect(otro.items[1].destinatarios).toHaveLength(1);
  });

  it('el aviso se acorta y no trae saltos de línea', () => {
    expect(resumenAviso('uno\n\ndos   tres')).toBe('uno dos tres');
    expect(resumenAviso('x'.repeat(300)).length).toBe(140);
  });
});
