import { describe, expect, it } from 'vitest';
import {
  AJUSTE_POR_DEFECTO,
  HORARIO_POR_DEFECTO,
  HORARIO_POR_DEFECTO_ANTERIOR,
  HORARIO_POR_DEFECTO_DESDE,
  esFechaValida,
  esFinDeSemana,
  evaluarDia,
  horarioPorDefectoDe,
  indiceDiaSemana,
  resolverMarca,
  puntualidadDe,
  problemaDeMediodia,
  avisoEntradaTemprana,
  sumarDias,
  validarAjuste,
  validarSemana,
  versionVigente,
  ventanasDe,
  type DiaHorario,
} from './rrhh.horarios.js';

const h = (hhmm: string) => Number(hhmm.slice(0, 2)) * 60 + Number(hhmm.slice(3));
const DIA: DiaHorario = { trabaja: true, entrada: '08:00', salida: '15:00' };
const NADA = { entrada: false, salida: false };

describe('horario por defecto y validaciones', () => {
  it('parte con 08:00 a 17:00 los siete días y es válido', () => {
    expect(HORARIO_POR_DEFECTO).toHaveLength(7);
    expect(HORARIO_POR_DEFECTO.every((d) => d.trabaja && d.entrada === '08:00' && d.salida === '17:00')).toBe(true);
    expect(validarSemana(HORARIO_POR_DEFECTO)).toBeNull();
  });

  it('el 08:00 a 17:00 rige solo hacia adelante: los días anteriores a su fecha siguen con 08:00 a 15:00', () => {
    expect(horarioPorDefectoDe(HORARIO_POR_DEFECTO_DESDE)).toBe(HORARIO_POR_DEFECTO);
    expect(horarioPorDefectoDe('2031-03-10')).toBe(HORARIO_POR_DEFECTO);
    expect(horarioPorDefectoDe('2026-11-23')).toBe(HORARIO_POR_DEFECTO); // hoy ya es 08:00 a 17:00
    expect(horarioPorDefectoDe('2026-10-31')).toBe(HORARIO_POR_DEFECTO_ANTERIOR);
    expect(HORARIO_POR_DEFECTO_ANTERIOR.every((d) => d.entrada === '08:00' && d.salida === '15:00')).toBe(true);
  });

  it('un día sin marcas de quien no está obligado sale «No obligatorio»; con marcas, solo se indica si entró antes del horario', () => {
    const sin = evaluarDia({ dia: DIA, ajuste: AJUSTE_POR_DEFECTO, entradaMin: null, salidaMin: null, obligatoria: false });
    expect(sin).toMatchObject({ estado: 'NO_OBLIGATORIO', observaciones: [] });
    const antes = evaluarDia({ dia: DIA, ajuste: AJUSTE_POR_DEFECTO, entradaMin: h('07:10'), salidaMin: h('16:00'), obligatoria: false });
    expect(antes).toMatchObject({ estado: 'REGISTRADO', observaciones: ['ENTRADA_TEMPRANA'], entradaReal: '07:10', minutosEntrada: -50 });
    const tarde = evaluarDia({ dia: DIA, ajuste: AJUSTE_POR_DEFECTO, entradaMin: h('09:30'), salidaMin: null, obligatoria: false });
    expect(tarde).toMatchObject({ estado: 'REGISTRADO', observaciones: [], minutosEntrada: 90 });
  });

  it('salida con permiso sin regreso: las horas cuentan hasta la hora del permiso y no se exige la salida', () => {
    // entra 08:00 y sale con permiso a las 13:00: 5 h, sin «Incompleto»
    const r = evaluarDia({ dia: DIA, ajuste: AJUSTE_POR_DEFECTO, entradaMin: h('08:00'), salidaMin: null, permisos: [{ id: 'p1', desdeMin: h('13:00'), hastaMin: null }] });
    expect(r).toMatchObject({ estado: 'CON_PERMISO', observaciones: ['CON_PERMISO'], horasReales: 5, horasDentroHorario: 5, permisos: [{ id: 'p1', desde: '13:00', hasta: null }] });
    // con un atraso, el atraso sigue siendo el estado y el permiso queda como observación
    expect(evaluarDia({ dia: DIA, ajuste: AJUSTE_POR_DEFECTO, entradaMin: h('09:00'), salidaMin: null, permisos: [{ desdeMin: h('13:00'), hastaMin: null }] })).toMatchObject({ estado: 'ATRASO', observaciones: ['ATRASO', 'CON_PERMISO'], horasReales: 4 });
    // hoy, un permiso cuya hora aún no llega todavía no rige
    expect(evaluarDia({ dia: DIA, ajuste: AJUSTE_POR_DEFECTO, entradaMin: h('08:00'), salidaMin: null, ahoraMin: h('11:00'), permisos: [{ desdeMin: h('13:00'), hastaMin: null }] })).toMatchObject({ estado: 'EN_CURSO', horasReales: null });
  });

  it('salida con permiso y regreso: el tiempo fuera se descuenta y la salida sigue siendo obligatoria', () => {
    const permisos = [{ desdeMin: h('12:00'), hastaMin: h('14:30') }];
    // regresó y aún no timbra la salida: sigue en curso / incompleto, no «con permiso»
    expect(evaluarDia({ dia: DIA, ajuste: AJUSTE_POR_DEFECTO, entradaMin: h('08:00'), salidaMin: null, ahoraMin: h('15:00'), permisos })).toMatchObject({ estado: 'EN_CURSO' });
    expect(evaluarDia({ dia: DIA, ajuste: AJUSTE_POR_DEFECTO, entradaMin: h('08:00'), salidaMin: null, permisos })).toMatchObject({ estado: 'INCOMPLETO' });
    // 08:00 a 15:00 son 7 h; menos 2 h 30 min fuera = 4,5 h
    const r = evaluarDia({ dia: DIA, ajuste: AJUSTE_POR_DEFECTO, entradaMin: h('08:00'), salidaMin: h('15:00'), permisos });
    expect(r).toMatchObject({ estado: 'CUMPLE', horasReales: 4.5, horasDentroHorario: 4.5, minutosPermiso: 150, permisos: [{ desde: '12:00', hasta: '14:30' }] });
    // lo que pasa de la hora de salida sigue siendo extra y no se descuenta del permiso
    expect(evaluarDia({ dia: DIA, ajuste: AJUSTE_POR_DEFECTO, entradaMin: h('08:00'), salidaMin: h('16:00'), permisos })).toMatchObject({ horasReales: 5.5, horasDentroHorario: 4.5, minutosDespuesSalida: 60 });
  });

  it('un permiso sin regreso en un día de quien no está obligado a timbrar queda «Registrado» con el permiso anotado', () => {
    expect(evaluarDia({ dia: DIA, ajuste: AJUSTE_POR_DEFECTO, entradaMin: h('08:00'), salidaMin: null, obligatoria: false, permisos: [{ desdeMin: h('11:00'), hastaMin: null }] }))
      .toMatchObject({ estado: 'REGISTRADO', observaciones: ['CON_PERMISO'], horasReales: 3 });
  });

  it('la hora de almuerzo (13:00 a 14:00) no cuenta: 08:00 a 17:00 son 8 horas, y quien sale antes del almuerzo no pierde nada', () => {
    const jornada: DiaHorario = { trabaja: true, entrada: '08:00', salida: '17:00' };
    expect(evaluarDia({ dia: jornada, ajuste: AJUSTE_POR_DEFECTO, entradaMin: h('08:00'), salidaMin: h('17:00') })).toMatchObject({ horasProgramadas: 8, horasReales: 8, horasDentroHorario: 8 });
    expect(evaluarDia({ dia: jornada, ajuste: AJUSTE_POR_DEFECTO, entradaMin: h('08:00'), salidaMin: h('12:30') })).toMatchObject({ horasReales: 4.5 }); // no llegó al almuerzo
    expect(evaluarDia({ dia: jornada, ajuste: AJUSTE_POR_DEFECTO, entradaMin: h('08:00'), salidaMin: h('13:30') })).toMatchObject({ horasReales: 5 }); // media hora de almuerzo cruzada
    // un permiso con regreso que cubre el almuerzo no lo descuenta dos veces: 08:00 a 17:00 (9 h) menos 12:00 a 15:00 (3 h) = 6 h
    expect(evaluarDia({ dia: jornada, ajuste: AJUSTE_POR_DEFECTO, entradaMin: h('08:00'), salidaMin: h('17:00'), permisos: [{ desdeMin: h('12:00'), hastaMin: h('15:00') }] })).toMatchObject({ horasReales: 6, minutosPermiso: 180 });
    // un horario de medio día que no cruza el almuerzo conserva todas sus horas
    expect(evaluarDia({ dia: { trabaja: true, entrada: '08:00', salida: '13:00' }, ajuste: AJUSTE_POR_DEFECTO, entradaMin: null, salidaMin: null })).toMatchObject({ horasProgramadas: 5 });
  });

  it('rechaza semanas incompletas, horas mal escritas y turnos que cruzan la medianoche', () => {
    expect(validarSemana(HORARIO_POR_DEFECTO.slice(0, 6))).toMatch(/7 días/);
    expect(validarSemana(HORARIO_POR_DEFECTO.map((d, i) => (i === 2 ? { ...d, entrada: '8:00' } : d)))).toMatch(/miércoles.*HH:mm/);
    expect(validarSemana(HORARIO_POR_DEFECTO.map((d, i) => (i === 0 ? { ...d, entrada: '22:00', salida: '06:00' } : d)))).toMatch(/lunes.*posterior/);
    // un día libre no se valida por sus horas
    expect(validarSemana(HORARIO_POR_DEFECTO.map((d, i) => (i === 6 ? { trabaja: false, entrada: '08:00', salida: '08:00' } : d)))).toBeNull();
  });

  it('el ajuste: tolerancia de 5 a 20 min, ventana de 0 a 120 min y nunca menor que la tolerancia', () => {
    expect(validarAjuste(AJUSTE_POR_DEFECTO)).toBeNull();
    expect(validarAjuste({ toleranciaMin: 4, ventanaMin: 60 })).toMatch(/tolerancia/);
    expect(validarAjuste({ toleranciaMin: 21, ventanaMin: 60 })).toMatch(/tolerancia/);
    expect(validarAjuste({ toleranciaMin: 10, ventanaMin: 121 })).toMatch(/ventana/);
    expect(validarAjuste({ toleranciaMin: 10, ventanaMin: 5 })).toMatch(/menor que la tolerancia/);
    expect(validarAjuste({ toleranciaMin: 10, ventanaMin: 1.5 })).toMatch(/ventana/);
  });
});

describe('fechas y versiones', () => {
  it('el día de la semana empieza en lunes', () => {
    expect(indiceDiaSemana('2031-03-10')).toBe(0); // lunes
    expect(indiceDiaSemana('2031-03-16')).toBe(6); // domingo
    expect(sumarDias('2031-03-31', 1)).toBe('2031-04-01');
  });

  it('rige la versión más reciente que no pase del día; a igual fecha, la última guardada', () => {
    const v = [
      { id: 'a', vigenteDesde: '2031-03-01', createdAt: '2031-02-28T10:00:00Z' },
      { id: 'b', vigenteDesde: '2031-03-10', createdAt: '2031-03-09T10:00:00Z' },
      { id: 'c', vigenteDesde: '2031-03-10', createdAt: '2031-03-09T12:00:00Z' },
      { id: 'd', vigenteDesde: '2031-04-01', createdAt: '2031-03-20T10:00:00Z' },
    ];
    expect(versionVigente(v, '2031-02-01')).toBeNull();
    expect(versionVigente(v, '2031-03-05')?.id).toBe('a');
    expect(versionVigente(v, '2031-03-10')?.id).toBe('c');
    expect(versionVigente(v, '2031-03-31')?.id).toBe('c');
    expect(versionVigente(v, '2031-04-01')?.id).toBe('d');
  });
});

describe('resolverMarca: la primera marca es la entrada y la segunda la salida', () => {
  it('no depende de la hora ni del día: primero entrada, después salida y no hay una tercera', () => {
    expect(resolverMarca(NADA)).toEqual({ ok: true, tipo: 'ENTRADA' });
    expect(resolverMarca({ entrada: true, salida: false })).toEqual({ ok: true, tipo: 'SALIDA' });
    expect(resolverMarca({ entrada: true, salida: true })).toEqual({ ok: false, motivo: 'YA_REGISTRADA', mensaje: 'Ya registraste tu entrada y tu salida de hoy.' });
    expect(ventanasDe()).toEqual({ entrada: { desde: '00:00', hasta: '23:59' }, salida: { desde: '00:00', hasta: '23:59' } });
  });

  it('avisa de la entrada antes de hora solo pasada la tolerancia, y nunca en un día libre', () => {
    expect(avisoEntradaTemprana(DIA, h('06:30'), 10)).toBe('Timbraste antes de tu hora de entrada (08:00): 90 min antes.');
    expect(avisoEntradaTemprana(DIA, h('07:49'), 10)).toContain('11 min antes');
    for (const hora of ['07:50', '08:00', '09:00']) expect(avisoEntradaTemprana(DIA, h(hora), 10)).toBeNull();
    expect(avisoEntradaTemprana({ ...DIA, trabaja: false }, h('06:00'), 10)).toBeNull();
  });

  it('los 10 minutos de gracia: con 08:00, a las 08:10 está a tiempo y a las 08:11 atrasado; igual antes y en la salida', () => {
    expect(puntualidadDe(h('08:10'), h('08:00'), 10)).toBe('A_TIEMPO');
    expect(puntualidadDe(h('08:11'), h('08:00'), 10)).toBe('ATRASADO');
    expect(puntualidadDe(h('07:50'), h('08:00'), 10)).toBe('A_TIEMPO');
    expect(puntualidadDe(h('07:49'), h('08:00'), 10)).toBe('MUY_ANTES');
    expect(puntualidadDe(h('16:50'), h('17:00'), 10)).toBe('A_TIEMPO');
    expect(puntualidadDe(h('16:49'), h('17:00'), 10)).toBe('MUY_ANTES');
    expect(puntualidadDe(h('17:10'), h('17:00'), 10)).toBe('A_TIEMPO');
    expect(puntualidadDe(h('17:11'), h('17:00'), 10)).toBe('ATRASADO');
  });

  it('no se puede guardar un horario que no se podría marcar', () => {
    expect(problemaDeMediodia('13:00', '18:00')).toContain('antes de las 12:00');
    expect(problemaDeMediodia('08:00', '11:30')).toContain('desde las 12:00');
    expect(problemaDeMediodia('08:00', '17:00')).toBeNull();
  });
});

describe('evaluarDia · horas con tolerancia y minutos después de la salida', () => {
  const dia = { trabaja: true, entrada: '08:00', salida: '17:00' };
  const ev = (entrada: string, salida: string) => evaluarDia({ dia, ajuste: AJUSTE_POR_DEFECTO, entradaMin: h(entrada), salidaMin: h(salida) });

  it('dentro de los 10 min en ambas marcas cuenta la jornada completa', () => {
    for (const [e, s] of [['08:07', '16:55'], ['08:10', '16:50'], ['07:50', '17:00']]) {
      expect(ev(e, s), `${e}-${s}`).toMatchObject({ horasReales: 8, horasDentroHorario: 8, entradaReal: e, salidaReal: s });
    }
  });

  it('fuera de los 10 min se cuenta la hora real de esa marca', () => {
    expect(ev('08:11', '17:00')).toMatchObject({ horasReales: 7.82, horasDentroHorario: 7.82 });
    expect(ev('08:00', '16:49')).toMatchObject({ horasReales: 7.82, horasDentroHorario: 7.82 });
  });

  it('las horas programadas son las del horario, haya o no marcas; un día libre no tiene', () => {
    expect(ev('08:30', '17:30')).toMatchObject({ horasProgramadas: 8 });
    const sinMarcas = { dia, ajuste: AJUSTE_POR_DEFECTO, entradaMin: null, salidaMin: null };
    expect(evaluarDia(sinMarcas)).toMatchObject({ estado: 'SIN_MARCA', horasProgramadas: 8 });
    expect(evaluarDia({ ...sinMarcas, dia: { ...dia, trabaja: false } })).toMatchObject({ estado: 'DIA_LIBRE', horasProgramadas: null });
  });

  it('muestra todos los minutos después de la salida; pasada la tolerancia suman al tiempo trabajado, no al horario', () => {
    expect(ev('08:00', '17:07')).toMatchObject({ minutosDespuesSalida: 7, horasReales: 8, horasDentroHorario: 8 });
    expect(ev('08:00', '17:30')).toMatchObject({ minutosDespuesSalida: 30, horasReales: 8.5, horasDentroHorario: 8 });
    expect(ev('08:00', '16:55')).toMatchObject({ minutosDespuesSalida: 0 });
  });
});

describe('evaluarDia', () => {
  const ev = (entrada: string | null, salida: string | null, extra: Record<string, unknown> = {}) =>
    evaluarDia({ dia: DIA, ajuste: AJUSTE_POR_DEFECTO, entradaMin: entrada ? h(entrada) : null, salidaMin: salida ? h(salida) : null, ...extra });

  it('cumple si entra y sale dentro de ±10 min, con las dos cifras de horas', () => {
    const r = ev('08:07', '14:55');
    expect(r).toMatchObject({ estado: 'CUMPLE', observaciones: [], minutosEntrada: 7, minutosSalida: -5, horasReales: 6, horasDentroHorario: 6, minutosDespuesSalida: 0 });
    expect(ev('07:50', '15:10').estado).toBe('CUMPLE');
  });

  it('atraso: entra más de 10 min tarde; las horas dentro del horario descuentan el atraso', () => {
    const r = ev('08:40', '15:00');
    expect(r).toMatchObject({ estado: 'ATRASO', minutosEntrada: 40, horasReales: 5.33, horasDentroHorario: 5.33 });
  });

  it('entrada temprana: las horas reales suben pero las del horario no', () => {
    const r = ev('07:00', '15:00');
    expect(r).toMatchObject({ estado: 'ENTRADA_TEMPRANA', horasReales: 7, horasDentroHorario: 6 });
  });

  it('salida anticipada y salida tardía', () => {
    expect(ev('08:00', '13:30')).toMatchObject({ estado: 'SALIDA_ANTICIPADA', minutosSalida: -90, horasReales: 5, horasDentroHorario: 5 });
    expect(ev('08:00', '16:30')).toMatchObject({ estado: 'SALIDA_TARDIA', horasReales: 7.5, horasDentroHorario: 6 });
  });

  it('un día puede traer más de una observación; el estado es la primera', () => {
    expect(ev('08:30', '16:30')).toMatchObject({ estado: 'ATRASO', observaciones: ['ATRASO', 'SALIDA_TARDIA'] });
  });

  it('la tolerancia es la configurada', () => {
    const ajuste = { toleranciaMin: 20, ventanaMin: 120 };
    expect(evaluarDia({ dia: DIA, ajuste, entradaMin: h('08:18'), salidaMin: h('15:00') }).estado).toBe('CUMPLE');
    expect(evaluarDia({ dia: DIA, ajuste, entradaMin: h('08:21'), salidaMin: h('15:00') }).estado).toBe('ATRASO');
  });

  it('sin marcas: Sin marca; con una sola: Incompleto y sin horas calculadas', () => {
    expect(ev(null, null)).toMatchObject({ estado: 'SIN_MARCA', horasReales: null });
    expect(ev('08:00', null)).toMatchObject({ estado: 'INCOMPLETO', horasReales: null, horasDentroHorario: null, entradaReal: '08:00' });
    expect(ev(null, '15:00')).toMatchObject({ estado: 'INCOMPLETO', horasReales: null, salidaReal: '15:00' });
  });

  it('el atraso cuenta aunque falte la salida', () => {
    expect(ev('08:30', null)).toMatchObject({ estado: 'INCOMPLETO', observaciones: ['ATRASO'], puntualidadEntrada: 'ATRASADO', puntualidadSalida: null });
    expect(ev('08:30', null, { ahoraMin: h('09:00') })).toMatchObject({ estado: 'EN_CURSO', puntualidadEntrada: 'ATRASADO' });
    expect(ev('08:00', '15:00')).toMatchObject({ puntualidadEntrada: 'A_TIEMPO', puntualidadSalida: 'A_TIEMPO' });
  });

  it('hoy no se da por faltante lo que todavía puede marcarse', () => {
    expect(ev(null, null, { ahoraMin: h('09:30') }).estado).toBe('PENDIENTE');
    expect(ev(null, null, { ahoraMin: h('11:59') }).estado).toBe('PENDIENTE');
    expect(ev(null, null, { ahoraMin: h('12:00') }).estado).toBe('SIN_MARCA');
    expect(ev('08:00', null, { ahoraMin: h('12:00') }).estado).toBe('EN_CURSO');
    expect(ev('08:00', null, { ahoraMin: h('23:30') }).estado).toBe('EN_CURSO'); // la salida se puede marcar hasta el final del día
    expect(ev('08:00', null).estado).toBe('INCOMPLETO'); // ya pasó el día
  });

  it('día libre y días sin horario no se evalúan', () => {
    expect(evaluarDia({ dia: { ...DIA, trabaja: false }, ajuste: AJUSTE_POR_DEFECTO, entradaMin: null, salidaMin: null }).estado).toBe('DIA_LIBRE');
    expect(evaluarDia({ dia: null, ajuste: null, entradaMin: null, salidaMin: null }).estado).toBe('SIN_HORARIO');
    // Sin horario pero con marca: se muestra el registro, sin juzgarlo (antes quedaba oculto y la timbrada «no salía»).
    const conMarca = evaluarDia({ dia: null, ajuste: null, entradaMin: null, salidaMin: h('13:58') });
    expect(conMarca.estado).toBe('REGISTRADO');
    expect(conMarca.salidaReal).toBe('13:58');
    expect(conMarca.observaciones).toEqual([]);
    expect(evaluarDia({ dia: DIA, ajuste: null, entradaMin: null, salidaMin: null }).estado).toBe('SIN_HORARIO');
  });
});

describe('fines de semana activados solo por fecha', () => {
  it('reconoce sábados y domingos y nada más', () => {
    expect(esFinDeSemana('2026-11-28')).toBe(true); // sábado
    expect(esFinDeSemana('2026-11-29')).toBe(true); // domingo
    expect(esFinDeSemana('2026-11-27')).toBe(false); // viernes
    expect(esFinDeSemana('2026-11-30')).toBe(false); // lunes
  });

  it('rechaza fechas con mala forma o que no existen', () => {
    expect(esFechaValida('2026-11-28')).toBe(true);
    expect(esFechaValida('2026-02-30')).toBe(false);
    expect(esFechaValida('28/11/2026')).toBe(false);
    expect(esFechaValida('')).toBe(false);
  });
});
