import { aplicarPermisoDeEntrada } from './rrhh.horarios.js';

const dia = { trabaja: true, entrada: '08:00', salida: '17:00' };

describe('aplicarPermisoDeEntrada', () => {
  it('mueve la entrada a la hora en que termina un permiso que empieza en la entrada', () => {
    const r = aplicarPermisoDeEntrada(dia, [{ desdeMin: 8 * 60, hastaMin: 10 * 60 }]);
    expect(r.dia.entrada).toBe('10:00');
    expect(r.entradaOriginal).toBe('08:00');
  });
  it('no cambia nada si el permiso no cubre la entrada, cubre toda la jornada o no hay permisos', () => {
    expect(aplicarPermisoDeEntrada(dia, [{ desdeMin: 9 * 60, hastaMin: 10 * 60 }]).entradaOriginal).toBeNull();
    expect(aplicarPermisoDeEntrada(dia, [{ desdeMin: 0, hastaMin: 1440 }]).entradaOriginal).toBeNull();
    expect(aplicarPermisoDeEntrada(dia, undefined).dia).toBe(dia);
  });
  it('no toca un día libre', () => {
    const libre = { ...dia, trabaja: false };
    expect(aplicarPermisoDeEntrada(libre, [{ desdeMin: 480, hastaMin: 600 }]).dia).toBe(libre);
  });
});
