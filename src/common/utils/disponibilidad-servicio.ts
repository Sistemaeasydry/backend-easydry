import { BadRequestException } from '@nestjs/common';

/**
 * Un servicio está disponible en una agencia solo si esta le tiene fijado un precio mayor que 0 (el precio del catálogo no
 * cuenta). Los retoques quedan exentos: se registran sin costo. Sin agencia no hay regla que aplicar.
 * Que además esté habilitado en la agencia (lista de generales o interruptor de especiales) lo comprueba quien llama.
 */
export async function asegurarPrecioEnAgencia(
  prisma: any,
  agenciaId: string | null | undefined,
  servicio: { id: number; nombre?: string; esRetoque?: boolean },
): Promise<void> {
  if (!agenciaId || servicio.esRetoque) return;
  const fila = await prisma.precioAgenciaServicio.findUnique({
    where: { agenciaId_catalogoServicioId: { agenciaId, catalogoServicioId: servicio.id } },
    select: { precio: true },
  });
  if (!(Number(fila?.precio) > 0)) {
    throw new BadRequestException(
      `El servicio "${servicio.nombre ?? servicio.id}" no tiene precio en esta agencia, así que no está disponible. Fíjalo en Agencias.`,
    );
  }
}

/** Filtro de catálogo: servicios con precio en la agencia, más los retoques. */
export const filtroConPrecioEnAgencia = (agenciaId: string) => ({
  OR: [{ esRetoque: true }, { preciosAgencia: { some: { agenciaId, precio: { gt: 0 } } } }],
});
