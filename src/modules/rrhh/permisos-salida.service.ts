import { BadRequestException, ConflictException, ForbiddenException, Injectable, Logger, NotFoundException } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service.js';
import { NotificationsService } from '../notifications/notifications.service.js';
import { resolverAlcance } from '../../common/permisos/alcance.js';
import { apellidosNombres } from '../../common/utils/nombre-persona.js';
import { HorariosService } from './horarios.service.js';
import type { AnularPermisoSalidaDto, OtorgarPermisoEntradaDto, OtorgarPermisoSalidaDto, RegresoPermisoSalidaDto } from './dto/rrhh.dto.js';
import { aHHMM, aMinutos } from './rrhh.horarios.js';
import { diaComoFecha, fechaEnEcuador, personaEnEquipo } from './rrhh.reglas.js';

/**
 * Salida con permiso dentro de la jornada. Quien tiene la casilla marca desde qué hora la persona deja de contar horas; si regresa, registra
 * la hora del regreso y la persona debe timbrar su salida; si no regresa, no se le exige la salida. Solo se opera sobre el día de hoy y sobre
 * personas que ya marcaron su entrada y todavía no su salida. Un permiso mal puesto se anula (queda registrado, no se borra).
 */
@Injectable()
export class PermisosSalidaService {
  private readonly logger = new Logger(PermisosSalidaService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly notifications: NotificationsService,
    private readonly horarios: HorariosService,
  ) {}

  private ahora() {
    const f = fechaEnEcuador(new Date());
    return { dia: f.dia, minuto: f.hora * 60 + f.minuto };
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

  private async avisar(userId: string, titulo: string, mensaje: string, permisoId: string) {
    try {
      await this.notifications.notificarUsuarios([userId], titulo, mensaje, { permisoId }, { tipo: 'HORARIO_INCIDENCIA', entidadTipo: 'USUARIO', entidadId: userId });
    } catch (e: any) {
      this.logger.warn(`No se pudo avisar del permiso de salida: ${e?.message || e}`);
    }
  }

  async otorgar(dto: OtorgarPermisoSalidaDto, user: any) {
    const persona = await this.personaEnMiAlcance(dto.userId, user);
    if (persona.estado !== 1) throw new BadRequestException('Esta persona no está activa.');
    const hoy = this.ahora();
    const fechaDia = diaComoFecha(hoy.dia);
    const [marcas, permisos] = await Promise.all([
      this.prisma.timbrada.findMany({ where: { userId: persona.id, fechaDia }, orderBy: { marcadaEn: 'asc' } }),
      this.prisma.permisoSalida.findMany({ where: { userId: persona.id, fechaDia, anuladoEn: null }, orderBy: { desdeMin: 'asc' } }),
    ]);
    const entrada = marcas.find((m) => m.tipo === 'ENTRADA');
    if (!entrada) throw new BadRequestException(`${apellidosNombres(persona)} aún no marcó su entrada hoy.`);
    if (marcas.some((m) => m.tipo === 'SALIDA')) throw new BadRequestException(`${apellidosNombres(persona)} ya marcó su salida de hoy.`);
    if (permisos.some((p) => p.hastaMin == null)) throw new ConflictException('Ya tiene un permiso de salida abierto: registra primero su regreso o anúlalo.');

    const desdeMin = aMinutos(dto.desde);
    const f = fechaEnEcuador(entrada.marcadaEn);
    if (desdeMin < f.hora * 60 + f.minuto) throw new BadRequestException(`La hora del permiso no puede ser anterior a su entrada (${aHHMM(f.hora * 60 + f.minuto)}).`);
    const ultimo = permisos[permisos.length - 1];
    if (ultimo && desdeMin < (ultimo.hastaMin ?? 0)) throw new BadRequestException(`La hora del permiso no puede ser anterior a su regreso anterior (${aHHMM(ultimo.hastaMin ?? 0)}).`);

    const creado = await this.prisma.permisoSalida.create({ data: { userId: persona.id, fechaDia, desdeMin, motivo: (dto.motivo ?? '').trim(), actorId: String(user.id) } });
    void this.avisar(persona.id, 'Salida con permiso', `Se registró tu salida con permiso desde las ${dto.desde}. Desde esa hora no cuentan tus horas. Si regresas, se registrará tu regreso y deberás timbrar tu salida.`, creado.id);
    return { id: creado.id, mensaje: `${apellidosNombres(persona)} salió con permiso desde las ${dto.desde}.` };
  }

  /**
   * Permiso de entrada: por la mañana, antes de que la persona marque, se le da permiso hasta una hora. Esa hora pasa a ser su entrada de hoy:
   * no se le cuenta atraso ni falta de marca, y cuando llegue timbra como siempre.
   */
  async otorgarEntrada(dto: OtorgarPermisoEntradaDto, user: any) {
    const persona = await this.personaEnMiAlcance(dto.userId, user);
    if (persona.estado !== 1) throw new BadRequestException('Esta persona no está activa.');
    const hoy = this.ahora();
    const fechaDia = diaComoFecha(hoy.dia);
    const [marcas, previos, ctx] = await Promise.all([
      this.prisma.timbrada.findFirst({ where: { userId: persona.id, fechaDia }, select: { id: true } }),
      this.prisma.permisoSalida.findFirst({ where: { userId: persona.id, fechaDia, anuladoEn: null, deEntrada: true }, select: { id: true } }),
      this.horarios.contextoDe(persona.id, hoy.dia),
    ]);
    if (marcas) throw new BadRequestException(`${apellidosNombres(persona)} ya marcó hoy: el permiso de entrada se da antes de que marque.`);
    if (previos) throw new ConflictException('Ya tiene un permiso de entrada hoy: anúlalo para dar otro.');
    if (!ctx.dia.trabaja) throw new BadRequestException('Hoy es su día libre: no tiene hora de entrada.');
    // Si otro permiso ya movió su entrada, el nuevo parte de la entrada original del horario.
    const entrada = aMinutos(ctx.entradaOriginal ?? ctx.dia.entrada);
    const hastaMin = aMinutos(dto.hasta);
    if (hastaMin <= entrada) throw new BadRequestException(`La hora de entrada con permiso debe ser posterior a su entrada (${aHHMM(entrada)}).`);
    if (hastaMin >= aMinutos(ctx.dia.salida)) throw new BadRequestException(`La hora de entrada con permiso debe ser antes de su salida (${ctx.dia.salida}).`);

    const creado = await this.prisma.permisoSalida.create({ data: { userId: persona.id, fechaDia, desdeMin: entrada, hastaMin, deEntrada: true, motivo: (dto.motivo ?? '').trim(), actorId: String(user.id) } });
    void this.avisar(persona.id, 'Permiso de entrada', `Se registró tu permiso: hoy tu hora de entrada es a las ${dto.hasta}. No debes timbrar antes; timbra cuando llegues.`, creado.id);
    return { id: creado.id, mensaje: `${apellidosNombres(persona)} entra hoy a las ${dto.hasta} con permiso.` };
  }

  async regreso(dto: RegresoPermisoSalidaDto, user: any) {
    const permiso = await this.prisma.permisoSalida.findUnique({ where: { id: dto.id } });
    if (!permiso || permiso.anuladoEn) throw new NotFoundException('Ese permiso no existe.');
    const persona = await this.personaEnMiAlcance(permiso.userId, user);
    const hoy = this.ahora();
    if (permiso.fechaDia.toISOString().slice(0, 10) !== hoy.dia) throw new BadRequestException('Solo se registra el regreso de un permiso de hoy.');
    if (permiso.hastaMin != null) throw new ConflictException('Ese permiso ya tiene su regreso registrado.');
    const hastaMin = aMinutos(dto.hasta);
    if (hastaMin <= permiso.desdeMin) throw new BadRequestException(`El regreso debe ser posterior a la salida (${aHHMM(permiso.desdeMin)}).`);
    if (hastaMin > hoy.minuto) throw new BadRequestException('La hora del regreso no puede ser futura.');
    await this.prisma.permisoSalida.update({ where: { id: permiso.id }, data: { hastaMin, regresoPorId: String(user.id) } });
    void this.avisar(persona.id, 'Regreso registrado', `Se registró tu regreso a las ${dto.hasta}. Recuerda timbrar tu salida al terminar tu jornada.`, permiso.id);
    return { mensaje: `Regreso de ${apellidosNombres(persona)} registrado a las ${dto.hasta}. Debe timbrar su salida.` };
  }

  async anular(dto: AnularPermisoSalidaDto, user: any) {
    const permiso = await this.prisma.permisoSalida.findUnique({ where: { id: dto.id } });
    if (!permiso || permiso.anuladoEn) throw new NotFoundException('Ese permiso no existe.');
    const persona = await this.personaEnMiAlcance(permiso.userId, user);
    if (permiso.fechaDia.toISOString().slice(0, 10) !== this.ahora().dia) throw new BadRequestException('Solo se anula un permiso de hoy.');
    await this.prisma.permisoSalida.update({ where: { id: permiso.id }, data: { anuladoEn: new Date(), anuladoPorId: String(user.id) } });
    return { mensaje: `Se anuló el permiso de salida de ${apellidosNombres(persona)}.` };
  }
}
