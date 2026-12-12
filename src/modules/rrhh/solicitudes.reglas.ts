/**
 * Reglas puras de RRHH · Solicitudes (sin base de datos). Las pruebas las cubren una por una; el servicio solo las aplica.
 */

/** `ADELANTO` es el «anticipo sueldo» (el código se conserva para no migrar las solicitudes ya enviadas). */
export type TipoSolicitud = 'PERMISO' | 'VACACIONES' | 'ADELANTO' | 'PRESTAMO' | 'PAGO_VACACIONES' | 'CERTIFICADO_LABORAL';
export type EstadoSolicitud = 'PENDIENTE' | 'APROBADA' | 'PAGADA' | 'RECHAZADA' | 'CANCELADA';

export const TIPOS_SOLICITUD: readonly TipoSolicitud[] = ['PERMISO', 'VACACIONES', 'ADELANTO', 'PRESTAMO', 'PAGO_VACACIONES', 'CERTIFICADO_LABORAL'];
export const TIPOS_PERMISO = ['MEDICO', 'PERSONAL', 'CALAMIDAD', 'OTRO'] as const;
export const TRATAMIENTOS_PERMISO = ['CON_CARGO_VACACIONES', 'RECUPERABLE', 'SIN_SUELDO'] as const;

/** Las que terminan en un pago: aprobadas quedan «por pagar» hasta que se registra el comprobante. */
export const TIPOS_CON_PAGO: readonly TipoSolicitud[] = ['ADELANTO', 'PRESTAMO', 'PAGO_VACACIONES'];
export const conPago = (tipo: TipoSolicitud): boolean => TIPOS_CON_PAGO.includes(tipo);

/** Las que piden un monto en dólares (quien aprueba puede fijar otro). */
export const TIPOS_CON_MONTO: readonly TipoSolicitud[] = ['ADELANTO', 'PRESTAMO'];
export const conMonto = (tipo: TipoSolicitud): boolean => TIPOS_CON_MONTO.includes(tipo);

/** Estados en los que la solicitud sigue abierta (de ahí no se pide otra igual de dinero). */
export const ESTADOS_ABIERTOS: readonly EstadoSolicitud[] = ['PENDIENTE', 'APROBADA'];

export const MAX_DIAS_VACACIONES = 60;
export const MAX_DIAS_PAGO = 60;
export const MONTO_MAXIMO = 50_000;
export const MAX_ADJUNTOS_SOLICITUD = 5;

export const NUMERO_SOLICITUD = (n: number): string => `SOL-${String(n).padStart(4, '0')}`;

const MS_DIA = 86_400_000;

/** Días de calendario entre dos fechas `YYYY-MM-DD`, ambas incluidas. */
export function diasEntre(desde: string, hasta: string): number {
  const a = Date.parse(`${desde}T00:00:00.000Z`);
  const b = Date.parse(`${hasta}T00:00:00.000Z`);
  if (Number.isNaN(a) || Number.isNaN(b)) return NaN;
  return Math.round((b - a) / MS_DIA) + 1;
}

/** ¿Los dos intervalos se cruzan? (los extremos que se tocan cuentan). */
export function seCruzan(aDesde: Date, aHasta: Date, bDesde: Date, bHasta: Date): boolean {
  return aDesde.getTime() <= bHasta.getTime() && bDesde.getTime() <= aHasta.getTime();
}

const ES_ADMIN = (rol: string) => rol === 'ADMIN' || rol === 'SUPER_ADMIN';

/**
 * ¿Puede esta persona resolver (aprobar, rechazar o pagar) la solicitud de otra? Nunca la propia. Las de Talento Humano las resuelve
 * Admin o Super Admin; las de Admin, Super Admin; las de Super Admin, otro Super Admin. El resto las resuelve cualquiera que gestione.
 */
export function puedeResolver(resolver: { id: string; rol: string; gestiona: boolean }, solicitante: { id: string; rol: string }): boolean {
  if (!resolver.gestiona) return false;
  if (String(resolver.id) === String(solicitante.id)) return false;
  if (solicitante.rol === 'SUPER_ADMIN') return resolver.rol === 'SUPER_ADMIN';
  if (solicitante.rol === 'ADMIN') return resolver.rol === 'SUPER_ADMIN';
  if (solicitante.rol === 'TALENTO_HUMANO') return ES_ADMIN(resolver.rol);
  return true;
}

/** Dinero de la solicitud con dos decimales (los montos viajan como número). */
export const aDinero = (v: unknown): number | null => (v === null || v === undefined ? null : Math.round(Number(v) * 100) / 100);
