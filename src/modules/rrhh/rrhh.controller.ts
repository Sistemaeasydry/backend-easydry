import { Body, Controller, HttpCode, HttpStatus, Post } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { CurrentUser } from '../auth/decorators/current-user.decorator.js';
import { Permiso, SoloAutenticado } from '../../common/permisos/permisos.decorators.js';
import { TimbradasService } from './timbradas.service.js';
import { PermisosSalidaService } from './permisos-salida.service.js';
import { TareasService } from './tareas.service.js';
import { HorariosService } from './horarios.service.js';
import { ComunicadosService } from './comunicados.service.js';
import { UbicacionesService } from './ubicaciones.service.js';
import {
  CancelarTareaDto,
  ComunicadoIdDto,
  CrearComunicadoDto,
  ListarComunicadosDto,
  VistoComunicadosDto,
  CompletarTareaDto,
  AnularPermisoSalidaDto,
  ConsultarTimbradasDto,
  OtorgarPermisoEntradaDto,
  OtorgarPermisoSalidaDto,
  RegresoPermisoSalidaDto,
  CrearTareaDto,
  ActivarFinesDeSemanaDto,
  AsignablesDto,
  QuitarFinDeSemanaDto,
  EditarAjusteDto,
  EditarHorarioDto,
  EstadoTimbradaDto,
  GuardarUbicacionDto,
  HorarioPersonaDto,
  ListarTareasDto,
  QuitarUbicacionDto,
  ReasignarTareaDto,
  RegistrarTimbradaDto,
  RevisarTareaDto,
  TareaIdDto,
} from './dto/rrhh.dto.js';

/** La ubicación se configura desde Agencias (casilla de la agencia) o desde Inventario > Bodegas (casilla de la bodega); ambas otorgan el permiso base. */
const PERMISOS_UBICACION = ['rrhh.ubicaciones.gestionar', 'rrhh.ubicaciones.quitar', 'agencias.agencias.ubicacion', 'inventario.bodegas.ubicacion'];
/** Quitar la ubicación: su permiso propio o la casilla de la agencia o la bodega. */
const PERMISOS_QUITAR_UBICACION = ['rrhh.ubicaciones.quitar', 'agencias.agencias.ubicacion.quitar', 'inventario.bodegas.ubicacion.quitar'];
/** Guardar la ubicación (no incluye quitarla). */
const PERMISOS_GUARDAR_UBICACION = ['rrhh.ubicaciones.gestionar', 'agencias.agencias.ubicacion', 'inventario.bodegas.ubicacion'];

/** Editar horarios y ajustes: el permiso base o la casilla de la pantalla de Timbradas (ambas otorgan lo mismo). */
const PERMISOS_EDITAR_HORARIO = ['rrhh.horarios.gestionar', 'rrhh-timbradas.horarios.editar'];
/** Dar permiso de salida: el permiso base o la casilla de la pantalla de Timbradas (ambas otorgan lo mismo). */
const PERMISOS_SALIDA_CON_PERMISO = ['rrhh.timbradas.permisos', 'rrhh-timbradas.equipo.permisos'];
const PERMISOS_AJUSTE_HORARIO = ['rrhh.horarios.gestionar', 'rrhh-timbradas.horarios.ajustes'];

/** Publicar comunicaciones: el permiso base o la casilla de la pantalla (ambas otorgan lo mismo). */
const PERMISOS_PUBLICAR = ['comunicaciones.publicar', 'rrhh-comunicaciones.publicar'];

@ApiTags('RRHH')
@ApiBearerAuth()
@Controller('rrhh')
export class RrhhController {
  constructor(
    private readonly timbradas: TimbradasService,
    private readonly permisosSalida: PermisosSalidaService,
    private readonly tareas: TareasService,
    private readonly ubicaciones: UbicacionesService,
    private readonly horarios: HorariosService,
    private readonly comunicados: ComunicadosService,
  ) {}

  // ───────────────────────── Comunicaciones ─────────────────────────

  @SoloAutenticado()
  @Post('comunicados/list')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Comunicaciones de RRHH: las ve todo el personal' })
  listarComunicados(@Body() dto: ListarComunicadosDto, @CurrentUser() user: any) {
    return this.comunicados.listar(dto, user);
  }

  @SoloAutenticado()
  @Post('comunicados/pendientes')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Comunicados que le llegan a la persona y cuyo aviso emergente aún no vio' })
  pendientesComunicados(@CurrentUser() user: any) {
    return this.comunicados.pendientes(user);
  }

  @SoloAutenticado()
  @Post('comunicados/visto')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Marcar comunicados como vistos (ya no vuelven a salir como aviso emergente)' })
  vistoComunicados(@Body() dto: VistoComunicadosDto, @CurrentUser() user: any) {
    return this.comunicados.visto(dto.ids, user);
  }

  @Permiso(...PERMISOS_PUBLICAR)
  @Post('comunicados/opciones')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Agencias, regiones y roles con los que se puede dirigir un comunicado' })
  opcionesComunicados() {
    return this.comunicados.opciones();
  }

  @Permiso(...PERMISOS_PUBLICAR)
  @Post('comunicados/personal')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Personal activo al que se le puede dirigir un comunicado' })
  personalComunicados(@CurrentUser() user: any) {
    return this.comunicados.personal(user);
  }

  @Permiso(...PERMISOS_PUBLICAR)
  @Post('comunicados/create')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Publicar un comunicado para todo el personal o para personas elegidas' })
  crearComunicado(@Body() dto: CrearComunicadoDto, @CurrentUser() user: any) {
    return this.comunicados.crear(dto, user);
  }

  @Permiso(...PERMISOS_PUBLICAR)
  @Post('comunicados/delete')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Eliminar un comunicado' })
  eliminarComunicado(@Body() dto: ComunicadoIdDto) {
    return this.comunicados.eliminar(dto.id);
  }

  // ───────────────────────── Ubicaciones ─────────────────────────

  @Permiso(...PERMISOS_UBICACION)
  @Post('ubicaciones/list')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Agencias y bodegas con su ubicación' })
  listarUbicaciones(@CurrentUser() user: any) {
    return this.ubicaciones.listar(user);
  }

  @Permiso(...PERMISOS_GUARDAR_UBICACION)
  @Post('ubicaciones/guardar')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Guardar la ubicación y el radio de una agencia o bodega' })
  guardarUbicacion(@Body() dto: GuardarUbicacionDto, @CurrentUser() user: any) {
    return this.ubicaciones.guardar(dto, user);
  }

  @Permiso(...PERMISOS_QUITAR_UBICACION)
  @Post('ubicaciones/quitar')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Quitar la ubicación de una agencia o bodega' })
  quitarUbicacion(@Body() dto: QuitarUbicacionDto, @CurrentUser() user: any) {
    return this.ubicaciones.quitar(dto, user);
  }

  // ───────────────────────── Timbradas ─────────────────────────

  @Permiso('rrhh.timbrar')
  @Post('timbradas/estado')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Hora del servidor, marcas de hoy y si la timbrada exige ubicación' })
  estadoTimbrada(@CurrentUser() user: any, @Body() dto?: EstadoTimbradaDto) {
    return this.timbradas.estado(user, dto?.origen);
  }

  @Permiso('rrhh.timbrar')
  @Post('timbradas/registrar')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Registrar una entrada o salida con foto de cámara y ubicación' })
  registrarTimbrada(@Body() dto: RegistrarTimbradaDto, @CurrentUser() user: any) {
    return this.timbradas.registrar(dto, user);
  }

  @Permiso('rrhh.timbrar')
  @Post('timbradas/mias')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Mis timbradas' })
  misTimbradas(@Body() dto: ConsultarTimbradasDto, @CurrentUser() user: any) {
    return this.timbradas.mias(dto, user);
  }

  @Permiso('rrhh.timbradas.ver')
  @Post('timbradas/equipo')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Timbradas de las personas de mi alcance' })
  timbradasEquipo(@Body() dto: ConsultarTimbradasDto, @CurrentUser() user: any) {
    return this.timbradas.equipo(dto, user);
  }

  @Permiso(...PERMISOS_SALIDA_CON_PERMISO)
  @Post('timbradas/permiso-salida/otorgar')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Registrar que una persona salió con permiso desde una hora (deja de contar horas)' })
  otorgarPermisoSalida(@Body() dto: OtorgarPermisoSalidaDto, @CurrentUser() user: any) {
    return this.permisosSalida.otorgar(dto, user);
  }

  @Permiso(...PERMISOS_SALIDA_CON_PERMISO)
  @Post('timbradas/permiso-entrada/otorgar')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Dar permiso de entrada: su entrada de hoy pasa a la hora indicada (antes de que marque)' })
  otorgarPermisoEntrada(@Body() dto: OtorgarPermisoEntradaDto, @CurrentUser() user: any) {
    return this.permisosSalida.otorgarEntrada(dto, user);
  }

  @Permiso(...PERMISOS_SALIDA_CON_PERMISO)
  @Post('timbradas/permiso-salida/regreso')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Registrar la hora de regreso de un permiso de salida (debe timbrar su salida)' })
  regresoPermisoSalida(@Body() dto: RegresoPermisoSalidaDto, @CurrentUser() user: any) {
    return this.permisosSalida.regreso(dto, user);
  }

  @Permiso(...PERMISOS_SALIDA_CON_PERMISO)
  @Post('timbradas/permiso-salida/anular')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Anular un permiso de salida de hoy puesto por error' })
  anularPermisoSalida(@Body() dto: AnularPermisoSalidaDto, @CurrentUser() user: any) {
    return this.permisosSalida.anular(dto, user);
  }

  // ───────────────────────── Horarios ─────────────────────────

  @Permiso('rrhh.timbrar')
  @Post('horarios/mio')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Mi horario semanal y el ajuste general de timbradas' })
  miHorario(@CurrentUser() user: any) {
    return this.horarios.mio(user);
  }

  @Permiso('rrhh.timbradas.ver')
  @Post('horarios/equipo')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Horarios de las personas de mi alcance' })
  horariosEquipo(@CurrentUser() user: any) {
    return this.horarios.equipo(user);
  }

  @Permiso('rrhh.timbradas.ver')
  @Post('horarios/historial')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Historial de cambios del horario de una persona' })
  historialHorario(@Body() dto: HorarioPersonaDto, @CurrentUser() user: any) {
    return this.horarios.historial(dto.userId, user);
  }

  @Permiso(...PERMISOS_EDITAR_HORARIO)
  @Post('horarios/editar')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Editar el horario de una persona (rige desde mañana)' })
  editarHorario(@Body() dto: EditarHorarioDto, @CurrentUser() user: any) {
    return this.horarios.editar(dto, user);
  }

  @Permiso(...PERMISOS_EDITAR_HORARIO)
  @Post('horarios/fin-semana/activar')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Activar solo por esas fechas uno o varios sábados o domingos de una persona (desde mañana)' })
  activarFinesDeSemana(@Body() dto: ActivarFinesDeSemanaDto, @CurrentUser() user: any) {
    return this.horarios.activarFinesDeSemana(dto, user);
  }

  @Permiso(...PERMISOS_EDITAR_HORARIO)
  @Post('horarios/fin-semana/quitar')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Quitar un fin de semana activado (solo si el día aún no llegó)' })
  quitarFinDeSemana(@Body() dto: QuitarFinDeSemanaDto, @CurrentUser() user: any) {
    return this.horarios.quitarFinDeSemana(dto.id, user);
  }

  @Permiso('rrhh.timbrar', 'rrhh.timbradas.ver')
  @Post('horarios/ajustes')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Tolerancia y ventana de timbrada vigentes' })
  ajustesHorario() {
    return this.horarios.ajusteVista();
  }

  @Permiso(...PERMISOS_AJUSTE_HORARIO)
  @Post('horarios/ajustes/historial')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Historial de cambios de la tolerancia y la ventana' })
  historialAjustes() {
    return this.horarios.historialAjustes();
  }

  @Permiso(...PERMISOS_AJUSTE_HORARIO)
  @Post('horarios/ajustes/editar')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Cambiar la tolerancia y la ventana de timbrada (rige desde mañana)' })
  editarAjuste(@Body() dto: EditarAjusteDto, @CurrentUser() user: any) {
    return this.horarios.editarAjuste(dto, user);
  }

  // ───────────────────────── Tareas ─────────────────────────

  @Permiso('rrhh.tareas.propias')
  @Post('tareas/mias')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Tareas que me asignaron' })
  misTareas(@Body() dto: ListarTareasDto, @CurrentUser() user: any) {
    return this.tareas.mias(dto, user);
  }

  @Permiso('rrhh.tareas.propias')
  @Post('tareas/completar')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Completar una tarea mía con respuesta y evidencia' })
  completarTarea(@Body() dto: CompletarTareaDto, @CurrentUser() user: any) {
    return this.tareas.completar(dto, user);
  }

  @Permiso('rrhh.tareas.asignar', 'rrhh.tareas.propias')
  @Post('tareas/asignadas')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Tareas que asigné yo' })
  tareasAsignadas(@Body() dto: ListarTareasDto, @CurrentUser() user: any) {
    return this.tareas.asignadas(dto, user);
  }

  @Permiso('rrhh.tareas.asignar')
  @Post('tareas/todas')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Todas las tareas (solo Admin y Super Admin, para consulta)' })
  todasLasTareas(@Body() dto: ListarTareasDto, @CurrentUser() user: any) {
    return this.tareas.todas(dto, user);
  }

  @Permiso('rrhh.tareas.asignar', 'rrhh.tareas.reasignar.informe', 'rrhh-tareas.mis.reasignar')
  @Post('tareas/asignables')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Personas a las que puedo asignar o reasignar una tarea' })
  asignables(@Body() dto: AsignablesDto, @CurrentUser() user: any) {
    return this.tareas.asignables(user, dto?.tareaId);
  }

  @Permiso('rrhh.tareas.asignar')
  @Post('tareas/sin-responsable')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Tareas Pendientes cuyo responsable ya no está activo' })
  sinResponsable(@CurrentUser() user: any) {
    return this.tareas.sinResponsableActivo(user);
  }

  @Permiso('rrhh.tareas.crear', 'rrhh-tareas.asignadas.crear')
  @Post('tareas/crear')
  @HttpCode(HttpStatus.CREATED)
  @ApiOperation({ summary: 'Asignar una tarea' })
  crearTarea(@Body() dto: CrearTareaDto, @CurrentUser() user: any) {
    return this.tareas.crear(dto, user);
  }

  @Permiso('rrhh.tareas.revisar', 'rrhh-tareas.asignadas.revisar')
  @Post('tareas/revisar')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Aprobar o devolver una tarea completada' })
  revisarTarea(@Body() dto: RevisarTareaDto, @CurrentUser() user: any) {
    return this.tareas.revisar(dto, user);
  }

  @Permiso('rrhh.tareas.cancelar', 'rrhh-tareas.asignadas.cancelar')
  @Post('tareas/cancelar')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Cancelar una tarea Pendiente' })
  cancelarTarea(@Body() dto: CancelarTareaDto, @CurrentUser() user: any) {
    return this.tareas.cancelar(dto, user);
  }

  @Permiso('rrhh.tareas.reasignar', 'rrhh-tareas.asignadas.reasignar', 'rrhh.tareas.reasignar.informe', 'rrhh-tareas.mis.reasignar')
  @Post('tareas/reasignar')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Reasignar una tarea Pendiente a otra persona' })
  reasignarTarea(@Body() dto: ReasignarTareaDto, @CurrentUser() user: any) {
    return this.tareas.reasignar(dto, user);
  }

  /** El responsable, quien asignó o un administrador: el servicio decide por tarea. */
  @Permiso('rrhh.tareas.propias', 'rrhh.tareas.asignar')
  @Post('tareas/detalle')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Detalle de una tarea' })
  detalleTarea(@Body() dto: TareaIdDto, @CurrentUser() user: any) {
    return this.tareas.detalle(dto.id, user);
  }
}
