-- Planes de acción: categoría (general o de mantenimiento) y máquinas a las que se refieren.
ALTER TABLE "InformePlanAccion" ADD COLUMN "categoria" TEXT NOT NULL DEFAULT 'GENERAL', ADD COLUMN "maquinariaIds" TEXT[] DEFAULT ARRAY[]::TEXT[];

-- Un plan cuya tarea ya se completó (o revisó) queda completado.
UPDATE "InformePlanAccion" p
SET "estado" = 'COMPLETADO', "completadoEn" = COALESCE(p."completadoEn", t."completadaEn", now())
FROM "tareas_rrhh" t
WHERE t."planId" = p."id" AND t."estado" IN ('COMPLETADA', 'REVISADA') AND p."estado" NOT IN ('COMPLETADO', 'CANCELADO');
