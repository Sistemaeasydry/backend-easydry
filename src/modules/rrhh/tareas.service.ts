import { rolDeUsuario } from '../../common/permisos/alias-roles.js';
import { BadRequestException, ForbiddenException, Injectable, Logger, NotFoundException } from '@nestjs/common';
import type { Prisma, TipoNotificacion } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service.js';
import { StorageService } from '../storage/storage.service.js';
import { NotificationsService } from '../notifications/notifications.service.js';
import { resolverAlcance } from '../../common/permisos/alcance.js';
import { tienePermiso } from '../../common/permisos/capacidades.js';
import { FUNCION, tieneFuncion } from '../../common/permisos/funciones.js';
import type { AdjuntoTareaDto, CancelarTareaDto, CompletarTareaDto, CrearTareaDto, ListarTareasDto, ReasignarTareaDto, RevisarTareaDto } from './dto/rrhh.dto.js';
import { MAX_ADJUNTOS, MAX_BYTES_ADJUNTO, NUMERO_TAREA, personaEnAlcance, tareaVencida, whereUsuariosEnAlcance } from './rrhh.reglas.js';
import { apellidosNombres } from '../../common/utils/nombre-persona.js';

const AMBITO_PERSONA = { agenciaId: true, regionId: true, agencia: { select: { nombre: true, regionId: true } }, bodega: { select: { regionId: true } } } as const;

const INCLUIR_TAREA = {
  asignadoA: { select: { nivel: true, role: { select: { categoria: true } }, id: true, name: true, lastname: true, estado: true, ...AMBITO_PERSONA } },
  asignadoPor: { select: { id: true, name: true, lastname: true } },
  adjuntos: { orderBy: { createdAt: 'asc' } },
  historial: { orderBy: { createdAt: 'asc' } },
} satisfies Prisma.TareaRrhhInclude;

type TareaCompleta = Prisma.TareaRrhhGetPayload<{ include: typeof INCLUIR_TAREA }>;

const nombreDe = (u: { name: string; lastname: string } | null | undefined) => (u ? apellidosNombres(u) : '');

export interface DatosTareaDeInforme {
  informeId: string;
  planId: string;
  titulo: string;
  descripcion: string;
  asignadoAId: string;
  /** Agencia inspeccionada: se nombra en la descripción de la tarea. */
  agencia: string;
  /** Fotos del plan, ya revisadas con `prepararFotosDeInforme`. */
  adjuntos?: Prisma.TareaAdjuntoCreateWithoutTareaInput[];
  /** Fecha límite del plan: pasa a ser la de la tarea. */
  fechaLimite?: Date;
  /** Máquinas (código · nombre) de un plan de mantenimiento: se nombran en la descripción. */
  maquinas?: string[];
}

/**
 * Tareas del personal. Toda tarea tiene un solo responsable (obligatorio), salvo las que nacen de una novedad de informe, donde
 * crearla es opcional. Estados: Pendiente → Completada → Revisada, más Cancelada. Asignan quienes tienen `rrhh.tareas.asignar` y
 * solo a personas dentro de su alcance. Cada tarea la ven únicamente su responsable y quien la asignó, que es quien le hace
 * seguimiento y la revisa; ningún otro rol ve las de otros. La excepción es ADMIN y SUPER_ADMIN, que las consultan todas en su
 * sección aparte, sin poder gestionar las que no asignaron.
 */
@Injectable()
export class TareasService {
  private readonly logger = new Logger(TareasService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly storage: StorageService,
    private readonly notifications: NotificationsService,
  ) {}

  // ───────────────────────── Reglas de acceso ─────────────────────────

  private esAdmin = (user: any) => tieneFuncion(user, FUNCION.ADMINISTRADOR);

  /** Puede ver la tarea: el responsable, quien la asignó, quien la tuvo o la reasignó y, solo para consultarla, un administrador. */
  private puedeVer(user: any, t: TareaCompleta): boolean {
    const yo = String(user.id);
    return t.asignadoAId === yo || t.asignadoPorId === yo || this.esAdmin(user) || this.laReasigno(yo, t);
  }

  /** ¿Pasó esta tarea a otra persona, o fue quien la reasignó? (la sigue viendo, solo para consulta). */
  private laReasigno(yo: string, t: TareaCompleta): boolean {
    return t.historial.some((h) => h.accion === 'REASIGNADA' && (h.actorId === yo || h.usuarioDesdeId === yo));
  }

  /**
   * Quien puede reasignar una tarea de informe como responsable: el primer responsable (o, si quien la creó la reasignó, la persona a quien se la
   * pasó). Sigue pudiendo corregir a quién se la pasó mientras la tarea no esté Completada. Quien la recibe de él no puede volver a pasarla.
   */
  private raizDeReasignacion(t: TareaCompleta): string {
    const movimientos = t.historial.filter((h) => h.accion === 'REASIGNADA');
    let raiz: string | null = movimientos.length ? (movimientos[0].usuarioDesdeId ?? null) : t.asignadoAId;
    for (const m of movimientos) if (m.actorId === t.asignadoPorId) raiz = m.usuarioHaciaId ?? null;
    return raiz ?? t.asignadoAId;
  }

  /** Tareas de informe: ¿puede este usuario reasignarla ahora? (Pendiente, y como responsable o, si el responsable ya no está activo, como creador.) */
  private puedeReasignar(user: any, t: TareaCompleta): boolean {
    if (t.estado !== 'PENDIENTE') return false;
    const yo = String(user.id);
    // Quien asignó una tarea normal la reasigna (el permiso de reasignar lo exige la ruta). En las de informe: el primer responsable con su casilla, o quien creó el informe si el responsable ya no está activo.
    if (!t.informeId) return this.puedeGestionar(user, t);
    // Quien se quedó con un plan sin poder asignar tareas tampoco puede pasárselo después a otra persona.
    if (t.asignadoPorId === yo && t.asignadoAId === yo && !tienePermiso(user, 'rrhh.tareas.asignar')) return false;
    if (this.raizDeReasignacion(t) === yo && tienePermiso(user, 'rrhh.tareas.reasignar.informe')) return true;
    return this.puedeGestionar(user, t) && t.asignadoA.estado !== 1;
  }

  /** Revisa, cancela o reasigna: solo quien asignó la tarea. */
  private puedeGestionar(user: any, t: TareaCompleta): boolean {
    return t.asignadoPorId === String(user.id);
  }

  /** Quien asigna, con la forma que espera `personaEnAlcance` (la región sale de su agencia o de su bodega si no la trae). */
  private comoPersona(user: any) {
    const regionDeAgencia = user?.agencia?.regionId ?? user?.agencia?.region?.id ?? null;
    return { agenciaId: user?.agenciaId ?? null, regionId: user?.regionId ?? null, agencia: { regionId: regionDeAgencia }, bodega: { regionId: user?.bodega?.regionId ?? null } };
  }

  /**
   * Las tareas van en todas las direcciones: hacia abajo y de lado (la persona está en mi alcance) y hacia arriba (yo estoy en el alcance
   * de la persona, que es quien coordina mi agencia o mi región). Nunca fuera de esos dos casos.
   */
  private puedeAsignarA(user: any, persona: any): boolean {
    if (personaEnAlcance(resolverAlcance(user), persona)) return true;
    const alcanceDePersona = resolverAlcance({ id: persona.id, regionId: persona.regionId, agenciaId: persona.agenciaId, bodega: persona.bodega, role: persona.role, roleDetails: persona.role });
    return personaEnAlcance(alcanceDePersona, this.comoPersona(user));
  }

  /** Valida a quién se asigna: activo, puede recibir tareas, está a mi alcance (o yo al suyo) y no es la misma persona. */
  async validarResponsable(user: any, asignadoAId: string) {
    if (asignadoAId === String(user.id)) throw new BadRequestException('No puedes asignarte una tarea a ti mismo.');
    return this.personaQueRecibe(user, asignadoAId);
  }

  /**
   * El responsable de un plan de acción: además de las reglas normales, quien hace el informe puede quedarse con el plan (es la única
   * forma de asignarse una tarea). Para dárselo a otra persona necesita el permiso de asignar tareas.
   */
  async validarResponsableDePlan(user: any, asignadoAId: string) {
    if (asignadoAId !== String(user.id) && !tienePermiso(user, 'rrhh.tareas.asignar')) {
      throw new ForbiddenException('Tu rol solo permite asignarte los planes a ti mismo.');
    }
    return this.personaQueRecibe(user, asignadoAId);
  }

  private async personaQueRecibe(user: any, asignadoAId: string) {
    const persona = await this.prisma.user.findUnique({
      where: { id: asignadoAId },
      select: { id: true, estado: true, name: true, lastname: true, role: { select: { namerol: true, ambito: true, capacidades: true } }, ...AMBITO_PERSONA },
    });
    if (!persona || persona.estado !== 1) throw new BadRequestException('La persona elegida no existe o está inactiva.');
    if (!persona.role?.capacidades?.includes('rrhh.tareas.propias')) throw new BadRequestException('Esa persona no recibe tareas de RRHH.');
    if (asignadoAId !== String(user.id) && !this.puedeAsignarA(user, persona)) throw new ForbiddenException('Esa persona está fuera de tu alcance.');
    return persona;
  }

  // ───────────────────────── Adjuntos ─────────────────────────

  private async prepararAdjuntos(adjuntos: AdjuntoTareaDto[] | undefined, userId: string, etapa: 'ASIGNACION' | 'RESPUESTA') {
    const lista = adjuntos ?? [];
    if (lista.length > MAX_ADJUNTOS) throw new BadRequestException(`Máximo ${MAX_ADJUNTOS} archivos por tarea.`);
    const claves = new Set<string>();
    const resultado: Prisma.TareaAdjuntoCreateWithoutTareaInput[] = [];
    for (const a of lista) {
      const ins = await this.storage.inspectEvidence(a.url, { prefix: `rrhh/tareas/${userId}/`, sinLimiteDuracion: true });
      if (ins.sizeBytes > MAX_BYTES_ADJUNTO) throw new BadRequestException(`«${a.nombre}» pesa más de ${MAX_BYTES_ADJUNTO / 1024 / 1024} MB.`);
      if (claves.has(ins.key)) continue;
      claves.add(ins.key);
      resultado.push({ etapa, key: ins.key, nombre: a.nombre, mime: ins.mimeType, tamanioBytes: ins.sizeBytes, tipo: ins.kind, subidoPorId: userId });
    }
    return resultado;
  }

  /**
   * Las fotos de un plan de acción como adjuntos de su tarea (el mismo archivo, sin copiarlo). Solo valen fotos de informes de una
   * agencia que quien guarda alcanza: la dirección llega del cliente y no puede servir para abrir otros archivos. Va antes de la
   * transacción porque consulta el almacenamiento.
   */
  async prepararFotosDeInforme(fotos: string[], user: any): Promise<Prisma.TareaAdjuntoCreateWithoutTareaInput[]> {
    const claves = [...new Set(fotos.map((f) => this.storage.keyFromUrl(f)))];
    const resultado: Prisma.TareaAdjuntoCreateWithoutTareaInput[] = new Array(claves.length);
    // Cada foto son dos consultas al almacenamiento: con decenas de fotos, lanzarlas todas a la vez satura la conexión y el
    // guardado se queda esperando. Se revisan de a pocas, y el primer error corta el resto.
    let siguiente = 0;
    const trabajador = async () => {
      while (siguiente < claves.length) {
        const i = siguiente++;
        const clave = claves[i];
        const agencia = /^agencias\/([^/]+)\/auditorias\/informes\//i.exec(clave ?? '')?.[1];
        if (!clave || !agencia || clave.includes('..') || !(await this.storage.agenciaSegmentoEnAlcance(user, agencia))) {
          throw new BadRequestException('Una foto de un plan de acción no es una evidencia de informes a tu alcance.');
        }
        const ins = await this.storage.inspectEvidence(clave, { prefix: 'agencias/', sinLimiteDuracion: true });
        const extension = ins.key.split('.').pop()!.toLowerCase();
        resultado[i] = { etapa: 'ASIGNACION', key: ins.key, nombre: `Foto ${i + 1}.${extension}`, mime: ins.mimeType, tamanioBytes: ins.sizeBytes, tipo: ins.kind, subidoPorId: String(user.id) };
      }
    };
    await Promise.all(Array.from({ length: Math.min(4, claves.length) }, trabajador));
    return resultado;
  }

  // ───────────────────────── Presentación ─────────────────────────

  private async presentar(tareas: TareaCompleta[], user?: any) {
    const ahora = new Date();
    const yo = user?.id ? String(user.id) : null;
    const informeIds = [...new Set(tareas.map((t) => t.informeId).filter(Boolean))] as string[];
    const actorIds = [...new Set(tareas.flatMap((t) => t.historial.map((h) => h.actorId)))];
    const [informes, actores] = await Promise.all([
      informeIds.length ? this.prisma.informeInspeccion.findMany({ where: { id: { in: informeIds } }, select: { id: true, numero: true } }) : [],
      actorIds.length ? this.prisma.user.findMany({ where: { id: { in: actorIds } }, select: { id: true, name: true, lastname: true } }) : [],
    ]);
    const numeroInforme = new Map(informes.map((i) => [i.id, i.numero]));
    const nombreActor = new Map(actores.map((a) => [a.id, nombreDe(a)]));
    return tareas.map((t) => ({
      id: t.id,
      numero: NUMERO_TAREA(t.numero),
      titulo: t.titulo,
      descripcion: t.descripcion,
      fechaLimite: t.fechaLimite,
      estado: t.estado,
      vencida: tareaVencida(t, ahora),
      asignadoA: { id: t.asignadoA.id, nombre: apellidosNombres(t.asignadoA), agencia: t.asignadoA.agencia?.nombre ?? null, activo: t.asignadoA.estado === 1, departamento: t.asignadoA.role?.categoria ?? null, nivel: t.asignadoA.nivel ?? null },
      asignadoPor: { id: t.asignadoPor.id, nombre: apellidosNombres(t.asignadoPor) },
      respuesta: t.respuesta,
      creadaEn: t.createdAt,
      completadaEn: t.completadaEn,
      revisadaEn: t.revisadaEn,
      canceladaEn: t.canceladaEn,
      motivoCancelacion: t.motivoCancelacion,
      origen: t.informeId ? { informeId: t.informeId, numero: numeroInforme.get(t.informeId) ?? null } : null,
      /** Para quien mira: la reasignó o la tuvo y ahora es de otra persona (la ve como «Reasignada», solo para consulta). */
      reasignadaPorMi: !!yo && t.asignadoAId !== yo && t.asignadoPorId !== yo && this.laReasigno(yo, t),
      puedeReasignar: !!user && this.puedeReasignar(user, t),
      adjuntos: t.adjuntos.map((a) => ({ id: a.id, etapa: a.etapa, key: a.key, nombre: a.nombre, mime: a.mime, tamanioBytes: a.tamanioBytes, tipo: a.tipo })),
      historial: t.historial.map((h) => ({ id: h.id, accion: h.accion, actor: nombreActor.get(h.actorId) ?? '', detalle: h.detalle, fecha: h.createdAt })),
    }));
  }

  private async cargar(id: string): Promise<TareaCompleta> {
    const t = await this.prisma.tareaRrhh.findUnique({ where: { id }, include: INCLUIR_TAREA });
    if (!t) throw new NotFoundException('La tarea no existe.');
    return t;
  }

  private async presentarUna(id: string, user?: any) {
    return (await this.presentar([await this.cargar(id)], user))[0];
  }

  private avisar(userIds: string[], titulo: string, mensaje: string, tarea: { id: string; numero: number }, tipo: TipoNotificacion) {
    return this.notifications.notificarUsuarios(userIds, titulo, mensaje, { tareaId: tarea.id, numero: NUMERO_TAREA(tarea.numero) }, { tipo, entidadTipo: 'TAREA_RRHH', entidadId: tarea.id });
  }

  // ───────────────────────── Consultas ─────────────────────────

  private filtros(dto: ListarTareasDto): Prisma.TareaRrhhWhereInput {
    const ahora = new Date();
    return {
      ...(dto.estado ? { estado: dto.estado } : {}),
      ...(dto.soloVencidas ? { estado: 'PENDIENTE', fechaLimite: { lt: ahora } } : {}),
      ...(dto.asignadoAId ? { asignadoAId: dto.asignadoAId } : {}),
    };
  }

  /** Mis tareas: las que me asignaron. */
  async mias(dto: ListarTareasDto, user: any) {
    const tareas = await this.prisma.tareaRrhh.findMany({
      where: { ...this.filtros(dto), asignadoAId: String(user.id) },
      include: INCLUIR_TAREA,
      orderBy: { createdAt: 'desc' },
      take: 500,
    });
    return this.presentar(tareas, user);
  }

  /** Tareas que asigné yo, para darles seguimiento, y las que reasigné o tuve y pasé a otra persona (solo para consulta). */
  async asignadas(dto: ListarTareasDto, user: any) {
    const yo = String(user.id);
    const tareas = await this.prisma.tareaRrhh.findMany({
      where: {
        ...this.filtros(dto),
        OR: [{ asignadoPorId: yo }, { historial: { some: { accion: 'REASIGNADA', OR: [{ actorId: yo }, { usuarioDesdeId: yo }] } } }],
      },
      include: INCLUIR_TAREA,
      orderBy: { createdAt: 'desc' },
      take: 500,
    });
    return this.presentar(tareas, user);
  }

  /** Todas las tareas, de cualquier persona: solo para consulta de ADMIN y SUPER_ADMIN. */
  async todas(dto: ListarTareasDto, user: any) {
    if (!this.esAdmin(user)) throw new ForbiddenException('Solo un Admin o Super Admin puede ver todas las tareas.');
    const tareas = await this.prisma.tareaRrhh.findMany({
      where: this.filtros(dto),
      include: INCLUIR_TAREA,
      orderBy: { createdAt: 'desc' },
      take: 500,
    });
    return this.presentar(tareas, user);
  }

  async detalle(id: string, user: any) {
    const t = await this.cargar(id);
    if (!this.puedeVer(user, t)) throw new ForbiddenException('No tienes acceso a esta tarea.');
    return (await this.presentar([t], user))[0];
  }

  /** Personas a las que puedo asignar una tarea: activas, que reciben tareas, a mi alcance o con mi agencia o región en el suyo, y distintas de mí. */
  async asignables(user: any, tareaId?: string) {
    // Reasignando una tarea de informe como responsable no se le puede devolver a quien la creó: se excluye de la lista.
    const excluirCreador = tareaId ? (await this.prisma.tareaRrhh.findUnique({ where: { id: tareaId }, select: { asignadoPorId: true, informeId: true } })) : null;
    const sinCreador = excluirCreador?.informeId && excluirCreador.asignadoPorId !== String(user.id) ? excluirCreador.asignadoPorId : null;
    const alcance = resolverAlcance(user);
    const yo = this.comoPersona(user);
    const regionYo = yo.regionId ?? yo.agencia.regionId ?? yo.bodega.regionId;
    // Hacia arriba: quienes tienen alcance nacional, o el regional/de agencia que me incluye.
    const superiores: Prisma.UserWhereInput[] = [
      { role: { ambito: 'GLOBAL' } },
      ...(regionYo ? [{ role: { ambito: 'REGION' }, OR: [{ regionId: regionYo }, { bodega: { regionId: regionYo } }] } as Prisma.UserWhereInput] : []),
      ...(yo.agenciaId ? [{ role: { ambito: 'AGENCIA' }, agenciaId: yo.agenciaId } as Prisma.UserWhereInput] : []),
    ];
    const personas = await this.prisma.user.findMany({
      where: {
        AND: [
          // Con alcance nacional el filtro de alcance es `{}` (todos); dentro de un `OR` ese `{}` no se comporta como «todos», así que se omite.
          alcance.tipo === 'GLOBAL' ? {} : { OR: [whereUsuariosEnAlcance(alcance) as Prisma.UserWhereInput, ...superiores] },
          { estado: 1, id: { notIn: [String(user.id), ...(sinCreador ? [sinCreador] : [])] }, role: { capacidades: { has: 'rrhh.tareas.propias' } } },
        ],
      },
      select: { id: true, name: true, lastname: true, role: { select: { namerol: true } }, agencia: { select: { nombre: true } } },
      orderBy: [{ name: 'asc' }, { lastname: 'asc' }],
      take: 1000,
    });
    return personas.map((p) => ({ id: p.id, nombre: apellidosNombres(p), rol: p.role?.namerol ?? '', agencia: p.agencia?.nombre ?? null }));
  }

  /** Tareas Pendientes que asigné y cuyo responsable ya no está activo: debo reasignarlas. */
  async sinResponsableActivo(user: any) {
    const tareas = await this.prisma.tareaRrhh.findMany({
      where: { estado: 'PENDIENTE', asignadoPorId: String(user.id), asignadoA: { estado: 0 } },
      include: INCLUIR_TAREA,
      orderBy: { createdAt: 'asc' },
      take: 500,
    });
    return this.presentar(tareas, user);
  }

  // ───────────────────────── Acciones ─────────────────────────

  async crear(dto: CrearTareaDto, user: any) {
    const titulo = dto.titulo.trim();
    if (!titulo) throw new BadRequestException('El título es obligatorio.');
    const fechaLimite = dto.fechaLimite ? new Date(dto.fechaLimite) : null;
    if (fechaLimite && Number.isNaN(fechaLimite.getTime())) throw new BadRequestException('La fecha límite no es válida.');
    const persona = await this.validarResponsable(user, dto.asignadoAId);
    const adjuntos = await this.prepararAdjuntos(dto.adjuntos, String(user.id), 'ASIGNACION');

    const tarea = await this.prisma.tareaRrhh.create({
      data: {
        titulo,
        descripcion: dto.descripcion?.trim() ?? '',
        fechaLimite,
        asignadoAId: persona.id,
        asignadoPorId: String(user.id),
        agenciaId: persona.agenciaId ?? null,
        regionId: persona.regionId ?? persona.agencia?.regionId ?? persona.bodega?.regionId ?? null,
        adjuntos: { create: adjuntos },
        historial: { create: { accion: 'ASIGNADA', actorId: String(user.id), detalle: null } },
      },
    });
    await this.avisar([persona.id], 'Nueva tarea asignada', `${nombreDe(user)} te asignó «${titulo}».`, tarea, 'TAREA_ASIGNADA');
    return this.presentarUna(tarea.id, user);
  }

  /**
   * Tarea que nace de un plan de acción de un informe. La llama el servicio de informes al guardar el informe. Idempotente por plan:
   * guardar dos veces no duplica la tarea. El responsable debe estar en el alcance de quien guarda el informe.
   */
  async crearDesdePlan(datos: DatosTareaDeInforme, user: any, tx?: Prisma.TransactionClient) {
    const db = tx ?? this.prisma;
    const existente = await db.tareaRrhh.findUnique({ where: { planId: datos.planId }, select: { id: true } });
    if (existente) return existente;
    // El permiso para dárselo a otro ya lo revisó el informe al guardarse (validarResponsableDePlan).
    const persona = await this.personaQueRecibe(user, datos.asignadoAId);
    const tarea = await db.tareaRrhh.create({
      data: {
        titulo: (datos.titulo || datos.descripcion).trim().slice(0, 150) || 'Tarea de informe',
        descripcion: `Tarea generada de la agencia ${datos.agencia}.
${(datos.descripcion || datos.titulo).trim()}${datos.maquinas?.length ? `\nMáquinas: ${datos.maquinas.join('; ')}` : ''}`.slice(0, 2000),
        fechaLimite: datos.fechaLimite ?? null,
        asignadoAId: persona.id,
        asignadoPorId: String(user.id),
        agenciaId: persona.agenciaId ?? null,
        regionId: persona.regionId ?? persona.agencia?.regionId ?? persona.bodega?.regionId ?? null,
        informeId: datos.informeId,
        planId: datos.planId,
        adjuntos: { create: datos.adjuntos ?? [] },
        historial: { create: { accion: 'ASIGNADA', actorId: String(user.id), detalle: 'Desde un informe de inspección' } },
      },
    });
    return tarea;
  }

  /** Avisos de las tareas que nacieron de un informe: uno por tarea y uno del informe por responsable. */
  async avisarTareasDeInforme(tareaIds: string[], informe: { id: string; numero: string }, user: any) {
    if (!tareaIds.length) return;
    const tareas = await this.prisma.tareaRrhh.findMany({ where: { id: { in: tareaIds } }, select: { id: true, numero: true, titulo: true, asignadoAId: true } });
    for (const t of tareas) {
      await this.notifications.notificarUsuarios(
        [t.asignadoAId],
        'Nueva tarea desde un informe',
        `${nombreDe(user)} te asignó «${t.titulo}» desde el informe ${informe.numero}.`,
        { tareaId: t.id, numero: NUMERO_TAREA(t.numero), informeId: informe.id },
        { tipo: 'TAREA_ASIGNADA', entidadTipo: 'TAREA_RRHH', entidadId: t.id },
      );
    }
  }

  async completar(dto: CompletarTareaDto, user: any) {
    const t = await this.cargar(dto.id);
    if (t.asignadoAId !== String(user.id)) throw new ForbiddenException('Solo el responsable puede completar la tarea.');
    if (t.estado !== 'PENDIENTE') throw new BadRequestException('Solo se puede completar una tarea Pendiente.');
    const respuesta = dto.respuesta.trim();
    if (!respuesta) throw new BadRequestException('Escribe una respuesta.');
    const adjuntos = await this.prepararAdjuntos(dto.adjuntos, String(user.id), 'RESPUESTA');
    if (adjuntos.length === 0) throw new BadRequestException('Adjunta al menos una evidencia.');

    // Una tarea que uno mismo se asignó (desde un plan de informe) queda finalizada al completarla: no hay quién más la revise.
    const propia = t.asignadoPorId === t.asignadoAId;
    const ahora = new Date();
    await this.prisma.tareaRrhh.update({
      where: { id: t.id },
      data: {
        estado: propia ? 'REVISADA' : 'COMPLETADA',
        respuesta,
        completadaEn: ahora,
        ...(propia ? { revisadaEn: ahora, revisadaPorId: String(user.id) } : {}),
        adjuntos: { create: adjuntos },
        historial: { create: { accion: 'COMPLETADA', actorId: String(user.id), detalle: null } },
      },
    });
    await this.sincronizarPlan(t.planId, 'COMPLETADO', user, t.titulo);
    if (!propia) await this.avisar([t.asignadoPorId], 'Tarea completada', `${nombreDe(t.asignadoA)} completó «${t.titulo}». Revísala.`, t, 'TAREA_COMPLETADA');
    return this.presentarUna(t.id, user);
  }

  /**
   * El plan de acción de un informe sigue a su tarea: completada la tarea, el plan queda completado (con su fecha); si quien la asignó la
   * devuelve, el plan vuelve a estar en proceso. Nunca toca un plan cancelado. Un fallo aquí no deshace la acción de la tarea.
   */
  private async sincronizarPlan(planId: string | null, estado: 'COMPLETADO' | 'EN_PROCESO', user: any, titulo: string) {
    if (!planId) return;
    try {
      const plan = await this.prisma.informePlanAccion.findUnique({ where: { id: planId }, select: { id: true, estado: true, informeId: true, completadoEn: true } });
      if (!plan || plan.estado === 'CANCELADO' || plan.estado === estado) return;
      await this.prisma.informePlanAccion.update({ where: { id: plan.id }, data: { estado, completadoEn: estado === 'COMPLETADO' ? plan.completadoEn ?? new Date() : null } });
      await this.prisma.informeHistorial.create({
        data: {
          informeId: plan.informeId,
          accion: 'SEGUIMIENTO_PLAN',
          usuarioId: String(user.id),
          usuarioNombre: nombreDe(user) || 'Sistema',
          rol: rolDeUsuario(user),
          detalle: `Plan «${titulo.slice(0, 60)}»: ${plan.estado} → ${estado} (por su tarea).`,
        },
      });
    } catch (e) {
      this.logger.warn(`No se pudo actualizar el plan ${planId} desde su tarea: ${e}`);
    }
  }

  async revisar(dto: RevisarTareaDto, user: any) {
    const t = await this.cargar(dto.id);
    if (!this.puedeGestionar(user, t)) throw new ForbiddenException('Solo quien asignó la tarea puede revisarla.');
    if (t.estado !== 'COMPLETADA') throw new BadRequestException('Solo se puede revisar una tarea Completada.');
    if (dto.accion === 'APROBAR') {
      await this.prisma.tareaRrhh.update({
        where: { id: t.id },
        data: { estado: 'REVISADA', revisadaEn: new Date(), revisadaPorId: String(user.id), historial: { create: { accion: 'REVISADA', actorId: String(user.id), detalle: null } } },
      });
      await this.avisar([t.asignadoAId], 'Tarea aprobada', `«${t.titulo}» fue revisada y aprobada.`, t, 'TAREA_REVISADA');
    } else {
      const motivo = dto.motivo?.trim();
      if (!motivo) throw new BadRequestException('Escribe el motivo de la devolución.');
      await this.prisma.tareaRrhh.update({
        where: { id: t.id },
        data: { estado: 'PENDIENTE', completadaEn: null, historial: { create: { accion: 'DEVUELTA', actorId: String(user.id), detalle: motivo } } },
      });
      await this.sincronizarPlan(t.planId, 'EN_PROCESO', user, t.titulo);
      await this.avisar([t.asignadoAId], 'Tarea devuelta', `«${t.titulo}» volvió a Pendiente: ${motivo}`, t, 'TAREA_DEVUELTA');
    }
    return this.presentarUna(t.id, user);
  }

  async cancelar(dto: CancelarTareaDto, user: any) {
    const t = await this.cargar(dto.id);
    if (!this.puedeGestionar(user, t)) throw new ForbiddenException('Solo quien asignó la tarea puede cancelarla.');
    if (t.estado !== 'PENDIENTE') throw new BadRequestException('Solo se puede cancelar una tarea Pendiente.');
    const motivo = dto.motivo?.trim() || null;
    await this.prisma.tareaRrhh.update({
      where: { id: t.id },
      data: { estado: 'CANCELADA', canceladaEn: new Date(), motivoCancelacion: motivo, historial: { create: { accion: 'CANCELADA', actorId: String(user.id), detalle: motivo } } },
    });
    await this.avisar([t.asignadoAId], 'Tarea cancelada', `«${t.titulo}» fue cancelada${motivo ? `: ${motivo}` : '.'}`, t, 'TAREA_CANCELADA');
    return this.presentarUna(t.id, user);
  }

  /**
   * Reasignar. Las tareas normales las reasigna quien las asignó. Las que nacen de un informe, además, su responsable (una sola vez: quien la
   * recibe de él ya no puede pasarla, y él puede corregir a quién se la pasó mientras no esté Completada), siempre con el motivo; quien creó el
   * informe solo cuando el responsable ya no está activo.
   */
  async reasignar(dto: ReasignarTareaDto, user: any) {
    const t = await this.cargar(dto.id);
    const yo = String(user.id);
    if (!this.puedeGestionar(user, t) && !(t.informeId && this.raizDeReasignacion(t) === yo && tienePermiso(user, 'rrhh.tareas.reasignar.informe'))) {
      throw new ForbiddenException(t.informeId ? 'Solo puede reasignarla quien la recibió primero, o quien creó el informe si el responsable ya no está activo.' : 'Solo quien asignó la tarea puede reasignarla.');
    }
    if (t.estado !== 'PENDIENTE') throw new BadRequestException('Solo se puede reasignar una tarea Pendiente.');
    if (!this.puedeReasignar(user, t)) {
      throw new ForbiddenException(t.informeId ? 'Esta tarea de informe solo la reasigna quien la recibió primero; quien creó el informe, solo si el responsable ya no está activo.' : 'No tienes permiso para reasignar tareas.');
    }
    if (dto.asignadoAId === t.asignadoAId) throw new BadRequestException('La tarea ya está asignada a esa persona.');
    const comoResponsable = !!t.informeId && !this.puedeGestionar(user, t);
    const motivo = dto.motivo?.trim() || null;
    if (comoResponsable && !motivo) throw new BadRequestException('Escribe el motivo de la reasignación.');
    if (comoResponsable && dto.asignadoAId === t.asignadoPorId) throw new BadRequestException('No se le puede devolver la tarea a quien creó el informe.');
    const nueva = await this.validarResponsable(user, dto.asignadoAId);
    const detalle = `${nombreDe(t.asignadoA)} → ${nombreDe(nueva)}${motivo ? `. Motivo: ${motivo}` : ''}`;
    await this.prisma.tareaRrhh.update({
      where: { id: t.id },
      data: {
        asignadoAId: nueva.id,
        agenciaId: nueva.agenciaId ?? null,
        regionId: nueva.regionId ?? nueva.agencia?.regionId ?? nueva.bodega?.regionId ?? null,
        vencidaAvisadaEn: null,
        historial: { create: { accion: 'REASIGNADA', actorId: yo, detalle, usuarioDesdeId: t.asignadoAId, usuarioHaciaId: nueva.id } },
      },
    });
    await this.avisar([nueva.id], 'Tarea asignada', `${nombreDe(user)} te asignó «${t.titulo}».`, t, 'TAREA_REASIGNADA');
    // Quien la tenía se entera, salvo que haya sido él quien la pasó; quien creó el tarea, cuando la pasó otra persona (con el motivo).
    if (t.asignadoAId !== yo && t.asignadoA.estado === 1) await this.avisar([t.asignadoAId], 'Tarea reasignada', `«${t.titulo}» pasó a ${nombreDe(nueva)}.`, t, 'TAREA_REASIGNADA');
    if (t.asignadoPorId !== yo) await this.avisar([t.asignadoPorId], 'Tarea reasignada', `${nombreDe(user)} pasó «${t.titulo}» de ${nombreDe(t.asignadoA)} a ${nombreDe(nueva)}${motivo ? `. Motivo: ${motivo}` : '.'}`, t, 'TAREA_REASIGNADA');
    return this.presentarUna(t.id, user);
  }

  // ───────────────────────── Tarea diaria ─────────────────────────

  /** Avisa, una sola vez, de las tareas Pendientes cuya fecha límite ya pasó: al responsable y a quien la asignó. */
  async avisarVencidas(ahora = new Date(), soloIds?: string[]): Promise<number> {
    const vencidas = await this.prisma.tareaRrhh.findMany({
      where: { estado: 'PENDIENTE', fechaLimite: { lt: ahora }, vencidaAvisadaEn: null, ...(soloIds ? { id: { in: soloIds } } : {}) },
      select: { id: true, numero: true, titulo: true, asignadoAId: true, asignadoPorId: true },
      take: 500,
    });
    for (const t of vencidas) {
      await this.prisma.tareaRrhh.update({ where: { id: t.id }, data: { vencidaAvisadaEn: ahora } });
      await this.avisar([t.asignadoAId, t.asignadoPorId], 'Tarea vencida', `«${t.titulo}» pasó su fecha límite y sigue Pendiente.`, t, 'TAREA_VENCIDA');
    }
    if (vencidas.length) this.logger.log(`[Cron] ${vencidas.length} tareas vencidas avisadas.`);
    return vencidas.length;
  }
}
