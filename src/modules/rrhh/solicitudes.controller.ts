import { Body, Controller, HttpCode, HttpStatus, Post } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { CurrentUser } from '../auth/decorators/current-user.decorator.js';
import { Permiso, SoloAutenticado } from '../../common/permisos/permisos.decorators.js';
import { SolicitudesService, PERMISOS_GESTIONAR_SOLICITUDES } from './solicitudes.service.js';
import { AprobarSolicitudDto, CrearSolicitudDto, ListarSolicitudesDto, PagarSolicitudDto, RechazarSolicitudDto, SolicitudIdDto } from './dto/rrhh.dto.js';

/**
 * RRHH · Solicitudes. Pedir, ver las propias y cancelar las puede cualquier persona con sesión (el servicio comprueba que sean suyas);
 * gestionar (ver todas, aprobar, rechazar, pagar y exportar) exige el permiso de gestión.
 */
@ApiTags('RRHH · Solicitudes')
@ApiBearerAuth()
@Controller('rrhh/solicitudes')
export class SolicitudesController {
  constructor(private readonly solicitudes: SolicitudesService) {}

  @SoloAutenticado()
  @Post('crear')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Pedir un permiso, vacaciones, anticipo de sueldo, préstamo, pago de vacaciones o certificado laboral' })
  crear(@Body() dto: CrearSolicitudDto, @CurrentUser() user: any) {
    return this.solicitudes.crear(dto, user);
  }

  @SoloAutenticado()
  @Post('mias')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Mis solicitudes' })
  mias(@Body() dto: ListarSolicitudesDto, @CurrentUser() user: any) {
    return this.solicitudes.mias(dto, user);
  }

  @SoloAutenticado()
  @Post('detalle')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Detalle e historial de una solicitud (propia o, si gestionas, de cualquiera)' })
  detalle(@Body() dto: SolicitudIdDto, @CurrentUser() user: any) {
    return this.solicitudes.detalle(dto.id, user);
  }

  @SoloAutenticado()
  @Post('cancelar')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Cancelar una solicitud propia que sigue pendiente' })
  cancelar(@Body() dto: SolicitudIdDto, @CurrentUser() user: any) {
    return this.solicitudes.cancelar(dto.id, user);
  }

  @Permiso(...PERMISOS_GESTIONAR_SOLICITUDES)
  @Post('gestion')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Solicitudes de todo el personal, con bandejas de pendientes y por pagar' })
  gestion(@Body() dto: ListarSolicitudesDto, @CurrentUser() user: any) {
    return this.solicitudes.gestion(dto, user);
  }

  @Permiso(...PERMISOS_GESTIONAR_SOLICITUDES)
  @Post('exportar')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Filas de las solicitudes filtradas, para exportar a Excel o PDF' })
  exportar(@Body() dto: ListarSolicitudesDto) {
    return this.solicitudes.exportar(dto);
  }

  @Permiso(...PERMISOS_GESTIONAR_SOLICITUDES)
  @Post('aprobar')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Aprobar una solicitud pendiente' })
  aprobar(@Body() dto: AprobarSolicitudDto, @CurrentUser() user: any) {
    return this.solicitudes.aprobar(dto, user);
  }

  @Permiso(...PERMISOS_GESTIONAR_SOLICITUDES)
  @Post('rechazar')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Rechazar una solicitud pendiente con su motivo' })
  rechazar(@Body() dto: RechazarSolicitudDto, @CurrentUser() user: any) {
    return this.solicitudes.rechazar(dto, user);
  }

  @Permiso(...PERMISOS_GESTIONAR_SOLICITUDES)
  @Post('pagar')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Registrar el pago de una solicitud aprobada, con la foto del comprobante' })
  pagar(@Body() dto: PagarSolicitudDto, @CurrentUser() user: any) {
    return this.solicitudes.pagar(dto, user);
  }
}
