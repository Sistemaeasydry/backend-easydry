-- Un reto puede llevar una sola imagen o video (en S3, carpeta retos/).
ALTER TABLE "Reto" ADD COLUMN "multimediaUrl" TEXT, ADD COLUMN "multimediaTipo" TEXT;
