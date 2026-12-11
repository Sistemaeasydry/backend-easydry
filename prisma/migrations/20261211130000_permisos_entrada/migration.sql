-- RRHH > Timbradas: permiso de entrada (la persona entra más tarde con permiso; su entrada del día pasa a la hora del permiso).
ALTER TABLE "permisos_salida" ADD COLUMN "deEntrada" BOOLEAN NOT NULL DEFAULT false;
