-- Reasignar tareas que nacen de un informe: se guarda quién la tenía y a quién pasó, para que quien la tuvo siga viéndola y para saber quién puede corregirla.
ALTER TABLE "tareas_rrhh_historial" ADD COLUMN "usuarioDesdeId" TEXT, ADD COLUMN "usuarioHaciaId" TEXT;
CREATE INDEX "tareas_rrhh_historial_actorId_idx" ON "tareas_rrhh_historial"("actorId");
CREATE INDEX "tareas_rrhh_historial_usuarioDesdeId_idx" ON "tareas_rrhh_historial"("usuarioDesdeId");

-- Todos los roles que reciben tareas pueden reasignar las que nacen de un informe (se puede quitar por rol en Roles y permisos).
-- Solo SUMA permisos: nunca quita ni pisa lo que un administrador haya ajustado.
UPDATE "roles"
SET "capacidades" = ARRAY(SELECT DISTINCT unnest("capacidades" || ARRAY['rrhh-tareas.mis.reasignar', 'rrhh.tareas.reasignar.informe']::TEXT[])),
    "fechaModificacion" = CURRENT_TIMESTAMP
WHERE 'rrhh.tareas.propias' = ANY("capacidades");
