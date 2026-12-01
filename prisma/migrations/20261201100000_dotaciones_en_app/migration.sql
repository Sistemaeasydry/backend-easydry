-- Dotaciones pasa a estar en la app móvil: ahí se registran las entregas y se gestionan.
UPDATE "modulos_sistema" SET "disponibleEnApp" = true, "updatedAt" = CURRENT_TIMESTAMP WHERE "codigo" = 'rrhh/dotaciones';
