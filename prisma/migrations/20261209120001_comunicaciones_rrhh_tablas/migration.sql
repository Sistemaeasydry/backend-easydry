CREATE TABLE "comunicados_rrhh" (
    "id" TEXT NOT NULL,
    "numero" SERIAL NOT NULL,
    "titulo" TEXT NOT NULL,
    "mensaje" TEXT NOT NULL,
    "paraTodos" BOOLEAN NOT NULL DEFAULT true,
    "creadoPorId" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "comunicados_rrhh_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "comunicados_destinatarios" (
    "comunicadoId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,

    CONSTRAINT "comunicados_destinatarios_pkey" PRIMARY KEY ("comunicadoId","userId")
);

CREATE INDEX "comunicados_rrhh_createdAt_idx" ON "comunicados_rrhh"("createdAt");
CREATE INDEX "comunicados_rrhh_creadoPorId_idx" ON "comunicados_rrhh"("creadoPorId");
CREATE INDEX "comunicados_destinatarios_userId_idx" ON "comunicados_destinatarios"("userId");

ALTER TABLE "comunicados_rrhh" ADD CONSTRAINT "comunicados_rrhh_creadoPorId_fkey" FOREIGN KEY ("creadoPorId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "comunicados_destinatarios" ADD CONSTRAINT "comunicados_destinatarios_comunicadoId_fkey" FOREIGN KEY ("comunicadoId") REFERENCES "comunicados_rrhh"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "comunicados_destinatarios" ADD CONSTRAINT "comunicados_destinatarios_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- Pantalla del menú (la ven todos los roles) y permiso de publicar para Talento Humano y Admin (SUPER_ADMIN lo tiene siempre).
INSERT INTO "modulos_sistema" ("id", "codigo", "nombre", "descripcion", "icono", "rutaPrincipal", "grupo", "orden", "estado", "disponibleEnApp", "updatedAt")
VALUES
  (gen_random_uuid()::text, 'rrhh/comunicaciones', 'Comunicaciones', 'Avisos de Talento Humano y la administración para todo el personal o para personas elegidas', 'megaphone', '/rrhh/comunicaciones', 'RRHH', 157, 1, true, CURRENT_TIMESTAMP)
ON CONFLICT ("codigo") DO NOTHING;

UPDATE "roles" r
   SET "capacidades" = r."capacidades" || ARRAY(
         SELECT c FROM unnest(ARRAY['comunicaciones.publicar', 'pagina.rrhh-comunicaciones', 'rrhh-comunicaciones.publicar']::text[]) AS c WHERE NOT (c = ANY (r."capacidades"))),
       "fechaModificacion" = CURRENT_TIMESTAMP
 WHERE r."namerol" IN ('SUPER_ADMIN', 'ADMIN', 'TALENTO_HUMANO');

-- Todos los roles con pantallas ven las comunicaciones (la lista de pantallas del rol).
UPDATE "roles" SET "permisos" = array_append("permisos", 'rrhh/comunicaciones')
 WHERE cardinality("permisos") > 0 AND NOT ('rrhh/comunicaciones' = ANY ("permisos"));
