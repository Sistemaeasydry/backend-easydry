import { describe, expect, it, vi } from 'vitest';
import { InventarioService } from './inventario.service.js';

const insumo = (nombre: string, estado: string) => ({ nombre, estado });

function armar() {
  const service = new InventarioService({} as never, {} as never);
  const kits = vi.spyOn(service as any, 'calcularStockPulidores');
  const agencias = vi.spyOn(service as any, 'calcularStockAgencias');
  return { service, kits, agencias };
}

describe('obtenerMiStock', () => {
  it('el pulidor recibe solo su kit, ordenado por gravedad', async () => {
    const { service, kits, agencias } = armar();
    kits.mockResolvedValue({
      pulidoresData: [{ id: 'p1', tipoLabel: 'Pulidor móvil', insumos: [insumo('Cera', 'Óptimo'), insumo('Shampoo', 'Sin Stock'), insumo('Paño', 'Bajo')] }],
    } as never);
    const r = await service.obtenerMiStock({ id: 'p1', role: 'PULIDOR' });
    expect(kits).toHaveBeenCalledWith({ pulidorId: 'p1' }, 'p1');
    expect(agencias).not.toHaveBeenCalled();
    expect(r.tipo).toBe('KIT');
    expect(r.subtitulo).toBe('Pulidor móvil');
    expect(r.insumos.map((i: any) => i.nombre)).toEqual(['Shampoo', 'Paño', 'Cera']);
    expect(r.resumen).toEqual({ total: 3, enAlerta: 2, sinStock: 1 });
  });

  it('un kit vacío no rompe', async () => {
    const { service, kits } = armar();
    kits.mockResolvedValue({ pulidoresData: [] } as never);
    const r = await service.obtenerMiStock({ id: 'p1', role: 'PULIDOR' });
    expect(r.insumos).toEqual([]);
    expect(r.resumen.total).toBe(0);
  });

  it('el líder recibe el stock de su agencia, no el de otras', async () => {
    const { service, kits, agencias } = armar();
    agencias.mockResolvedValue({
      agenciasData: [
        { agencia: { id: 'a2', nombre: 'Otra' }, insumos: [insumo('X', 'Óptimo')] },
        { agencia: { id: 'a1', nombre: 'Norte' }, insumos: [insumo('Cera', 'Crítico'), insumo('Aroma', 'Óptimo')] },
      ],
    } as never);
    const r = await service.obtenerMiStock({ id: 'l1', role: 'LIDER', agenciaId: 'a1' });
    expect(agencias).toHaveBeenCalledWith({ agenciaId: 'a1' }, 'l1');
    expect(kits).not.toHaveBeenCalled();
    expect(r.tipo).toBe('AGENCIA');
    expect(r.subtitulo).toBe('Norte');
    expect(r.insumos.map((i: any) => i.nombre)).toEqual(['Cera', 'Aroma']);
    expect(r.resumen).toEqual({ total: 2, enAlerta: 1, sinStock: 0 });
  });

  it('sin agencia asignada devuelve una lista vacía con aviso', async () => {
    const { service } = armar();
    const r = await service.obtenerMiStock({ id: 'l1', role: 'LIDER' });
    expect(r.tipo).toBe('SIN_UBICACION');
    expect(r.insumos).toEqual([]);
  });
});
