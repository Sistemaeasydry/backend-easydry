ALTER TABLE "comunicados_rrhh"
  ADD COLUMN "imagenKey" TEXT,
  ADD COLUMN "agenciaIds" TEXT[] DEFAULT ARRAY[]::TEXT[],
  ADD COLUMN "regionIds" TEXT[] DEFAULT ARRAY[]::TEXT[],
  ADD COLUMN "roles" TEXT[] DEFAULT ARRAY[]::TEXT[];

CREATE TABLE "comunicados_lecturas" (
    "comunicadoId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "vistoEn" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "comunicados_lecturas_pkey" PRIMARY KEY ("comunicadoId","userId")
);

CREATE INDEX "comunicados_lecturas_userId_idx" ON "comunicados_lecturas"("userId");

ALTER TABLE "comunicados_lecturas" ADD CONSTRAINT "comunicados_lecturas_comunicadoId_fkey" FOREIGN KEY ("comunicadoId") REFERENCES "comunicados_rrhh"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "comunicados_lecturas" ADD CONSTRAINT "comunicados_lecturas_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- El módulo pasa a llamarse «Comunicados».
UPDATE "modulos_sistema" SET "nombre" = 'Comunicados' WHERE "codigo" = 'rrhh/comunicaciones';
