import { describe, expect, it } from 'vitest';
import { NUMERO_SOLICITUD, aDinero, conPago, diasEntre, puedeResolver, seCruzan } from './solicitudes.reglas.js';

const yo = (rol: string, id = 'r', gestiona = true) => ({ id, rol, gestiona });
const de = (rol: string, id = 's') => ({ id, rol });

describe('Solicitudes · reglas', () => {
  it('cuenta los días de calendario con ambos extremos', () => {
    expect(diasEntre('2026-12-10', '2026-12-10')).toBe(1);
    expect(diasEntre('2026-12-10', '2026-12-14')).toBe(5);
    expect(diasEntre('2026-12-30', '2027-01-02')).toBe(4);
    expect(diasEntre('2026-12-14', '2026-12-10')).toBeLessThan(1);
    expect(diasEntre('x', '2026-12-10')).toBeNaN();
  });

  it('el número tiene formato SOL-0001', () => {
    expect(NUMERO_SOLICITUD(1)).toBe('SOL-0001');
    expect(NUMERO_SOLICITUD(12345)).toBe('SOL-12345');
  });

  it('solo anticipos, préstamos y pago de vacaciones llevan pago', () => {
    expect(conPago('ADELANTO')).toBe(true);
    expect(conPago('PRESTAMO')).toBe(true);
    expect(conPago('CERTIFICADO_LABORAL')).toBe(false);
    expect(conPago('PAGO_VACACIONES')).toBe(true);
    expect(conPago('PERMISO')).toBe(false);
    expect(conPago('VACACIONES')).toBe(false);
  });

  it('detecta fechas que se cruzan (incluidos los extremos que se tocan)', () => {
    const d = (s: string) => new Date(`${s}T00:00:00Z`);
    expect(seCruzan(d('2026-12-01'), d('2026-12-05'), d('2026-12-05'), d('2026-12-09'))).toBe(true);
    expect(seCruzan(d('2026-12-01'), d('2026-12-05'), d('2026-12-06'), d('2026-12-09'))).toBe(false);
    expect(seCruzan(d('2026-12-01'), d('2026-12-31'), d('2026-12-10'), d('2026-12-11'))).toBe(true);
  });

  it('nadie resuelve su propia solicitud', () => {
    expect(puedeResolver(yo('TALENTO_HUMANO', 'a'), de('TALENTO_HUMANO', 'a'))).toBe(false);
    expect(puedeResolver(yo('SUPER_ADMIN', 'a'), de('SUPER_ADMIN', 'a'))).toBe(false);
  });

  it('quien no gestiona no resuelve nada', () => {
    expect(puedeResolver(yo('LAVADOR', 'r', false), de('LAVADOR'))).toBe(false);
  });

  it('las del personal las resuelve Talento Humano, Admin o Super Admin', () => {
    for (const rol of ['TALENTO_HUMANO', 'ADMIN', 'SUPER_ADMIN']) expect(puedeResolver(yo(rol), de('LAVADOR'))).toBe(true);
  });

  it('las de Talento Humano las resuelve Admin o Super Admin, no otro de Talento Humano', () => {
    expect(puedeResolver(yo('TALENTO_HUMANO'), de('TALENTO_HUMANO'))).toBe(false);
    expect(puedeResolver(yo('ADMIN'), de('TALENTO_HUMANO'))).toBe(true);
    expect(puedeResolver(yo('SUPER_ADMIN'), de('TALENTO_HUMANO'))).toBe(true);
  });

  it('las de Admin las resuelve solo Super Admin; las de Super Admin, otro Super Admin', () => {
    expect(puedeResolver(yo('TALENTO_HUMANO'), de('ADMIN'))).toBe(false);
    expect(puedeResolver(yo('ADMIN'), de('ADMIN'))).toBe(false);
    expect(puedeResolver(yo('SUPER_ADMIN'), de('ADMIN'))).toBe(true);
    expect(puedeResolver(yo('ADMIN'), de('SUPER_ADMIN'))).toBe(false);
    expect(puedeResolver(yo('SUPER_ADMIN', 'b'), de('SUPER_ADMIN', 'a'))).toBe(true);
  });

  it('el dinero se redondea a dos decimales', () => {
    expect(aDinero('150.456')).toBe(150.46);
    expect(aDinero(null)).toBeNull();
  });
});
