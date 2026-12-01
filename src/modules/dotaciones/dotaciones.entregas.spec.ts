import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { BadRequestException, ForbiddenException } from '@nestjs/common';
import { DotacionesService } from './dotaciones.service.js';
import { abrirEntorno, type Entorno } from '../../../test/integracion/entorno.js';
import { fechaEnEcuador } from '../rrhh/rrhh.reglas.js';
import { sumarDias, sumarMeses } from './dotaciones.reglas.js';

/**
 * Entregas de dotación: se crean eligiendo a quién y quién las hace; al registrarlas se descuenta el stock (por talla) y se programa la
 * siguiente contando desde ese día. Usa la base real y borra lo que crea.
 */
describe('dotaciones: crear, registrar y repetir entregas (base real)', () => {
  let env: Entorno;
  let service: DotacionesService;
  const ids: Record<string, string> = {};
  const hoy = fechaEnEcuador(new Date()).dia;
  const firma = { recibeNombre: 'Ana Pérez', firmaRecibe: 'data:image/png;base64,AAAA' };

  const gestor = { id: 'gestor', role: { namerol: 'TALENTO_HUMANO', capacidades: ['dotaciones.gestionar', 'dotaciones.ver'] } };
  const coordinador = () => ({ id: ids.coord, role: { namerol: 'COORD_X', capacidades: ['dotaciones.ver', 'dotaciones.entregar'] } });
  const otro = () => ({ id: ids.otro, role: { namerol: 'COORD_X', capacidades: ['dotaciones.ver', 'dotaciones.entregar'] } });

  const planBase = (sufijo: string) => ({
    nombre: `${env.marca}-plan-${sufijo}`,
    tipo: 'FIJO' as const,
    cadaMeses: 6,
    roles: ['LAVADOR'],
    agenciasIds: [ids.agencia],
    items: [{ productoId: ids.producto, cantidad: 2 }],
  });

  const crearPlan = async (sufijo: string) => {
    const plan = await service.guardarPlan(planBase(sufijo), { id: ids.coord });
    env.rastrear('PlanDotacion', plan.id);
    return plan;
  };

  /** Crea entregas eligiendo talla M para cada destino (2 por persona; la agencia de prueba tiene 2 personas). */
  const crear = (dto: { planId: string; modo: 'PERSONAS' | 'AGENCIA'; destinos: string[]; coordinadorId: string; fecha: string }, talla = 'M') =>
    service.crearEntregas({
      ...dto,
      tallas: dto.destinos.map((destino) => ({ destino, productoId: ids.producto, tallas: [{ talla, cantidad: dto.modo === 'AGENCIA' ? 4 : 2 }] })),
    });

  const entregaDe = (planId: string, claveDestino: string, estado = 'PENDIENTE') =>
    env.prisma.entregaDotacion.findFirstOrThrow({ where: { planId, claveDestino, estado }, include: { items: true } });

  const stockPorTalla = async () => {
    const p = await env.prisma.productoDotacion.findUniqueOrThrow({ where: { id: ids.producto }, include: { tallas: true } });
    return { total: p.stock, ...Object.fromEntries(p.tallas.map((t) => [t.nombre, t.stock])) };
  };

  /** Registrar exige fotos subidas: aquí el almacenamiento solo confirma que el archivo es una imagen. */
  const almacen = {
    inspectEvidence: async (url: string) => ({ kind: 'IMAGEN', sizeBytes: 10, key: url, mimeType: 'image/jpeg' }),
  };

  const registrar = (entregaId: string, itemId: string, tallas: Array<{ talla: string; cantidad: number }>, user: unknown) =>
    service.registrarEntrega(
      {
        entregaId,
        items: [{ itemId, cantidadEntregada: tallas.reduce((n, t) => n + t.cantidad, 0), tallas }],
        evidencias: [{ url: `${env.marca}-foto`, nombre: 'foto.jpg' }],
        ...firma,
      },
      user,
    );

  beforeAll(async () => {
    env = await abrirEntorno();
    service = new DotacionesService(env.prisma as never, almacen as never);
    const agencia = await env.agencia('dot1');
    ids.agencia = agencia.id;
    ids.lav1 = (await env.usuario('dot-lav1', 'LAVADOR', { agenciaId: agencia.id })).id;
    ids.lav2 = (await env.usuario('dot-lav2', 'LAVADOR', { agenciaId: agencia.id })).id;
    ids.coord = (await env.usuario('dot-coord', 'TALENTO_HUMANO')).id;
    ids.otro = (await env.usuario('dot-otro', 'TALENTO_HUMANO')).id;
    const categoria = await env.prisma.categoriaDotacion.create({ data: { nombre: `${env.marca}-cat` } });
    env.rastrear('CategoriaDotacion', categoria.id);
    const producto = await service.guardarProducto({
      nombre: `${env.marca}-camiseta`, categoriaId: categoria.id, usaTallas: true, tallas: [{ nombre: 'M' }, { nombre: 'L' }],
    });
    env.rastrear('ProductoDotacion', producto.id);
    ids.producto = producto.id;
    await service.registrarIngreso({ productoId: producto.id, cantidad: 10, talla: 'M' }, gestor);
    await service.registrarIngreso({ productoId: producto.id, cantidad: 5, talla: 'L' }, gestor);
  });

  afterAll(async () => {
    await env.cerrar();
  });

  it('el stock se lleva por talla y el total es la suma', async () => {
    expect(await stockPorTalla()).toEqual({ total: 15, M: 10, L: 5 });
    await expect(service.registrarIngreso({ productoId: ids.producto, cantidad: 1 }, gestor)).rejects.toThrow(/Elige la talla/);
  });

  it('no deja quitar una talla con stock', async () => {
    const p = await env.prisma.productoDotacion.findUniqueOrThrow({ where: { id: ids.producto } });
    await expect(
      service.guardarProducto({ id: p.id, nombre: p.nombre, categoriaId: p.categoriaId, usaTallas: true, tallas: [{ nombre: 'M' }] }),
    ).rejects.toThrow(/todavía tiene 5/);
  });

  it('crear un plan no genera entregas', async () => {
    const plan = await crearPlan('vacio');
    expect(await env.prisma.entregaDotacion.count({ where: { planId: plan.id } })).toBe(0);
  });

  it('crea una entrega por persona elegida, con su coordinador, y no repite a quien ya tiene una pendiente', async () => {
    const plan = await crearPlan('personas');
    ids.plan = plan.id;
    const dto = { planId: plan.id, modo: 'PERSONAS' as const, destinos: [ids.lav1], coordinadorId: ids.coord, fecha: hoy };
    expect(await crear(dto)).toEqual({ creadas: 1, noCreadas: [] });
    const repetida = await crear({ ...dto, destinos: [ids.lav1, ids.lav2] });
    expect(repetida.creadas).toBe(1);
    expect(repetida.noCreadas).toEqual([{ nombre: expect.any(String), motivo: `ya tiene una pendiente para el ${hoy}` }]);
    const entrega = await entregaDe(plan.id, ids.lav1);
    expect(entrega.coordinadorId).toBe(ids.coord);
    expect(entrega.items[0].cantidadPlan).toBe(2);
    const destinos = await service.destinosParaEntrega(plan.id);
    expect(destinos.personas.map((p) => p.pendiente)).toEqual([hoy, hoy]);
    expect(destinos.agencias).toHaveLength(1);
  });

  it('en modo AGENCIA crea una sola entrega con las cantidades por el personal', async () => {
    const plan = await crearPlan('agencia');
    await crear({ planId: plan.id, modo: 'AGENCIA', destinos: [ids.agencia], coordinadorId: ids.coord, fecha: hoy });
    const entrega = await entregaDe(plan.id, `agencia:${ids.agencia}`);
    expect(entrega.personaId).toBeNull();
    expect(entrega.personasCubiertas).toBe(2);
    expect(entrega.items[0].cantidadPlan).toBe(4);
  });

  it('rechaza fechas pasadas, destinos fuera del plan y coordinadores sin permiso', async () => {
    const dto = { planId: ids.plan, modo: 'PERSONAS' as const, destinos: [ids.lav1], coordinadorId: ids.coord, fecha: hoy };
    await expect(crear({ ...dto, fecha: sumarDias(hoy, -1) })).rejects.toThrow(/hoy o futura/);
    await expect(crear({ ...dto, destinos: [ids.otro] })).rejects.toThrow(/no entra en este plan/);
    await expect(crear({ ...dto, coordinadorId: ids.lav1 })).rejects.toThrow(/permiso para registrar entregas/);
  });

  it('cada coordinador ve solo lo suyo y no puede tocar lo ajeno', async () => {
    const mias = (await service.listarEntregas({}, coordinador())).filter((e) => e.plan.startsWith(env.marca));
    expect(mias).toHaveLength(3);
    expect((await service.listarEntregas({}, otro())).filter((e) => e.plan.startsWith(env.marca))).toHaveLength(0);
    const entrega = await entregaDe(ids.plan, ids.lav1);
    await expect(registrar(entrega.id, entrega.items[0].id, [{ talla: 'M', cantidad: 2 }], otro())).rejects.toBeInstanceOf(ForbiddenException);
    await expect(service.omitirEntrega({ entregaId: entrega.id, motivo: 'No aplica' }, otro())).rejects.toBeInstanceOf(ForbiddenException);
    await expect(service.firmaDeEntrega(entrega.id, otro())).rejects.toBeInstanceOf(ForbiddenException);
  });

  it('las tallas deben sumar lo entregado y alcanzar; si falla no se descuenta nada', async () => {
    const entrega = await entregaDe(ids.plan, ids.lav1);
    await expect(
      service.registrarEntrega(
        { entregaId: entrega.id, items: [{ itemId: entrega.items[0].id, cantidadEntregada: 2, tallas: [{ talla: 'M', cantidad: 1 }] }], evidencias: [{ url: 'f', nombre: 'f' }], ...firma },
        coordinador(),
      ),
    ).rejects.toThrow(/deben sumar 2/);
    await expect(registrar(entrega.id, entrega.items[0].id, [{ talla: 'L', cantidad: 6 }], coordinador())).rejects.toBeInstanceOf(BadRequestException);
    expect(await stockPorTalla()).toEqual({ total: 15, M: 10, L: 5 });
    expect((await entregaDe(ids.plan, ids.lav1)).id).toBe(entrega.id);
  });

  it('al registrar descuenta por talla y programa la siguiente 6 meses después de hoy, con el mismo coordinador', async () => {
    const entrega = await entregaDe(ids.plan, ids.lav1);
    // Estaba atrasada 6 días: los 6 meses se cuentan desde que se entrega.
    await env.prisma.entregaDotacion.update({ where: { id: entrega.id }, data: { fechaProgramada: new Date(`${sumarDias(hoy, -6)}T00:00:00.000Z`) } });
    const resultado = await registrar(entrega.id, entrega.items[0].id, [{ talla: 'M', cantidad: 1 }, { talla: 'L', cantidad: 1 }], coordinador());
    expect(resultado.siguienteFecha).toBe(sumarMeses(hoy, 6));
    expect(resultado.items[0].tallas).toEqual([{ talla: 'M', cantidad: 1 }, { talla: 'L', cantidad: 1 }]);
    expect(await stockPorTalla()).toEqual({ total: 13, M: 9, L: 4 });
    const siguiente = await entregaDe(ids.plan, ids.lav1);
    expect(siguiente.fechaProgramada.toISOString().slice(0, 10)).toBe(sumarMeses(hoy, 6));
    expect(siguiente.coordinadorId).toBe(ids.coord);

    const programadas = await service.listarEntregas({ planId: ids.plan, estado: 'PROGRAMADA' }, gestor);
    expect(programadas.map((e) => [e.id, e.estado, e.momento])).toEqual([[siguiente.id, 'PROGRAMADA', 'FUTURA']]);
    await expect(registrar(siguiente.id, siguiente.items[0].id, [{ talla: 'M', cantidad: 1 }], coordinador())).rejects.toThrow(/se habilita el/);
  });

  it('se puede cambiar quién hace una entrega pendiente', async () => {
    const siguiente = await entregaDe(ids.plan, ids.lav1);
    await service.reasignarEntrega({ entregaId: siguiente.id, coordinadorId: ids.otro });
    expect((await entregaDe(ids.plan, ids.lav1)).coordinadorId).toBe(ids.otro);
  });

  it('omitir programa la siguiente, salvo que se pida no repetir', async () => {
    const entrega = await entregaDe(ids.plan, ids.lav2);
    const r = await service.omitirEntrega({ entregaId: entrega.id, motivo: 'De vacaciones' }, gestor);
    expect(r.siguienteFecha).toBe(sumarMeses(hoy, 6));
    const siguiente = await entregaDe(ids.plan, ids.lav2);
    const fin = await service.omitirEntrega({ entregaId: siguiente.id, motivo: 'Ya no aplica', noRepetir: true }, gestor);
    expect(fin.siguienteFecha).toBeNull();
    expect(await env.prisma.entregaDotacion.count({ where: { planId: ids.plan, claveDestino: ids.lav2, estado: 'PENDIENTE' } })).toBe(0);
  });

  it('se puede renombrar una talla con stock, e intercambiar nombres, sin perder las unidades', async () => {
    const p = await env.prisma.productoDotacion.findUniqueOrThrow({ where: { id: ids.producto }, include: { tallas: { orderBy: { orden: 'asc' } } } });
    const [m, l] = p.tallas;
    const guardar = (tallas: Array<{ id?: string; nombre: string }>) =>
      service.guardarProducto({ id: p.id, nombre: p.nombre, categoriaId: p.categoriaId, usaTallas: true, tallas });
    const antes = await stockPorTalla();
    await guardar([{ id: m.id, nombre: 'L' }, { id: l.id, nombre: 'M' }]);
    expect(await stockPorTalla()).toEqual({ total: antes.total, L: m.stock, M: l.stock });
    await guardar([{ id: m.id, nombre: 'Mediana' }, { id: l.id, nombre: 'Grande' }]);
    expect(await stockPorTalla()).toEqual({ total: antes.total, Mediana: m.stock, Grande: l.stock });
    await expect(guardar([{ id: '00000000-0000-4000-8000-000000000000', nombre: 'M' }])).rejects.toThrow(/vuelve a abrir/);
    await guardar([{ id: m.id, nombre: 'M' }, { id: l.id, nombre: 'L' }]);
    expect(await stockPorTalla()).toEqual(antes);
  });

  it('no deja a una persona con entrega propia y además dentro de la de su agencia', async () => {
    // Los casos que siguen crean muchas entregas, que apartan stock: se repone.
    await service.registrarIngreso({ productoId: ids.producto, cantidad: 100, talla: 'M' }, gestor);
    const plan = await crearPlan('cruce');
    const base = { planId: plan.id, coordinadorId: ids.coord, fecha: hoy };
    await crear({ ...base, modo: 'PERSONAS', destinos: [ids.lav1] });
    const agencia = await crear({ ...base, modo: 'AGENCIA', destinos: [ids.agencia] });
    expect(agencia).toEqual({ creadas: 0, noCreadas: [{ nombre: expect.any(String), motivo: expect.stringContaining('entregas individuales pendientes') }] });
    expect((await service.destinosParaEntrega(plan.id)).agencias[0].cruce).toContain('entregas individuales');

    const inverso = await crearPlan('cruce-inverso');
    await crear({ ...base, planId: inverso.id, modo: 'AGENCIA', destinos: [ids.agencia] });
    const persona = await crear({ ...base, planId: inverso.id, modo: 'PERSONAS', destinos: [ids.lav2] });
    expect(persona.noCreadas[0].motivo).toContain('entrega a su agencia');
    expect((await service.destinosParaEntrega(inverso.id)).personas.every((p) => p.cruce?.includes('su agencia'))).toBe(true);
    await service.eliminarPlan(plan.id);
    await service.eliminarPlan(inverso.id);
  });

  it('se puede cambiar la fecha de una entrega pendiente, sin ir al pasado', async () => {
    const plan = await crearPlan('fecha');
    await crear({ planId: plan.id, modo: 'PERSONAS', destinos: [ids.lav1], coordinadorId: ids.coord, fecha: hoy });
    const e = await entregaDe(plan.id, ids.lav1);
    await expect(service.cambiarFecha({ entregaId: e.id, fecha: sumarDias(hoy, -1) })).rejects.toThrow(/hoy o futura/);
    await service.cambiarFecha({ entregaId: e.id, fecha: sumarDias(hoy, 10) });
    expect((await entregaDe(plan.id, ids.lav1)).fechaProgramada.toISOString().slice(0, 10)).toBe(sumarDias(hoy, 10));
    await service.eliminarPlan(plan.id);
  });

  it('anular deja el historial, libera la fecha y corta el ciclo salvo que se pida programar la siguiente', async () => {
    const plan = await crearPlan('anular');
    const dto = { planId: plan.id, modo: 'PERSONAS' as const, destinos: [ids.lav1], coordinadorId: ids.coord, fecha: sumarDias(hoy, 3) };
    await crear(dto);
    const primera = await entregaDe(plan.id, ids.lav1);
    expect(await service.anularEntrega({ entregaId: primera.id, motivo: 'Creada por error' }, gestor)).toMatchObject({ siguienteFecha: null, aviso: null });
    expect(await env.prisma.entregaDotacion.count({ where: { planId: plan.id, estado: 'PENDIENTE' } })).toBe(0);
    const anuladas = await service.listarEntregas({ planId: plan.id, estado: 'ANULADA' }, gestor);
    expect(anuladas.map((e) => [e.id, e.estado, e.momento])).toEqual([[primera.id, 'ANULADA', 'CERRADA']]);
    await expect(service.anularEntrega({ entregaId: primera.id, motivo: 'Otra vez' }, gestor)).rejects.toThrow(/pendiente/);

    // La misma fecha queda libre; al anular pidiendo la siguiente, se cuenta desde la fecha anulada.
    expect((await crear(dto)).creadas).toBe(1);
    const segunda = await entregaDe(plan.id, ids.lav1);
    const r = await service.anularEntrega({ entregaId: segunda.id, motivo: 'Solo esta vez no', programarSiguiente: true }, gestor);
    expect(r.siguienteFecha).toBe(sumarMeses(dto.fecha, 6));
    await service.eliminarPlan(plan.id);
  });

  it('avisa cuando no puede programar la siguiente, y la deja sin asignar si quien entregaba ya no puede', async () => {
    const plan = await crearPlan('avisos');
    await crear({ planId: plan.id, modo: 'PERSONAS', destinos: [ids.lav1], coordinadorId: ids.otro, fecha: hoy });
    await env.prisma.user.update({ where: { id: ids.otro }, data: { estado: 0 } });
    try {
      const sinCoordinador = await service.omitirEntrega({ entregaId: (await entregaDe(plan.id, ids.lav1)).id, motivo: 'De vacaciones' }, gestor);
      expect(sinCoordinador.aviso).toContain('sin asignar');
      expect((await entregaDe(plan.id, ids.lav1)).coordinadorId).toBeNull();
    } finally {
      await env.prisma.user.update({ where: { id: ids.otro }, data: { estado: 1 } });
    }
    await service.estadoPlan({ id: plan.id, activo: false });
    const inactivo = await service.omitirEntrega({ entregaId: (await entregaDe(plan.id, ids.lav1)).id, motivo: 'De vacaciones' }, gestor);
    expect(inactivo).toMatchObject({ siguienteFecha: null, aviso: expect.stringContaining('el plan está desactivado') });
    await service.eliminarPlan(plan.id);
  });

  it('el buscador encuentra por apellido y nombre juntos, y las entregas a agencia por su nombre', async () => {
    const plan = await crearPlan('buscar');
    await crear({ planId: plan.id, modo: 'AGENCIA', destinos: [ids.agencia], coordinadorId: ids.coord, fecha: hoy });
    const agencia = await env.prisma.agencia.findUniqueOrThrow({ where: { id: ids.agencia } });
    const buscar = (texto: string, planId: string) => service.listarEntregas({ planId, buscar: texto }, gestor);
    expect(await buscar(`Agencia ${agencia.nombre}`, plan.id)).toHaveLength(1);
    expect(await buscar('zz-no-existe', plan.id)).toHaveLength(0);
    await service.eliminarPlan(plan.id);
    const lav = await env.prisma.user.findUniqueOrThrow({ where: { id: ids.lav1 } });
    expect((await buscar(`${lav.lastname} ${lav.name}`, ids.plan)).length).toBeGreaterThan(0);
  });

  it('las tallas se eligen al crear, apartan stock y sin disponible no se crea', async () => {
    const categoria = await env.prisma.categoriaDotacion.create({ data: { nombre: `${env.marca}-cat-reserva` } });
    env.rastrear('CategoriaDotacion', categoria.id);
    const producto = await service.guardarProducto({ nombre: `${env.marca}-botas`, categoriaId: categoria.id, usaTallas: true, tallas: [{ nombre: '40' }, { nombre: '42' }] });
    env.rastrear('ProductoDotacion', producto.id);
    await service.registrarIngreso({ productoId: producto.id, cantidad: 2, talla: '40' }, gestor);
    await service.registrarIngreso({ productoId: producto.id, cantidad: 1, talla: '42' }, gestor);
    const plan = await service.guardarPlan({ ...planBase('reserva'), items: [{ productoId: producto.id, cantidad: 1 }] }, { id: ids.coord });
    env.rastrear('PlanDotacion', plan.id);
    const elegir = (destino: string, talla: string) => ({ destino, productoId: producto.id, tallas: [{ talla, cantidad: 1 }] });
    const dto = { planId: plan.id, modo: 'PERSONAS' as const, coordinadorId: ids.coord, fecha: sumarDias(hoy, 10) };
    const disponible = async () => {
      const x = (await service.listarProductos()).find((i) => i.id === producto.id)!;
      return Object.fromEntries(x.tallas.map((t) => [t.nombre, t.stock - t.reservado]));
    };

    await expect(service.crearEntregas({ ...dto, destinos: [ids.lav1] })).rejects.toThrow(/Elige las tallas/);
    await expect(service.crearEntregas({ ...dto, destinos: [ids.lav1], tallas: [elegir(ids.lav1, '38')] })).rejects.toThrow(/no tiene la talla 38/);
    // Los dos piden la única 42: solo se crea la primera.
    const r = await service.crearEntregas({ ...dto, destinos: [ids.lav1, ids.lav2], tallas: [elegir(ids.lav1, '42'), elegir(ids.lav2, '42')] });
    expect(r.creadas).toBe(1);
    expect(r.noCreadas).toEqual([{ nombre: expect.any(String), motivo: expect.stringContaining('talla 42 (disponibles 0, pide 1)') }]);
    expect(await disponible()).toEqual({ '40': 2, '42': 0 });

    // Cambiar de talla libera la anterior y aparta la nueva; sin disponible no se puede.
    const entrega = await entregaDe(plan.id, ids.lav1);
    const cambiar = (talla: string) => service.cambiarTallas({ entregaId: entrega.id, items: [{ itemId: entrega.items[0].id, tallas: [{ talla, cantidad: 1 }] }] });
    await cambiar('40');
    expect(await disponible()).toEqual({ '40': 1, '42': 1 });
    const destinos = await service.destinosParaEntrega(plan.id);
    expect(destinos.productos[0]).toMatchObject({ usaTallas: true, cantidad: 1, disponible: 2 });
    expect(destinos.personas.find((d) => d.id === ids.lav1)!.tallasSugeridas).toEqual({ [producto.id]: [{ talla: '40', cantidad: 1 }] });
    await service.registrarIngreso({ productoId: producto.id, cantidad: 1, talla: '42' }, gestor);
    await service.crearEntregas({ ...dto, destinos: [ids.lav2], tallas: [elegir(ids.lav2, '42')] });
    await cambiar('42');
    await expect(cambiar('40').then(() => cambiar('42'))).resolves.toBeDefined();

    // Renombrar una talla no deja sin talla a las pendientes, y no se puede quitar la que tienen elegida.
    const actual = await env.prisma.productoDotacion.findUniqueOrThrow({ where: { id: producto.id }, include: { tallas: { orderBy: { orden: 'asc' } } } });
    const [t40, t42] = actual.tallas;
    const guardar = (tallas: Array<{ id?: string; nombre: string }>) =>
      service.guardarProducto({ id: actual.id, nombre: actual.nombre, categoriaId: actual.categoriaId, usaTallas: true, tallas });
    await guardar([{ id: t40.id, nombre: '40' }, { id: t42.id, nombre: '42 EU' }]);
    expect((await entregaDe(plan.id, ids.lav1)).items[0].tallas).toEqual([{ talla: '42 EU', cantidad: 1 }]);

    // Anular libera lo apartado.
    await service.anularEntrega({ entregaId: entrega.id, motivo: 'Prueba de reserva' }, gestor);
    expect((await disponible())['42 EU']).toBe(1);

    // La repetición lleva la talla de la anterior y no aparta stock hasta su día.
    const segunda = await entregaDe(plan.id, ids.lav2);
    const omitida = await service.omitirEntrega({ entregaId: segunda.id, motivo: 'Para la otra' }, gestor);
    expect(omitida.siguienteFecha).toBe(sumarMeses(hoy, 6));
    const repetida = await entregaDe(plan.id, ids.lav2);
    expect(repetida.automatica).toBe(true);
    expect(repetida.items[0].tallas).toEqual([{ talla: '42 EU', cantidad: 1 }]);
    expect(await disponible()).toEqual({ '40': 2, '42 EU': 2 });
    // Y se le puede cambiar la talla.
    await service.cambiarTallas({ entregaId: repetida.id, items: [{ itemId: repetida.items[0].id, tallas: [{ talla: '40', cantidad: 1 }] }] });
    expect((await entregaDe(plan.id, ids.lav2)).items[0].tallas).toEqual([{ talla: '40', cantidad: 1 }]);
    await env.prisma.entregaDotacion.update({ where: { id: repetida.id }, data: { fechaProgramada: new Date(`${hoy}T00:00:00.000Z`) } });
    expect((await disponible())['40']).toBe(1);

    await service.eliminarPlan(plan.id);
    await service.eliminarProducto(producto.id);
    await service.eliminarCategoria(categoria.id);
  });

  it('eliminar un plan conserva lo entregado y lo omitido, y descarta solo lo pendiente', async () => {
    const categoria = await env.prisma.categoriaDotacion.create({ data: { nombre: `${env.marca}-cat-borrar` } });
    env.rastrear('CategoriaDotacion', categoria.id);
    const producto = await service.guardarProducto({ nombre: `${env.marca}-guantes`, categoriaId: categoria.id });
    env.rastrear('ProductoDotacion', producto.id);
    const cerradasAntes = await env.prisma.entregaDotacion.count({ where: { planId: ids.plan, estado: { not: 'PENDIENTE' } } });
    expect(cerradasAntes).toBeGreaterThan(0);
    await expect(service.eliminarCategoria(categoria.id)).rejects.toThrow(/tiene productos/);

    await service.eliminarPlan(ids.plan);
    expect((await service.listarPlanes()).some((p) => p.id === ids.plan)).toBe(false);
    expect(await env.prisma.entregaDotacion.count({ where: { planId: ids.plan, estado: 'PENDIENTE' } })).toBe(0);
    expect(await env.prisma.entregaDotacion.count({ where: { planId: ids.plan } })).toBe(cerradasAntes);
    const historial = await service.listarEntregas({ planId: ids.plan }, gestor);
    expect(historial).toHaveLength(cerradasAntes);
    await expect(service.estadoPlan({ id: ids.plan, activo: true })).rejects.toThrow(/no existe/);
  });

  it('eliminar un producto con historial lo saca de las listas y planes, conserva sus movimientos y libera el nombre', async () => {
    const original = await env.prisma.productoDotacion.findUniqueOrThrow({ where: { id: ids.producto } });
    const movimientos = await env.prisma.movimientoDotacion.count({ where: { productoId: ids.producto } });
    const plan = await crearPlan('con-producto');
    await crear({ planId: plan.id, modo: 'PERSONAS', destinos: [ids.lav1], coordinadorId: ids.coord, fecha: hoy });

    await service.eliminarProducto(ids.producto);
    expect((await service.listarProductos()).some((p) => p.id === ids.producto)).toBe(false);
    expect(await env.prisma.movimientoDotacion.count({ where: { productoId: ids.producto } })).toBe(movimientos);
    expect(await env.prisma.entregaDotacionItem.count({ where: { productoId: ids.producto, entrega: { estado: 'ENTREGADA' } } })).toBeGreaterThan(0);
    expect(await env.prisma.entregaDotacion.count({ where: { planId: plan.id } })).toBe(0);
    expect((await service.listarPlanes()).find((p) => p.id === plan.id)).toMatchObject({ activo: false, items: [] });
    await expect(service.estadoPlan({ id: plan.id, activo: true })).rejects.toThrow(/no tiene productos/);
    await expect(service.registrarIngreso({ productoId: ids.producto, cantidad: 1, talla: 'M' }, gestor)).rejects.toThrow(/no existe/);

    const otro = await service.guardarProducto({ nombre: original.nombre, categoriaId: original.categoriaId });
    env.rastrear('ProductoDotacion', otro.id);
    await service.eliminarProducto(otro.id);
    await service.eliminarCategoria(original.categoriaId);
    expect((await service.listarCategorias()).some((c) => c.id === original.categoriaId)).toBe(false);
  });

  it('el listado de coordinadores trae a quienes tienen el permiso de entregar', async () => {
    const lista = await service.listarCoordinadores();
    expect(lista.some((c) => c.id === ids.coord)).toBe(true);
    expect(lista.some((c) => c.id === ids.lav1)).toBe(false);
  });
});
