import type { Prisma } from '@prisma/client';

/** Etapa de las evidencias de mantenimiento que vienen de un informe de inspección. */
export const ETAPA_INFORME = 'INFORME';

/**
 * Las fotos de una actividad de mantenimiento de un informe guardado se registran también en el próximo mantenimiento abierto de su
 * máquina (el pendiente con la fecha programada más cercana), con el número y la fecha del informe para mostrarlas separadas.
 * Cada foto se registra una sola vez por máquina. Sin mantenimiento abierto quedan a la espera: se toman al programar el siguiente.
 */
export async function registrarFotosDeInformes(tx: Prisma.TransactionClient, maquinariaId: string): Promise<void> {
  const proximo = await tx.mantenimientoMaquinaria.findFirst({
    where: { maquinariaId, estado: { in: ['PENDIENTE', 'EN_PROCESO'] } },
    orderBy: [{ fechaProgramada: { sort: 'asc', nulls: 'last' } }, { createdAt: 'asc' }],
    select: { id: true },
  });
  if (!proximo) return;

  const actividades = await tx.informeActividad.findMany({
    where: { categoria: 'MANTENIMIENTO', maquinariaIds: { has: maquinariaId }, informe: { estado: 'GUARDADO', deletedAt: null } },
    orderBy: [{ informe: { fecha: 'asc' } }, { orden: 'asc' }],
    select: { nombre: true, fotos: true, informe: { select: { id: true, numero: true, fecha: true, inspectorId: true } } },
  });
  if (!actividades.some((a) => a.fotos.length)) return;

  const registradas = await tx.evidenciaMantenimiento.findMany({
    where: { etapa: ETAPA_INFORME, activa: true, mantenimiento: { maquinariaId } },
    select: { url: true },
  });
  const vistas = new Set(registradas.map((e) => e.url));

  const nuevas: Prisma.EvidenciaMantenimientoCreateManyInput[] = [];
  for (const a of actividades) {
    for (const url of a.fotos) {
      if (!url || vistas.has(url)) continue;
      vistas.add(url);
      nuevas.push({
        mantenimientoId: proximo.id,
        tipo: 'FOTO',
        url,
        descripcion: a.nombre || null,
        etapa: ETAPA_INFORME,
        subidoPorId: a.informe.inspectorId,
        metadata: { kind: 'IMAGEN', informeId: a.informe.id, informeNumero: a.informe.numero, informeFecha: a.informe.fecha.toISOString().slice(0, 10) },
      });
    }
  }
  if (nuevas.length) await tx.evidenciaMantenimiento.createMany({ data: nuevas });
}

/** El informe rechazado vuelve a borrador: sus fotos dejan de verse en los mantenimientos hasta que se guarde de nuevo. */
export async function ocultarFotosDeInforme(tx: Prisma.TransactionClient, informeId: string): Promise<void> {
  await tx.evidenciaMantenimiento.updateMany({
    where: { etapa: ETAPA_INFORME, activa: true, metadata: { path: ['informeId'], equals: informeId } },
    data: { activa: false },
  });
}
