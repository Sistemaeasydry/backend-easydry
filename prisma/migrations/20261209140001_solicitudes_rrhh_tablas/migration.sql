CREATE TYPE "TipoSolicitud" AS ENUM ('PERMISO', 'VACACIONES', 'PAGO_VACACIONES', 'ADELANTO');
CREATE TYPE "EstadoSolicitud" AS ENUM ('PENDIENTE', 'APROBADA', 'PAGADA', 'RECHAZADA', 'CANCELADA');

CREATE TABLE "solicitudes_rrhh" (
    "id" TEXT NOT NULL,
    "numero" SERIAL NOT NULL,
    "tipo" "TipoSolicitud" NOT NULL,
    "estado" "EstadoSolicitud" NOT NULL DEFAULT 'PENDIENTE',
    "solicitanteId" TEXT NOT NULL,
    "motivo" TEXT NOT NULL DEFAULT '',
    "permisoTipo" TEXT,
    "desde" TIMESTAMP(3),
    "hasta" TIMESTAMP(3),
    "dias" INTEGER,
    "monto" DECIMAL(10,2),
    "montoAprobado" DECIMAL(10,2),
    "tratamiento" TEXT,
    "resueltaPorId" TEXT,
    "resueltaEn" TIMESTAMP(3),
    "comentario" TEXT,
    "pagadaPorId" TEXT,
    "pagadaEn" TIMESTAMP(3),
    "fechaPago" TIMESTAMP(3),
    "notaPago" TEXT,
    "canceladaEn" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "solicitudes_rrhh_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "solicitudes_rrhh_adjuntos" (
    "id" TEXT NOT NULL,
    "solicitudId" TEXT NOT NULL,
    "etapa" TEXT NOT NULL,
    "key" TEXT NOT NULL,
    "nombre" TEXT NOT NULL,
    "mime" TEXT NOT NULL,
    "tamanioBytes" INTEGER NOT NULL,
    "tipo" TEXT NOT NULL,
    "subidoPorId" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "solicitudes_rrhh_adjuntos_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "solicitudes_rrhh_historial" (
    "id" TEXT NOT NULL,
    "solicitudId" TEXT NOT NULL,
    "accion" TEXT NOT NULL,
    "estadoAnterior" "EstadoSolicitud",
    "estadoNuevo" "EstadoSolicitud" NOT NULL,
    "usuarioId" TEXT NOT NULL,
    "usuarioNombre" TEXT NOT NULL,
    "rol" TEXT NOT NULL,
    "detalle" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "solicitudes_rrhh_historial_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "solicitudes_rrhh_solicitanteId_estado_idx" ON "solicitudes_rrhh"("solicitanteId", "estado");
CREATE INDEX "solicitudes_rrhh_estado_tipo_idx" ON "solicitudes_rrhh"("estado", "tipo");
CREATE INDEX "solicitudes_rrhh_createdAt_idx" ON "solicitudes_rrhh"("createdAt");
CREATE INDEX "solicitudes_rrhh_adjuntos_solicitudId_idx" ON "solicitudes_rrhh_adjuntos"("solicitudId");
CREATE INDEX "solicitudes_rrhh_adjuntos_key_idx" ON "solicitudes_rrhh_adjuntos"("key");
CREATE INDEX "solicitudes_rrhh_historial_solicitudId_createdAt_idx" ON "solicitudes_rrhh_historial"("solicitudId", "createdAt");

ALTER TABLE "solicitudes_rrhh" ADD CONSTRAINT "solicitudes_rrhh_solicitanteId_fkey" FOREIGN KEY ("solicitanteId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "solicitudes_rrhh_adjuntos" ADD CONSTRAINT "solicitudes_rrhh_adjuntos_solicitudId_fkey" FOREIGN KEY ("solicitudId") REFERENCES "solicitudes_rrhh"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "solicitudes_rrhh_historial" ADD CONSTRAINT "solicitudes_rrhh_historial_solicitudId_fkey" FOREIGN KEY ("solicitudId") REFERENCES "solicitudes_rrhh"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- Pantalla del menú (la ven todos los roles) y permiso de gestionar para Talento Humano, Admin y Super Admin.
INSERT INTO "modulos_sistema" ("id", "codigo", "nombre", "descripcion", "icono", "rutaPrincipal", "grupo", "orden", "estado", "disponibleEnApp", "updatedAt")
VALUES
  (gen_random_uuid()::text, 'rrhh/solicitudes', 'Solicitudes', 'Permisos, vacaciones, pago de vacaciones y adelantos que pide el personal y gestiona Talento Humano', 'file-signature', '/rrhh/solicitudes', 'RRHH', 158, 1, true, CURRENT_TIMESTAMP)
ON CONFLICT ("codigo") DO NOTHING;

UPDATE "roles" r
   SET "capacidades" = r."capacidades" || ARRAY(
         SELECT c FROM unnest(ARRAY['solicitudes.gestionar', 'pagina.rrhh-solicitudes', 'rrhh-solicitudes.gestionar']::text[]) AS c WHERE NOT (c = ANY (r."capacidades"))),
       "fechaModificacion" = CURRENT_TIMESTAMP
 WHERE r."namerol" IN ('SUPER_ADMIN', 'ADMIN', 'TALENTO_HUMANO');

UPDATE "roles" SET "permisos" = array_append("permisos", 'rrhh/solicitudes')
 WHERE cardinality("permisos") > 0 AND NOT ('rrhh/solicitudes' = ANY ("permisos"));
