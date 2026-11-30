import cron from 'node-cron';
import { prisma } from '../lib/prisma';
import { send24hReminderNotification, sendWeeklyClientReminderNotification } from '../services/notificationService';
import { WhatsAppService } from '../services/whatsappService';
import { DateTime } from 'luxon';
import { SALON_CONFIG } from '../config/salonConfig';

const whatsappService = new WhatsAppService();

let cronTask: any = null;
let mondayCronTask: any = null;
let arrivalCronTask: any = null;

/**
 * Função responsável por buscar agendamentos de todas as clientes para o dia seguinte (1 dia antes / ~24h)
 * e disparar lembretes de confirmação de presença TANTO para a cliente QUANTO para a Janaína.
 */
export async function process24hReminders() {
  try {
    const tz = SALON_CONFIG.timezone;
    const now = DateTime.now().setZone(tz);

    const tomorrowStart = now.plus({ days: 1 }).startOf('day').toJSDate();
    const tomorrowEnd = now.plus({ days: 1 }).endOf('day').toJSDate();
    const windowStart = now.hour >= 8 ? tomorrowStart : now.plus({ hours: 23 }).toJSDate();
    const windowEnd = now.hour >= 8 ? tomorrowEnd : now.plus({ hours: 25 }).toJSDate();

    const upcomingAppointments = await prisma.appointment.findMany({
      where: {
        generalStatus: { not: 'CANCELLED' },
        depositStatus: { in: ['CONFIRMED', 'EXEMPT'] },
        reminderSent24h: false,
        service: { notIn: ['Cliente Cadastrada (Agenda do Telefone)', 'Cadastro de Contato', 'Importação de Contato'] },
        appointmentDate: {
          gte: windowStart,
          lte: windowEnd,
        },
      },
      orderBy: { appointmentDate: 'asc' },
    });

    // Filtra agendamentos reais válidos (ignora contatos importados e cadastros fictícios)
    const validAppointments = upcomingAppointments.filter(
      (apt) =>
        !apt.notes?.includes('[Contato Importado]') &&
        !apt.service?.includes('Cliente Cadastrada') &&
        !apt.service?.includes('Cadastro')
    );

    if (validAppointments.length === 0) {
      return { processedCount: 0 };
    }

    console.log(`⏰ [CRON LEMBRETE 1 DIA ANTES] Encontrados ${validAppointments.length} agendamento(s) para disparo de lembrete.`);

    let sentCount = 0;
    for (const apt of validAppointments) {
      try {
        const cleanPhone = (apt.whatsappPhone || '').replace(/\D/g, '');
        let clientSent = false;
        if (cleanPhone.length >= 10 && !cleanPhone.endsWith('00000000')) {
          clientSent = await send24hReminderNotification(apt);
        }

        // Também envia lembrete de véspera para a Janaína
        let ownerSent = false;
        if (SALON_CONFIG.ownerPhone) {
          const aptDt = DateTime.fromJSDate(apt.appointmentDate, { zone: tz }).setLocale('pt-BR');
          const ownerMsg =
            `📅 *Lembrete de Atendimento Confirmado (Amanhã):*\n` +
            `👤 *${apt.clientName}* - ${apt.service}\n` +
            `🗓️ ${aptDt.toFormat('dd/MM/yyyy')} às ${aptDt.toFormat('HH:mm')}\n` +
            `💰 Valor: R$ ${Number(apt.totalAmount).toFixed(2).replace('.', ',')}`;
          ownerSent = await whatsappService.sendMessage(SALON_CONFIG.ownerPhone, ownerMsg);
        }

        if (clientSent || ownerSent) {
          await prisma.appointment.update({
            where: { id: apt.id },
            data: { reminderSent24h: true },
          });
          sentCount++;
          console.log(`✅ [CRON LEMBRETE 1 DIA ANTES] Lembrete entregue para ${apt.clientName} e Janaína.`);
        }
      } catch (err) {
        console.error(`❌ [CRON LEMBRETE 1 DIA ANTES] Erro ao enviar lembrete para ${apt.id}:`, err);
      }
    }

    return { processedCount: sentCount };
  } catch (error) {
    console.error('❌ [CRON LEMBRETE 1 DIA ANTES] Erro ao processar rotina de lembretes:', error);
    return { processedCount: 0, error };
  }
}

/**
 * Dispara o lembrete na hora/proximidade do atendimento no padrão MinhaAgenda:
 * Notifica exclusivamente a Janaína sobre o atendimento iminente.
 * (A cliente não recebe mensagens adicionais, mantendo apenas o lembrete de confirmação de 24h).
 */
export async function processArrivalTimeReminders() {
  try {
    const tz = SALON_CONFIG.timezone;
    const now = DateTime.now().setZone(tz);
    const windowStart = now.minus({ minutes: 5 }).toJSDate();
    const windowEnd = now.plus({ minutes: 20 }).toJSDate();

    const imminentAppointments = await prisma.appointment.findMany({
      where: {
        generalStatus: { not: 'CANCELLED' },
        depositStatus: { in: ['CONFIRMED', 'EXEMPT'] },
        appointmentDate: {
          gte: windowStart,
          lte: windowEnd,
        },
      },
      orderBy: { appointmentDate: 'asc' },
    });

    const pendingArrival = imminentAppointments.filter(
      (apt) =>
        !(apt.notes || '').includes('[LembreteHoraEnviado]') &&
        !(apt.notes || '').includes('[Contato Importado]') &&
        !apt.service?.includes('Cliente Cadastrada') &&
        !apt.service?.includes('Cadastro')
    );

    if (pendingArrival.length === 0) {
      return { processedCount: 0 };
    }

    let sentCount = 0;
    for (const apt of pendingArrival) {
      try {
        const aptDt = DateTime.fromJSDate(apt.appointmentDate, { zone: tz }).setLocale('pt-BR');
        const dateStr = aptDt.toFormat('dd/MM/yyyy');
        const timeStr = aptDt.toFormat('HH:mm');

        // Alerta estilo MinhaAgenda exclusivo para a Janaína
        let ownerSent = false;
        if (SALON_CONFIG.ownerPhone) {
          const ownerAlert =
            `🔔 *Atendimento: ${apt.clientName} - ${apt.service}*\n` +
            `🗓️ ${dateStr} às ${timeStr}\n` +
            `💰 Valor: R$ ${Number(apt.totalAmount).toFixed(2).replace('.', ',')}`;
          ownerSent = await whatsappService.sendMessage(SALON_CONFIG.ownerPhone, ownerAlert);
        }

        // Para a cliente, NÃO enviamos mensagens automáticas adicionais no horário.
        // A Alícia apenas envia o lembrete de confirmação de véspera (~24h).
        if (ownerSent) {
          const updatedNotes = apt.notes
            ? `${apt.notes} | [LembreteHoraEnviado]`
            : '[LembreteHoraEnviado]';
          await prisma.appointment.update({
            where: { id: apt.id },
            data: { notes: updatedNotes },
          });
          sentCount++;
        }
      } catch (err) {
        console.error(`❌ [LEMBRETE HORA] Erro ao disparar alerta de horário para ${apt.id}:`, err);
      }
    }

    return { processedCount: sentCount };
  } catch (error) {
    console.error('❌ [LEMBRETE HORA] Erro na verificação de lembretes do horário:', error);
    return { processedCount: 0, error };
  }
}

/**
 * Rotina semanal:
 * Conforme instrução da Janaína, a Alícia não deve disparar mensagens semanais antecipadas para clientes,
 * concentrando-se exclusivamente no lembrete de confirmação de 1 dia antes (~24h).
 */
export async function processMondayWeeklyClientReminders(forceRun: boolean = false) {
  return { processedCount: 0 };
}

/**
 * Inicia os jobs recorrentes de lembrete:
 * 1) Lembrete 1 dia antes (verificado a cada hora — envia para Cliente e Janaína)
 * 2) Lembrete na hora do atendimento (verificado a cada 5 minutos — envia para Janaína e Cliente)
 * 3) Lembrete de Segunda-feira para todas as clientes agendadas na semana ('0 9 * * 1')
 */
export function start24hReminderJob() {
  const tz = SALON_CONFIG.timezone || 'America/Sao_Paulo';
  console.log('⏱️ [JOB] Rotinas de Lembrete MinhaAgenda (24h antes + Hora do Atendimento + Segunda-feira) agendadas.');

  process24hReminders().catch((err) =>
    console.error('Erro na primeira execução do job de lembrete 24h:', err)
  );
  processArrivalTimeReminders().catch((err) =>
    console.error('Erro na primeira execução do job de lembrete de horário:', err)
  );
  processMondayWeeklyClientReminders().catch((err) =>
    console.error('Erro na verificação inicial do lembrete semanal de segunda-feira:', err)
  );

  // Executa a cada hora no minuto 0
  cronTask = cron.schedule(
    '0 * * * *',
    async () => {
      console.log('🔄 [CRON LEMBRETES] Executando verificação de lembretes (1 dia antes e semanal de segunda)...');
      await process24hReminders();
      await processMondayWeeklyClientReminders();
    },
    { timezone: tz }
  );

  // Verifica a cada 5 minutos se há atendimento começando agora / em 15 min (alerta MinhaAgenda)
  arrivalCronTask = cron.schedule(
    '*/5 * * * *',
    async () => {
      await processArrivalTimeReminders();
    },
    { timezone: tz }
  );

  // Disparo dedicado toda segunda-feira às 09:00
  mondayCronTask = cron.schedule(
    '0 9 * * 1',
    async () => {
      console.log('🌸 [CRON SEGUNDA 09H] Disparando lembrete semanal para todas as clientes agendadas na semana...');
      await processMondayWeeklyClientReminders(true);
    },
    { timezone: tz }
  );

  return { cronTask, mondayCronTask, arrivalCronTask };
}
