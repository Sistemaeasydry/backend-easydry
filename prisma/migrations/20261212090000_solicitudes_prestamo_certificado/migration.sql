-- RRHH · Solicitudes: préstamo y certificado laboral.
ALTER TYPE "TipoSolicitud" ADD VALUE IF NOT EXISTS 'PRESTAMO';
ALTER TYPE "TipoSolicitud" ADD VALUE IF NOT EXISTS 'CERTIFICADO_LABORAL';
