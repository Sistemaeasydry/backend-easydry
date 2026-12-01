-- Las tallas se eligen al crear la entrega y reservan stock. Las repeticiones que programa el sistema no reservan hasta el día que tocan:
-- hay que distinguirlas de las creadas a mano.
ALTER TABLE "dotaciones_entregas" ADD COLUMN "automatica" BOOLEAN NOT NULL DEFAULT false;

-- De las que ya existen no se sabe cómo se crearon: las futuras se tratan como repeticiones, para no apartar stock de golpe.
UPDATE "dotaciones_entregas" SET "automatica" = true
WHERE "estado" = 'PENDIENTE' AND "fechaProgramada" > (CURRENT_TIMESTAMP AT TIME ZONE 'America/Guayaquil')::date;
