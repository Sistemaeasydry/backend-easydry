import { describe, expect, it, vi } from 'vitest';
import { registrarFotosDeInformes } from './fotos-de-informe.js';

const informe = { id: 'i1', numero: 'INF-1', fecha: new Date('2026-12-24T00:00:00Z'), inspectorId: 'u1' };

function tx(proximo: { id: string } | null, yaRegistradas: string[] = []) {
  return {
    mantenimientoMaquinaria: { findFirst: vi.fn().mockResolvedValue(proximo) },
    informeActividad: { findMany: vi.fn().mockResolvedValue([{ nombre: 'Cambio de aceite', fotos: ['a.jpg', 'b.jpg'], informe }]) },
    evidenciaMantenimiento: { findMany: vi.fn().mockResolvedValue(yaRegistradas.map((url) => ({ url }))), createMany: vi.fn() },
  };
}

describe('fotos de informes en mantenimientos', () => {
  it('registra en el próximo mantenimiento las fotos que aún no están, con el informe y su fecha', async () => {
    const t = tx({ id: 'm1' }, ['a.jpg']);
    await registrarFotosDeInformes(t as never, 'maq');
    const { data } = t.evidenciaMantenimiento.createMany.mock.calls[0][0];
    expect(data).toHaveLength(1);
    expect(data[0]).toMatchObject({ mantenimientoId: 'm1', url: 'b.jpg', etapa: 'INFORME', metadata: { informeId: 'i1', informeNumero: 'INF-1', informeFecha: '2026-12-24' } });
  });

  it('sin mantenimiento abierto no registra nada: las fotos esperan al siguiente', async () => {
    const t = tx(null);
    await registrarFotosDeInformes(t as never, 'maq');
    expect(t.evidenciaMantenimiento.createMany).not.toHaveBeenCalled();
  });
});
