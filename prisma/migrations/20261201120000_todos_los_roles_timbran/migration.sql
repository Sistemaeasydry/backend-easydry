-- Todos los roles pueden timbrar, en la app y en la web. A quien no podía (ADMIN, SUPER_ADMIN y cualquier rol propio sin la casilla) se
-- le da «Timbrar» de forma voluntaria: no se agrega «Timbrada obligatoria». Solo SUMA permisos.
-- Las páginas se agregan únicamente a los roles que ya guardan páginas: en uno que no las usa, agregar una ocultaría las demás.
UPDATE "roles"
SET "capacidades" = ARRAY(SELECT DISTINCT unnest("capacidades" ||
      CASE WHEN EXISTS (SELECT 1 FROM unnest("capacidades") AS c WHERE c LIKE 'pagina.%')
           THEN ARRAY['rrhh.timbrar', 'pagina.rrhh-timbradas', 'pagina.rrhh-timbradas.marcar']::TEXT[]
           ELSE ARRAY['rrhh.timbrar']::TEXT[]
      END)),
    "permisos" = ARRAY(SELECT DISTINCT unnest("permisos" || ARRAY['rrhh/timbradas']::TEXT[])),
    "fechaModificacion" = CURRENT_TIMESTAMP
WHERE NOT ('rrhh.timbrar' = ANY ("capacidades"));
