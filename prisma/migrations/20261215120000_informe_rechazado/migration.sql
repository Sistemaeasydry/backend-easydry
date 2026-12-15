-- Aviso al inspector cuando un Admin rechaza su informe guardado (vuelve a borrador).

ALTER TYPE "TipoNotificacion" ADD VALUE IF NOT EXISTS 'INFORME_INSPECCION_RECHAZADO';
