import { describe, expect, it, vi } from 'vitest';
import { BadRequestException, ForbiddenException } from '@nestjs/common';
import { SolicitudesService } from './solicitudes.service.js';

const caps = ['solicitudes.gestionar'];
const usuario = (id: string, rol: string, gestiona = false) => ({ id, nombre: id, roleDetails: { namerol: rol, capacidades: gestiona ? caps : [] } });

/** Una solicitud cargada de la base, con lo que el servicio lee. */
const fila = (extra: Record<string, unknown> = {}) => ({
  id: 's1', numero: 7, tipo: 'ADELANTO', estado: 'PENDIENTE', solicitanteId: 'lav', motivo: 'm', permisoTipo: null, desde: null, hasta: null, dias: null,
  monto: 200, montoAprobado: null, tratamiento: null, resueltaPorId: null, resueltaEn: null, comentario: null, pagadaPorId: null, pagadaEn: null,
  fechaPago: null, notaPago: null, canceladaEn: null, createdAt: new Date('2026-12-09T10:00:00Z'),
  solicitante: { id: 'lav', name: 'Luis', lastname: 'Mora', role: { namerol: 'LAVADOR' }, agencia: null }, adjuntos: [], historial: [], ...extra,
});

const montar = (actual: any = fila()) => {
  const tx = {
    solicitudRrhh: { updateMany: vi.fn(async () => ({ count: 1 })) },
    solicitudAdjunto: { createMany: vi.fn(async () => ({})) },
    solicitudHistorial: { create: vi.fn(async () => ({})) },
  };
  const prisma: any = {
    user: { findUnique: vi.fn(async () => ({ name: 'X', lastname: 'Y' })), findMany: vi.fn(async () => []) },
    solicitudRrhh: {
      findUnique: vi.fn(async () => actual),
      findFirst: vi.fn(async () => null),
      findMany: vi.fn(async () => []),
      count: vi.fn(async () => 0),
      create: vi.fn(async ({ data }: any) => fila({ ...data, id: 'nueva', numero: 9, adjuntos: [], historial: [] })),
    },
    $transaction: vi.fn(async (f: any) => f(tx)),
  };
  const storage = { inspectEvidence: vi.fn(async (u: string) => ({ key: `rrhh/tareas/x/${u}`, sizeBytes: 1000, mimeType: 'image/jpeg', kind: 'IMAGEN' })) };
  const notifications = { notificarUsuarios: vi.fn(async () => undefined) };
  return { prisma, tx, storage, notifications, servicio: new SolicitudesService(prisma, storage as never, notifications as never) };
};

describe('Solicitudes · crear', () => {
  it('un adelanto exige monto y motivo', async () => {
    const { servicio } = montar();
    await expect(servicio.crear({ tipo: 'ADELANTO', motivo: 'urgencia' } as never, usuario('lav', 'LAVADOR'))).rejects.toBeInstanceOf(BadRequestException);
    await expect(servicio.crear({ tipo: 'ADELANTO', monto: 100 } as never, usuario('lav', 'LAVADOR'))).rejects.toBeInstanceOf(BadRequestException);
  });

  it('no deja tener dos adelantos abiertos', async () => {
    const { servicio, prisma } = montar();
    prisma.solicitudRrhh.findFirst.mockResolvedValue({ numero: 3, estado: 'APROBADA' });
    await expect(servicio.crear({ tipo: 'ADELANTO', monto: 100, motivo: 'otra vez' } as never, usuario('lav', 'LAVADOR'))).rejects.toThrow(/SOL-0003/);
    expect(prisma.solicitudRrhh.create).not.toHaveBeenCalled();
  });

  it('un préstamo exige monto y motivo, como el anticipo', async () => {
    const { servicio, prisma } = montar();
    const u = usuario('lav', 'LAVADOR');
    await expect(servicio.crear({ tipo: 'PRESTAMO', motivo: 'arreglo' } as never, u)).rejects.toThrow(/monto del préstamo/);
    await expect(servicio.crear({ tipo: 'PRESTAMO', monto: 300 } as never, u)).rejects.toThrow(/motivo del préstamo/);
    await servicio.crear({ tipo: 'PRESTAMO', monto: 300, motivo: 'arreglo', adjuntos: [{ url: 'a.jpg', nombre: 'a.jpg' }] } as never, u);
    expect(prisma.solicitudRrhh.create.mock.calls[0][0].data).toMatchObject({ tipo: 'PRESTAMO', monto: 300 });
  });

  it('toda solicitud exige al menos un adjunto', async () => {
    const { servicio, prisma } = montar();
    await expect(servicio.crear({ tipo: 'CERTIFICADO_LABORAL' } as never, usuario('lav', 'LAVADOR'))).rejects.toThrow(/Adjunta al menos un archivo/);
    expect(prisma.solicitudRrhh.create).not.toHaveBeenCalled();
  });

  it('el certificado laboral no pide fechas, monto ni motivo', async () => {
    const { servicio, prisma } = montar();
    await servicio.crear({ tipo: 'CERTIFICADO_LABORAL', adjuntos: [{ url: 'a.jpg', nombre: 'a.jpg' }] } as never, usuario('lav', 'LAVADOR'));
    const data = prisma.solicitudRrhh.create.mock.calls[0][0].data;
    expect(data.tipo).toBe('CERTIFICADO_LABORAL');
    expect(data.monto).toBeUndefined();
    expect(data.desde).toBeUndefined();
  });

  it('las vacaciones cuentan sus días y avisan a quienes gestionan', async () => {
    const { servicio, prisma, notifications } = montar();
    prisma.user.findMany.mockResolvedValue([{ id: 'th', role: { namerol: 'TALENTO_HUMANO' } }, { id: 'ad', role: { namerol: 'ADMIN' } }]);
    await servicio.crear({ tipo: 'VACACIONES', desde: '2026-12-10', hasta: '2026-12-14', adjuntos: [{ url: 'a.jpg', nombre: 'a.jpg' }] } as never, usuario('lav', 'LAVADOR'));
    const data = prisma.solicitudRrhh.create.mock.calls[0][0].data;
    expect(data.dias).toBe(5);
    expect(data.historial.create.accion).toBe('ENVIADA');
    expect(notifications.notificarUsuarios.mock.calls[0][0]).toEqual(['th', 'ad']);
  });

  it('la solicitud de Talento Humano solo avisa a Admin y Super Admin', async () => {
    const { servicio, prisma, notifications } = montar();
    prisma.user.findMany.mockResolvedValue([{ id: 'th2', role: { namerol: 'TALENTO_HUMANO' } }, { id: 'ad', role: { namerol: 'ADMIN' } }, { id: 'sa', role: { namerol: 'SUPER_ADMIN' } }]);
    await servicio.crear({ tipo: 'PAGO_VACACIONES', dias: 5, adjuntos: [{ url: 'a.jpg', nombre: 'a.jpg' }] } as never, usuario('th', 'TALENTO_HUMANO', true));
    expect(notifications.notificarUsuarios.mock.calls[0][0]).toEqual(['ad', 'sa']);
  });

  it('el permiso exige tipo, fechas coherentes y motivo', async () => {
    const { servicio } = montar();
    const u = usuario('lav', 'LAVADOR');
    await expect(servicio.crear({ tipo: 'PERMISO', desde: '2026-12-10T08:00:00Z', hasta: '2026-12-10T12:00:00Z', motivo: 'cita' } as never, u)).rejects.toThrow(/tipo de permiso/);
    await expect(servicio.crear({ tipo: 'PERMISO', permisoTipo: 'MEDICO', desde: '2026-12-10T12:00:00Z', hasta: '2026-12-10T08:00:00Z', motivo: 'cita' } as never, u)).rejects.toThrow(/posterior/);
    await expect(servicio.crear({ tipo: 'PERMISO', permisoTipo: 'MEDICO', desde: '2026-12-10T08:00:00Z', hasta: '2026-12-10T12:00:00Z', motivo: '' } as never, u)).rejects.toThrow(/motivo/);
  });
});

describe('Solicitudes · cambios de estado', () => {
  it('cancelar: solo quien la pidió y solo si está pendiente', async () => {
    const a = montar();
    await expect(a.servicio.cancelar('s1', usuario('otro', 'LAVADOR'))).rejects.toBeInstanceOf(ForbiddenException);
    const b = montar(fila({ estado: 'APROBADA' }));
    await expect(b.servicio.cancelar('s1', usuario('lav', 'LAVADOR'))).rejects.toBeInstanceOf(BadRequestException);
  });

  it('un permiso se aprueba solo con su tratamiento', async () => {
    const { servicio } = montar(fila({ tipo: 'PERMISO', monto: null }));
    await expect(servicio.aprobar({ id: 's1' } as never, usuario('th', 'TALENTO_HUMANO', true))).rejects.toThrow(/tratamiento|cómo se trata/i);
  });

  it('el pago de vacaciones se aprueba con su monto', async () => {
    const { servicio } = montar(fila({ tipo: 'PAGO_VACACIONES', monto: null, dias: 5 }));
    await expect(servicio.aprobar({ id: 's1' } as never, usuario('th', 'TALENTO_HUMANO', true))).rejects.toThrow(/monto/);
  });

  it('un adelanto se aprueba por un monto distinto al pedido y queda en el historial', async () => {
    const { servicio, tx, notifications } = montar();
    await servicio.aprobar({ id: 's1', montoAprobado: 150 } as never, usuario('th', 'TALENTO_HUMANO', true));
    expect(tx.solicitudRrhh.updateMany.mock.calls[0][0].where).toEqual({ id: 's1', estado: 'PENDIENTE' });
    expect(tx.solicitudRrhh.updateMany.mock.calls[0][0].data).toMatchObject({ estado: 'APROBADA', montoAprobado: 150 });
    expect(tx.solicitudHistorial.create.mock.calls[0][0].data.detalle).toMatch(/\$150\.00.*pidió \$200\.00/);
    expect(notifications.notificarUsuarios.mock.calls[0][0]).toEqual(['lav']);
  });

  it('no se resuelve la propia solicitud ni la de quien exige otro nivel', async () => {
    const propia = montar(fila({ solicitanteId: 'th', solicitante: { id: 'th', name: 'T', lastname: 'H', role: { namerol: 'TALENTO_HUMANO' }, agencia: null } }));
    await expect(propia.servicio.aprobar({ id: 's1', montoAprobado: 1 } as never, usuario('th', 'TALENTO_HUMANO', true))).rejects.toBeInstanceOf(ForbiddenException);
    const deTh = montar(fila({ solicitanteId: 'th', solicitante: { id: 'th', name: 'T', lastname: 'H', role: { namerol: 'TALENTO_HUMANO' }, agencia: null } }));
    await expect(deTh.servicio.rechazar({ id: 's1', motivo: 'no' }, usuario('th2', 'TALENTO_HUMANO', true))).rejects.toBeInstanceOf(ForbiddenException);
    const noGestiona = montar();
    await expect(noGestiona.servicio.aprobar({ id: 's1' } as never, usuario('lav2', 'LAVADOR'))).rejects.toBeInstanceOf(ForbiddenException);
  });

  it('rechazar exige motivo', async () => {
    const { servicio } = montar();
    await expect(servicio.rechazar({ id: 's1', motivo: '   ' }, usuario('th', 'TALENTO_HUMANO', true))).rejects.toBeInstanceOf(BadRequestException);
  });

  it('solo se paga lo aprobado y con foto del comprobante', async () => {
    const pendiente = montar();
    await expect(pendiente.servicio.pagar({ id: 's1', evidencias: [{ url: 'a', nombre: 'a' }] }, usuario('th', 'TALENTO_HUMANO', true))).rejects.toThrow(/aprobada/);
    const permiso = montar(fila({ tipo: 'PERMISO', estado: 'APROBADA' }));
    await expect(permiso.servicio.pagar({ id: 's1', evidencias: [{ url: 'a', nombre: 'a' }] }, usuario('th', 'TALENTO_HUMANO', true))).rejects.toThrow(/no lleva pago/);
    const sinFoto = montar(fila({ estado: 'APROBADA', montoAprobado: 150 }));
    await expect(sinFoto.servicio.pagar({ id: 's1', evidencias: [] }, usuario('th', 'TALENTO_HUMANO', true))).rejects.toThrow(/comprobante/);
  });

  it('el pago guarda el comprobante, la fecha y avisa al solicitante', async () => {
    const { servicio, tx, notifications } = montar(fila({ estado: 'APROBADA', montoAprobado: 150 }));
    await servicio.pagar({ id: 's1', evidencias: [{ url: 'foto.jpg', nombre: 'comprobante.jpg' }], fechaPago: '2026-12-09' }, usuario('th', 'TALENTO_HUMANO', true));
    expect(tx.solicitudRrhh.updateMany.mock.calls[0][0].where).toEqual({ id: 's1', estado: 'APROBADA' });
    expect(tx.solicitudAdjunto.createMany.mock.calls[0][0].data[0]).toMatchObject({ solicitudId: 's1', etapa: 'PAGO' });
    expect(tx.solicitudHistorial.create.mock.calls[0][0].data).toMatchObject({ accion: 'PAGADA', estadoNuevo: 'PAGADA' });
    expect(notifications.notificarUsuarios.mock.calls[0][0]).toEqual(['lav']);
  });

  it('dos personas resolviendo a la vez: la segunda recibe un aviso, no pisa a la primera', async () => {
    const { servicio, tx } = montar();
    tx.solicitudRrhh.updateMany.mockResolvedValueOnce({ count: 0 });
    await expect(servicio.rechazar({ id: 's1', motivo: 'no' }, usuario('th', 'TALENTO_HUMANO', true))).rejects.toThrow(/ya cambió/);
  });

  it('ver el detalle: la persona solo ve lo suyo; quien gestiona ve todo', async () => {
    const { servicio } = montar();
    await expect(servicio.detalle('s1', usuario('otro', 'LAVADOR'))).rejects.toBeInstanceOf(ForbiddenException);
    await expect(servicio.detalle('s1', usuario('lav', 'LAVADOR'))).resolves.toMatchObject({ numero: 'SOL-0007', permisos: { puedeCancelar: true, puedeResolver: false } });
    await expect(servicio.detalle('s1', usuario('th', 'TALENTO_HUMANO', true))).resolves.toMatchObject({ permisos: { puedeResolver: true } });
  });
});
