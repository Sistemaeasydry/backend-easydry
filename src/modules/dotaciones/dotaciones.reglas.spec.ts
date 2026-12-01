import { describe, expect, it } from 'vitest';
import { ajustarTallas, agruparPorAgencia, claveDestino, compararEntregas, FIRMA_PNG, momentoDeEntrega, estadoVisible, normalizarTallas, personaEnPlan, siguienteEntrega, sumarMeses, textoTallas } from './dotaciones.reglas.js';

describe('sumarMeses', () => {
  it('conserva el día y cruza de año', () => {
    expect(sumarMeses('2026-11-19', 1)).toBe('2026-12-19');
    expect(sumarMeses('2026-11-19', 3)).toBe('2027-02-19');
    expect(sumarMeses('2026-01-15', 12)).toBe('2027-01-15');
  });

  it('usa el último día del mes cuando el mes no tiene ese día', () => {
    expect(sumarMeses('2026-01-31', 1)).toBe('2026-02-28');
    expect(sumarMeses('2028-01-31', 1)).toBe('2028-02-29');
  });
});

describe('siguienteEntrega', () => {
  it('cuenta los meses desde el día en que se entregó, no desde la fecha que estaba programada', () => {
    expect(siguienteEntrega({ tipo: 'FIJO', cadaMeses: 6 }, '2026-07-16')).toBe('2027-01-16');
  });

  it('un plan ocasional o sin repetición no programa otra', () => {
    expect(siguienteEntrega({ tipo: 'OCASIONAL', cadaMeses: null }, '2026-07-16')).toBeNull();
    expect(siguienteEntrega({ tipo: 'FIJO', cadaMeses: null }, '2026-07-16')).toBeNull();
  });
});

describe('estadoVisible y tallas', () => {
  it('una pendiente con fecha futura se muestra como programada', () => {
    expect(estadoVisible('PENDIENTE', '2026-12-01', '2026-11-25')).toBe('PROGRAMADA');
    expect(estadoVisible('PENDIENTE', '2026-11-25', '2026-11-25')).toBe('PENDIENTE');
    expect(estadoVisible('ENTREGADA', '2026-12-01', '2026-11-25')).toBe('ENTREGADA');
  });

  it('limpia las tallas vacías y repetidas conservando el orden', () => {
    expect(normalizarTallas([' S ', 'M', '', 'm', '40'])).toEqual(['S', 'M', '40']);
  });

  it('describe el reparto por talla', () => {
    expect(textoTallas([{ talla: 'M', cantidad: 2 }, { talla: 'L', cantidad: 1 }])).toBe('M ×2, L ×1');
    expect(textoTallas(null)).toBe('');
  });
});

describe('momentoDeEntrega y orden del listado', () => {
  const hoy = '2026-11-25';

  it('clasifica por fecha y estado', () => {
    expect(momentoDeEntrega('PENDIENTE', '2026-11-20', hoy)).toBe('ATRASADA');
    expect(momentoDeEntrega('PENDIENTE', '2026-11-25', hoy)).toBe('HOY');
    expect(momentoDeEntrega('PROGRAMADA', '2026-12-25', hoy)).toBe('FUTURA');
    expect(momentoDeEntrega('ENTREGADA', '2026-11-01', hoy)).toBe('CERRADA');
    expect(momentoDeEntrega('OMITIDA', '2026-11-25', hoy)).toBe('CERRADA');
  });

  it('prioriza atrasadas, luego hoy, luego lo que viene y al final lo cerrado', () => {
    const fila = (momento: 'ATRASADA' | 'HOY' | 'FUTURA' | 'CERRADA', fechaProgramada: string, persona = 'A') => ({ momento, fechaProgramada, persona });
    const lista = [
      fila('CERRADA', '2026-11-01'),
      fila('FUTURA', '2027-01-10'),
      fila('HOY', '2026-11-25'),
      fila('ATRASADA', '2026-11-20'),
      fila('ATRASADA', '2026-11-10'),
      fila('FUTURA', '2026-12-01'),
      fila('CERRADA', '2026-11-20'),
    ].sort(compararEntregas);
    expect(lista.map((f) => `${f.momento}:${f.fechaProgramada}`)).toEqual([
      'ATRASADA:2026-11-10',
      'ATRASADA:2026-11-20',
      'HOY:2026-11-25',
      'FUTURA:2026-12-01',
      'FUTURA:2027-01-10',
      'CERRADA:2026-11-20',
      'CERRADA:2026-11-01',
    ]);
  });

  it('en la misma fecha ordena por nombre', () => {
    const a = { momento: 'HOY' as const, fechaProgramada: '2026-11-25', persona: 'BORGES' };
    const b = { momento: 'HOY' as const, fechaProgramada: '2026-11-25', persona: 'BERMÚDEZ' };
    expect([a, b].sort(compararEntregas).map((f) => f.persona)).toEqual(['BERMÚDEZ', 'BORGES']);
  });
});

describe('personaEnPlan', () => {
  it('lista vacía = todos, salvo ADMIN y SUPER_ADMIN', () => {
    expect(personaEnPlan({ roles: [], agenciasIds: [] }, { rol: 'LAVADOR', agenciaId: 'a1' })).toBe(true);
    expect(personaEnPlan({ roles: [], agenciasIds: [] }, { rol: 'ADMIN', agenciaId: null })).toBe(false);
    expect(personaEnPlan({ roles: [], agenciasIds: [] }, { rol: 'SUPER_ADMIN', agenciaId: null })).toBe(false);
  });

  it('filtra por rol y por agencia a la vez', () => {
    const plan = { roles: ['LAVADOR'], agenciasIds: ['a1'] };
    expect(personaEnPlan(plan, { rol: 'LAVADOR', agenciaId: 'a1' })).toBe(true);
    expect(personaEnPlan(plan, { rol: 'LAVADOR', agenciaId: 'a2' })).toBe(false);
    expect(personaEnPlan(plan, { rol: 'LIDER', agenciaId: 'a1' })).toBe(false);
    expect(personaEnPlan(plan, { rol: 'LAVADOR', agenciaId: null })).toBe(false);
  });
});

describe('entrega a la agencia completa', () => {
  it('agrupa a las personas por agencia y deja fuera a quien no tiene', () => {
    const grupos = agruparPorAgencia([
      { id: 'a', agenciaId: 'A1' },
      { id: 'b', agenciaId: 'A1' },
      { id: 'c', agenciaId: 'A2' },
      { id: 'd', agenciaId: null },
    ]);
    expect([...grupos.keys()]).toEqual(['A1', 'A2']);
    expect(grupos.get('A1')?.map((p) => p.id)).toEqual(['a', 'b']);
  });

  it('el destino es la persona, o la agencia en modo AGENCIA', () => {
    expect(claveDestino({ id: 'u1' }, 'A1', 'PERSONAS')).toBe('u1');
    expect(claveDestino({ id: 'u1' }, 'A1', 'AGENCIA')).toBe('agencia:A1');
    expect(claveDestino({ id: 'u1' }, null, 'AGENCIA')).toBe('u1');
  });

  it('la firma debe ser un PNG en data URL', () => {
    expect(FIRMA_PNG.test('data:image/png;base64,iVBORw0KGgo=')).toBe(true);
    expect(FIRMA_PNG.test('data:image/jpeg;base64,AAAA')).toBe(false);
    expect(FIRMA_PNG.test('<script>')).toBe(false);
  });
});

describe('ajustarTallas: las tallas de la vez anterior adaptadas a la cantidad de ahora', () => {
  const validas = ['S', 'M', 'L'];
  const t = (talla: string, cantidad: number) => ({ talla, cantidad });
  it('las copia, las completa o las recorta, y descarta las que ya no existen', () => {
    expect(ajustarTallas([t('M', 2), t('L', 1)], 3, validas)).toEqual([t('M', 2), t('L', 1)]);
    expect(ajustarTallas([t('M', 1)], 4, validas)).toEqual([t('M', 4)]);
    expect(ajustarTallas([t('S', 1), t('M', 3)], 6, validas)).toEqual([t('S', 1), t('M', 5)]);
    expect(ajustarTallas([t('M', 2), t('L', 2)], 3, validas)).toEqual([t('M', 2), t('L', 1)]);
    expect(ajustarTallas([t('XL', 2)], 2, validas)).toEqual([]);
    expect(ajustarTallas(undefined, 2, validas)).toEqual([]);
  });
});
