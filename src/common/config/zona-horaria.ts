/**
 * Zona horaria del negocio. El servidor (Render) arranca en UTC: sin esto, «Hoy» en los paneles empieza a las 19:00 del día
 * anterior y, pasadas las 19:00 de Ecuador, ya cuenta el día siguiente (los servicios de la tarde no aparecen).
 * Debe importarse antes que cualquier otro módulo. Ecuador no tiene horario de verano.
 */
process.env.TZ ||= 'America/Guayaquil';
