import { BadRequestException, ConflictException, ForbiddenException, Injectable, Logger, NotFoundException, Optional } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service.js';
import { StorageService } from '../storage/storage.service.js';
import { diaComoFecha, fechaEnEcuador } from '../rrhh/rrhh.reglas.js';
import { NotificationsService } from '../notifications/notifications.service.js';
import { tienePermiso } from '../../common/permisos/capacidades.js';
import {
  agruparPorAgencia,
  ajustarTallas,
  faltaDeStock,
  sumarReserva,
  type ProductoConStock,
  type Reservas,
  claveDestino,
  estadoVisible,
  leerTallas,
  normalizarTallas,
  siguienteEntrega,
  type TallaEntregada,
  MAX_BYTES_EVIDENCIA_DOTACION,
  MAX_EVIDENCIAS_DOTACION,
  compararEntregas,
  momentoDeEntrega,
  personaEnPlan,
  ROLES_SIN_DOTACION,
  type ModoEntrega,
} from './dotaciones.reglas.js';
import type {
  AnularEntregaDto,
  CambiarFechaEntregaDto,
  CambiarTallasDto,
  CrearEntregasDto,
  EstadoPlanDto,
  GuardarCategoriaDto,
  GuardarPlanDto,
  GuardarProductoDto,
  IngresoStockDto,
  ListarEntregasDto,
  OmitirEntregaDto,
  ReasignarEntregaDto,
  RegistrarEntregaDto,
} from './dto/dotaciones.dto.js';
import { apellidosNombres } from '../../common/utils/nombre-persona.js';

const nombreDe = (u: { name: string; lastname: string }) => apellidosNombres(u);
const dia = (d: Date) => d.toISOString().slice(0, 10);
/** Un nombre eliminado queda libre para volver a usarse; en el historial se ve marcado como eliminado. */
const nombreEliminado = (nombre: string, id: string) => `${nombre} (eliminado ${id.slice(0, 4)})`;

const ESTADOS_CERRADOS = ['ENTREGADA', 'OMITIDA', 'ANULADA'];
const textoCruceConAgencia = (fecha: string) => `está incluida en la entrega a su agencia pendiente para el ${fecha}`;
const textoCruceConPersonas = (nombres: string[]) =>
  `hay entregas individuales pendientes: ${nombres.slice(0, 3).join(', ')}${nombres.length > 3 ? ` y ${nombres.length - 3} más` : ''}`;

/** Una línea de una entrega: qué producto, cuántas unidades y de qué tallas. */
interface LineaEntrega {
  productoId: string;
  cantidad: number;
  tallas: TallaEntregada[];
}
/** Las tallas que llevó cada producto la vez anterior. */
type TallasPrevias = Map<string, TallaEntregada[]>;
const tallasDe = (items: Array<{ productoId: string; tallas: unknown }>): TallasPrevias => new Map(items.map((i) => [i.productoId, leerTallas(i.tallas)]));
const comoJson = (tallas: TallaEntregada[]) => (tallas.length ? (tallas as unknown as Prisma.InputJsonValue) : Prisma.DbNull);

const INCLUIR_PLAN = { items: { include: { producto: { select: { nombre: true } } } } } satisfies Prisma.PlanDotacionInclude;

const INCLUIR_ENTREGA = {
  plan: { select: { id: true, nombre: true, tipo: true, cadaMeses: true, activo: true } },
  persona: { select: { id: true, name: true, lastname: true, role: { select: { namerol: true } }, agencia: { select: { nombre: true } } } },
  items: {
    include: {
      producto: {
        select: { nombre: true, stock: true, usaTallas: true, tallas: { orderBy: { orden: 'asc' as const } }, categoria: { select: { nombre: true } } },
      },
    },
  },
  evidencias: { orderBy: { createdAt: 'asc' as const } },
} satisfies Prisma.EntregaDotacionInclude;

type PlanCompleto = Prisma.PlanDotacionGetPayload<{ include: typeof INCLUIR_PLAN }>;
type EntregaCompleta = Prisma.EntregaDotacionGetPayload<{ include: typeof INCLUIR_ENTREGA }>;

@Injectable()
export class DotacionesService {
  private readonly logger = new Logger(DotacionesService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly storage: StorageService,
    @Optional() private readonly notificaciones?: NotificationsService,
  ) {}

  private async unico<T>(accion: () => Promise<T>, mensaje: string): Promise<T> {
    try {
      return await accion();
    } catch (e: any) {
      if (e?.code === 'P2002') throw new ConflictException(mensaje);
      throw e;
    }
  }

  // ───────────────────────── Categorías y productos ─────────────────────────

  async listarCategorias() {
    const categorias = await this.prisma.categoriaDotacion.findMany({
      where: { eliminadoEn: null },
      orderBy: { nombre: 'asc' },
      include: { _count: { select: { productos: { where: { eliminadoEn: null } } } } },
    });
    return categorias.map((c) => ({ id: c.id, nombre: c.nombre, activa: c.activa, productos: c._count.productos }));
  }

  async guardarCategoria(dto: GuardarCategoriaDto) {
    const nombre = dto.nombre.trim();
    if (!nombre) throw new BadRequestException('Escribe el nombre de la categoría.');
    return this.unico(async () => {
      if (dto.id) {
        const existe = await this.prisma.categoriaDotacion.findUnique({ where: { id: dto.id } });
        if (!existe || existe.eliminadoEn) throw new NotFoundException('La categoría no existe.');
        return this.prisma.categoriaDotacion.update({ where: { id: dto.id }, data: { nombre, ...(dto.activa === undefined ? {} : { activa: dto.activa }) } });
      }
      return this.prisma.categoriaDotacion.create({ data: { nombre } });
    }, 'Ya existe una categoría con ese nombre.');
  }

  async eliminarCategoria(id: string) {
    const categoria = await this.prisma.categoriaDotacion.findUnique({ where: { id }, include: { _count: { select: { productos: { where: { eliminadoEn: null } } } } } });
    if (!categoria || categoria.eliminadoEn) throw new NotFoundException('La categoría no existe.');
    if (categoria._count.productos) throw new BadRequestException('La categoría tiene productos: elimínalos o cámbialos de categoría primero.');
    await this.prisma.categoriaDotacion.update({ where: { id }, data: { eliminadoEn: new Date(), activa: false, nombre: nombreEliminado(categoria.nombre, id) } });
    return { id };
  }

  async listarProductos() {
    const productos = await this.prisma.productoDotacion.findMany({
      where: { eliminadoEn: null },
      orderBy: [{ categoria: { nombre: 'asc' } }, { nombre: 'asc' }],
      include: { categoria: { select: { id: true, nombre: true } }, tallas: { orderBy: { orden: 'asc' } } },
    });
    const reservas = await this.reservas(this.prisma);
    return productos.map((p) => ({
      id: p.id, nombre: p.nombre, categoriaId: p.categoriaId, categoria: p.categoria.nombre, stock: p.stock, activo: p.activo,
      reservado: reservas.get(p.id)?.total ?? 0,
      usaTallas: p.usaTallas, tallas: p.tallas.map((t) => ({ id: t.id, nombre: t.nombre, stock: t.stock, reservado: reservas.get(p.id)?.porTalla.get(t.nombre) ?? 0 })),
    }));
  }

  // ───────────────────────── Reservas ─────────────────────────

  /**
   * Apartan stock las entregas atrasadas y de hoy, y las futuras creadas a mano de un plan activo. Las repeticiones que programa el
   * sistema no apartan nada hasta el día que tocan. Se calcula al momento: anular, omitir o registrar libera solo.
   */
  private async reservas(db: Prisma.TransactionClient, excluirEntregaId?: string): Promise<Reservas> {
    const hoy = diaComoFecha(fechaEnEcuador(new Date()).dia);
    const items = await db.entregaDotacionItem.findMany({
      where: {
        entrega: {
          estado: 'PENDIENTE',
          ...(excluirEntregaId ? { id: { not: excluirEntregaId } } : {}),
          OR: [{ fechaProgramada: { lte: hoy } }, { automatica: false, plan: { activo: true } }],
        },
      },
      select: { productoId: true, cantidadPlan: true, tallas: true },
    });
    const reservas: Reservas = new Map();
    for (const i of items) sumarReserva(reservas, i.productoId, i.cantidadPlan, leerTallas(i.tallas));
    return reservas;
  }

  /** Quien vaya a apartar stock espera su turno: así dos a la vez no reservan las mismas unidades. */
  private async bloquearStock(tx: Prisma.TransactionClient): Promise<void> {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext('dotaciones-stock'))`;
  }

  private async productosConStock(db: Prisma.TransactionClient, ids: string[]): Promise<Map<string, ProductoConStock>> {
    const lista = await db.productoDotacion.findMany({ where: { id: { in: ids } }, include: { tallas: { orderBy: { orden: 'asc' } } } });
    return new Map(lista.map((p) => [p.id, p]));
  }

  /** Las tallas elegidas para una línea: obligatorias si el producto las usa, existentes y sumando la cantidad. */
  private tallasElegidas(producto: ProductoConStock, cantidad: number, enviadas: TallaEntregada[] | undefined, para: string): TallaEntregada[] {
    if (!producto.usaTallas) return [];
    const elegidas = (enviadas ?? []).filter((t) => t.cantidad > 0);
    const inexistente = elegidas.find((t) => !producto.tallas.some((x) => x.nombre === t.talla));
    if (inexistente) throw new BadRequestException(`«${producto.nombre}» no tiene la talla ${inexistente.talla}.`);
    if (elegidas.reduce((n, t) => n + t.cantidad, 0) !== cantidad) {
      throw new BadRequestException(`Elige las tallas de «${producto.nombre}» para ${para}: deben sumar ${cantidad}.`);
    }
    return this.repartoDeTallas(producto.nombre, cantidad, elegidas);
  }

  async guardarProducto(dto: GuardarProductoDto) {
    const nombre = dto.nombre.trim();
    if (!nombre) throw new BadRequestException('Escribe el nombre del producto.');
    const categoria = await this.prisma.categoriaDotacion.findUnique({ where: { id: dto.categoriaId } });
    if (!categoria || categoria.eliminadoEn) throw new BadRequestException('La categoría no existe.');
    return this.unico(
      () =>
        this.prisma.$transaction(async (tx) => {
          const antes = dto.id ? await tx.productoDotacion.findUnique({ where: { id: dto.id }, include: { tallas: true } }) : null;
          if (dto.id && (!antes || antes.eliminadoEn)) throw new NotFoundException('El producto no existe.');
          const usaTallas = dto.usaTallas ?? antes?.usaTallas ?? false;
          // El stock nunca se edita aquí: solo cambia con ingresos y entregas.
          const data = { nombre, categoriaId: dto.categoriaId, usaTallas, ...(dto.activo === undefined ? {} : { activo: dto.activo }) };
          const producto = antes ? await tx.productoDotacion.update({ where: { id: antes.id }, data }) : await tx.productoDotacion.create({ data });
          await this.guardarTallas(tx, producto, antes, dto);
          return producto;
        }),
      'Ya existe un producto con ese nombre en esa categoría.',
    );
  }

  /**
   * Deja las tallas del producto como las pide la pantalla. No se puede quitar una talla con stock. Al activar las tallas en un producto
   * que ya tenía stock hay que repartirlo entre ellas; al desactivarlas el total se conserva en el producto.
   */
  private async guardarTallas(
    tx: Prisma.TransactionClient,
    producto: { id: string; stock: number; usaTallas: boolean },
    antes: { usaTallas: boolean; tallas: Array<{ id: string; nombre: string; stock: number }> } | null,
    dto: GuardarProductoDto,
  ): Promise<void> {
    if (!producto.usaTallas) {
      if (antes?.usaTallas) {
        await tx.tallaDotacion.deleteMany({ where: { productoId: producto.id } });
        await tx.entregaDotacionItem.updateMany({ where: { productoId: producto.id, entrega: { estado: 'PENDIENTE' } }, data: { tallas: Prisma.DbNull } });
      }
      return;
    }
    if (!dto.tallas && antes?.usaTallas) return;
    const enviadas = dto.tallas ?? [];
    const nombres = normalizarTallas(enviadas.map((t) => t.nombre));
    if (!nombres.length) throw new BadRequestException('Escribe al menos una talla.');
    const activando = !antes?.usaTallas;
    const reparto = new Map(enviadas.map((t) => [t.nombre.trim().toLowerCase(), t.stock ?? 0]));
    if (activando && nombres.reduce((n, t) => n + (reparto.get(t.toLowerCase()) ?? 0), 0) !== producto.stock) {
      throw new BadRequestException(`Reparte entre las tallas las ${producto.stock} unidades que hay en stock.`);
    }
    const actuales = antes?.usaTallas ? antes.tallas : [];
    // Cada talla que llega se reconoce por su id (así se puede renombrar sin perder su stock); las que llegan sin id, por su nombre.
    const pedidas = nombres.map((nombre) => ({ nombre, id: enviadas.find((t) => t.nombre.trim().toLowerCase() === nombre.toLowerCase())?.id }));
    const conId = new Set<string>();
    for (const { id } of pedidas) {
      if (!id) continue;
      if (conId.has(id) || !actuales.some((a) => a.id === id)) throw new BadRequestException('Las tallas cambiaron mientras las editabas: vuelve a abrir el producto.');
      conId.add(id);
    }
    const filas = pedidas.map(({ nombre, id }) => ({
      nombre,
      previa: id ? actuales.find((a) => a.id === id) : actuales.find((a) => !conId.has(a.id) && a.nombre.toLowerCase() === nombre.toLowerCase()),
    }));
    const conservadas = new Set(filas.map((f) => f.previa?.id));
    const pendientes = actuales.length
      ? await tx.entregaDotacionItem.findMany({ where: { productoId: producto.id, entrega: { estado: 'PENDIENTE' } }, select: { id: true, tallas: true } })
      : [];
    for (const t of actuales) {
      if (conservadas.has(t.id)) continue;
      if (t.stock > 0) throw new BadRequestException(`No se puede quitar la talla «${t.nombre}»: todavía tiene ${t.stock} en stock.`);
      if (pendientes.some((i) => leerTallas(i.tallas).some((x) => x.talla === t.nombre))) {
        throw new BadRequestException(`No se puede quitar la talla «${t.nombre}»: hay entregas pendientes con ella. Cámbiales la talla primero.`);
      }
      await tx.tallaDotacion.delete({ where: { id: t.id } });
    }
    // Primero se apartan los nombres que cambian, para que intercambiar dos tallas no choque con el nombre único.
    for (const f of filas) {
      if (f.previa && f.previa.nombre !== f.nombre) await tx.tallaDotacion.update({ where: { id: f.previa.id }, data: { nombre: `~${f.previa.id}` } });
    }
    for (const [orden, { nombre, previa }] of filas.entries()) {
      if (previa) await tx.tallaDotacion.update({ where: { id: previa.id }, data: { nombre, orden } });
      else await tx.tallaDotacion.create({ data: { productoId: producto.id, nombre, orden, stock: activando ? (reparto.get(nombre.toLowerCase()) ?? 0) : 0 } });
    }
    // Las entregas pendientes siguen apuntando a su talla aunque cambie de nombre.
    const nuevos = new Map(filas.flatMap((f) => (f.previa && f.previa.nombre !== f.nombre ? [[f.previa.nombre, f.nombre] as const] : [])));
    if (!nuevos.size) return;
    for (const i of pendientes) {
      const tallas = leerTallas(i.tallas);
      if (!tallas.some((t) => nuevos.has(t.talla))) continue;
      await tx.entregaDotacionItem.update({ where: { id: i.id }, data: { tallas: comoJson(tallas.map((t) => ({ ...t, talla: nuevos.get(t.talla) ?? t.talla }))) } });
    }
  }

  /**
   * Deja de listarse y sale de los planes y de las entregas que aún no se hacen. Sus movimientos y las entregas ya cerradas se conservan.
   * Un plan que se queda sin productos se desactiva, y una entrega pendiente que se queda sin productos se descarta.
   */
  async eliminarProducto(id: string) {
    await this.prisma.$transaction(async (tx) => {
      const producto = await tx.productoDotacion.findUnique({ where: { id } });
      if (!producto || producto.eliminadoEn) throw new NotFoundException('El producto no existe.');
      await tx.entregaDotacionItem.deleteMany({ where: { productoId: id, entrega: { estado: 'PENDIENTE' } } });
      await tx.entregaDotacion.deleteMany({ where: { estado: 'PENDIENTE', items: { none: {} } } });
      await tx.planDotacionItem.deleteMany({ where: { productoId: id } });
      await tx.planDotacion.updateMany({ where: { eliminadoEn: null, items: { none: {} } }, data: { activo: false } });
      await tx.productoDotacion.update({ where: { id }, data: { eliminadoEn: new Date(), activo: false, nombre: nombreEliminado(producto.nombre, id) } });
    });
    return { id };
  }

  async registrarIngreso(dto: IngresoStockDto, user: any) {
    return this.prisma.$transaction(async (tx) => {
      const producto = await tx.productoDotacion.findUnique({ where: { id: dto.productoId }, include: { tallas: true } });
      if (!producto || producto.eliminadoEn) throw new NotFoundException('El producto no existe.');
      const talla = producto.usaTallas ? producto.tallas.find((t) => t.nombre === dto.talla?.trim()) : undefined;
      if (producto.usaTallas && !talla) throw new BadRequestException('Elige la talla que ingresa.');
      if (talla) await tx.tallaDotacion.update({ where: { id: talla.id }, data: { stock: { increment: dto.cantidad } } });
      const actualizado = await tx.productoDotacion.update({ where: { id: dto.productoId }, data: { stock: { increment: dto.cantidad } } });
      await tx.movimientoDotacion.create({
        data: {
          productoId: dto.productoId, tipo: 'INGRESO', cantidad: dto.cantidad, stockDespues: actualizado.stock, talla: talla?.nombre ?? null,
          nota: dto.nota?.trim() || null, actorId: String(user.id),
        },
      });
      return { id: actualizado.id, stock: actualizado.stock };
    });
  }

  async movimientos(productoId: string) {
    const lista = await this.prisma.movimientoDotacion.findMany({ where: { productoId }, orderBy: { createdAt: 'desc' }, take: 200 });
    const actores = await this.prisma.user.findMany({
      where: { id: { in: [...new Set(lista.map((m) => m.actorId))] } },
      select: { id: true, name: true, lastname: true },
    });
    const nombre = new Map(actores.map((a) => [a.id, apellidosNombres(a)]));
    return lista.map((m) => ({
      id: m.id, tipo: m.tipo, cantidad: m.cantidad, stockDespues: m.stockDespues, talla: m.talla, nota: m.nota, entregaId: m.entregaId,
      actor: nombre.get(m.actorId) ?? '—', creadoEn: m.createdAt,
    }));
  }

  // ───────────────────────── Planes ─────────────────────────

  private presentarPlan(p: PlanCompleto) {
    return {
      id: p.id,
      nombre: p.nombre,
      tipo: p.tipo,
      cadaMeses: p.cadaMeses,
      roles: p.roles,
      agenciasIds: p.agenciasIds,
      activo: p.activo,
      items: p.items.map((i) => ({ productoId: i.productoId, producto: i.producto.nombre, cantidad: i.cantidad })),
    };
  }

  async listarPlanes() {
    const planes = await this.prisma.planDotacion.findMany({ where: { eliminadoEn: null }, orderBy: [{ activo: 'desc' }, { createdAt: 'desc' }], include: INCLUIR_PLAN });
    return planes.map((p) => this.presentarPlan(p));
  }

  private async nombresDeCoordinadores(ids: Array<string | null>): Promise<Map<string, string>> {
    const unicos = [...new Set(ids.filter((i): i is string => !!i))];
    if (!unicos.length) return new Map();
    const usuarios = await this.prisma.user.findMany({ where: { id: { in: unicos } }, select: { id: true, name: true, lastname: true } });
    return new Map(usuarios.map((u) => [u.id, nombreDe(u)]));
  }

  /** Personas que pueden salir a entregar: las de un rol con el permiso de registrar entregas. */
  async listarCoordinadores() {
    const usuarios = await this.prisma.user.findMany({
      where: { estado: 1, role: { OR: [{ capacidades: { has: 'dotaciones.entregar' } }, { namerol: 'SUPER_ADMIN' }] } },
      select: { id: true, name: true, lastname: true, role: { select: { namerol: true } }, agencia: { select: { nombre: true } } },
    });
    return usuarios
      .map((u) => ({ id: u.id, nombre: nombreDe(u), rol: u.role.namerol, agencia: u.agencia?.nombre ?? null }))
      .sort((a, b) => a.nombre.localeCompare(b.nombre, 'es'));
  }

  /** Por qué alguien no puede hacer entregas (no existe, está inactivo o perdió el permiso); null si puede. */
  private async motivoCoordinadorInvalido(id: string, db: Prisma.TransactionClient = this.prisma): Promise<string | null> {
    const c = await db.user.findUnique({ where: { id }, select: { estado: true, role: { select: { namerol: true, capacidades: true } } } });
    if (!c || c.estado !== 1) return 'El coordinador elegido no existe o está inactivo.';
    if (c.role.namerol !== 'SUPER_ADMIN' && !c.role.capacidades.includes('dotaciones.entregar')) {
      return 'El coordinador elegido no tiene permiso para registrar entregas de dotación.';
    }
    return null;
  }

  /** Quien va a entregar debe existir, estar activo y poder registrar entregas. */
  private async exigirCoordinadorValido(id: string) {
    const motivo = await this.motivoCoordinadorInvalido(id);
    if (motivo) throw new BadRequestException(motivo);
  }

  async guardarPlan(dto: GuardarPlanDto, user: any) {
    if (dto.tipo === 'FIJO' && !dto.cadaMeses) throw new BadRequestException('Indica cada cuántos meses se repite.');
    const roles = [...new Set(dto.roles.filter((r) => !ROLES_SIN_DOTACION.includes(r)))];
    const productos = [...new Set(dto.items.map((i) => i.productoId))];
    if (productos.length !== dto.items.length) throw new BadRequestException('Un producto solo puede aparecer una vez en el plan.');
    const existentes = await this.prisma.productoDotacion.count({ where: { id: { in: productos }, activo: true } });
    if (existentes !== productos.length) throw new BadRequestException('Algún producto no existe o está inactivo.');
    const data = {
      nombre: dto.nombre.trim(),
      tipo: dto.tipo,
      cadaMeses: dto.tipo === 'FIJO' ? dto.cadaMeses! : null,
      roles,
      agenciasIds: dto.agenciasIds,
    };
    const items = dto.items.map((i) => ({ productoId: i.productoId, cantidad: i.cantidad }));
    const plan = await this.prisma.$transaction(async (tx) => {
      if (dto.id) {
        const existe = await tx.planDotacion.findUnique({ where: { id: dto.id } });
        if (!existe || existe.eliminadoEn) throw new NotFoundException('El plan no existe.');
        // Las entregas ya creadas no cambian: el plan editado rige para las que se creen o programen después.
        await tx.planDotacionItem.deleteMany({ where: { planId: dto.id } });
        return tx.planDotacion.update({ where: { id: dto.id }, data: { ...data, items: { create: items } }, include: INCLUIR_PLAN });
      }
      return tx.planDotacion.create({ data: { ...data, creadoPorId: String(user.id), items: { create: items } }, include: INCLUIR_PLAN });
    });
    return this.presentarPlan(plan);
  }

  async estadoPlan(dto: EstadoPlanDto) {
    const existe = await this.prisma.planDotacion.findUnique({ where: { id: dto.id }, include: { _count: { select: { items: true } } } });
    if (!existe || existe.eliminadoEn) throw new NotFoundException('El plan no existe.');
    if (dto.activo && !existe._count.items) throw new BadRequestException('El plan no tiene productos: edítalo y agrega al menos uno para activarlo.');
    await this.prisma.planDotacion.update({ where: { id: dto.id }, data: { activo: dto.activo } });
    return { id: dto.id, activo: dto.activo };
  }

  /** Deja de listarse y se descartan sus entregas pendientes. Las entregas realizadas y omitidas se conservan como historial. */
  async eliminarPlan(id: string) {
    await this.prisma.$transaction(async (tx) => {
      const plan = await tx.planDotacion.findUnique({ where: { id }, select: { eliminadoEn: true } });
      if (!plan || plan.eliminadoEn) throw new NotFoundException('El plan no existe.');
      await tx.entregaDotacion.deleteMany({ where: { planId: id, estado: 'PENDIENTE' } });
      await tx.planDotacion.update({ where: { id }, data: { eliminadoEn: new Date(), activo: false } });
    });
    return { id };
  }

  // ───────────────────────── Crear y programar entregas ─────────────────────────

  /** Personas activas que pueden recibir dotación (los roles de administración quedan fuera). */
  private personasConDotacion(db: Prisma.TransactionClient = this.prisma) {
    return db.user.findMany({
      where: { estado: 1, role: { namerol: { notIn: ROLES_SIN_DOTACION } } },
      select: { id: true, name: true, lastname: true, agenciaId: true, regionId: true, role: { select: { namerol: true } }, agencia: { select: { nombre: true } } },
    });
  }

  /** Un destino por persona o, en modo AGENCIA, uno por agencia (con las cantidades del plan por cada persona que la integra). */
  private destinosDelPlan(
    plan: { roles: string[]; agenciasIds: string[] },
    modo: ModoEntrega,
    personas: Awaited<ReturnType<DotacionesService['personasConDotacion']>>,
  ) {
    const elegibles = personas.filter((p) => personaEnPlan(plan, { rol: p.role.namerol, agenciaId: p.agenciaId }));
    return modo === 'AGENCIA'
      ? [...agruparPorAgencia(elegibles)].map(([agenciaId, grupo]) => ({
          id: agenciaId,
          personaId: null as string | null,
          clave: claveDestino(grupo[0], agenciaId, 'AGENCIA'),
          agenciaId: agenciaId as string | null,
          regionId: grupo[0].regionId,
          personas: grupo.length,
          nombre: grupo[0].agencia?.nombre ?? '—',
          rol: 'AGENCIA',
          agenciaNombre: grupo[0].agencia?.nombre ?? null,
        }))
      : elegibles.map((p) => ({
          id: p.id,
          personaId: p.id as string | null,
          clave: p.id,
          agenciaId: p.agenciaId,
          regionId: p.regionId,
          personas: 1,
          nombre: nombreDe(p),
          rol: p.role.namerol,
          agenciaNombre: p.agencia?.nombre ?? null,
        }));
  }

  private async planActivo(planId: string) {
    const plan = await this.prisma.planDotacion.findUnique({ where: { id: planId }, include: { items: true } });
    if (!plan) throw new NotFoundException('El plan no existe.');
    if (!plan.activo) throw new BadRequestException('El plan está desactivado.');
    if (!plan.items.length) throw new BadRequestException('El plan no tiene productos: edítalo antes de crear entregas.');
    return plan;
  }

  /** A quién se le puede crear una entrega del plan: su alcance, con la entrega que ya tenga pendiente y la última que recibió. */
  async destinosParaEntrega(planId: string) {
    const plan = await this.planActivo(planId);
    const personas = await this.personasConDotacion();
    const previas = await this.prisma.entregaDotacion.findMany({
      where: { planId, estado: { in: ['PENDIENTE', 'ENTREGADA'] } },
      select: { claveDestino: true, estado: true, fechaProgramada: true, entregadaEn: true, personaId: true, agenciaId: true },
      orderBy: { fechaProgramada: 'asc' },
    });
    const pendiente = new Map<string, string>();
    const ultima = new Map<string, string>();
    for (const e of previas) {
      if (e.estado === 'PENDIENTE') pendiente.set(e.claveDestino, dia(e.fechaProgramada));
      else if (e.entregadaEn) ultima.set(e.claveDestino, fechaEnEcuador(e.entregadaEn).dia);
    }
    const pendientes = previas.filter((e) => e.estado === 'PENDIENTE');
    const porPersona = new Map(personas.map((p) => [p.id, p]));
    /** Una persona no puede tener a la vez una entrega suya y estar en la de su agencia. */
    const cruce = (d: { personaId: string | null; agenciaId: string | null }): string | null => {
      if (d.personaId) {
        const deAgencia = pendientes.find((e) => !e.personaId && e.agenciaId && e.agenciaId === d.agenciaId);
        return deAgencia ? textoCruceConAgencia(dia(deAgencia.fechaProgramada)) : null;
      }
      const nombres = pendientes
        .map((e) => (e.personaId ? porPersona.get(e.personaId) : undefined))
        .filter((p) => !!p && p.agenciaId === d.agenciaId)
        .map((p) => nombreDe(p!));
      return nombres.length ? textoCruceConPersonas(nombres) : null;
    };
    const productos = await this.productosConStock(this.prisma, plan.items.map((i) => i.productoId));
    const reservas = await this.reservas(this.prisma);
    const anteriores = await this.ultimasTallas([...productos.values()].filter((p) => p.usaTallas).map((p) => p.id));
    const presentar = (modo: ModoEntrega) =>
      this.destinosDelPlan(plan, modo, personas)
        .map((d) => {
          const tallasSugeridas: Record<string, TallaEntregada[]> = {};
          for (const i of plan.items) {
            const p = productos.get(i.productoId);
            const sugeridas = p?.usaTallas
              ? ajustarTallas(anteriores.get(`${d.clave}|${i.productoId}`), i.cantidad * d.personas, p.tallas.map((t) => t.nombre))
              : [];
            if (sugeridas.length) tallasSugeridas[i.productoId] = sugeridas;
          }
          return {
            id: d.id, nombre: d.nombre, rol: d.rol, agencia: d.agenciaNombre, personas: d.personas, tallasSugeridas,
            pendiente: pendiente.get(d.clave) ?? null, cruce: cruce(d), ultimaEntrega: ultima.get(d.clave) ?? null,
          };
        })
        .sort((a, b) => a.nombre.localeCompare(b.nombre, 'es'));
    return {
      personas: presentar('PERSONAS'),
      agencias: presentar('AGENCIA'),
      // `cantidad` es por persona; a una agencia le toca esa cantidad por cada una de las suyas.
      productos: plan.items.flatMap((i) => {
        const p = productos.get(i.productoId);
        if (!p) return [];
        const r = reservas.get(p.id);
        return [{
          productoId: p.id, producto: p.nombre, cantidad: i.cantidad, usaTallas: p.usaTallas, disponible: p.stock - (r?.total ?? 0),
          tallas: p.tallas.map((t) => ({ nombre: t.nombre, stock: t.stock, disponible: t.stock - (r?.porTalla.get(t.nombre) ?? 0) })),
        }];
      }),
    };
  }

  /**
   * Las últimas tallas de cada destino para cada producto, vengan del plan que vengan (las anuladas no cuentan). La clave es
   * `<destino>|<producto>`, donde el destino es la persona o `agencia:<id>`.
   */
  private async ultimasTallas(productos: string[]): Promise<Map<string, TallaEntregada[]>> {
    const salida = new Map<string, TallaEntregada[]>();
    if (!productos.length) return salida;
    const items = await this.prisma.entregaDotacionItem.findMany({
      where: { productoId: { in: productos }, entrega: { estado: { not: 'ANULADA' } } },
      select: { productoId: true, tallas: true, entrega: { select: { claveDestino: true } } },
      orderBy: [{ entrega: { fechaProgramada: 'desc' } }, { entrega: { createdAt: 'desc' } }],
    });
    for (const i of items) {
      const clave = `${i.entrega.claveDestino}|${i.productoId}`;
      const tallas = leerTallas(i.tallas);
      if (tallas.length && !salida.has(clave)) salida.set(clave, tallas);
    }
    return salida;
  }

  /** Crea una entrega por destino elegido. No se crea a quien ya tiene una pendiente de ese plan, suya o dentro de la de su agencia. */
  async crearEntregas(dto: CrearEntregasDto) {
    if (dto.fecha < fechaEnEcuador(new Date()).dia) throw new BadRequestException('La fecha de la entrega debe ser hoy o futura.');
    const plan = await this.planActivo(dto.planId);
    await this.exigirCoordinadorValido(dto.coordinadorId);
    const porId = new Map(this.destinosDelPlan(plan, dto.modo, await this.personasConDotacion()).map((d) => [d.id, d]));
    const elegidos = [...new Set(dto.destinos)].map((id) => {
      const destino = porId.get(id);
      if (!destino) throw new BadRequestException('Alguno de los elegidos no entra en este plan.');
      return destino;
    });
    const enviadas = new Map((dto.tallas ?? []).map((t) => [`${t.destino}|${t.productoId}`, t.tallas]));
    const resultado = await this.prisma.$transaction(
      async (tx) => {
        await this.bloquearStock(tx);
        const productos = await this.productosConStock(tx, plan.items.map((i) => i.productoId));
        const reservas = await this.reservas(tx);
        let creadas = 0;
        const noCreadas: Array<{ nombre: string; motivo: string }> = [];
        for (const d of elegidos) {
          const lineas: LineaEntrega[] = plan.items.map((i) => {
            const cantidad = i.cantidad * d.personas;
            return { productoId: i.productoId, cantidad, tallas: this.tallasElegidas(productos.get(i.productoId)!, cantidad, enviadas.get(`${d.id}|${i.productoId}`), d.nombre) };
          });
          const motivo = await this.crearEntrega(tx, plan.id, d, dto.fecha, dto.coordinadorId, lineas, {
            automatica: false,
            impedimento: () => faltaDeStock(productos, reservas, lineas),
          });
          if (motivo) noCreadas.push({ nombre: d.nombre, motivo });
          else {
            creadas++;
            for (const l of lineas) sumarReserva(reservas, l.productoId, l.cantidad, l.tallas);
          }
        }
        return { creadas, noCreadas };
      },
      { timeout: 60_000 },
    );
    if (resultado.creadas) {
      const n = resultado.creadas;
      await this.avisarCoordinador(dto.coordinadorId, 'Tienes entregas de dotación', `${plan.nombre}: ${n} ${n === 1 ? 'entrega' : 'entregas'} para el ${dto.fecha}.`);
    }
    return resultado;
  }

  /** Por qué ese destino ya está cubierto por otra entrega pendiente del plan (suya o de su agencia); null si no hay cruce. */
  private async cruceDeModos(
    tx: Prisma.TransactionClient,
    planId: string,
    destino: { personaId: string | null; agenciaId: string | null },
  ): Promise<string | null> {
    if (!destino.agenciaId) return null;
    if (destino.personaId) {
      const deAgencia = await tx.entregaDotacion.findFirst({
        where: { planId, estado: 'PENDIENTE', personaId: null, agenciaId: destino.agenciaId },
        select: { fechaProgramada: true },
      });
      return deAgencia ? textoCruceConAgencia(dia(deAgencia.fechaProgramada)) : null;
    }
    const individuales = await tx.entregaDotacion.findMany({
      where: { planId, estado: 'PENDIENTE', persona: { agenciaId: destino.agenciaId } },
      select: { persona: { select: { name: true, lastname: true } } },
    });
    return individuales.length ? textoCruceConPersonas(individuales.map((e) => nombreDe(e.persona!))) : null;
  }

  /** Inserta la entrega, salvo que ese destino ya esté cubierto. Devuelve por qué no se creó, o null si se creó. */
  private async crearEntrega(
    tx: Prisma.TransactionClient,
    planId: string,
    destino: ReturnType<DotacionesService['destinosDelPlan']>[number],
    fecha: string,
    coordinadorId: string | null,
    lineas: LineaEntrega[],
    opciones: { automatica: boolean; impedimento?: () => string | null },
  ): Promise<string | null> {
    const fechaProgramada = diaComoFecha(fecha);
    const ya = await tx.entregaDotacion.findFirst({
      where: { planId, claveDestino: destino.clave, OR: [{ estado: 'PENDIENTE' }, { fechaProgramada }] },
      select: { estado: true, fechaProgramada: true },
    });
    if (ya) return ya.estado === 'PENDIENTE' ? `ya tiene una pendiente para el ${dia(ya.fechaProgramada)}` : `ya tiene una entrega en la fecha ${fecha}`;
    const cruce = await this.cruceDeModos(tx, planId, destino);
    if (cruce) return cruce;
    const impedimento = opciones.impedimento?.();
    if (impedimento) return impedimento;
    await tx.entregaDotacion.create({
      data: {
        planId, personaId: destino.personaId, claveDestino: destino.clave, fechaProgramada, coordinadorId, automatica: opciones.automatica,
        agenciaId: destino.agenciaId, regionId: destino.regionId,
        personasCubiertas: destino.personaId ? null : destino.personas,
        items: { create: lineas.map((l) => ({ productoId: l.productoId, cantidadPlan: l.cantidad, tallas: comoJson(l.tallas) })) },
      },
    });
    return null;
  }

  /**
   * En un plan fijo, programa la siguiente entrega al mismo destino contando desde `desde`. Si no se puede (plan desactivado, o el destino
   * ya no entra en él) lo explica en `aviso`. Si quien entregaba ya no puede hacerlo, la siguiente queda sin asignar y también se avisa.
   */
  private async programarSiguiente(
    tx: Prisma.TransactionClient,
    entrega: { planId: string; personaId: string | null; agenciaId: string | null; coordinadorId: string | null },
    desde: string,
    previas: TallasPrevias,
  ): Promise<{ siguienteFecha: string | null; aviso: string | null }> {
    const sinSiguiente = (motivo: string) => ({ siguienteFecha: null, aviso: `No se programó la siguiente entrega: ${motivo}.` });
    const plan = await tx.planDotacion.findUnique({ where: { id: entrega.planId }, include: { items: true } });
    const calculada = plan ? siguienteEntrega(plan, desde) : null;
    if (!plan || !calculada) return { siguienteFecha: null, aviso: null };
    if (!plan.activo) return sinSiguiente('el plan está desactivado');
    if (!plan.items.length) return sinSiguiente('el plan no tiene productos');
    const id = entrega.personaId ?? entrega.agenciaId;
    const destino = this.destinosDelPlan(plan, entrega.personaId ? 'PERSONAS' : 'AGENCIA', await this.personasConDotacion(tx)).find((d) => d.id === id);
    if (!destino) return sinSiguiente(entrega.personaId ? 'la persona ya no entra en el plan' : 'la agencia ya no tiene personal que entre en el plan');
    // Contando desde una fecha vieja podría caer en el pasado: nunca se programa antes de hoy.
    const hoy = fechaEnEcuador(new Date()).dia;
    const fecha = calculada < hoy ? hoy : calculada;
    const asignable = !!entrega.coordinadorId && !(await this.motivoCoordinadorInvalido(entrega.coordinadorId, tx));
    // Lleva las mismas tallas que la anterior (se pueden cambiar después). No se exige stock: es para dentro de meses.
    const productos = await this.productosConStock(tx, plan.items.map((i) => i.productoId));
    const lineas: LineaEntrega[] = plan.items.map((i) => {
      const p = productos.get(i.productoId)!;
      const cantidad = i.cantidad * destino.personas;
      return { productoId: i.productoId, cantidad, tallas: p.usaTallas ? ajustarTallas(previas.get(i.productoId), cantidad, p.tallas.map((t) => t.nombre)) : [] };
    });
    const motivo = await this.crearEntrega(tx, plan.id, destino, fecha, asignable ? entrega.coordinadorId : null, lineas, { automatica: true });
    if (motivo) return sinSiguiente(`${destino.nombre} ${motivo}`);
    const avisos = [
      ...(asignable ? [] : [`La siguiente entrega (${fecha}) quedó sin asignar: elige quién la hará.`]),
      ...(lineas.some((l) => productos.get(l.productoId)!.usaTallas && !l.tallas.length) ? [`La siguiente entrega (${fecha}) quedó sin talla en algún producto: elígela antes de entregar.`] : []),
    ];
    return { siguienteFecha: fecha, aviso: avisos.join(' ') || null };
  }

  async reasignarEntrega(dto: ReasignarEntregaDto) {
    const entrega = await this.prisma.entregaDotacion.findUnique({ where: { id: dto.entregaId }, include: { plan: { select: { nombre: true } } } });
    if (!entrega) throw new NotFoundException('La entrega no existe.');
    if (entrega.estado !== 'PENDIENTE') throw new BadRequestException('Solo se puede reasignar una entrega pendiente.');
    await this.exigirCoordinadorValido(dto.coordinadorId);
    await this.prisma.entregaDotacion.update({ where: { id: dto.entregaId }, data: { coordinadorId: dto.coordinadorId } });
    if (entrega.coordinadorId !== dto.coordinadorId) {
      await this.avisarCoordinador(dto.coordinadorId, 'Te asignaron una entrega de dotación', `${entrega.plan.nombre}: para el ${dia(entrega.fechaProgramada)}.`);
    }
    return { id: dto.entregaId, coordinadorId: dto.coordinadorId };
  }

  /** Cambia las tallas de una entrega que aún no se hace. Si ya aparta stock, las nuevas tienen que estar disponibles. */
  async cambiarTallas(dto: CambiarTallasDto) {
    const enviadas = new Map(dto.items.map((i) => [i.itemId, i.tallas]));
    await this.prisma.$transaction(async (tx) => {
      await this.bloquearStock(tx);
      const entrega = await tx.entregaDotacion.findUnique({ where: { id: dto.entregaId }, include: { items: true, plan: { select: { activo: true } } } });
      if (!entrega) throw new NotFoundException('La entrega no existe.');
      if (entrega.estado !== 'PENDIENTE') throw new BadRequestException('Solo se pueden cambiar las tallas de una entrega pendiente.');
      if ([...enviadas.keys()].some((id) => !entrega.items.some((i) => i.id === id))) throw new BadRequestException('Hay un producto que no pertenece a la entrega.');
      const productos = await this.productosConStock(tx, entrega.items.map((i) => i.productoId));
      const cambios = entrega.items.filter((i) => enviadas.has(i.id)).map((i) => ({
        id: i.id, productoId: i.productoId, cantidad: i.cantidadPlan,
        tallas: this.tallasElegidas(productos.get(i.productoId)!, i.cantidadPlan, enviadas.get(i.id), 'esta entrega'),
      }));
      if (this.reservaStock(entrega, fechaEnEcuador(new Date()).dia)) {
        const motivo = faltaDeStock(productos, await this.reservas(tx, entrega.id), cambios);
        if (motivo) throw new BadRequestException(`No se pueden elegir esas tallas: ${motivo}.`);
      }
      for (const c of cambios) await tx.entregaDotacionItem.update({ where: { id: c.id }, data: { tallas: comoJson(c.tallas) } });
    });
    return this.entregaRegistrada(dto.entregaId);
  }

  /** La misma regla de `reservas`, para una entrega pendiente. */
  private reservaStock(e: { fechaProgramada: Date; automatica: boolean; plan: { activo: boolean } }, hoy: string): boolean {
    return dia(e.fechaProgramada) <= hoy || (!e.automatica && e.plan.activo);
  }

  /** Cambia el día de una entrega que aún no se hace. */
  async cambiarFecha(dto: CambiarFechaEntregaDto) {
    if (dto.fecha < fechaEnEcuador(new Date()).dia) throw new BadRequestException('La fecha de la entrega debe ser hoy o futura.');
    const entrega = await this.prisma.entregaDotacion.findUnique({ where: { id: dto.entregaId }, include: { plan: { select: { nombre: true } } } });
    if (!entrega) throw new NotFoundException('La entrega no existe.');
    if (entrega.estado !== 'PENDIENTE') throw new BadRequestException('Solo se puede cambiar la fecha de una entrega pendiente.');
    const anterior = dia(entrega.fechaProgramada);
    if (anterior === dto.fecha) return { id: entrega.id, fechaProgramada: anterior };
    const ocupada = 'Ese destino ya tiene una entrega de este plan en esa fecha.';
    await this.unico(async () => {
      const cambiada = await this.prisma.entregaDotacion.updateMany({ where: { id: entrega.id, estado: 'PENDIENTE' }, data: { fechaProgramada: diaComoFecha(dto.fecha) } });
      if (cambiada.count === 0) throw new BadRequestException('Solo se puede cambiar la fecha de una entrega pendiente.');
    }, ocupada);
    if (entrega.coordinadorId) {
      await this.avisarCoordinador(entrega.coordinadorId, 'Cambió la fecha de una entrega de dotación', `${entrega.plan.nombre}: del ${anterior} al ${dto.fecha}.`);
    }
    return { id: entrega.id, fechaProgramada: dto.fecha };
  }

  /**
   * Anula una entrega que no se va a hacer (por ejemplo, creada por error). Queda en el historial y libera su fecha. Por defecto corta el
   * ciclo; si se pide, programa la siguiente contando desde la fecha anulada.
   */
  async anularEntrega(dto: AnularEntregaDto, user: any) {
    const entrega = await this.prisma.entregaDotacion.findUnique({ where: { id: dto.entregaId }, include: { items: true, plan: { select: { nombre: true } } } });
    if (!entrega) throw new NotFoundException('La entrega no existe.');
    if (entrega.estado !== 'PENDIENTE') throw new BadRequestException('Solo se puede anular una entrega pendiente.');
    const resultado = await this.prisma.$transaction(async (tx) => {
      const anulada = await tx.entregaDotacion.updateMany({
        where: { id: entrega.id, estado: 'PENDIENTE' },
        data: {
          estado: 'ANULADA', nota: dto.motivo.trim(), entregadaPorId: String(user.id), entregadaEn: new Date(),
          // La clave es única por plan y fecha: al anular se aparta para poder crear otra entrega ese mismo día.
          claveDestino: `${entrega.claveDestino}#anulada:${entrega.id}`,
        },
      });
      if (anulada.count === 0) throw new BadRequestException('Solo se puede anular una entrega pendiente.');
      return dto.programarSiguiente ? this.programarSiguiente(tx, entrega, dia(entrega.fechaProgramada), tallasDe(entrega.items)) : { siguienteFecha: null, aviso: null };
    });
    if (entrega.coordinadorId && entrega.coordinadorId !== String(user.id)) {
      await this.avisarCoordinador(entrega.coordinadorId, 'Se anuló una entrega de dotación', `${entrega.plan.nombre}: la del ${dia(entrega.fechaProgramada)}.`);
    }
    return { id: entrega.id, estado: 'ANULADA', ...resultado };
  }

  private async avisarCoordinador(coordinadorId: string, titulo: string, mensaje: string): Promise<void> {
    await this.notificaciones?.notificarUsuarios(
      [coordinadorId], titulo, mensaje, { type: 'DOTACION_POR_ENTREGAR' }, { tipo: 'DOTACION_POR_ENTREGAR', entidadTipo: 'ENTREGA_DOTACION' },
    );
  }

  /** Cron diario: avisa a cada coordinador de las entregas suyas que tocan hoy. Devuelve cuántas entregas se avisaron. */
  async avisarEntregasDelDia(ahora = new Date()): Promise<number> {
    const hoy = fechaEnEcuador(ahora).dia;
    const grupos = await this.prisma.entregaDotacion.groupBy({
      by: ['coordinadorId'],
      where: { estado: 'PENDIENTE', fechaProgramada: diaComoFecha(hoy), coordinadorId: { not: null }, plan: { activo: true } },
      _count: { _all: true },
    });
    let total = 0;
    for (const g of grupos) {
      const n = g._count._all;
      total += n;
      await this.avisarCoordinador(g.coordinadorId!, 'Hoy toca entregar dotación', n === 1 ? 'Tienes 1 entrega para hoy.' : `Tienes ${n} entregas para hoy.`);
    }
    return total;
  }

  // ───────────────────────── Entregas ─────────────────────────

  private presentarEntrega(e: EntregaCompleta, agencias: Map<string, string> = new Map(), coordinadores: Map<string, string> = new Map(), reservas: Reservas = new Map()) {
    return {
      id: e.id,
      planId: e.planId,
      plan: e.plan.nombre,
      modo: e.persona ? 'PERSONAS' : 'AGENCIA',
      coordinadorId: e.coordinadorId,
      coordinador: e.coordinadorId ? (coordinadores.get(e.coordinadorId) ?? null) : null,
      repiteCadaMeses: e.plan.tipo === 'FIJO' ? e.plan.cadaMeses : null,
      personaId: e.personaId,
      persona: e.persona ? apellidosNombres(e.persona) : `Agencia ${agencias.get(e.agenciaId ?? '') ?? '—'}`,
      personasCubiertas: e.personasCubiertas,
      rol: e.persona ? e.persona.role.namerol : 'AGENCIA',
      agencia: e.persona ? (e.persona.agencia?.nombre ?? null) : (agencias.get(e.agenciaId ?? '') ?? null),
      recibeNombre: e.recibeNombre,
      firmada: !!e.firmaRecibe,
      fechaProgramada: dia(e.fechaProgramada),
      estado: e.estado,
      /** Sus unidades están apartadas (ya van dentro de lo reservado). */
      reserva: e.estado === 'PENDIENTE' && this.reservaStock({ ...e, plan: { activo: e.plan.activo } }, fechaEnEcuador(new Date()).dia),
      entregadaEn: e.entregadaEn,
      nota: e.nota,
      items: e.items.map((i) => ({
        id: i.id, productoId: i.productoId, producto: i.producto.nombre, categoria: i.producto.categoria.nombre,
        stock: i.producto.stock, cantidadPlan: i.cantidadPlan, cantidadEntregada: i.cantidadEntregada,
        usaTallas: i.producto.usaTallas,
        tallasStock: i.producto.tallas.map((t) => ({ nombre: t.nombre, stock: t.stock, disponible: t.stock - (reservas.get(i.productoId)?.porTalla.get(t.nombre) ?? 0) })),
        tallas: leerTallas(i.tallas),
      })),
      evidencias: e.evidencias.map((v) => ({ id: v.id, key: v.key, nombre: v.nombre, mime: v.mime })),
    };
  }

  /** Quien gestiona dotaciones ve y registra todas las entregas; un coordinador solo las que se le asignaron. */
  private veTodas(user: any): boolean {
    return tienePermiso(user, 'dotaciones.gestionar');
  }

  private async presentarEntregas(lista: EntregaCompleta[]) {
    const agenciaIds = [...new Set(lista.map((e) => e.agenciaId).filter((a): a is string => !!a))];
    const agencias = new Map(
      (agenciaIds.length ? await this.prisma.agencia.findMany({ where: { id: { in: agenciaIds } }, select: { id: true, nombre: true } }) : []).map((a) => [a.id, a.nombre]),
    );
    const coordinadores = await this.nombresDeCoordinadores(lista.map((e) => e.coordinadorId));
    const reservas = await this.reservas(this.prisma);
    return lista.map((e) => this.presentarEntrega(e, agencias, coordinadores, reservas));
  }

  /**
   * Listado priorizado: primero lo atrasado que sigue sin entregarse, luego lo de hoy, después lo que viene y al final lo ya entregado u
   * omitido. Lo de fecha futura se muestra como PROGRAMADA. Se puede filtrar por plan, persona y rango de fechas.
   */
  async listarEntregas(dto: ListarEntregasDto, user: any) {
    const hoy = fechaEnEcuador(new Date()).dia;
    const estado = dto.estado;
    const quierePendientes = !estado || estado === 'PENDIENTE' || estado === 'POR_ENTREGAR';
    const quiereCerradas = !estado || ESTADOS_CERRADOS.includes(estado);
    const quiereProgramadas = !estado || estado === 'PROGRAMADA' || estado === 'POR_ENTREGAR';
    const buscar = dto.buscar?.trim();
    const base: Prisma.EntregaDotacionWhereInput = {
      ...(this.veTodas(user) ? {} : { coordinadorId: String(user.id) }),
      ...(dto.planId ? { planId: dto.planId } : {}),
      ...(dto.desde || dto.hasta
        ? { fechaProgramada: { ...(dto.desde ? { gte: diaComoFecha(dto.desde) } : {}), ...(dto.hasta ? { lte: diaComoFecha(dto.hasta) } : {}) } }
        : {}),
      ...(buscar ? await this.filtroDeBusqueda(buscar) : {}),
    };
    const pendientesQue = (extra: Prisma.EntregaDotacionWhereInput) =>
      this.prisma.entregaDotacion.findMany({
        where: { AND: [base, { estado: 'PENDIENTE' }, extra] },
        include: INCLUIR_ENTREGA,
        orderBy: [{ fechaProgramada: 'asc' }, { createdAt: 'asc' }],
        take: 1000,
      });

    const [pendientes, programadas, cerradas] = await Promise.all([
      quierePendientes ? pendientesQue({ fechaProgramada: { lte: diaComoFecha(hoy) } }) : [],
      // Un plan desactivado no tiene próximas entregas (al reactivarlo vuelven a verse).
      quiereProgramadas ? pendientesQue({ fechaProgramada: { gt: diaComoFecha(hoy) }, plan: { activo: true } }) : [],
      quiereCerradas
        ? this.prisma.entregaDotacion.findMany({
            where: { ...base, estado: estado && ESTADOS_CERRADOS.includes(estado) ? estado : { in: ESTADOS_CERRADOS } },
            include: INCLUIR_ENTREGA,
            orderBy: [{ fechaProgramada: 'desc' }, { createdAt: 'desc' }],
            take: 500,
          })
        : [],
    ]);

    return (await this.presentarEntregas([...pendientes, ...programadas, ...cerradas]))
      .map((e) => ({ ...e, estado: estadoVisible(e.estado, e.fechaProgramada, hoy) }))
      .map((e) => ({ ...e, momento: momentoDeEntrega(e.estado, e.fechaProgramada, hoy) }))
      .sort(compararEntregas);
  }

  /**
   * Por persona (cada palabra en el nombre o en el apellido, en cualquier orden) y, en las entregas a una agencia completa, por el nombre
   * de la agencia.
   */
  private async filtroDeBusqueda(buscar: string): Promise<Prisma.EntregaDotacionWhereInput> {
    const contiene = (texto: string) => ({ contains: texto, mode: 'insensitive' as const });
    const palabras = buscar.split(/\s+/).filter(Boolean);
    const agencias = await this.prisma.agencia.findMany({ where: { nombre: contiene(buscar.replace(/^agencia\s+/i, '')) }, select: { id: true } });
    return {
      OR: [
        { persona: { AND: palabras.map((p) => ({ OR: [{ name: contiene(p) }, { lastname: contiene(p) }] })) } },
        { personaId: null, agenciaId: { in: agencias.map((a) => a.id) } },
      ],
    };
  }

  /** La firma de quien recibió (imagen pesada: no viaja en el listado). */
  async firmaDeEntrega(entregaId: string, user: any) {
    const e = await this.prisma.entregaDotacion.findUnique({ where: { id: entregaId }, select: { recibeNombre: true, firmaRecibe: true, coordinadorId: true } });
    if (!e) throw new NotFoundException('La entrega no existe.');
    this.exigirAcceso(e.coordinadorId, user);
    return { recibeNombre: e.recibeNombre, firma: e.firmaRecibe };
  }

  private exigirAcceso(coordinadorId: string | null, user: any): void {
    if (this.veTodas(user) || coordinadorId === String(user.id)) return;
    throw new ForbiddenException('Esta entrega está asignada a otro coordinador.');
  }

  private async entregaRegistrada(id: string) {
    const e = await this.prisma.entregaDotacion.findUniqueOrThrow({ where: { id }, include: INCLUIR_ENTREGA });
    return (await this.presentarEntregas([e]))[0];
  }

  private async prepararEvidencias(dto: RegistrarEntregaDto, userId: string) {
    if (dto.evidencias.length < 1 || dto.evidencias.length > MAX_EVIDENCIAS_DOTACION) {
      throw new BadRequestException(`Sube de 1 a ${MAX_EVIDENCIAS_DOTACION} fotos de evidencia.`);
    }
    const claves = new Set<string>();
    const resultado: { key: string; nombre: string; mime: string; tamanioBytes: number; subidoPorId: string }[] = [];
    for (const a of dto.evidencias) {
      const ins = await this.storage.inspectEvidence(a.url, { prefix: `rrhh/dotaciones/${userId}/`, sinLimiteDuracion: true });
      if (ins.kind !== 'IMAGEN') throw new BadRequestException(`«${a.nombre}» no es una foto.`);
      if (ins.sizeBytes > MAX_BYTES_EVIDENCIA_DOTACION) throw new BadRequestException(`«${a.nombre}» pesa más de ${MAX_BYTES_EVIDENCIA_DOTACION / 1024 / 1024} MB.`);
      if (claves.has(ins.key)) continue;
      claves.add(ins.key);
      resultado.push({ key: ins.key, nombre: a.nombre, mime: ins.mimeType, tamanioBytes: ins.sizeBytes, subidoPorId: userId });
    }
    return resultado;
  }

  async registrarEntrega(dto: RegistrarEntregaDto, user: any) {
    const userId = String(user.id);
    const recibeNombre = dto.recibeNombre.trim();
    if (recibeNombre.length < 3) throw new BadRequestException('Escribe el nombre de quien recibe.');
    const previa = await this.prisma.entregaDotacion.findUnique({ where: { id: dto.entregaId }, select: { coordinadorId: true } });
    if (!previa) throw new NotFoundException('La entrega no existe.');
    this.exigirAcceso(previa.coordinadorId, user);
    const evidencias = await this.prepararEvidencias(dto, userId);
    const hoy = fechaEnEcuador(new Date()).dia;
    const siguiente = await this.prisma.$transaction(async (tx) => {
      const entrega = await tx.entregaDotacion.findUnique({
        where: { id: dto.entregaId },
        include: { items: { include: { producto: { select: { nombre: true, usaTallas: true } } } } },
      });
      if (!entrega) throw new NotFoundException('La entrega no existe.');
      if (entrega.estado !== 'PENDIENTE') throw new BadRequestException('Esa entrega ya fue registrada.');
      if (dia(entrega.fechaProgramada) > hoy) throw new BadRequestException(`Esa entrega se habilita el ${dia(entrega.fechaProgramada)}.`);
      const enviados = new Map(dto.items.map((i) => [i.itemId, i]));
      for (const id of enviados.keys()) {
        if (!entrega.items.some((i) => i.id === id)) throw new BadRequestException('Hay un producto que no pertenece a la entrega.');
      }
      if (!dto.items.some((i) => i.cantidadEntregada > 0)) throw new BadRequestException('Indica al menos un producto entregado.');
      // Se cierra primero: si dos registran a la vez, solo uno pasa y el stock no se descuenta dos veces.
      const cerrada = await tx.entregaDotacion.updateMany({
        where: { id: entrega.id, estado: 'PENDIENTE' },
        data: { estado: 'ENTREGADA', entregadaEn: new Date(), entregadaPorId: userId, nota: dto.nota?.trim() || null, recibeNombre, firmaRecibe: dto.firmaRecibe },
      });
      if (cerrada.count === 0) throw new BadRequestException('Esa entrega ya fue registrada.');
      const llevadas = tallasDe(entrega.items);
      for (const item of entrega.items) {
        const enviado = enviados.get(item.id);
        const cant = enviado?.cantidadEntregada ?? 0;
        const tallas = item.producto.usaTallas ? this.repartoDeTallas(item.producto.nombre, cant, enviado?.tallas ?? []) : [];
        if (tallas.length) llevadas.set(item.productoId, tallas);
        await tx.entregaDotacionItem.update({
          where: { id: item.id },
          data: { cantidadEntregada: cant, tallas: comoJson(tallas) },
        });
        if (cant <= 0) continue;
        // Un movimiento por talla; los productos sin tallas, uno solo.
        const partes: Array<{ talla: string | null; cantidad: number }> = item.producto.usaTallas ? tallas : [{ talla: null, cantidad: cant }];
        for (const parte of partes) {
          if (parte.talla !== null) {
            const bajoTalla = await tx.tallaDotacion.updateMany({
              where: { productoId: item.productoId, nombre: parte.talla, stock: { gte: parte.cantidad } },
              data: { stock: { decrement: parte.cantidad } },
            });
            if (bajoTalla.count === 0) throw new BadRequestException(`No hay stock suficiente de «${item.producto.nombre}» talla ${parte.talla} para entregar ${parte.cantidad}.`);
          }
          // Descuento atómico: solo baja si todavía alcanza.
          const bajo = await tx.productoDotacion.updateMany({ where: { id: item.productoId, stock: { gte: parte.cantidad } }, data: { stock: { decrement: parte.cantidad } } });
          if (bajo.count === 0) throw new BadRequestException(`No hay stock suficiente de «${item.producto.nombre}» para entregar ${parte.cantidad}.`);
          const prod = await tx.productoDotacion.findUniqueOrThrow({ where: { id: item.productoId }, select: { stock: true } });
          await tx.movimientoDotacion.create({
            data: { productoId: item.productoId, tipo: 'SALIDA', cantidad: parte.cantidad, stockDespues: prod.stock, talla: parte.talla, nota: dto.nota?.trim() || null, entregaId: entrega.id, actorId: userId },
          });
        }
      }
      await tx.entregaDotacionEvidencia.createMany({ data: evidencias.map((e) => ({ ...e, entregaId: entrega.id })) });
      return this.programarSiguiente(tx, entrega, hoy, llevadas);
    });
    return { ...(await this.entregaRegistrada(dto.entregaId)), ...siguiente };
  }

  /** Valida que las tallas de un producto sumen la cantidad entregada y devuelve solo las que llevan unidades. */
  private repartoDeTallas(producto: string, cantidad: number, enviadas: TallaEntregada[]): TallaEntregada[] {
    const reparto = new Map<string, number>();
    for (const t of enviadas) if (t.cantidad > 0) reparto.set(t.talla, (reparto.get(t.talla) ?? 0) + t.cantidad);
    if ([...reparto.values()].reduce((a, b) => a + b, 0) !== cantidad) throw new BadRequestException(`Indica las tallas de «${producto}»: deben sumar ${cantidad}.`);
    return [...reparto].map(([talla, n]) => ({ talla, cantidad: n }));
  }

  async omitirEntrega(dto: OmitirEntregaDto, user: any) {
    const entrega = await this.prisma.entregaDotacion.findUnique({ where: { id: dto.entregaId }, include: { items: true } });
    if (!entrega) throw new NotFoundException('La entrega no existe.');
    this.exigirAcceso(entrega.coordinadorId, user);
    if (entrega.estado !== 'PENDIENTE') throw new BadRequestException('Solo se puede omitir una entrega pendiente.');
    const hoy = fechaEnEcuador(new Date()).dia;
    const siguiente = await this.prisma.$transaction(async (tx) => {
      const cerrada = await tx.entregaDotacion.updateMany({
        where: { id: dto.entregaId, estado: 'PENDIENTE' },
        data: { estado: 'OMITIDA', nota: dto.motivo.trim(), entregadaPorId: String(user.id), entregadaEn: new Date() },
      });
      if (cerrada.count === 0) throw new BadRequestException('Solo se puede omitir una entrega pendiente.');
      return dto.noRepetir ? { siguienteFecha: null, aviso: null } : this.programarSiguiente(tx, entrega, hoy, tallasDe(entrega.items));
    });
    return { id: dto.entregaId, estado: 'OMITIDA', ...siguiente };
  }
}
