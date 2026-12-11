import { BadRequestException, ForbiddenException, Injectable, Logger, NotFoundException } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service.js';
import { NotificationsService } from '../notifications/notifications.service.js';
import { resolverAlcance } from '../../common/permisos/alcance.js';
import { FUNCION, rolConFuncion } from '../../common/permisos/funciones.js';
import type { ActivarFinesDeSemanaDto, EditarAjusteDto, EditarHorarioDto } from './dto/rrhh.dto.js';
import { diaComoFecha, fechaEnEcuador, personaEnEquipo, whereEquipoRrhh } from './rrhh.reglas.js';
import {
  AJUSTE_POR_DEFECTO,
  aHHMM,
  aMinutos,
  aplicarPermisoDeEntrada,
  type TramoPermiso,
  esFechaValida,
  esFinDeSemana,
  FINES_DE_SEMANA_MAX_DIAS_ADELANTE,
  horarioPorDefectoDe,
  evaluarDia,
  indiceDiaSemana,
  sumarDias,
  validarAjuste,
  validarSemana,
  problemaDeMediodia,
  MEDIODIA_MIN,
  versionVigente,
  ventanasDe,
  type AjusteHorario,
  type DiaHorario,
  type EvaluacionDia,
  type PermisoMin,
  type SemanaHorario,
} from './rrhh.horarios.js';
import { apellidosNombres } from '../../common/utils/nombre-persona.js';

const dia = (d: Date) => d.toISOString().slice(0, 10);
const nombreDe = (u: { name?: string | null; lastname?: string | null } | null | undefined) => apellidosNombres(u);

interface VersionHorario { id: string; userId: string; vigenteDesde: Date; dias: unknown; motivo: string; actorId: string; createdAt: Date }
interface VersionAjuste { id: string; vigenteDesde: Date; toleranciaMin: number; ventanaMin: number; motivo: string; actorId: string; createdAt: Date }
export interface MarcaDia { userId: string; tipo: string; fechaDia: Date; marcadaEn: Date }
export type FilaEvaluacion = EvaluacionDia & { userId: string; dia: string; permisoEntrada: { id: string; hasta: string } | null };

/** Semana de una versión; sin versión rige el horario por defecto que había ese día (`diaStr`, AAAA-MM-DD). */
const semanaDe = (v: { dias: unknown } | null | undefined, diaStr: string): SemanaHorario => (v && Array.isArray(v.dias) ? (v.dias as SemanaHorario) : horarioPorDefectoDe(diaStr));
const ajusteDe = (v: VersionAjuste | null): AjusteHorario | null => (v ? { toleranciaMin: v.toleranciaMin, ventanaMin: v.ventanaMin } : null);
/** Fin de semana activado solo por una fecha (no anulado). */
interface Excepcion { id: string; userId: string; fecha: Date; entrada: string; salida: string; motivo: string }
const claveExcepcion = (userId: string, diaStr: string) => `${userId}|${diaStr}`;

/**
 * Horarios del personal y ajuste general de timbradas. Todo cambio crea una versión nueva que rige desde mañana (nunca desde hoy ni hacia
 * atrás), con motivo y quién lo hizo; los días pasados se evalúan siempre con la versión que regía ese día. Solo ADMIN y SUPER_ADMIN editan.
 */
@Injectable()
export class HorariosService {
  private readonly logger = new Logger(HorariosService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly notifications: NotificationsService,
  ) {}

  private hoy(ahora = new Date()) {
    const f = fechaEnEcuador(ahora);
    return { dia: f.dia, minuto: f.hora * 60 + f.minuto };
  }

  // ───────────────────────── Lo que rige un día ─────────────────────────

  /** Horario del día y ajuste vigente para una persona: lo que necesita la timbrada. */
  async contextoDe(userId: string, diaStr: string): Promise<{ dia: DiaHorario; ajuste: AjusteHorario; entradaOriginal: string | null }> {
    const [versiones, ajustes, excepcion] = await Promise.all([
      this.prisma.horarioPersona.findMany({ where: { userId, vigenteDesde: { lte: diaComoFecha(diaStr) } } }),
      this.prisma.ajusteHorario.findMany({ where: { vigenteDesde: { lte: diaComoFecha(diaStr) } } }),
      this.prisma.horarioExcepcion.findFirst({ where: { userId, fecha: diaComoFecha(diaStr), anuladaEn: null } }),
    ]);
    const semana = semanaDe(versionVigente(versiones, diaStr), diaStr);
    // Un fin de semana activado solo por esa fecha manda sobre el horario semanal de ese día.
    const base: DiaHorario = excepcion ? { trabaja: true, entrada: excepcion.entrada, salida: excepcion.salida } : semana[indiceDiaSemana(diaStr)];
    // Un permiso aprobado desde la hora de entrada mueve la entrada de ese día a la hora en que termina.
    const permisos = (await this.permisosDeEntrada([userId], diaStr, diaStr)).get(`${userId}|${diaStr}`);
    const { dia: efectivo, entradaOriginal } = aplicarPermisoDeEntrada(base, permisos);
    return { dia: efectivo, ajuste: ajusteDe(versionVigente(ajustes, diaStr)) ?? AJUSTE_POR_DEFECTO, entradaOriginal };
  }

  /**
   * Permisos aprobados (solicitudes) de unas personas, recortados a cada día del rango: userId|día → tramos en minutos de Ecuador.
   * Un permiso que sigue en otro día cubre ese día hasta la medianoche, y entonces no mueve la entrada (cubre la jornada).
   */
  async permisosDeEntrada(ids: string[], primero: string, ultimo: string): Promise<Map<string, TramoPermiso[]>> {
    const salida = new Map<string, TramoPermiso[]>();
    if (!ids.length) return salida;
    const filas = await this.prisma.solicitudRrhh.findMany({
      where: { solicitanteId: { in: ids }, tipo: 'PERMISO', estado: 'APROBADA', desde: { lte: new Date(`${sumarDias(ultimo, 2)}T00:00:00.000Z`) }, hasta: { gte: new Date(`${sumarDias(primero, -2)}T00:00:00.000Z`) } },
      select: { solicitanteId: true, desde: true, hasta: true },
    });
    // Los permisos de entrada que dio el jefe por la mañana (no tienen solicitud) mueven la entrada igual.
    const dados = await this.prisma.permisoSalida.findMany({ where: { userId: { in: ids }, deEntrada: true, anuladoEn: null, hastaMin: { not: null }, fechaDia: { gte: diaComoFecha(primero), lte: diaComoFecha(ultimo) } }, select: { userId: true, fechaDia: true, desdeMin: true, hastaMin: true } });
    for (const x of dados) {
      const k = `${x.userId}|${dia(x.fechaDia)}`;
      salida.set(k, [...(salida.get(k) ?? []), { desdeMin: x.desdeMin, hastaMin: x.hastaMin! }]);
    }
    for (const f of filas) {
      if (!f.desde || !f.hasta) continue;
      const a = fechaEnEcuador(f.desde);
      const b = fechaEnEcuador(f.hasta);
      for (let d = a.dia < primero ? primero : a.dia; d <= b.dia && d <= ultimo; d = sumarDias(d, 1)) {
        const desdeMin = d === a.dia ? a.hora * 60 + a.minuto : 0;
        const hastaMin = d === b.dia ? b.hora * 60 + b.minuto : 24 * 60;
        const k = `${f.solicitanteId}|${d}`;
        salida.set(k, [...(salida.get(k) ?? []), { desdeMin, hastaMin }]);
      }
    }
    return salida;
  }

  /** Lo que la pantalla de timbrar muestra: el horario de hoy, las ventanas y el ajuste. */
  async resumenHoy(userId: string, ahora = new Date()) {
    const h = this.hoy(ahora);
    const { dia: d, ajuste, entradaOriginal } = await this.contextoDe(userId, h.dia);
    return { dia: h.dia, horario: d, ajuste, ventanas: d.trabaja ? ventanasDe() : null, entradaOriginal };
  }

  // ───────────────────────── Evaluación ─────────────────────────

  /**
   * Evalúa cada día del rango (hasta hoy) de cada persona con el horario y el ajuste que regían ese día. Si no se pasan las marcas, las busca.
   * Los días anteriores a que existan ajustes, o a que la persona existiera, quedan «sin horario».
   */
  async evaluar(personas: Array<{ id: string; createdAt: Date; obligatoria?: boolean }>, desde: Date, hasta: Date, marcas?: MarcaDia[], ahora = new Date()): Promise<FilaEvaluacion[]> {
    if (!personas.length) return [];
    const h = this.hoy(ahora);
    const ultimo = dia(hasta) > h.dia ? h.dia : dia(hasta);
    const primero = dia(desde);
    if (primero > ultimo) return [];
    const ids = personas.map((p) => p.id);
    const [versiones, ajustes, excepciones, marcasDb, permisosDb] = await Promise.all([
      this.prisma.horarioPersona.findMany({ where: { userId: { in: ids }, vigenteDesde: { lte: diaComoFecha(ultimo) } } }),
      this.prisma.ajusteHorario.findMany({ where: { vigenteDesde: { lte: diaComoFecha(ultimo) } } }),
      this.excepcionesEn(ids, primero, ultimo),
      marcas ? Promise.resolve(marcas) : this.prisma.timbrada.findMany({ where: { userId: { in: ids }, fechaDia: { gte: diaComoFecha(primero), lte: diaComoFecha(ultimo) } }, select: { userId: true, tipo: true, fechaDia: true, marcadaEn: true } }),
      this.prisma.permisoSalida.findMany({ where: { userId: { in: ids }, anuladoEn: null, fechaDia: { gte: diaComoFecha(primero), lte: diaComoFecha(ultimo) } }, orderBy: { desdeMin: 'asc' } }),
    ]);
    const entradasConPermiso = await this.permisosDeEntrada(ids, primero, ultimo);
    const permisosPorDia = new Map<string, PermisoMin[]>(); // userId|dia → permisos
    const entradaDada = new Map<string, { id: string; hasta: string }>(); // userId|dia → permiso de entrada que dio el jefe
    for (const x of permisosDb) {
      const k = `${x.userId}|${dia(x.fechaDia)}`;
      if (x.deEntrada) { if (x.hastaMin != null) entradaDada.set(k, { id: x.id, hasta: aHHMM(x.hastaMin) }); continue; }
      permisosPorDia.set(k, [...(permisosPorDia.get(k) ?? []), { id: x.id, desdeMin: x.desdeMin, hastaMin: x.hastaMin }]);
    }

    const versionesPorPersona = new Map<string, VersionHorario[]>();
    for (const v of versiones as VersionHorario[]) versionesPorPersona.set(v.userId, [...(versionesPorPersona.get(v.userId) ?? []), v]);
    const minutoDeMarca = new Map<string, number>(); // userId|dia|tipo → minuto del día
    for (const m of marcasDb) {
      const f = fechaEnEcuador(m.marcadaEn);
      minutoDeMarca.set(`${m.userId}|${dia(m.fechaDia)}|${m.tipo}`, f.hora * 60 + f.minuto);
    }

    const filas: FilaEvaluacion[] = [];
    for (const p of personas) {
      const creada = fechaEnEcuador(p.createdAt).dia;
      const propias = versionesPorPersona.get(p.id) ?? [];
      for (let d = primero; d <= ultimo; d = sumarDias(d, 1)) {
        const ajuste = ajusteDe(versionVigente(ajustes as VersionAjuste[], d));
        const semana = semanaDe(versionVigente(propias, d), d);
        const aplica = ajuste && d >= creada;
        const extra = excepciones.get(claveExcepcion(p.id, d));
        const base = extra ? { trabaja: true, entrada: extra.entrada, salida: extra.salida } : semana[indiceDiaSemana(d)];
        filas.push({
          userId: p.id,
          dia: d,
          ...evaluarDia({
            dia: aplica ? aplicarPermisoDeEntrada(base, entradasConPermiso.get(`${p.id}|${d}`)).dia : null,
            ajuste: aplica ? ajuste : null,
            entradaMin: minutoDeMarca.get(`${p.id}|${d}|ENTRADA`) ?? null,
            salidaMin: minutoDeMarca.get(`${p.id}|${d}|SALIDA`) ?? null,
            ahoraMin: d === h.dia ? h.minuto : null,
            obligatoria: p.obligatoria,
            permisos: permisosPorDia.get(`${p.id}|${d}`),
          }),
          permisoEntrada: entradaDada.get(`${p.id}|${d}`) ?? null,
        });
      }
    }
    return filas;
  }

  /** Fines de semana activados (no anulados) de unas personas entre dos días, por persona y día. */
  private async excepcionesEn(ids: string[], desde: string, hasta: string): Promise<Map<string, Excepcion>> {
    const filas = (await this.prisma.horarioExcepcion.findMany({ where: { userId: { in: ids }, anuladaEn: null, fecha: { gte: diaComoFecha(desde), lte: diaComoFecha(hasta) } } })) as Excepcion[];
    return new Map(filas.map((x) => [claveExcepcion(x.userId, dia(x.fecha)), x]));
  }

  // ───────────────────────── Consultas ─────────────────────────

  /** Horario vigente hoy y el cambio programado (si lo hay) de una persona. */
  private async vista(userId: string) {
    const h = this.hoy();
    const versiones = (await this.prisma.horarioPersona.findMany({ where: { userId }, orderBy: [{ vigenteDesde: 'desc' }, { createdAt: 'desc' }] })) as VersionHorario[];
    const vigente = versionVigente(versiones, h.dia);
    const futuras = versiones.filter((v) => dia(v.vigenteDesde) > h.dia);
    const proxima = versionVigente(futuras, '9999-12-31');
    return {
      semana: semanaDe(vigente, h.dia),
      vigenteDesde: vigente ? dia(vigente.vigenteDesde) : null,
      porDefecto: !vigente,
      proximoCambio: proxima ? { vigenteDesde: dia(proxima.vigenteDesde), semana: semanaDe(proxima, dia(proxima.vigenteDesde)) } : null,
    };
  }

  async ajusteVista() {
    const h = this.hoy();
    const ajustes = (await this.prisma.ajusteHorario.findMany({ orderBy: [{ vigenteDesde: 'desc' }, { createdAt: 'desc' }] })) as VersionAjuste[];
    const vigente = ajusteDe(versionVigente(ajustes, h.dia)) ?? AJUSTE_POR_DEFECTO;
    const futura = versionVigente(ajustes.filter((a) => dia(a.vigenteDesde) > h.dia), '9999-12-31');
    return { ...vigente, proximoCambio: futura ? { vigenteDesde: dia(futura.vigenteDesde), toleranciaMin: futura.toleranciaMin, ventanaMin: futura.ventanaMin } : null };
  }

  async mio(user: any) {
    return { ...(await this.vista(String(user.id))), ajuste: await this.ajusteVista() };
  }

  /** Personas de mi alcance que timbran, con su horario vigente y el cambio programado. */
  async equipo(user: any) {
    const alcance = resolverAlcance(user);
    const personas = await this.prisma.user.findMany({
      where: { AND: [whereEquipoRrhh(user, alcance), { estado: 1, role: { capacidades: { has: 'rrhh.timbrar' } } }] } as any,
      select: { id: true, name: true, lastname: true, nivel: true, createdAt: true, role: { select: { namerol: true, capacidades: true, categoria: true } } },
      orderBy: [{ name: 'asc' }, { lastname: 'asc' }],
    });
    const h = this.hoy();
    const versiones = (await this.prisma.horarioPersona.findMany({ where: { userId: { in: personas.map((p) => p.id) } } })) as VersionHorario[];
    const porPersona = new Map<string, VersionHorario[]>();
    for (const v of versiones) porPersona.set(v.userId, [...(porPersona.get(v.userId) ?? []), v]);
    // Fines de semana activados que aún no pasan (de hoy en adelante), para mostrarlos y poder quitarlos.
    const proximos = (await this.prisma.horarioExcepcion.findMany({ where: { userId: { in: personas.map((p) => p.id) }, anuladaEn: null, fecha: { gte: diaComoFecha(h.dia) } }, orderBy: { fecha: 'asc' } })) as Excepcion[];
    const finesPorPersona = new Map<string, Excepcion[]>();
    for (const x of proximos) finesPorPersona.set(x.userId, [...(finesPorPersona.get(x.userId) ?? []), x]);
    // Lo de hoy de cada persona: sus marcas y salidas con permiso, para saber si se le puede dar o cerrar un permiso.
    const idsEquipo = personas.map((p) => p.id);
    const [marcasHoy, permisosHoy] = await Promise.all([
      this.prisma.timbrada.findMany({ where: { userId: { in: idsEquipo }, fechaDia: diaComoFecha(h.dia) }, select: { userId: true, tipo: true, marcadaEn: true } }),
      this.prisma.permisoSalida.findMany({ where: { userId: { in: idsEquipo }, fechaDia: diaComoFecha(h.dia), anuladoEn: null, deEntrada: false }, orderBy: { desdeMin: 'asc' } }),
    ]);
    const hhmm = (d: Date) => { const f = fechaEnEcuador(d); return aHHMM(f.hora * 60 + f.minuto); };
    return {
      personas: personas.map((p) => {
        const propias = porPersona.get(p.id) ?? [];
        const vigente = versionVigente(propias, h.dia);
        const proxima = versionVigente(propias.filter((v) => dia(v.vigenteDesde) > h.dia), '9999-12-31');
        return {
          id: p.id,
          nombre: apellidosNombres(p),
          rol: p.role?.namerol ?? '',
          departamento: p.role?.categoria ?? null,
          nivel: p.nivel ?? null,
          obligatoria: p.role?.capacidades?.includes('rrhh.timbrada.obligatoria') ?? false,
          semana: semanaDe(vigente, h.dia),
          porDefecto: !vigente,
          proximoCambio: proxima ? { vigenteDesde: dia(proxima.vigenteDesde), semana: semanaDe(proxima, dia(proxima.vigenteDesde)) } : null,
          finesDeSemana: (finesPorPersona.get(p.id) ?? []).map((x) => ({ id: x.id, fecha: dia(x.fecha), entrada: x.entrada, salida: x.salida, motivo: x.motivo, hoy: dia(x.fecha) === h.dia })),
          hoy: {
            entrada: (() => { const m = marcasHoy.find((x) => x.userId === p.id && x.tipo === 'ENTRADA'); return m ? hhmm(m.marcadaEn) : null; })(),
            salida: (() => { const m = marcasHoy.find((x) => x.userId === p.id && x.tipo === 'SALIDA'); return m ? hhmm(m.marcadaEn) : null; })(),
            permisos: permisosHoy.filter((x) => x.userId === p.id).map((x) => ({ id: x.id, desde: aHHMM(x.desdeMin), hasta: x.hastaMin != null ? aHHMM(x.hastaMin) : null })),
          },
        };
      }),
      ajuste: await this.ajusteVista(),
    };
  }

  private async personaEnMiAlcance(userId: string, user: any) {
    const persona = await this.prisma.user.findUnique({
      where: { id: userId },
      select: { id: true, name: true, lastname: true, estado: true, agenciaId: true, regionId: true, bodegaId: true, agencia: { select: { regionId: true } }, bodega: { select: { regionId: true } }, role: { select: { namerol: true, capacidades: true } } },
    });
    if (!persona) throw new NotFoundException('La persona no existe.');
    if (!personaEnEquipo(user, resolverAlcance(user), persona)) throw new ForbiddenException('Esta persona no es de tu equipo.');
    return persona;
  }

  /** Historial de cambios de horario de una persona, del más reciente al más antiguo, con el horario anterior de cada cambio. */
  async historial(userId: string, user: any) {
    await this.personaEnMiAlcance(userId, user);
    const versiones = (await this.prisma.horarioPersona.findMany({ where: { userId }, orderBy: [{ vigenteDesde: 'asc' }, { createdAt: 'asc' }] })) as VersionHorario[];
    const actores = await this.nombresDe(versiones.map((v) => v.actorId));
    return versiones
      .map((v, i) => ({
        id: v.id,
        creadoEn: v.createdAt,
        actor: actores.get(v.actorId) ?? v.actorId,
        vigenteDesde: dia(v.vigenteDesde),
        motivo: v.motivo,
        dias: semanaDe(v, dia(v.vigenteDesde)),
        // Lo que regía justo antes de esta versión: la versión anterior o, si es la primera, el horario por defecto de ese día.
        anterior: i === 0 ? horarioPorDefectoDe(sumarDias(dia(v.vigenteDesde), -1)) : semanaDe(versiones[i - 1], dia(versiones[i - 1].vigenteDesde)),
      }))
      .reverse();
  }

  async historialAjustes() {
    const ajustes = (await this.prisma.ajusteHorario.findMany({ orderBy: [{ vigenteDesde: 'asc' }, { createdAt: 'asc' }] })) as VersionAjuste[];
    const actores = await this.nombresDe(ajustes.map((a) => a.actorId));
    return ajustes
      .map((a, i) => ({
        id: a.id,
        creadoEn: a.createdAt,
        actor: actores.get(a.actorId) ?? (a.actorId === 'sistema' ? 'Sistema' : a.actorId),
        vigenteDesde: dia(a.vigenteDesde),
        motivo: a.motivo,
        toleranciaMin: a.toleranciaMin,
        ventanaMin: a.ventanaMin,
        anterior: i === 0 ? null : { toleranciaMin: ajustes[i - 1].toleranciaMin, ventanaMin: ajustes[i - 1].ventanaMin },
      }))
      .reverse();
  }

  private async nombresDe(ids: string[]): Promise<Map<string, string>> {
    const unicos = [...new Set(ids.filter((i) => i && i !== 'sistema'))];
    if (!unicos.length) return new Map();
    const usuarios = await this.prisma.user.findMany({ where: { id: { in: unicos } }, select: { id: true, name: true, lastname: true } });
    return new Map(usuarios.map((u) => [u.id, nombreDe(u)]));
  }

  // ───────────────────────── Edición ─────────────────────────

  /** Guarda un horario nuevo para una persona: rige desde mañana, con motivo, y deja la versión anterior intacta en el historial. */
  async editar(dto: EditarHorarioDto, user: any) {
    const error = validarSemana(dto.dias);
    if (error) throw new BadRequestException(error);
    const motivo = (dto.motivo ?? '').trim();
    if (motivo.length < 5) throw new BadRequestException('Escribe el motivo del cambio (mínimo 5 caracteres).');
    const persona = await this.personaEnMiAlcance(dto.userId, user);
    if (!persona.role?.capacidades?.includes('rrhh.timbrar')) throw new BadRequestException('Esta persona no timbra, así que no tiene horario.');
    const desde = sumarDias(this.hoy().dia, 1);
    const dias = dto.dias.map((d) => ({ trabaja: d.trabaja, entrada: d.entrada, salida: d.salida }));
    await this.prisma.horarioPersona.create({ data: { userId: dto.userId, vigenteDesde: diaComoFecha(desde), dias, motivo, actorId: String(user.id) } });
    return { ...(await this.vista(dto.userId)), mensaje: `El nuevo horario de ${nombreDe(persona)} rige desde el ${desde}.` };
  }

  /**
   * Activa solo por esas fechas uno o varios sábados o domingos de una persona (el horario semanal no cambia). Rigen desde mañana, como
   * cualquier cambio de horario. Una fecha ya activada se ignora y un día que su horario semanal ya trabaja se rechaza.
   */
  async activarFinesDeSemana(dto: ActivarFinesDeSemanaDto, user: any) {
    const motivo = (dto.motivo ?? '').trim();
    if (motivo.length < 5) throw new BadRequestException('Escribe el motivo (mínimo 5 caracteres).');
    if (aMinutos(dto.entrada) >= aMinutos(dto.salida)) throw new BadRequestException('La salida debe ser posterior a la entrada (no se admiten turnos que cruzan la medianoche).');
    const fueraDeSuMitad = problemaDeMediodia(dto.entrada, dto.salida);
    if (fueraDeSuMitad) throw new BadRequestException(`Revisa el horario: ${fueraDeSuMitad}`);
    const hoy = this.hoy().dia;
    const manana = sumarDias(hoy, 1);
    const limite = sumarDias(hoy, FINES_DE_SEMANA_MAX_DIAS_ADELANTE);
    const fechas = [...new Set(dto.fechas)].sort();
    for (const f of fechas) {
      if (!esFechaValida(f)) throw new BadRequestException(`La fecha ${f} no es válida.`);
      if (!esFinDeSemana(f)) throw new BadRequestException(`El ${f} no es sábado ni domingo: esto es solo para fines de semana.`);
      if (f < manana) throw new BadRequestException(`El ${f} ya empezó o pasó: solo se activan fines de semana desde mañana (${manana}).`);
      if (f > limite) throw new BadRequestException(`El ${f} queda muy lejos: máximo ${FINES_DE_SEMANA_MAX_DIAS_ADELANTE} días hacia adelante.`);
    }
    const persona = await this.personaEnMiAlcance(dto.userId, user);
    if (!persona.role?.capacidades?.includes('rrhh.timbrar')) throw new BadRequestException('Esta persona no timbra, así que no tiene horario.');

    const [versiones, existentes] = await Promise.all([
      this.prisma.horarioPersona.findMany({ where: { userId: dto.userId } }),
      this.excepcionesEn([dto.userId], fechas[0], fechas[fechas.length - 1]),
    ]);
    const yaTrabaja = fechas.filter((f) => semanaDe(versionVigente(versiones as VersionHorario[], f), f)[indiceDiaSemana(f)].trabaja);
    if (yaTrabaja.length) throw new BadRequestException(`${nombreDe(persona)} ya trabaja ese día en su horario semanal (${yaTrabaja.join(', ')}): no hace falta activarlo.`);
    const nuevas = fechas.filter((f) => !existentes.has(claveExcepcion(dto.userId, f)));
    if (nuevas.length) {
      await this.prisma.horarioExcepcion.createMany({ data: nuevas.map((f) => ({ userId: dto.userId, fecha: diaComoFecha(f), entrada: dto.entrada, salida: dto.salida, motivo, actorId: String(user.id) })) });
    }
    return {
      mensaje: nuevas.length ? `${nombreDe(persona)} trabajará ${nuevas.length === 1 ? 'el' : 'los'} ${nuevas.join(', ')} de ${dto.entrada} a ${dto.salida}.` : 'Esas fechas ya estaban activadas.',
      creadas: nuevas,
    };
  }

  /** Quita un fin de semana activado. Solo mientras el día no haya llegado; lo pasado queda como estuvo. */
  async quitarFinDeSemana(id: string, user: any) {
    const fila = await this.prisma.horarioExcepcion.findUnique({ where: { id } });
    if (!fila || fila.anuladaEn) throw new NotFoundException('Ese fin de semana no está activado.');
    const persona = await this.personaEnMiAlcance(fila.userId, user);
    if (dia(fila.fecha) <= this.hoy().dia) throw new BadRequestException('Ese día ya empezó o pasó: no se puede quitar.');
    await this.prisma.horarioExcepcion.update({ where: { id }, data: { anuladaEn: new Date(), anuladaPorId: String(user.id) } });
    return { mensaje: `Se quitó el ${dia(fila.fecha)} de ${nombreDe(persona)}.` };
  }

  async editarAjuste(dto: EditarAjusteDto, user: any) {
    const error = validarAjuste(dto);
    if (error) throw new BadRequestException(error);
    const motivo = (dto.motivo ?? '').trim();
    if (motivo.length < 5) throw new BadRequestException('Escribe el motivo del cambio (mínimo 5 caracteres).');
    const desde = sumarDias(this.hoy().dia, 1);
    await this.prisma.ajusteHorario.create({ data: { vigenteDesde: diaComoFecha(desde), toleranciaMin: dto.toleranciaMin, ventanaMin: dto.ventanaMin, motivo, actorId: String(user.id) } });
    return { ...(await this.ajusteVista()), mensaje: `El nuevo ajuste rige desde el ${desde}.` };
  }

  // ───────────────────────── Alertas ─────────────────────────

  private async administradores(): Promise<string[]> {
    const admins = await this.prisma.user.findMany({ where: { estado: 1, role: rolConFuncion(FUNCION.ADMINISTRADOR) }, select: { id: true } });
    return admins.map((a) => a.id);
  }

  /** Avisa a la persona y a los administradores, una sola vez por persona, día y situación. */
  private async avisar(persona: { id: string; name?: string | null; lastname?: string | null }, diaStr: string, codigo: 'SALIDA_SIN_ENTRADA' | 'ENTRADA_SIN_SALIDA' | 'SIN_MARCA', titulo: string, paraPersona: string, paraAdmins: string): Promise<boolean> {
    try {
      // La entidad es la persona; el día y la situación van en `data.clave`, que es lo que evita avisar dos veces lo mismo.
      const clave = `${diaStr}:${codigo}`;
      if (await this.prisma.notification.findFirst({ where: { tipo: 'HORARIO_INCIDENCIA', entidadId: persona.id, data: { path: ['clave'], equals: clave } }, select: { id: true } })) return false;
      const opts = { tipo: 'HORARIO_INCIDENCIA' as const, entidadTipo: 'USUARIO', entidadId: persona.id };
      const data = { userId: persona.id, dia: diaStr, codigo, clave };
      const admins = (await this.administradores()).filter((id) => id !== persona.id);
      await this.notifications.notificarUsuarios([persona.id], titulo, paraPersona, data, opts);
      if (admins.length) await this.notifications.notificarUsuarios(admins, titulo, paraAdmins.replace('{nombre}', nombreDe(persona)), data, opts);
      return true;
    } catch (e: any) {
      this.logger.warn(`No se pudo avisar la incidencia de horario: ${e?.message || e}`);
      return false;
    }
  }

  /**
   * Revisión periódica del día en curso: avisa de quien al mediodía no tiene ninguna marca y de quien marcó su entrada y, pasado el margen
   * posterior a su salida, no ha marcado la salida. Una sola vez por persona, día y situación. `soloIds` acota la revisión (para las pruebas).
   */
  async revisarIncidencias(ahora = new Date(), soloIds?: string[]): Promise<number> {
    const h = this.hoy(ahora);
    const personas = await this.prisma.user.findMany({
      where: { estado: 1, role: { capacidades: { hasEvery: ['rrhh.timbrar', 'rrhh.timbrada.obligatoria'] } }, ...(soloIds ? { id: { in: soloIds } } : {}) },
      select: { id: true, name: true, lastname: true, createdAt: true },
    });
    if (!personas.length) return 0;
    const marcas = await this.prisma.timbrada.findMany({ where: { fechaDia: diaComoFecha(h.dia), userId: { in: personas.map((p) => p.id) } }, select: { userId: true, tipo: true, fechaDia: true, marcadaEn: true } });
    // Quien salió con permiso y no regresó no debe la salida: no se le avisa.
    const conPermisoAbierto = new Set((await this.prisma.permisoSalida.findMany({ where: { fechaDia: diaComoFecha(h.dia), anuladoEn: null, hastaMin: null, userId: { in: personas.map((p) => p.id) } }, select: { userId: true } })).map((x) => x.userId));
    const porPersona = new Map<string, Set<string>>();
    for (const m of marcas) porPersona.set(m.userId, (porPersona.get(m.userId) ?? new Set()).add(m.tipo));

    const [versiones, ajustes] = await Promise.all([
      this.prisma.horarioPersona.findMany({ where: { userId: { in: personas.map((p) => p.id) }, vigenteDesde: { lte: diaComoFecha(h.dia) } } }),
      this.prisma.ajusteHorario.findMany({ where: { vigenteDesde: { lte: diaComoFecha(h.dia) } } }),
    ]);
    const ajuste = ajusteDe(versionVigente(ajustes as VersionAjuste[], h.dia));
    if (!ajuste) return 0;
    const extras = await this.excepcionesEn(personas.map((p) => p.id), h.dia, h.dia);
    const entradasConPermiso = await this.permisosDeEntrada(personas.map((p) => p.id), h.dia, h.dia);
    // El día en que se activan los horarios nadie tuvo el día completo para marcar: las alertas empiezan al día siguiente.
    const activacion = (ajustes as VersionAjuste[]).map((x) => dia(x.vigenteDesde)).sort()[0];
    if (h.dia <= activacion) return 0;

    let avisadas = 0;
    for (const p of personas) {
      if (fechaEnEcuador(p.createdAt).dia > h.dia) continue;
      const extra = extras.get(claveExcepcion(p.id, h.dia));
      const base: DiaHorario = extra ? { trabaja: true, entrada: extra.entrada, salida: extra.salida } : semanaDe(versionVigente((versiones as VersionHorario[]).filter((v) => v.userId === p.id), h.dia), h.dia)[indiceDiaSemana(h.dia)];
      const d = aplicarPermisoDeEntrada(base, entradasConPermiso.get(`${p.id}|${h.dia}`)).dia;
      if (!d.trabaja) continue;
      const tipos = porPersona.get(p.id) ?? new Set<string>();
      if (tipos.size === 0 && h.minuto >= Math.max(MEDIODIA_MIN, aMinutos(d.entrada))) {
        if (await this.avisar(p, h.dia, 'SIN_MARCA', 'Día sin marcas',
          `No registraste ninguna marca hoy (${h.dia}) y ya pasó el mediodía. Todavía puedes timbrar tu entrada.`,
          `{nombre} no registró ninguna marca hoy (${h.dia}) y ya pasó el mediodía.`)) avisadas++;
      } else if (tipos.has('ENTRADA') && !tipos.has('SALIDA') && !conPermisoAbierto.has(p.id) && h.minuto > aMinutos(d.salida) + ajuste.ventanaMin) {
        if (await this.avisar(p, h.dia, 'ENTRADA_SIN_SALIDA', 'Entrada sin salida',
          `Marcaste tu entrada hoy (${h.dia}) pero todavía no tu salida. Puedes registrarla hasta las 23:59.`,
          `{nombre} marcó su entrada hoy (${h.dia}) pero todavía no su salida.`)) avisadas++;
      }
    }
    return avisadas;
  }
}
