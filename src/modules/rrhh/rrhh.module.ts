import { Module } from '@nestjs/common';
import { PrismaModule } from '../prisma/prisma.module.js';
import { StorageModule } from '../storage/storage.module.js';
import { RrhhController } from './rrhh.controller.js';
import { SolicitudesController } from './solicitudes.controller.js';
import { SolicitudesService } from './solicitudes.service.js';
import { ComunicadosService } from './comunicados.service.js';
import { HorariosService } from './horarios.service.js';
import { PermisosSalidaService } from './permisos-salida.service.js';
import { RrhhCronService } from './rrhh.cron.js';
import { TareasService } from './tareas.service.js';
import { TimbradasService } from './timbradas.service.js';
import { UbicacionesService } from './ubicaciones.service.js';

@Module({
  imports: [PrismaModule, StorageModule],
  controllers: [RrhhController, SolicitudesController],
  providers: [SolicitudesService, ComunicadosService, TimbradasService, TareasService, UbicacionesService, HorariosService, PermisosSalidaService, RrhhCronService],
  exports: [TareasService, HorariosService],
})
export class RrhhModule {}
