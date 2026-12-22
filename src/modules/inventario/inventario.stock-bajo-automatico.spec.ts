import { describe, expect, it, vi } from 'vitest';
import { InventarioService } from './inventario.service.js';

const fila = (o: Record<string, unknown>) => ({
  insumoId: 'i1', tipoUbicacion: 'AGENCIA', agenciaId: 'a1', pulidorId: null, cantidadActual: 1, cantidadMinima: 5,
  insumo: { nombre: 'Shampoo', stockMinimoAgencia: 5 }, ...o,
});

function armar(filas: any[], abiertas: any[] = []) {
  const crear = vi.fn().mockResolvedValue({});
  const prisma = {
    user: { findFirst: vi.fn().mockResolvedValue({ id: 'admin-1' }) },
    stockUbicacion: { findMany: vi.fn().mockResolvedValue(filas) },
    alertaStock: { findMany: vi.fn().mockResolvedValue(abiertas), create: crear },
  };
  const notificarAlertaStock = vi.fn().mockResolvedValue(undefined);
  const service = new InventarioService(prisma as never, { notificarAlertaStock } as never);
  return { service, crear, notificarAlertaStock };
}

describe('revisión automática de stock bajo', () => {
  it('crea la alerta y avisa una sola vez por agencia, con todos sus insumos', async () => {
    const { service, crear, notificarAlertaStock } = armar([
      fila({}),
      fila({ insumoId: 'i2', cantidadActual: 0, insumo: { nombre: 'Cera', stockMinimoAgencia: 5 } }),
      fila({ insumoId: 'i3', cantidadActual: 50 }), // sobre el mínimo: se ignora
    ]);
    expect(await service.revisarStockBajo()).toBe(2);
    expect(crear).toHaveBeenCalledTimes(2);
    expect(notificarAlertaStock).toHaveBeenCalledTimes(1);
    expect(notificarAlertaStock).toHaveBeenCalledWith(expect.objectContaining({ agenciaId: 'a1', nivel: 'AGOTADO', insumoNombre: 'Shampoo, Cera' }));
  });

  it('el kit de un pulidor se alerta a su nombre y avisa con su id', async () => {
    const { service, crear, notificarAlertaStock } = armar([fila({ tipoUbicacion: 'PULIDOR_FIJO', pulidorId: 'p1' })]);
    await service.revisarStockBajo();
    expect(crear).toHaveBeenCalledWith({ data: expect.objectContaining({ pulidorId: 'p1', usuarioEmisorId: 'p1' }) });
    expect(notificarAlertaStock).toHaveBeenCalledWith(expect.objectContaining({ pulidorId: 'p1' }));
  });

  it('no repite el aviso mientras la alerta siga abierta', async () => {
    const { service, crear, notificarAlertaStock } = armar([fila({})], [{ insumoId: 'i1', agenciaId: 'a1', pulidorId: null }]);
    expect(await service.revisarStockBajo()).toBe(0);
    expect(crear).not.toHaveBeenCalled();
    expect(notificarAlertaStock).not.toHaveBeenCalled();
  });
});
