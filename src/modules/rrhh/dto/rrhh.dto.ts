import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  IsArray,
  IsBoolean,
  IsDateString,
  IsIn,
  IsInt,
  IsNotEmpty,
  IsNumber,
  IsOptional,
  IsString,
  IsUUID,
  Matches,
  Max,
  MaxLength,
  Min,
  MinLength,
  ArrayMinSize,
  ValidateNested,
} from 'class-validator';
import { MAX_ADJUNTOS } from '../rrhh.reglas.js';

const DIA = /^\d{4}-\d{2}-\d{2}$/;

// ───────────────────────── Ubicaciones ─────────────────────────

export class GuardarUbicacionDto {
  @IsIn(['AGENCIA', 'BODEGA'])
  sitioTipo!: 'AGENCIA' | 'BODEGA';

  @IsUUID()
  sitioId!: string;

  @Type(() => Number)
  @IsNumber()
  @Min(-90)
  @Max(90)
  latitud!: number;

  @Type(() => Number)
  @IsNumber()
  @Min(-180)
  @Max(180)
  longitud!: number;

  /** Ya no se configura: el radio es fijo por canal (100 m, tanto en la app como en la web). Se acepta por compatibilidad y se ignora. */
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  radioM?: number;
}

export class EstadoTimbradaDto {
  @IsOptional()
  @IsIn(['WEB', 'APP'])
  origen?: 'WEB' | 'APP';
}

export class QuitarUbicacionDto {
  @IsIn(['AGENCIA', 'BODEGA'])
  sitioTipo!: 'AGENCIA' | 'BODEGA';

  @IsUUID()
  sitioId!: string;
}

// ───────────────────────── Timbradas ─────────────────────────

export class RegistrarTimbradaDto {
  /** URL o clave de la foto de cámara, ya subida con `storage/upload` (tipo FOTO_TIMBRADA). */
  @IsString()
  @IsNotEmpty()
  @MaxLength(1000)
  fotoUrl!: string;

  @IsOptional()
  @Type(() => Number)
  @IsNumber()
  @Min(-90)
  @Max(90)
  latitud?: number;

  @IsOptional()
  @Type(() => Number)
  @IsNumber()
  @Min(-180)
  @Max(180)
  longitud?: number;

  /** Precisión del GPS en metros, como la reportó el dispositivo. */
  @IsOptional()
  @Type(() => Number)
  @IsNumber()
  @Min(0)
  precisionM?: number;

  /** Hora que decía el dispositivo: solo se guarda para auditar. */
  @IsOptional()
  @IsDateString()
  horaDispositivo?: string;

  @IsIn(['WEB', 'APP'])
  origen!: 'WEB' | 'APP';
}

export class ConsultarTimbradasDto {
  @IsOptional()
  @Matches(DIA, { message: 'desde debe ser AAAA-MM-DD' })
  desde?: string;

  @IsOptional()
  @Matches(DIA, { message: 'hasta debe ser AAAA-MM-DD' })
  hasta?: string;

  /** Solo en «equipo»: filtrar por una persona. */
  @IsOptional()
  @IsUUID()
  userId?: string;
}

// ───────────────────────── Horarios ─────────────────────────

const HORA = /^([01]\d|2[0-3]):[0-5]\d$/;

export class DiaHorarioDto {
  @IsBoolean()
  trabaja!: boolean;

  @Matches(HORA, { message: 'entrada debe ser HH:mm' })
  entrada!: string;

  @Matches(HORA, { message: 'salida debe ser HH:mm' })
  salida!: string;
}

/** Quién: la persona de la que se pide el horario o su historial. */
export class HorarioPersonaDto {
  @IsUUID()
  userId!: string;
}

export class EditarHorarioDto {
  @IsUUID()
  userId!: string;

  /** Siete elementos, de lunes a domingo. */
  @IsArray()
  @ArrayMinSize(7)
  @ArrayMaxSize(7)
  @ValidateNested({ each: true })
  @Type(() => DiaHorarioDto)
  dias!: DiaHorarioDto[];

  @IsString()
  @MinLength(5)
  @MaxLength(300)
  motivo!: string;
}

/** Activar fines de semana solo por esas fechas: sábados o domingos concretos, de una persona. */
export class ActivarFinesDeSemanaDto {
  @IsUUID()
  userId!: string;

  /** Fechas AAAA-MM-DD (sábado o domingo, desde mañana). */
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(8)
  @Matches(/^\d{4}-\d{2}-\d{2}$/, { each: true, message: 'cada fecha debe ser AAAA-MM-DD' })
  fechas!: string[];

  @Matches(HORA, { message: 'entrada debe ser HH:mm' })
  entrada!: string;

  @Matches(HORA, { message: 'salida debe ser HH:mm' })
  salida!: string;

  @IsString()
  @MinLength(5)
  @MaxLength(300)
  motivo!: string;
}

export class QuitarFinDeSemanaDto {
  @IsUUID()
  id!: string;
}

export class EditarAjusteDto {
  @Type(() => Number)
  @IsInt()
  toleranciaMin!: number;

  @Type(() => Number)
  @IsInt()
  ventanaMin!: number;

  @IsString()
  @MinLength(5)
  @MaxLength(300)
  motivo!: string;
}

// ───────────────────────── Tareas ─────────────────────────

export class AdjuntoTareaDto {
  /** URL o clave del archivo, ya subido con `storage/upload` (FOTO_TAREA, VIDEO_TAREA o DOCUMENTO_TAREA). */
  @IsString()
  @IsNotEmpty()
  @MaxLength(1000)
  url!: string;

  @IsString()
  @IsNotEmpty()
  @MaxLength(200)
  nombre!: string;
}

export class CrearTareaDto {
  @IsString()
  @IsNotEmpty()
  @MaxLength(150)
  titulo!: string;

  @IsOptional()
  @IsString()
  @MaxLength(2000)
  descripcion?: string;

  @IsOptional()
  @IsDateString()
  fechaLimite?: string;

  /** Siempre obligatorio: toda tarea se asigna a alguien. */
  @IsUUID()
  asignadoAId!: string;

  @IsOptional()
  @IsArray()
  @ArrayMaxSize(MAX_ADJUNTOS)
  @ValidateNested({ each: true })
  @Type(() => AdjuntoTareaDto)
  adjuntos?: AdjuntoTareaDto[];
}

export class TareaIdDto {
  @IsUUID()
  id!: string;
}

export class CompletarTareaDto extends TareaIdDto {
  @IsString()
  @IsNotEmpty()
  @MaxLength(2000)
  respuesta!: string;

  @IsArray()
  @ArrayMaxSize(MAX_ADJUNTOS)
  @ValidateNested({ each: true })
  @Type(() => AdjuntoTareaDto)
  adjuntos!: AdjuntoTareaDto[];
}

export class RevisarTareaDto extends TareaIdDto {
  @IsIn(['APROBAR', 'DEVOLVER'])
  accion!: 'APROBAR' | 'DEVOLVER';

  /** Obligatorio al devolver. */
  @IsOptional()
  @IsString()
  @MaxLength(500)
  motivo?: string;
}

export class CancelarTareaDto extends TareaIdDto {
  @IsOptional()
  @IsString()
  @MaxLength(500)
  motivo?: string;
}

export class ReasignarTareaDto extends TareaIdDto {
  @IsUUID()
  asignadoAId!: string;

  /** Obligatorio cuando reasigna el responsable de una tarea de informe. */
  @IsOptional()
  @IsString()
  @MaxLength(500)
  motivo?: string;
}

export class AsignablesDto {
  /** Si se manda, la lista excluye a quien creó esa tarea de informe (no se le devuelve). */
  @IsOptional()
  @IsUUID()
  tareaId?: string;
}

export class ListarTareasDto {
  @IsOptional()
  @IsIn(['PENDIENTE', 'COMPLETADA', 'REVISADA', 'CANCELADA'])
  estado?: 'PENDIENTE' | 'COMPLETADA' | 'REVISADA' | 'CANCELADA';

  /** Solo las Pendientes con la fecha límite pasada. */
  @IsOptional()
  @IsBoolean()
  @Type(() => Boolean)
  soloVencidas?: boolean;

  @IsOptional()
  @IsUUID()
  asignadoAId?: string;
}

// ───────────────────────── Comunicaciones ─────────────────────────

export class ListarComunicadosDto {
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  page?: number;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(100)
  pageSize?: number;
}

export class CrearComunicadoDto {
  @IsString()
  @IsNotEmpty()
  @MaxLength(160)
  titulo!: string;

  @IsString()
  @IsNotEmpty()
  @MaxLength(5000)
  mensaje!: string;

  /** true = todo el personal activo; false = solo las personas de `userIds`. */
  @IsBoolean()
  paraTodos!: boolean;

  @IsOptional()
  @IsArray()
  @ArrayMaxSize(2000)
  @IsUUID('all', { each: true })
  userIds?: string[];

  /** Con `paraTodos` en false, también se puede dirigir por agencias, regiones o roles (se suman a las personas elegidas). */
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(200)
  @IsUUID('all', { each: true })
  agenciaIds?: string[];

  @IsOptional()
  @IsArray()
  @ArrayMaxSize(50)
  @IsUUID('all', { each: true })
  regionIds?: string[];

  @IsOptional()
  @IsArray()
  @ArrayMaxSize(50)
  @IsString({ each: true })
  @MaxLength(60, { each: true })
  roles?: string[];

  /** Imagen opcional, ya subida a rrhh/tareas/<autor>/. */
  @IsOptional()
  @IsString()
  @MaxLength(2000)
  imagenUrl?: string;
}

export class VistoComunicadosDto {
  @IsArray()
  @ArrayMaxSize(50)
  @IsUUID('all', { each: true })
  ids!: string[];
}

export class ComunicadoIdDto {
  @IsUUID()
  id!: string;
}

// ───────────────────────── Solicitudes ─────────────────────────

export class CrearSolicitudDto {
  @IsIn(['PERMISO', 'VACACIONES', 'PAGO_VACACIONES', 'ADELANTO'])
  tipo!: 'PERMISO' | 'VACACIONES' | 'PAGO_VACACIONES' | 'ADELANTO';

  /** Permiso: MEDICO | PERSONAL | CALAMIDAD | OTRO. */
  @IsOptional()
  @IsIn(['MEDICO', 'PERSONAL', 'CALAMIDAD', 'OTRO'])
  permisoTipo?: 'MEDICO' | 'PERSONAL' | 'CALAMIDAD' | 'OTRO';

  /** Permiso: fecha y hora ISO. Vacaciones: `YYYY-MM-DD`. */
  @IsOptional()
  @IsString()
  @MaxLength(40)
  desde?: string;

  @IsOptional()
  @IsString()
  @MaxLength(40)
  hasta?: string;

  /** Pago de vacaciones: días que quiere cobrar. */
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(60)
  dias?: number;

  /** Adelanto: monto en dólares. */
  @IsOptional()
  @Type(() => Number)
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0.01)
  @Max(50000)
  monto?: number;

  /** Motivo (permiso y adelanto) u observación (vacaciones y pago de vacaciones). */
  @IsOptional()
  @IsString()
  @MaxLength(2000)
  motivo?: string;

  @IsOptional()
  @IsArray()
  @ArrayMaxSize(MAX_ADJUNTOS)
  @ValidateNested({ each: true })
  @Type(() => AdjuntoTareaDto)
  adjuntos?: AdjuntoTareaDto[];
}

export class ListarSolicitudesDto {
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  page?: number;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(100)
  pageSize?: number;

  @IsOptional()
  @IsIn(['PERMISO', 'VACACIONES', 'PAGO_VACACIONES', 'ADELANTO'])
  tipo?: 'PERMISO' | 'VACACIONES' | 'PAGO_VACACIONES' | 'ADELANTO';

  @IsOptional()
  @IsIn(['PENDIENTE', 'APROBADA', 'PAGADA', 'RECHAZADA', 'CANCELADA'])
  estado?: 'PENDIENTE' | 'APROBADA' | 'PAGADA' | 'RECHAZADA' | 'CANCELADA';

  /** Bandejas de quien gestiona: las pendientes de resolver o las aprobadas por pagar. */
  @IsOptional()
  @IsIn(['PENDIENTES', 'POR_PAGAR'])
  bandeja?: 'PENDIENTES' | 'POR_PAGAR';

  @IsOptional()
  @IsUUID()
  userId?: string;

  /** Texto que se busca en el nombre de la persona. */
  @IsOptional()
  @IsString()
  @MaxLength(80)
  q?: string;

  /** Fechas (de envío) `YYYY-MM-DD`. */
  @IsOptional()
  @Matches(DIA)
  desde?: string;

  @IsOptional()
  @Matches(DIA)
  hasta?: string;
}

export class SolicitudIdDto {
  @IsUUID()
  id!: string;
}

export class AprobarSolicitudDto extends SolicitudIdDto {
  @IsOptional()
  @IsString()
  @MaxLength(1000)
  comentario?: string;

  /** Adelanto (por defecto, lo pedido) y pago de vacaciones (obligatorio): lo que se aprueba pagar. */
  @IsOptional()
  @Type(() => Number)
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0.01)
  @Max(50000)
  montoAprobado?: number;

  /** Permiso (obligatorio al aprobar): cómo se trata. */
  @IsOptional()
  @IsIn(['CON_CARGO_VACACIONES', 'RECUPERABLE', 'SIN_SUELDO'])
  tratamiento?: 'CON_CARGO_VACACIONES' | 'RECUPERABLE' | 'SIN_SUELDO';
}

export class RechazarSolicitudDto extends SolicitudIdDto {
  @IsString()
  @IsNotEmpty()
  @MaxLength(1000)
  motivo!: string;
}

export class PagarSolicitudDto extends SolicitudIdDto {
  /** Día del pago `YYYY-MM-DD` (por defecto, hoy en Ecuador). */
  @IsOptional()
  @Matches(DIA)
  fechaPago?: string;

  @IsOptional()
  @IsString()
  @MaxLength(1000)
  nota?: string;

  /** Foto o PDF del comprobante: al menos uno. */
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(MAX_ADJUNTOS)
  @ValidateNested({ each: true })
  @Type(() => AdjuntoTareaDto)
  evidencias!: AdjuntoTareaDto[];
}

// ───────────────────────── Permisos de salida ─────────────────────────

export class OtorgarPermisoSalidaDto {
  @IsUUID()
  userId!: string;

  /** Hora (HH:mm, Ecuador) desde la que deja de contar horas. */
  @Matches(HORA, { message: 'La hora debe tener el formato HH:mm.' })
  desde!: string;

  @IsOptional()
  @IsString()
  @MaxLength(300)
  motivo?: string;
}

export class OtorgarPermisoEntradaDto {
  @IsUUID()
  userId!: string;

  /** Hora (HH:mm, Ecuador) a la que entra con el permiso: pasa a ser su hora de entrada de hoy. */
  @Matches(HORA, { message: 'La hora debe tener el formato HH:mm.' })
  hasta!: string;

  @IsOptional()
  @IsString()
  @MaxLength(300)
  motivo?: string;
}

export class RegresoPermisoSalidaDto {
  @IsUUID()
  id!: string;

  /** Hora (HH:mm, Ecuador) a la que regresó. */
  @Matches(HORA, { message: 'La hora debe tener el formato HH:mm.' })
  hasta!: string;
}

export class AnularPermisoSalidaDto {
  @IsUUID()
  id!: string;
}
