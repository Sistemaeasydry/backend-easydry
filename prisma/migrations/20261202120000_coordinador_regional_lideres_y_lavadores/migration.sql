-- El Coordinador regional (SUPERVISOR) asigna el líder de las agencias de su región y registra y edita lavadores y pulidores de su región.
-- Solo SUMA permisos a lo que ya tiene (nunca quita ni pisa lo que un administrador haya ajustado). Los límites de región los aplica el servidor.
UPDATE "roles"
SET "capacidades" = ARRAY(SELECT DISTINCT unnest("capacidades" || ARRAY[
      'pagina.agencias.lideres', 'agencias.lideres.asignar',
      'operadores.gestionar', 'operadores.registrar', 'operadores.editar'
    ]::TEXT[])),
    "fechaModificacion" = CURRENT_TIMESTAMP
WHERE "namerol" = 'SUPERVISOR';
