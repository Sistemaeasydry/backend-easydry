-- La Bodega Central está en la región Sierra (antes quedaba sin región). Solo corrige la central y solo si existe la región Sierra.
UPDATE "bodegas"
SET "regionId" = (SELECT "id" FROM "Region" WHERE "codigo" = 'REG-SIERRA' OR "nombre" ILIKE 'sierra' ORDER BY "codigo" LIMIT 1),
    "updatedAt" = NOW()
WHERE ("tipo" = 'CENTRAL' OR "esCentral" = true)
  AND "regionId" IS NULL
  AND EXISTS (SELECT 1 FROM "Region" WHERE "codigo" = 'REG-SIERRA' OR "nombre" ILIKE 'sierra');
