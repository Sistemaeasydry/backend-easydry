-- RRHH > Timbradas: salida con permiso dentro de la jornada (deja de contar horas; si regresa debe timbrar la salida).
CREATE TABLE "permisos_salida" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "fechaDia" DATE NOT NULL,
    "desdeMin" INTEGER NOT NULL,
    "hastaMin" INTEGER,
    "motivo" TEXT NOT NULL DEFAULT '',
    "actorId" TEXT NOT NULL,
    "regresoPorId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "anuladoEn" TIMESTAMP(3),
    "anuladoPorId" TEXT,

    CONSTRAINT "permisos_salida_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "permisos_salida_userId_fechaDia_idx" ON "permisos_salida"("userId", "fechaDia");
CREATE INDEX "permisos_salida_fechaDia_idx" ON "permisos_salida"("fechaDia");

ALTER TABLE "permisos_salida" ADD CONSTRAINT "permisos_salida_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

UPDATE "roles" r
   SET "capacidades" = r."capacidades" || ARRAY(
         SELECT c FROM unnest(ARRAY['rrhh.timbradas.permisos', 'rrhh-timbradas.equipo.permisos']::text[]) AS c WHERE NOT (c = ANY (r."capacidades"))),
       "fechaModificacion" = CURRENT_TIMESTAMP
 WHERE r."namerol" IN ('SUPER_ADMIN', 'ADMIN', 'TALENTO_HUMANO');
