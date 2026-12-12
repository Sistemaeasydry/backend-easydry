/**
 * Relevo de pulidor en un servicio especial en pausa. El relevo se guarda dentro del ciclo de pausa en que ocurrió
 * (`historialPausas[i].relevos`), así viaja con el historial (app, web y archivo) sin columnas nuevas.
 */
import { BadRequestException } from '@nestjs/common';

export interface InsumoRelevado {
  insumoId: string;
  nombre: string;
  unidad: string;
  /** Lo que faltaba usar antes de este relevo. */
  pendiente: number;
  /** Lo que usó el pulidor anterior (descontado de su kit en el relevo). */
  anterior: number;
  /** Lo que debe usar el nuevo pulidor (se descuenta de su kit al finalizar). */
  nuevo: number;
}

export interface Relevo {
  id: string;
  fecha: string;
  /** Avance total del servicio al momento del relevo (0–99). */
  porcentaje: number;
  anteriorId: string;
  anteriorNombre: string;
  nuevoId: string;
  nuevoNombre: string;
  coordinadorId: string;
  coordinadorNombre: string;
  observacion: string | null;
  /** Tiempo efectivo que trabajó el pulidor anterior. */
  tiempoTrabajadoSeg: number;
  insumos: InsumoRelevado[];
  /** Movimientos de kardex del descuento del anterior. */
  kardexIds: string[];
}

const ciclos = (item: any): any[] => (Array.isArray(item?.historialPausas) ? item.historialPausas : []);

export const relevosDe = (item: any): Relevo[] => ciclos(item).flatMap((c) => (Array.isArray(c?.relevos) ? c.relevos : []));

export const fueRelevado = (item: any, userId?: string | null): boolean =>
  !!userId && relevosDe(item).some((r) => r.anteriorId === userId);

/** Hubo un relevo en la pausa vigente y el nuevo pulidor todavía no la quitó. */
export function relevoPendiente(item: any): boolean {
  if (String(item?.estado || '').toLowerCase() !== 'pausado') return false;
  return Boolean(ciclos(item).at(-1)?.relevos?.length);
}

/** Servicios de un pulidor: los que tiene asignados y los que empezó y le relevaron. */
export const whereAsignadoOPrevio = (userId: string) => [
  { operadorId: userId },
  { operadoresAsignados: { some: { operadorId: userId } } },
  { historialPausas: { array_contains: [{ relevos: [{ anteriorId: userId }] }] } },
];

/** Tiempo efectivo del pulidor que sale: desde el inicio hasta la pausa, sin pausas anteriores ni lo trabajado por otros. */
export function segundosTrabajados(item: any, inicioPausaActual?: string | null): number {
  if (!item?.fechaInicio) return 0;
  const hasta = new Date(item.fechaUltimaPausa ?? inicioPausaActual ?? Date.now()).getTime();
  const bruto = Math.floor((hasta - new Date(item.fechaInicio).getTime()) / 1000);
  const deOtros = relevosDe(item).reduce((t, r) => t + Number(r.tiempoTrabajadoSeg || 0), 0);
  return Math.max(0, bruto - Number(item.tiempoPausaTotalSeg || 0) - deOtros);
}

const redondear = (n: number) => Math.round(n * 10000) / 10000;

/**
 * Reparte lo pendiente de la receta entre el pulidor que sale y el que entra. Sin cantidad explícita de un insumo, el que sale
 * se lleva la parte proporcional al avance logrado desde el último relevo.
 */
export function repartirReceta(
  receta: unknown,
  porcentaje: number,
  porcentajeAnterior: number,
  elegidos?: Array<{ insumoId: string; cantidadAnterior: number }>,
) {
  const lineas: any[] = Array.isArray(receta) ? receta : [];
  const elegido = new Map((elegidos ?? []).map((e) => [String(e.insumoId), Number(e.cantidadAnterior)]));
  const proporcion = porcentajeAnterior >= 100 ? 0 : (porcentaje - porcentajeAnterior) / (100 - porcentajeAnterior);

  const detalle: InsumoRelevado[] = [];
  const consumidoAnterior: any[] = [];
  const recetaRestante = lineas.map((linea) => {
    const insumoId = String(linea.insumoId || linea.productoId || '').trim();
    const nombre = String(linea.insumoNombre || linea.productoNombre || linea.nombre || 'Insumo');
    const pendiente = redondear(Number(linea.cantidad ?? linea.cantidadSugerida ?? 0) || 0);
    const anterior = redondear(elegido.get(insumoId) ?? pendiente * proporcion);
    if (anterior < 0 || anterior > pendiente) {
      throw new BadRequestException(`${nombre}: el pulidor anterior no puede haber usado más de ${pendiente}.`);
    }
    const nuevo = redondear(pendiente - anterior);
    detalle.push({ insumoId, nombre, unidad: String(linea.unidadMedida || linea.unidad || ''), pendiente, anterior, nuevo });
    if (anterior > 0) consumidoAnterior.push({ ...linea, cantidad: anterior, cantidadSugerida: anterior });
    return { ...linea, cantidad: nuevo, cantidadSugerida: nuevo };
  });

  const desconocidos = [...elegido.keys()].filter((id) => !detalle.some((d) => d.insumoId === id));
  if (desconocidos.length) throw new BadRequestException('Uno de los insumos enviados no está en la receta del servicio.');

  return { detalle, consumidoAnterior, recetaRestante };
}
