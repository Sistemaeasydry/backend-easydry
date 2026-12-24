-- El tipo «mantenimiento de maquinaria» pasa de los planes de acción a las actividades.
ALTER TABLE "InformeActividad" ADD COLUMN "categoria" TEXT NOT NULL DEFAULT 'GENERAL', ADD COLUMN "maquinariaIds" TEXT[] DEFAULT ARRAY[]::TEXT[];
