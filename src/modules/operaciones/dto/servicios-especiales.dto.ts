import {
  IsString,
  IsNotEmpty,
  IsOptional,
  IsNumber,
  IsInt,
  Min,
  Max,
  IsIn,
  IsBoolean,
  IsArray,
  MaxLength,
  Matches,
  ValidateNested,
} from 'class-validator';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';

export class QueryServicioEspecialDto {
  @ApiPropertyOptional({ description: 'ID de agencia' })
  @IsString()
  @IsOptional()
  agenciaId?: string;

  @ApiPropertyOptional({ description: 'Alias de agenciaId' })
  @IsString()
  @IsOptional()
  sucursalId?: string;

  @ApiPropertyOptional({ description: 'ID de región (para filtrado por zona)' })
  @IsString()
  @IsOptional()
  regionId?: string;

  @ApiPropertyOptional({ description: 'ID del pulidor / operador asignado' })
  @IsString()
  @IsOptional()
  operadorId?: string;

  @ApiPropertyOptional({ description: 'Nombre del pulidor (cada palabra debe aparecer en su nombre o apellido)' })
  @IsString()
  @IsOptional()
  operadorNombre?: string;

  @ApiPropertyOptional({
    description:
      'Pulidores asignados en orden; el primero es responsable del servicio e insumos',
    type: [String],
  })
  @IsArray()
  @IsString({ each: true })
  @IsOptional()
  operadoresIds?: string[];

  @ApiPropertyOptional({
    description: 'Estado: Pendiente, En Proceso, Completado, Cancelado',
  })
  @IsString()
  @IsOptional()
  estado?: string;

  @ApiPropertyOptional({
    description: 'Tipo: Pulido, Micro Pulido, Cerámico, Lavado de motor',
  })
  @IsString()
  @IsOptional()
  tipoServicio?: string;

  @ApiPropertyOptional({ description: 'Búsqueda por placa, código, ticket o cliente' })
  @IsString()
  @IsOptional()
  search?: string;

  @ApiPropertyOptional({ description: 'Ticket: CON (solo los que tienen ticket), SIN (solo los que no) o TODOS', enum: ['CON', 'SIN', 'TODOS'] })
  @IsOptional()
  @IsIn(['CON', 'SIN', 'TODOS'])
  ticket?: 'CON' | 'SIN' | 'TODOS';

  @ApiPropertyOptional({ example: 1, description: 'Página (1 = primera)' })
  @IsOptional()
  @Type(() => Number)
  @IsNumber()
  @Min(1)
  page?: number;

  @ApiPropertyOptional({
    example: 25,
    description:
      'Filas por página (máximo 100; un valor mayor se recorta). Sin valor: hasta 100 (clientes antiguos).',
  })
  @IsOptional()
  @Type(() => Number)
  @IsNumber()
  @Min(1)
  @Max(200)
  pageSize?: number;

  @ApiPropertyOptional({
    example: 'fecha',
    description:
      'Columna: fecha, ot, placa, servicio, agencia, region, operador, estado, tiempoPausa, tiempoEfectivo. Por defecto: más reciente primero.',
  })
  @IsOptional()
  @IsString()
  sortField?: string;

  @ApiPropertyOptional({ example: 'desc', enum: ['asc', 'desc'] })
  @IsOptional()
  @IsIn(['asc', 'desc'])
  sortOrder?: 'asc' | 'desc';

  @ApiPropertyOptional({
    example: '2026-09-01T05:00:00.000Z',
    description: 'Desde (inclusive), por fecha de creación. ISO 8601.',
  })
  @IsOptional()
  @IsString()
  fechaDesde?: string;

  @ApiPropertyOptional({
    example: '2026-09-30T04:59:59.999Z',
    description: 'Hasta (inclusive), por fecha de creación. ISO 8601.',
  })
  @IsOptional()
  @IsString()
  fechaHasta?: string;

  @ApiPropertyOptional({
    description:
      'Incluye el conteo por estado con los mismos filtros (menos el de estado)',
  })
  @IsOptional()
  @IsBoolean()
  incluirResumen?: boolean;
}

export class CreateServicioEspecialDto {
  @ApiPropertyOptional({ description: 'UUID único originado offline en móvil' })
  @IsString()
  @IsOptional()
  clientUuid?: string;

  @ApiPropertyOptional({
    description: 'Código único ej: SE-2026-001 o número de OT ingresado',
  })
  @IsString()
  @IsOptional()
  codigoSE?: string;

  @ApiPropertyOptional({
    description: 'Número de Orden de Trabajo (OT) digitalizado por el usuario',
    example: 'OT-9840',
  })
  @IsString()
  @IsOptional()
  ordenTrabajoOT?: string;

  @ApiPropertyOptional({ description: 'Ticket del servicio (opcional): letras o números, hasta 10 caracteres', example: 'TK2045' })
  @IsOptional()
  @IsString()
  @MaxLength(10, { message: 'El ticket puede tener como máximo 10 caracteres.' })
  @Matches(/^[A-Za-z0-9]*$/, { message: 'El ticket solo admite letras y números.' })
  ticket?: string;

  @ApiPropertyOptional({
    description: 'Retoque: código SE de la orden ya completada a la que se agrega (hasta 2 días después). Toma de ella la OT, el vehículo, la agencia y el pulidor.',
    example: 'SE-2026-001',
  })
  @IsString()
  @IsOptional()
  retoqueDeCodigoSE?: string;

  @ApiProperty({
    description: 'Tipo de servicio especial',
    example: 'Pulido y Recubrimiento Cerámico',
  })
  @IsString()
  @IsNotEmpty()
  tipoServicio: string;

  @ApiPropertyOptional({
    description:
      'ID del servicio ESPECIAL del catálogo elegido (de ahí se toma y congela el precio). Si no se envía, se intenta resolver por el nombre de tipoServicio.',
  })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  servicioCatalogoId?: number;

  @ApiPropertyOptional({
    description:
      'Con 2 o más servicios especiales del catálogo crea una fila por servicio en la misma OT (igual que en servicios generales) y devuelve un arreglo.',
    type: [Number],
  })
  @IsOptional()
  @IsArray()
  @Type(() => Number)
  @IsInt({ each: true })
  servicioCatalogoIds?: number[];

  @ApiProperty({
    description: 'Información del vehículo y cliente',
    example: {
      placa: 'PBA-1234',
      marca: 'Toyota',
      modelo: 'Corolla',
      color: 'Gris',
      cliente: 'Carlos Perez',
    },
  })
  @IsNotEmpty()
  vehiculoInfo: Record<string, any>;

  @ApiPropertyOptional({ description: 'Color del vehículo' })
  @IsString()
  @IsOptional()
  color?: string;

  @ApiPropertyOptional({
    description: 'ID de la agencia (opcional para servicios móviles zonales)',
  })
  @IsString()
  @IsOptional()
  agenciaId?: string;

  @ApiPropertyOptional({
    description: 'ID de la región asignada (Sierra / Costa)',
  })
  @IsString()
  @IsOptional()
  regionId?: string;

  @ApiPropertyOptional({ description: 'Nombre textual de la región' })
  @IsString()
  @IsOptional()
  regionNombre?: string;

  @ApiPropertyOptional({ description: 'ID del pulidor especialista asignado' })
  @IsString()
  @IsOptional()
  operadorId?: string;

  @ApiPropertyOptional({
    description:
      'IDs de los pulidores asignados; el primero será responsable de operar la OT',
    type: [String],
  })
  @IsArray()
  @IsString({ each: true })
  @IsOptional()
  operadoresIds?: string[];

  @ApiPropertyOptional({
    description: 'Prioridad: Baja, Media, Alta, Urgente',
    default: 'Media',
  })
  @IsString()
  @IsOptional()
  prioridad?: string;

  @ApiPropertyOptional({
    description: 'URL del video de inspección inicial (opcional en creación)',
  })
  @IsString()
  @IsOptional()
  videoInicialUrl?: string;

  @ApiPropertyOptional({ description: 'Receta de químicos estimados' })
  @IsOptional()
  recetaInsumos?: any;

  @ApiPropertyOptional({ description: 'Evidencias fotográficas' })
  @IsOptional()
  evidencias?: any;

  @ApiPropertyOptional({
    description: 'ID de la bahía (opcional para servicios en bahía)',
  })
  @IsString()
  @IsOptional()
  bahiaId?: string;

  @ApiPropertyOptional({ description: 'Hora de ingreso (HH:mm)' })
  @IsString()
  @IsOptional()
  horaIngreso?: string;

  @ApiPropertyOptional({ description: 'Hora estimada de salida (HH:mm)' })
  @IsString()
  @IsOptional()
  horaEstimada?: string;

  @ApiPropertyOptional({ description: 'Nombre del cliente o concesionario' })
  @IsString()
  @IsOptional()
  cliente?: string;

  @ApiPropertyOptional({ description: 'Placa directa' })
  @IsString()
  @IsOptional()
  placa?: string;

  @ApiPropertyOptional({ description: 'Marca directa' })
  @IsString()
  @IsOptional()
  marca?: string;

  @ApiPropertyOptional({ description: 'Modelo directo' })
  @IsString()
  @IsOptional()
  modelo?: string;

  @ApiPropertyOptional({
    description: 'Observaciones o requerimientos específicos del cliente',
  })
  @IsString()
  @IsOptional()
  observaciones?: string;
}

export class IniciarServicioEspecialDto {
  @ApiProperty({ description: 'ID o clientUuid del servicio especial' })
  @IsString()
  @IsNotEmpty()
  id: string;

  @ApiPropertyOptional({ description: 'ID del operador que inicia' })
  @IsString()
  @IsOptional()
  operadorId?: string;

  @ApiPropertyOptional({
    description: 'URL o evidencia del Video Inicial obligatorio de inspección',
  })
  @IsString()
  @IsOptional()
  videoInicialUrl?: string;
}

export class CompletarServicioEspecialDto {
  @ApiProperty({ description: 'ID o clientUuid del servicio especial' })
  @IsString()
  @IsNotEmpty()
  id: string;

  @ApiPropertyOptional({
    description: 'URL o evidencia del Video Final obligatorio de entrega',
  })
  @IsString()
  @IsOptional()
  videoFinalUrl?: string;

  @ApiPropertyOptional({
    description: 'Evidencias fotográficas finales (fotos después)',
  })
  @IsOptional()
  evidencias?: any;

  @ApiPropertyOptional({
    description: 'Calificación de calidad (1 a 5 estrellas)',
  })
  @IsNumber()
  @Min(1)
  @Max(5)
  @IsOptional()
  calificacionCalidad?: number;

  @ApiPropertyOptional({ description: 'Nombre de la persona que recibe el vehículo al finalizar' })
  @IsString()
  @IsOptional()
  @MaxLength(120)
  recibidoPor?: string;

  @ApiPropertyOptional({ description: 'Observaciones finales de entrega' })
  @IsString()
  @IsOptional()
  observaciones?: string;
}

export class PausarServicioEspecialDto {
  @ApiProperty({ description: 'ID o clientUuid del servicio especial' })
  @IsString()
  @IsNotEmpty()
  id: string;

  @ApiProperty({
    description: 'Motivo de la pausa del servicio',
    example: 'Lluvia en bahía exterior',
  })
  @IsString()
  @IsNotEmpty()
  motivo: string;

  @ApiProperty({
    description: 'URL o evidencia en vídeo del estado del vehículo al pausar',
  })
  @IsString()
  @IsNotEmpty()
  videoPausaUrl: string;
}

export class ReasignarServicioEspecialDto {
  @ApiProperty({ description: 'ID, OT o clientUuid del servicio especial' })
  @IsString()
  @IsNotEmpty()
  id: string;

  @ApiPropertyOptional({
    description: 'ID del pulidor. Vacío o 0 deja el servicio sin asignar',
  })
  @IsOptional()
  operadorId?: string | null;

  @ApiPropertyOptional({
    description:
      'IDs de los pulidores asignados en orden; el primero será responsable del kit',
    type: [String],
  })
  @IsArray()
  @IsString({ each: true })
  @IsOptional()
  operadoresIds?: string[];

  @ApiPropertyOptional({
    description: 'Receta del servicio para validar el kit del pulidor',
  })
  @IsOptional()
  recetaInsumos?: any;

  @ApiPropertyOptional({ description: 'Nombre del servicio especial' })
  @IsString()
  @IsOptional()
  tipoServicio?: string;
}

/** Corrección de datos de un servicio especial que aún no está completado ni cancelado (casilla «Editar OT especial»). */
export class EditarServicioEspecialDto {
  @ApiProperty({ description: 'ID, OT o clientUuid del servicio especial' })
  @IsString()
  @IsNotEmpty()
  id: string;

  @ApiPropertyOptional({ example: 'ABC-1234' })
  @IsString()
  @IsOptional()
  placa?: string;

  @ApiPropertyOptional({ example: 'Toyota' })
  @IsString()
  @IsOptional()
  marca?: string;

  @ApiPropertyOptional({ example: 'Hilux' })
  @IsString()
  @IsOptional()
  modelo?: string;

  @ApiPropertyOptional({ example: 'Blanco' })
  @IsString()
  @IsOptional()
  color?: string;

  @ApiPropertyOptional({ example: 'Juan Pérez' })
  @IsString()
  @IsOptional()
  cliente?: string;

  @ApiPropertyOptional({ description: 'Prioridad: Baja, Media, Alta, Urgente' })
  @IsIn(['Baja', 'Media', 'Alta', 'Urgente'])
  @IsOptional()
  prioridad?: string;

  @ApiPropertyOptional({ example: 'Revisar rayón del costado izquierdo' })
  @IsString()
  @IsOptional()
  observaciones?: string;

  @ApiPropertyOptional({ description: 'Ticket (letras o números, hasta 10). Vacío lo quita.' })
  @IsOptional()
  @IsString()
  @MaxLength(10, { message: 'El ticket puede tener como máximo 10 caracteres.' })
  @Matches(/^[A-Za-z0-9]*$/, { message: 'El ticket solo admite letras y números.' })
  ticket?: string;

  @ApiPropertyOptional({ description: 'Id del servicio especial del catálogo al que se cambia la OT (recalcula precio e insumos)' })
  @IsInt()
  @IsOptional()
  servicioCatalogoId?: number;
}

export class ReanudarServicioEspecialDto {
  @ApiProperty({ description: 'ID o clientUuid del servicio especial' })
  @IsString()
  @IsNotEmpty()
  id: string;

  @ApiProperty({
    description: 'URL o evidencia en vídeo del estado del vehículo al reanudar',
  })
  @IsString()
  @IsNotEmpty()
  videoReanudarUrl: string;

  @ApiPropertyOptional({ description: 'Observaciones al reanudar el trabajo' })
  @IsString()
  @IsOptional()
  observaciones?: string;
}

export class InsumoRelevoDto {
  @ApiProperty({ description: 'ID del insumo de la receta' })
  @IsString()
  @IsNotEmpty()
  insumoId: string;

  @ApiProperty({ description: 'Cantidad que ya usó el pulidor anterior (se descuenta de su kit)' })
  @Type(() => Number)
  @IsNumber()
  @Min(0)
  cantidadAnterior: number;
}

/** Relevo del pulidor de un servicio especial en pausa (solo el coordinador de servicios especiales). */
export class RelevoServicioEspecialDto {
  @ApiProperty({ description: 'ID, OT o clientUuid del servicio especial' })
  @IsString()
  @IsNotEmpty()
  id: string;

  @ApiProperty({ description: 'Pulidor que continúa el servicio' })
  @IsString()
  @IsNotEmpty()
  nuevoOperadorId: string;

  @ApiProperty({ description: 'Avance total del servicio, de 0 a 99', example: 50 })
  @Type(() => Number)
  @IsInt()
  @Min(0)
  @Max(99, { message: 'El avance debe ser menor que 100%: si ya está terminado, finalízalo.' })
  porcentaje: number;

  @ApiPropertyOptional({ description: 'Reparto por insumo. Sin un insumo aquí, se reparte según el porcentaje.', type: [InsumoRelevoDto] })
  @IsOptional()
  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => InsumoRelevoDto)
  insumos?: InsumoRelevoDto[];

  @ApiPropertyOptional({ description: 'Por qué se releva' })
  @IsOptional()
  @IsString()
  @MaxLength(300)
  observacion?: string;
}
