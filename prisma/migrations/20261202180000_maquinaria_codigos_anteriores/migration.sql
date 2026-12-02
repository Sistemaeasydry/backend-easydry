-- Se puede corregir el código de una máquina aunque ya tenga fotos o evidencias: el código anterior se conserva para encontrar sus archivos y su alcance.
ALTER TABLE "Maquinaria" ADD COLUMN "codigosAnteriores" TEXT[] DEFAULT ARRAY[]::TEXT[];
