import { BadRequestException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import type { Prisma } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service.js';
import { StorageService } from '../storage/storage.service.js';
import { NotificationsService } from '../notifications/notifications.service.js';
import { tieneAlgunPermiso } from '../../common/permisos/capacidades.js';
import { rolDeUsuario } from '../../common/permisos/alias-roles.js';
import { apellidosNombres } from '../../common/utils/nombre-persona.js';
import { diaComoFecha, fechaEnEcuador, MAX_BYTES_ADJUNTO } from './rrhh.reglas.js';
import type {
  AprobarSolicitudDto,
  CrearSolicitudDto,
  ListarSolicitudesDto,
  PagarSolicitudDto,
  RechazarSolicitudDto,
  AdjuntoTareaDto,
} from './dto/rrhh.dto.js';
import {
  ESTADOS_ABIERTOS,
  MAX_ADJUNTOS_SOLICITUD,
  MAX_DIAS_VACACIONES,
  NUMERO_SOLICITUD,
  TIPOS_CON_PAGO,
  aDinero,
  conMonto,
  conPago,
  diasEntre,
  puedeResolver,
  seCruzan,
  type EstadoSolicitud,
  type TipoSolicitud,
} from './solicitudes.reglas.js';

/** Quién gestiona: el permiso base o la casilla de la pantalla (ambas otorgan lo mismo). */
export const PERMISOS_GESTIONAR_SOLICITUDES = ['solicitudes.gestionar', 'rrhh-solicitudes.gestionar'];

const ETIQUETA_TIPO: Record<TipoSolicitud, string> = {
  PERMISO: 'permiso',
  VACACIONES: 'vacaciones',
  ADELANTO: 'anticipo de sueldo',
  PRESTAMO: 'préstamo',
  PAGO_VACACIONES: 'pago de vacaciones',
  CERTIFICADO_LABORAL: 'certificado laboral',
};

const FILAS_EXPORTACION = 5000;

const INCLUIR = {
  solicitante: { select: { id: true, name: true, lastname: true, role: { select: { namerol: true } }, agencia: { select: { nombre: true } } } },
  adjuntos: { orderBy: { createdAt: 'asc' as const } },
  historial: { orderBy: { createdAt: 'asc' as const } },
} satisfies Prisma.SolicitudRrhhInclude;

type SolicitudCompleta = Prisma.SolicitudRrhhGetPayload<{ include: typeof INCLUIR }>;

const iso = (d: Date | null | undefined) => (d ? d.toISOString() : null);
const diaDe = (d: Date | null | undefined) => (d ? d.toISOString().slice(0, 10) : null);

/**
 * RRHH · Solicitudes. Cualquier persona pide permisos, vacaciones, anticipos de sueldo, préstamos, pago de vacaciones y certificados
 * laborales; Talento Humano, Admin y Super Admin las gestionan. Cada cambio queda en el historial (que nunca se borra) y, en los pagos, con la foto del comprobante.
 */
@Injectable()
export class SolicitudesService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly storage: StorageService,
    private readonly notifications: NotificationsService,
  ) {}

  // ───────────────────────── Quién es quién ─────────────────────────

  private gestiona(user: any): boolean {
    return tieneAlgunPermiso(user, PERMISOS_GESTIONAR_SOLICITUDES);
  }

  private yo(user: any) {
    return { id: String(user.id), rol: rolDeUsuario(user), gestiona: this.gestiona(user) };
  }

  private nombreDe(u: { name: string; lastname: string } | null | undefined): string {
    return u ? apellidosNombres(u) : '';
  }

  // ───────────────────────── Adjuntos ─────────────────────────

  private async prepararAdjuntos(adjuntos: AdjuntoTareaDto[] | undefined, userId: string, etapa: 'RESPALDO' | 'PAGO') {
    const lista = adjuntos ?? [];
    if (lista.length > MAX_ADJUNTOS_SOLICITUD) throw new BadRequestException(`Máximo ${MAX_ADJUNTOS_SOLICITUD} archivos.`);
    const claves = new Set<string>();
    const resultado: Prisma.SolicitudAdjuntoCreateWithoutSolicitudInput[] = [];
    for (const a of lista) {
      const ins = await this.storage.inspectEvidence(a.url, { prefix: `rrhh/tareas/${userId}/`, sinLimiteDuracion: true });
      if (ins.sizeBytes > MAX_BYTES_ADJUNTO) throw new BadRequestException(`«${a.nombre}» pesa más de ${MAX_BYTES_ADJUNTO / 1024 / 1024} MB.`);
      if (claves.has(ins.key)) continue;
      claves.add(ins.key);
      resultado.push({ etapa, key: ins.key, nombre: a.nombre, mime: ins.mimeType, tamanioBytes: ins.sizeBytes, tipo: ins.kind, subidoPorId: userId });
    }
    return resultado;
  }

  // ───────────────────────── Presentación ─────────────────────────

  private async nombres(ids: Array<string | null | undefined>): Promise<Map<string, string>> {
    const unicos = [...new Set(ids.filter((x): x is string => !!x))];
    if (!unicos.length) return new Map();
    const personas = await this.prisma.user.findMany({ where: { id: { in: unicos } }, select: { id: true, name: true, lastname: true } });
    return new Map(personas.map((p) => [p.id, apellidosNombres(p)]));
  }

  private vistaBase(s: SolicitudCompleta | Omit<SolicitudCompleta, 'adjuntos' | 'historial'>, nombres: Map<string, string>) {
    return {
      id: s.id,
      numero: NUMERO_SOLICITUD(s.numero),
      tipo: s.tipo,
      estado: s.estado,
      solicitante: { id: s.solicitante.id, nombre: this.nombreDe(s.solicitante), rol: s.solicitante.role?.namerol ?? '', agencia: s.solicitante.agencia?.nombre ?? null },
      motivo: s.motivo,
      permisoTipo: s.permisoTipo,
      // Permiso: instante exacto. Vacaciones: solo el día.
      desde: s.tipo === 'PERMISO' ? iso(s.desde) : diaDe(s.desde),
      hasta: s.tipo === 'PERMISO' ? iso(s.hasta) : diaDe(s.hasta),
      dias: s.dias,
      monto: aDinero(s.monto),
      montoAprobado: aDinero(s.montoAprobado),
      tratamiento: s.tratamiento,
      resueltaPor: s.resueltaPorId ? nombres.get(s.resueltaPorId) ?? '' : null,
      resueltaEn: iso(s.resueltaEn),
      comentario: s.comentario,
      pagadaPor: s.pagadaPorId ? nombres.get(s.pagadaPorId) ?? '' : null,
      pagadaEn: iso(s.pagadaEn),
      fechaPago: diaDe(s.fechaPago),
      notaPago: s.notaPago,
      canceladaEn: iso(s.canceladaEn),
      creadaEn: s.createdAt.toISOString(),
    };
  }

  private async detallar(s: SolicitudCompleta, user: any) {
    const yo = this.yo(user);
    const nombres = await this.nombres([s.resueltaPorId, s.pagadaPorId]);
    const resuelve = puedeResolver(yo, { id: s.solicitanteId, rol: s.solicitante.role?.namerol ?? '' });
    return {
      ...this.vistaBase(s, nombres),
      adjuntos: s.adjuntos.map((a) => ({ id: a.id, etapa: a.etapa, key: a.key, nombre: a.nombre, mime: a.mime, tamanioBytes: a.tamanioBytes, tipo: a.tipo })),
      historial: s.historial.map((h) => ({ id: h.id, accion: h.accion, estadoAnterior: h.estadoAnterior, estadoNuevo: h.estadoNuevo, usuarioNombre: h.usuarioNombre, rol: h.rol, detalle: h.detalle, createdAt: h.createdAt.toISOString() })),
      avisos: await this.avisosDeCruce(s),
      permisos: {
        puedeCancelar: s.solicitanteId === yo.id && s.estado === 'PENDIENTE',
        puedeResolver: resuelve && s.estado === 'PENDIENTE',
        puedePagar: resuelve && s.estado === 'APROBADA' && conPago(s.tipo),
      },
    };
  }

  /** Otras solicitudes de permiso o vacaciones, pendientes o aprobadas, de la misma persona que se cruzan con las fechas de esta. */
  private async avisosDeCruce(s: { id: string; tipo: TipoSolicitud; solicitanteId: string; desde: Date | null; hasta: Date | null; estado: EstadoSolicitud }) {
    if (!(s.tipo === 'PERMISO' || s.tipo === 'VACACIONES') || !s.desde || !s.hasta) return [];
    const otras = await this.prisma.solicitudRrhh.findMany({
      where: {
        id: { not: s.id },
        solicitanteId: s.solicitanteId,
        tipo: { in: ['PERMISO', 'VACACIONES'] },
        estado: { in: [...ESTADOS_ABIERTOS] },
        desde: { not: null },
        hasta: { not: null },
      },
      select: { numero: true, tipo: true, estado: true, desde: true, hasta: true },
    });
    return otras
      .filter((o) => seCruzan(s.desde!, s.hasta!, o.desde!, o.hasta!))
      .map((o) => ({ numero: NUMERO_SOLICITUD(o.numero), tipo: o.tipo, estado: o.estado }));
  }

  private async cargar(id: string): Promise<SolicitudCompleta> {
    const s = await this.prisma.solicitudRrhh.findUnique({ where: { id }, include: INCLUIR });
    if (!s) throw new NotFoundException('Esa solicitud no existe.');
    return s;
  }

  /** Mía, o soy de quienes gestionan. */
  private asegurarVisible(s: { solicitanteId: string }, user: any): void {
    if (s.solicitanteId !== String(user.id) && !this.gestiona(user)) throw new ForbiddenException('Esta solicitud no es tuya.');
  }

  // ───────────────────────── Avisos ─────────────────────────

  private async avisarGestores(s: { id: string; numero: number; tipo: TipoSolicitud }, solicitante: { id: string; rol: string; nombre: string }) {
    const candidatos = await this.prisma.user.findMany({
      where: { estado: 1, id: { not: solicitante.id }, role: { OR: [{ namerol: 'SUPER_ADMIN' }, { capacidades: { hasSome: PERMISOS_GESTIONAR_SOLICITUDES } }] } },
      select: { id: true, role: { select: { namerol: true } } },
    });
    const ids = candidatos
      .filter((c) => puedeResolver({ id: c.id, rol: c.role?.namerol ?? '', gestiona: true }, { id: solicitante.id, rol: solicitante.rol }))
      .map((c) => c.id);
    await this.notifications.notificarUsuarios(
      ids,
      `Nueva solicitud ${NUMERO_SOLICITUD(s.numero)}`,
      `${solicitante.nombre} pidió ${ETIQUETA_TIPO[s.tipo]}.`,
      { solicitudId: s.id },
      { tipo: 'SOLICITUD_RRHH', entidadTipo: 'SOLICITUD_RRHH', entidadId: s.id },
    );
  }

  private async avisarSolicitante(s: { id: string; numero: number; tipo: TipoSolicitud; solicitanteId: string }, titulo: string, mensaje: string) {
    await this.notifications.notificarUsuarios(
      [s.solicitanteId],
      `${titulo} · ${NUMERO_SOLICITUD(s.numero)}`,
      mensaje,
      { solicitudId: s.id },
      { tipo: 'SOLICITUD_RRHH', entidadTipo: 'SOLICITUD_RRHH', entidadId: s.id },
    );
  }

  // ───────────────────────── Crear ─────────────────────────

  async crear(dto: CrearSolicitudDto, user: any) {
    const yo = this.yo(user);
    const motivo = (dto.motivo ?? '').trim();
    const datos: Prisma.SolicitudRrhhUncheckedCreateInput = { tipo: dto.tipo, solicitanteId: yo.id, motivo };

    if (dto.tipo === 'PERMISO') {
      if (!dto.permisoTipo) throw new BadRequestException('Elige el tipo de permiso.');
      if (!dto.desde || !dto.hasta) throw new BadRequestException('Indica desde y hasta cuándo es el permiso.');
      const desde = new Date(dto.desde);
      const hasta = new Date(dto.hasta);
      if (Number.isNaN(desde.getTime()) || Number.isNaN(hasta.getTime())) throw new BadRequestException('Las fechas del permiso no son válidas.');
      if (hasta.getTime() <= desde.getTime()) throw new BadRequestException('El fin del permiso debe ser posterior al inicio.');
      if (motivo.length < 3) throw new BadRequestException('Escribe el motivo del permiso.');
      Object.assign(datos, { permisoTipo: dto.permisoTipo, desde, hasta });
    } else if (dto.tipo === 'VACACIONES') {
      if (!dto.desde || !dto.hasta || !/^\d{4}-\d{2}-\d{2}$/.test(dto.desde) || !/^\d{4}-\d{2}-\d{2}$/.test(dto.hasta)) throw new BadRequestException('Indica el primer y el último día de las vacaciones.');
      const dias = diasEntre(dto.desde, dto.hasta);
      if (Number.isNaN(dias) || dias < 1) throw new BadRequestException('El último día no puede ser anterior al primero.');
      if (dias > MAX_DIAS_VACACIONES) throw new BadRequestException(`Las vacaciones no pueden pasar de ${MAX_DIAS_VACACIONES} días.`);
      Object.assign(datos, { desde: diaComoFecha(dto.desde), hasta: diaComoFecha(dto.hasta), dias });
    } else if (dto.tipo === 'PAGO_VACACIONES') {
      if (!dto.dias) throw new BadRequestException('Indica cuántos días de vacaciones quieres cobrar.');
      Object.assign(datos, { dias: dto.dias });
    } else if (conMonto(dto.tipo)) {
      if (!dto.monto) throw new BadRequestException(`Indica el monto del ${ETIQUETA_TIPO[dto.tipo]}.`);
      if (motivo.length < 3) throw new BadRequestException(`Escribe el motivo del ${ETIQUETA_TIPO[dto.tipo]}.`);
      Object.assign(datos, { monto: dto.monto });
    }
    // Certificado laboral: no lleva fechas ni montos, solo la observación.

    // Una sola solicitud de dinero abierta de cada clase por persona: evita pedidos repetidos por error.
    if (conPago(dto.tipo)) {
      const abierta = await this.prisma.solicitudRrhh.findFirst({ where: { solicitanteId: yo.id, tipo: dto.tipo, estado: { in: [...ESTADOS_ABIERTOS] } }, select: { numero: true, estado: true } });
      if (abierta) {
        throw new BadRequestException(`Ya tienes un ${ETIQUETA_TIPO[dto.tipo]} abierto (${NUMERO_SOLICITUD(abierta.numero)}, ${abierta.estado === 'PENDIENTE' ? 'pendiente' : 'aprobado, por pagar'}). Cuando se pague o se rechace podrás pedir otro.`);
      }
    }

    const adjuntos = await this.prepararAdjuntos(dto.adjuntos, yo.id, 'RESPALDO');
    if (!adjuntos.length) throw new BadRequestException('Adjunta al menos un archivo de respaldo (foto o documento).');
    const persona = await this.prisma.user.findUnique({ where: { id: yo.id }, select: { name: true, lastname: true } });
    const nombre = persona ? apellidosNombres(persona) : String(user.nombre ?? '');

    const creada = await this.prisma.solicitudRrhh.create({
      data: {
        ...datos,
        adjuntos: { create: adjuntos },
        historial: { create: { accion: 'ENVIADA', estadoAnterior: null, estadoNuevo: 'PENDIENTE', usuarioId: yo.id, usuarioNombre: nombre, rol: yo.rol, detalle: motivo || null } },
      },
      include: INCLUIR,
    });
    await this.avisarGestores(creada, { id: yo.id, rol: yo.rol, nombre });
    return this.detallar(creada, user);
  }

  // ───────────────────────── Consultar ─────────────────────────

  private donde(dto: ListarSolicitudesDto): Prisma.SolicitudRrhhWhereInput {
    const q = (dto.q ?? '').trim();
    return {
      ...(dto.tipo ? { tipo: dto.tipo } : {}),
      ...(dto.bandeja === 'PENDIENTES' ? { estado: 'PENDIENTE' } : dto.bandeja === 'POR_PAGAR' ? { estado: 'APROBADA', tipo: { in: [...TIPOS_CON_PAGO] } } : dto.estado ? { estado: dto.estado } : {}),
      ...(dto.userId ? { solicitanteId: dto.userId } : {}),
      ...(q ? { solicitante: { OR: [{ name: { contains: q, mode: 'insensitive' } }, { lastname: { contains: q, mode: 'insensitive' } }] } } : {}),
      ...(dto.desde || dto.hasta ? { createdAt: { ...(dto.desde ? { gte: new Date(`${dto.desde}T00:00:00-05:00`) } : {}), ...(dto.hasta ? { lte: new Date(`${dto.hasta}T23:59:59.999-05:00`) } : {}) } } : {}),
    };
  }

  private async pagina(where: Prisma.SolicitudRrhhWhereInput, dto: ListarSolicitudesDto) {
    const page = dto.page ?? 1;
    const pageSize = dto.pageSize ?? 20;
    const [total, filas] = await Promise.all([
      this.prisma.solicitudRrhh.count({ where }),
      this.prisma.solicitudRrhh.findMany({
        where,
        orderBy: { createdAt: 'desc' },
        skip: (page - 1) * pageSize,
        take: pageSize,
        include: { solicitante: INCLUIR.solicitante },
      }),
    ]);
    const nombres = await this.nombres(filas.flatMap((f) => [f.resueltaPorId, f.pagadaPorId]));
    return { total, page, pageSize, items: filas.map((f) => this.vistaBase(f as never, nombres)) };
  }

  /** Mis solicitudes. */
  async mias(dto: ListarSolicitudesDto, user: any) {
    return this.pagina({ ...this.donde({ ...dto, userId: undefined, q: undefined }), solicitanteId: String(user.id) }, dto);
  }

  /** Las de todo el personal (quien gestiona). Las bandejas ya vienen filtradas por lo que esa persona puede resolver. */
  async gestion(dto: ListarSolicitudesDto, user: any) {
    const resultado = await this.pagina(this.donde(dto), dto);
    const yo = this.yo(user);
    return {
      ...resultado,
      items: resultado.items.map((i) => ({ ...i, esMia: i.solicitante.id === yo.id, puedeResolver: puedeResolver(yo, { id: i.solicitante.id, rol: i.solicitante.rol }) })),
      resumen: {
        pendientes: await this.prisma.solicitudRrhh.count({ where: { estado: 'PENDIENTE' } }),
        porPagar: await this.prisma.solicitudRrhh.count({ where: { estado: 'APROBADA', tipo: { in: [...TIPOS_CON_PAGO] } } }),
      },
    };
  }

  /** Para exportar a Excel o PDF: las filas del filtro (hasta 5000), con la resolución y el pago. */
  async exportar(dto: ListarSolicitudesDto) {
    const filas = await this.prisma.solicitudRrhh.findMany({
      where: this.donde(dto),
      orderBy: { createdAt: 'desc' },
      take: FILAS_EXPORTACION,
      include: { solicitante: INCLUIR.solicitante },
    });
    const nombres = await this.nombres(filas.flatMap((f) => [f.resueltaPorId, f.pagadaPorId]));
    return { filas: filas.map((f) => this.vistaBase(f as never, nombres)), truncado: filas.length === FILAS_EXPORTACION };
  }

  async detalle(id: string, user: any) {
    const s = await this.cargar(id);
    this.asegurarVisible(s, user);
    return this.detallar(s, user);
  }

  // ───────────────────────── Cambios de estado ─────────────────────────

  /** Un cambio atómico: solo prospera si la solicitud sigue en el estado esperado (dos personas resolviendo a la vez no se pisan). */
  private async cambiar(
    s: SolicitudCompleta,
    desde: EstadoSolicitud,
    hacia: EstadoSolicitud,
    accion: string,
    user: any,
    campos: Prisma.SolicitudRrhhUncheckedUpdateManyInput,
    detalle: string | null,
    adjuntos: Prisma.SolicitudAdjuntoCreateWithoutSolicitudInput[] = [],
  ) {
    const yo = this.yo(user);
    const persona = await this.prisma.user.findUnique({ where: { id: yo.id }, select: { name: true, lastname: true } });
    const nombre = persona ? apellidosNombres(persona) : '';
    await this.prisma.$transaction(async (tx) => {
      const r = await tx.solicitudRrhh.updateMany({ where: { id: s.id, estado: desde }, data: { ...campos, estado: hacia } });
      if (r.count !== 1) throw new BadRequestException('Esta solicitud ya cambió de estado. Actualiza la pantalla.');
      if (adjuntos.length) await tx.solicitudAdjunto.createMany({ data: adjuntos.map((a) => ({ ...(a as Prisma.SolicitudAdjuntoCreateManyInput), solicitudId: s.id })) });
      await tx.solicitudHistorial.create({ data: { solicitudId: s.id, accion, estadoAnterior: desde, estadoNuevo: hacia, usuarioId: yo.id, usuarioNombre: nombre, rol: yo.rol, detalle } });
    });
    return this.cargar(s.id);
  }

  async cancelar(id: string, user: any) {
    const s = await this.cargar(id);
    if (s.solicitanteId !== String(user.id)) throw new ForbiddenException('Solo quien la pidió puede cancelarla.');
    if (s.estado !== 'PENDIENTE') throw new BadRequestException('Solo se puede cancelar una solicitud pendiente.');
    const nueva = await this.cambiar(s, 'PENDIENTE', 'CANCELADA', 'CANCELADA', user, { canceladaEn: new Date() }, null);
    return this.detallar(nueva, user);
  }

  private asegurarPuedeResolver(s: SolicitudCompleta, user: any) {
    const yo = this.yo(user);
    if (!yo.gestiona) throw new ForbiddenException('No gestionas solicitudes.');
    if (!puedeResolver(yo, { id: s.solicitanteId, rol: s.solicitante.role?.namerol ?? '' })) {
      throw new ForbiddenException(s.solicitanteId === yo.id ? 'No puedes resolver tu propia solicitud.' : 'Esta solicitud la resuelve otra persona (Admin o Super Admin).');
    }
  }

  async aprobar(dto: AprobarSolicitudDto, user: any) {
    const s = await this.cargar(dto.id);
    this.asegurarPuedeResolver(s, user);
    if (s.estado !== 'PENDIENTE') throw new BadRequestException('Solo se aprueba una solicitud pendiente.');
    const comentario = (dto.comentario ?? '').trim() || null;
    const campos: Prisma.SolicitudRrhhUncheckedUpdateManyInput = { resueltaPorId: String(user.id), resueltaEn: new Date(), comentario };
    let detalle = comentario;

    if (s.tipo === 'PERMISO') {
      if (!dto.tratamiento) throw new BadRequestException('Indica cómo se trata el permiso: con cargo a vacaciones, recuperable o sin sueldo.');
      campos.tratamiento = dto.tratamiento;
      detalle = [`Tratamiento: ${dto.tratamiento}`, comentario].filter(Boolean).join('. ');
    } else if (conMonto(s.tipo)) {
      const monto = dto.montoAprobado ?? Number(s.monto);
      campos.montoAprobado = monto;
      detalle = [`Monto aprobado: $${monto.toFixed(2)}${monto !== Number(s.monto) ? ` (pidió $${Number(s.monto).toFixed(2)})` : ''}`, comentario].filter(Boolean).join('. ');
    } else if (s.tipo === 'PAGO_VACACIONES') {
      if (!dto.montoAprobado) throw new BadRequestException('Indica el monto a pagar por las vacaciones.');
      campos.montoAprobado = dto.montoAprobado;
      detalle = [`Monto a pagar: $${dto.montoAprobado.toFixed(2)}`, comentario].filter(Boolean).join('. ');
    }

    const nueva = await this.cambiar(s, 'PENDIENTE', 'APROBADA', 'APROBADA', user, campos, detalle);
    await this.avisarSolicitante(nueva, 'Solicitud aprobada', conPago(s.tipo) ? `Tu ${ETIQUETA_TIPO[s.tipo]} fue aprobado y quedó por pagar.` : `Tu solicitud de ${ETIQUETA_TIPO[s.tipo]} fue aprobada.`);
    return this.detallar(nueva, user);
  }

  async rechazar(dto: RechazarSolicitudDto, user: any) {
    const s = await this.cargar(dto.id);
    this.asegurarPuedeResolver(s, user);
    if (s.estado !== 'PENDIENTE') throw new BadRequestException('Solo se rechaza una solicitud pendiente.');
    const motivo = dto.motivo.trim();
    if (!motivo) throw new BadRequestException('Escribe el motivo del rechazo.');
    const nueva = await this.cambiar(s, 'PENDIENTE', 'RECHAZADA', 'RECHAZADA', user, { resueltaPorId: String(user.id), resueltaEn: new Date(), comentario: motivo }, motivo);
    await this.avisarSolicitante(nueva, 'Solicitud rechazada', `Tu solicitud de ${ETIQUETA_TIPO[s.tipo]} fue rechazada: ${motivo}`);
    return this.detallar(nueva, user);
  }

  async pagar(dto: PagarSolicitudDto, user: any) {
    const s = await this.cargar(dto.id);
    this.asegurarPuedeResolver(s, user);
    if (!conPago(s.tipo)) throw new BadRequestException('Esta solicitud no lleva pago.');
    if (s.estado !== 'APROBADA') throw new BadRequestException('Solo se paga una solicitud aprobada.');
    const evidencias = await this.prepararAdjuntos(dto.evidencias, String(user.id), 'PAGO');
    if (!evidencias.length) throw new BadRequestException('Adjunta la foto del comprobante del pago.');
    const hoy = fechaEnEcuador(new Date()).dia;
    const fechaPago = dto.fechaPago ?? hoy;
    if (fechaPago > hoy) throw new BadRequestException('La fecha de pago no puede ser futura.');
    const nota = (dto.nota ?? '').trim() || null;
    const detalle = [`Pagada el ${fechaPago}${s.montoAprobado ? ` · $${Number(s.montoAprobado).toFixed(2)}` : ''}`, nota].filter(Boolean).join('. ');
    const nueva = await this.cambiar(s, 'APROBADA', 'PAGADA', 'PAGADA', user, { pagadaPorId: String(user.id), pagadaEn: new Date(), fechaPago: diaComoFecha(fechaPago), notaPago: nota }, detalle, evidencias);
    await this.avisarSolicitante(nueva, 'Pago registrado', `Se registró el pago de tu ${ETIQUETA_TIPO[s.tipo]}.`);
    return this.detallar(nueva, user);
  }
}
