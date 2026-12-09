import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service.js';
import { NotificationsService } from '../notifications/notifications.service.js';
import { StorageService } from '../storage/storage.service.js';
import { apellidosNombres } from '../../common/utils/nombre-persona.js';
import type { CrearComunicadoDto, ListarComunicadosDto } from './dto/rrhh.dto.js';

const MAX_AVISO = 140;

/** El texto de la notificación: el comienzo del mensaje, sin saltos de línea. */
export const resumenAviso = (mensaje: string): string => {
  const plano = mensaje.replace(/\s+/g, ' ').trim();
  return plano.length > MAX_AVISO ? `${plano.slice(0, MAX_AVISO - 1)}…` : plano;
};

/**
 * RRHH > Comunicaciones. Publican Talento Humano, Admin y Super Admin (permiso `comunicaciones.publicar`); las ve todo el personal,
 * sin importar su rol ni agencia. Los destinatarios (todos o personas elegidas) reciben además una notificación.
 */
@Injectable()
export class ComunicadosService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly notifications: NotificationsService,
    private readonly storage: StorageService,
  ) {}

  private static readonly INCLUDE = {
    creadoPor: { select: { id: true, name: true, lastname: true, role: { select: { namerol: true } } } },
    destinatarios: { select: { userId: true, user: { select: { name: true, lastname: true } } } },
  } as const;

  private async presentar(filas: Array<any>, yo: string) {
    const agIds = [...new Set(filas.flatMap((c) => c.agenciaIds as string[]))];
    const reIds = [...new Set(filas.flatMap((c) => c.regionIds as string[]))];
    const [ags, res] = await Promise.all([
      agIds.length ? this.prisma.agencia.findMany({ where: { id: { in: agIds } }, select: { id: true, nombre: true } }) : [],
      reIds.length ? this.prisma.region.findMany({ where: { id: { in: reIds } }, select: { id: true, nombre: true } }) : [],
    ]);
    const nAg = new Map(ags.map((a) => [a.id, a.nombre]));
    const nRe = new Map(res.map((r) => [r.id, r.nombre]));
    return filas.map((c) => ({
      id: c.id as string,
      numero: c.numero as number,
      titulo: c.titulo as string,
      mensaje: c.mensaje as string,
      paraTodos: c.paraTodos as boolean,
      imagenKey: (c.imagenKey ?? null) as string | null,
      creadoPorId: c.creadoPorId as string,
      creadoPorNombre: apellidosNombres(c.creadoPor),
      creadoPorRol: (c.creadoPor.role?.namerol ?? '') as string,
      createdAt: (c.createdAt as Date).toISOString(),
      /** Si me llegó a mí (a todos, o yo estoy entre los destinatarios). */
      paraMi: c.paraTodos || c.destinatarios.some((d: any) => d.userId === yo),
      cantidadDestinatarios: c.destinatarios.length as number,
      /** Criterios con los que se dirigió (agencias, regiones, roles); las personas sueltas van en `destinatarios` solo si no hay criterios. */
      segmentos: {
        agencias: (c.agenciaIds as string[]).map((id) => nAg.get(id) ?? '').filter(Boolean),
        regiones: (c.regionIds as string[]).map((id) => nRe.get(id) ?? '').filter(Boolean),
        roles: c.roles as string[],
      },
      destinatarios: c.paraTodos || c.agenciaIds.length || c.regionIds.length || c.roles.length
        ? []
        : (c.destinatarios as any[]).map((d) => apellidosNombres(d.user)).sort((a, b) => a.localeCompare(b, 'es')),
    }));
  }

  async listar(dto: ListarComunicadosDto, user: any) {
    const page = dto.page ?? 1;
    const pageSize = dto.pageSize ?? 20;
    const [total, filas] = await Promise.all([
      this.prisma.comunicadoRrhh.count(),
      this.prisma.comunicadoRrhh.findMany({
        orderBy: { createdAt: 'desc' },
        skip: (page - 1) * pageSize,
        take: pageSize,
        include: ComunicadosService.INCLUDE,
      }),
    ]);
    return { total, page, pageSize, items: await this.presentar(filas, String(user.id)) };
  }

  /** Comunicados que le llegan a la persona y cuyo aviso emergente todavía no vio (de los últimos 30 días, del más antiguo al más nuevo). */
  async pendientes(user: any) {
    const yo = String(user.id);
    const desde = new Date(Date.now() - 30 * 86_400_000);
    const filas = await this.prisma.comunicadoRrhh.findMany({
      where: {
        createdAt: { gte: desde },
        creadoPorId: { not: yo },
        lecturas: { none: { userId: yo } },
        OR: [{ paraTodos: true }, { destinatarios: { some: { userId: yo } } }],
      },
      orderBy: { createdAt: 'asc' },
      take: 10,
      include: ComunicadosService.INCLUDE,
    });
    return this.presentar(filas, yo);
  }

  async visto(ids: string[], user: any) {
    const existentes = await this.prisma.comunicadoRrhh.findMany({ where: { id: { in: ids } }, select: { id: true } });
    if (existentes.length) {
      await this.prisma.comunicadoLectura.createMany({ data: existentes.map((c) => ({ comunicadoId: c.id, userId: String(user.id) })), skipDuplicates: true });
    }
    return { success: true };
  }

  /** Agencias, regiones y roles con los que se puede dirigir un comunicado. */
  async opciones() {
    const [agencias, regiones, roles] = await Promise.all([
      this.prisma.agencia.findMany({ where: { estado: 1 }, select: { id: true, nombre: true }, orderBy: { nombre: 'asc' } }),
      this.prisma.region.findMany({ where: { estado: 1 }, select: { id: true, nombre: true }, orderBy: { nombre: 'asc' } }),
      this.prisma.role.findMany({ where: { estado: 1 }, select: { namerol: true }, orderBy: { namerol: 'asc' } }),
    ]);
    return { agencias, regiones, roles: roles.map((r) => r.namerol) };
  }

  /** Personal activo al que se le puede dirigir un comunicado. */
  async personal(user: any) {
    const personas = await this.prisma.user.findMany({
      where: { estado: 1, id: { not: String(user.id) } },
      select: { id: true, name: true, lastname: true, role: { select: { namerol: true } }, agencia: { select: { nombre: true } } },
      orderBy: [{ lastname: 'asc' }, { name: 'asc' }],
      take: 3000,
    });
    return personas.map((p) => ({ id: p.id, nombre: apellidosNombres(p), rol: p.role?.namerol ?? '', agencia: p.agencia?.nombre ?? null }));
  }

  async crear(dto: CrearComunicadoDto, user: any) {
    const titulo = dto.titulo.trim();
    const mensaje = dto.mensaje.trim();
    if (!titulo) throw new BadRequestException('Escribe el título del comunicado.');
    if (!mensaje) throw new BadRequestException('Escribe el mensaje del comunicado.');
    const yo = String(user.id);

    let destinos: string[];
    const agenciaIds = dto.paraTodos ? [] : [...new Set(dto.agenciaIds ?? [])];
    const regionIds = dto.paraTodos ? [] : [...new Set(dto.regionIds ?? [])];
    const roles = dto.paraTodos ? [] : [...new Set(dto.roles ?? [])];
    let destinatarios: string[] = [];
    if (dto.paraTodos) {
      destinos = (await this.prisma.user.findMany({ where: { estado: 1, id: { not: yo } }, select: { id: true } })).map((u) => u.id);
    } else {
      const pedidos = [...new Set(dto.userIds ?? [])];
      if (!pedidos.length && !agenciaIds.length && !regionIds.length && !roles.length) {
        throw new BadRequestException('Elige a quién va dirigido: todo el personal, personas, agencias, regiones o roles.');
      }
      const resueltos = new Set<string>();
      if (pedidos.length) {
        const activos = await this.prisma.user.findMany({ where: { id: { in: pedidos }, estado: 1 }, select: { id: true } });
        if (activos.length !== pedidos.length) throw new BadRequestException('Alguna de las personas elegidas ya no está activa. Actualiza la lista.');
        pedidos.forEach((id) => resueltos.add(id));
      }
      const criterios: any[] = [];
      if (agenciaIds.length) criterios.push({ agenciaId: { in: agenciaIds } }, { agenciasIds: { hasSome: agenciaIds } });
      if (regionIds.length) criterios.push({ regionId: { in: regionIds } }, { agencia: { regionId: { in: regionIds } } });
      if (roles.length) criterios.push({ role: { namerol: { in: roles } } });
      if (criterios.length) {
        const porCriterio = await this.prisma.user.findMany({ where: { estado: 1, OR: criterios }, select: { id: true } });
        porCriterio.forEach((u) => resueltos.add(u.id));
        if (!pedidos.length && !porCriterio.length) throw new BadRequestException('Nadie activo coincide con las agencias, regiones o roles elegidos.');
      }
      destinatarios = [...resueltos];
      destinos = destinatarios.filter((id) => id !== yo);
    }

    let imagenKey: string | null = null;
    if (dto.imagenUrl) {
      const ins = await this.storage.inspectEvidence(dto.imagenUrl, { prefix: `rrhh/tareas/${yo}/`, sinLimiteDuracion: true });
      if (ins.kind !== 'IMAGEN') throw new BadRequestException('El archivo del comunicado debe ser una imagen.');
      imagenKey = ins.key;
    }

    const creado = await this.prisma.comunicadoRrhh.create({
      data: {
        titulo,
        mensaje,
        paraTodos: dto.paraTodos,
        creadoPorId: yo,
        imagenKey,
        agenciaIds,
        regionIds,
        roles,
        ...(dto.paraTodos ? {} : { destinatarios: { create: destinatarios.map((userId) => ({ userId })) } }),
      },
      select: { id: true, numero: true },
    });

    await this.notifications.notificarUsuarios(
      destinos,
      titulo,
      resumenAviso(mensaje),
      { comunicadoId: creado.id },
      { tipo: 'COMUNICADO_RRHH', entidadTipo: 'COMUNICADO_RRHH', entidadId: creado.id },
    );
    return { id: creado.id, numero: creado.numero, notificados: destinos.length };
  }

  async eliminar(id: string) {
    const existe = await this.prisma.comunicadoRrhh.findUnique({ where: { id }, select: { id: true } });
    if (!existe) throw new NotFoundException('Ese comunicado ya no existe.');
    await this.prisma.comunicadoRrhh.delete({ where: { id } });
    return { success: true };
  }
}
