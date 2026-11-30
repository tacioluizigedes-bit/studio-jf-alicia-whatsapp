/**
 * clientFlowService.ts
 * Atendimento ao cliente pela Alícia no canal oficial do Studio JF Designer:
 * - Controle de inatividade de 10 min (600.000 ms)
 * - Processamento conversacional e agendamentos
 * - Envio de respostas humanizadas com presença ("digitando...")
 * - Detecção de transbordo humano (handover)
 */

import { AIService } from './aiService';
import { SessionManager } from './sessionManager';
import { WhatsAppClientLike, sendHumanizedMessage } from '../utils/whatsappHelper';
import { prisma } from '../lib/prisma';
import { DateTime } from 'luxon';
import { SALON_CONFIG } from '../config/salonConfig';
import {
  getDepositRequestMessage,
  getLateRescheduleDepositMessage,
  buildExistingClientConfirmedMessage,
  buildRescheduleWithin24hMessage,
  calculateDeposit50Percent,
  STUDIO_OFFICIAL_PIX_KEY,
} from './notificationService';

export interface ClientBookingRuleParams {
  customerPhone: string;
  customerName?: string;
  serviceName?: string;
  appointmentDateFormatted?: string;
  formattedDate?: string;
  formattedTime?: string;
  history?: {
    confirmedCount: number;
  };
  serviceTotal: number;
  depositAmount?: number;
  depositDeadlineFormatted?: string;
}

export interface ClientBookingRuleResult {
  requiresDeposit: boolean;
  depositAmount: number;
  depositStatus: 'PENDING' | 'EXEMPT';
  overallStatus: 'PRE_BOOKED' | 'CONFIRMED';
  generalStatus: 'PRE_SCHEDULED' | 'CONFIRMED';
  pixKey: string | null;
  replyMessage: string;
}

/**
 * Aplica a regra diferenciada de sinal (1ª Vez vs Cliente Antiga):
 * - 0 atendimentos prévios confirmados: Exige sinal atualizado de 50% do valor do procedimento (via PIX 21960003154 ou link de pagamento por cartão)
 * - 1 ou mais atendimentos confirmados: Isenção total de sinal e confirmação imediata
 */
export function processClientBookingRules(params: ClientBookingRuleParams): ClientBookingRuleResult {
  const confirmedCount = params.history?.confirmedCount ?? 0;
  const isReturningCustomer = confirmedCount >= 1;
  const customerName = params.customerName || 'Cliente';
  const serviceName = params.serviceName || 'Procedimento';
  const totalAmount = Number(params.serviceTotal || 0);
  const formattedDate = params.formattedDate || 'Data agendada';
  const formattedTime = params.formattedTime || 'Horário agendado';
  const appointmentDateFormatted = params.appointmentDateFormatted || `${formattedDate} às ${formattedTime}`;
  const depositDeadlineFormatted = params.depositDeadlineFormatted || '2 horas';

  if (isReturningCustomer) {
    const replyMessage = buildExistingClientConfirmedMessage({
      clientName: customerName,
      service: serviceName,
      formattedDate,
      formattedTime,
      totalAmount: totalAmount.toFixed(2).replace('.', ','),
    });

    return {
      requiresDeposit: false,
      depositAmount: 0,
      depositStatus: 'EXEMPT',
      overallStatus: 'CONFIRMED',
      generalStatus: 'CONFIRMED',
      pixKey: null,
      replyMessage,
    };
  }

  const depositAmount =
    params.depositAmount !== undefined ? Number(params.depositAmount) : calculateDeposit50Percent(totalAmount);
  const replyMessage = getDepositRequestMessage({
    customerName,
    serviceName,
    appointmentDateFormatted,
    totalAmount,
    depositAmount,
    depositDeadlineFormatted,
  });

  return {
    requiresDeposit: true,
    depositAmount,
    depositStatus: 'PENDING',
    overallStatus: 'PRE_BOOKED',
    generalStatus: 'PRE_SCHEDULED',
    pixKey: STUDIO_OFFICIAL_PIX_KEY,
    replyMessage,
  };
}

export interface ReschedulePolicyParams {
  appointmentTime: Date | string;
  requestTime?: Date | string;
  isRegularCustomer?: boolean;
  customerName?: string;
  newDateFormatted?: string;
  depositDeadlineFormatted?: string;
  feeAmount?: number;
}

export interface ReschedulePolicyResult {
  chargeFee: boolean;
  requiredFeeAmount: number;
  hoursNotice: number;
  pixKey: string | null;
  clientNotice: string;
}

/**
 * Avalia a política de remarcação de horários (Regra das 24 horas):
 * - >= 24h de antecedência: Sem cobrança de taxa adicional
 * - < 24h de antecedência: Perde isenção e exige taxa de reserva de R$ 20,00 (Chave PIX: 21960003154)
 */
export function checkReschedulePolicy(params: ReschedulePolicyParams): ReschedulePolicyResult {
  const aptDate = params.appointmentTime instanceof Date ? params.appointmentTime : new Date(params.appointmentTime);
  const reqDate = params.requestTime
    ? params.requestTime instanceof Date
      ? params.requestTime
      : new Date(params.requestTime)
    : new Date();

  const diffMs = aptDate.getTime() - reqDate.getTime();
  const hoursNotice = diffMs / (1000 * 60 * 60);
  const customerName = params.customerName || 'Cliente';

  if (hoursNotice >= 24) {
    return {
      chargeFee: false,
      requiredFeeAmount: 0,
      hoursNotice: Math.round(hoursNotice),
      pixKey: null,
      clientNotice: buildRescheduleWithin24hMessage({ clientName: customerName }),
    };
  }

  const requiredFeeAmount = params.feeAmount !== undefined ? Number(params.feeAmount) : 20.00;
  const clientNotice = getLateRescheduleDepositMessage({
    customerName,
    newDateFormatted: params.newDateFormatted || 'nova data escolhida',
    depositAmount: requiredFeeAmount,
    depositDeadlineFormatted: params.depositDeadlineFormatted || '2 horas',
  });

  return {
    chargeFee: true,
    requiredFeeAmount,
    hoursNotice: Math.round(hoursNotice),
    pixKey: STUDIO_OFFICIAL_PIX_KEY,
    clientNotice,
  };
}

export interface ClientFlowServices {
  aiService?: AIService;
  sessionManager?: SessionManager;
  handoverSessions?: Set<string>;
}

let defaultServices: ClientFlowServices | null = null;

export const globalHandoverSessions = new Set<string>();

/**
 * Ativa o modo de atendimento direto com a Janaína para um número,
 * garantindo silêncio absoluto da assistente Alícia.
 */
export function markClientHandover(phone: string) {
  const clean = (phone || '').replace(/\D/g, '');
  if (clean) {
    globalHandoverSessions.add(clean);
    if (defaultServices?.handoverSessions) {
      defaultServices.handoverSessions.add(clean);
    }
  }
}

export function isClientInHandover(phone: string): boolean {
  const clean = (phone || '').replace(/\D/g, '');
  return clean
    ? globalHandoverSessions.has(clean) || Boolean(defaultServices?.handoverSessions?.has(clean))
    : false;
}

export function setClientFlowServices(services: ClientFlowServices) {
  defaultServices = services;
}

function normalizeMessageText(str: string): string {
  return (str || '')
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .trim();
}

/**
 * Ponto de entrada do fluxo da cliente no WhatsApp.
 * REGRA CENTRAL DO STUDIO JF:
 * - A Alícia NÃO dispara vendas, listas ou negociações de serviços automáticas.
 * - O papel da Alícia é apenas enviar lembretes de atendimento.
 * - Quando a cliente responde (sim, não, 1, 2 ou qualquer mensagem), a Alícia:
 *   1. Identifica a resposta (confirmação ou remarcação).
 *   2. Encaminha IMEDIATAMENTE a resposta integral para a Janaína no WhatsApp.
 *   3. Envia uma resposta amigável e pontual para a cliente.
 *   4. Ativa o transbordo para a Janaína assumir a conversa sem novas interrupções de bot.
 */
export async function handleClientFlow(
  whatsappClient: WhatsAppClientLike,
  clientPhone: string,
  messageBody: string,
  services?: ClientFlowServices
): Promise<{ status: string; reply: string; isTimeoutReset: boolean; isHandoverTriggered: boolean }> {
  const activeServices = services || defaultServices;
  const cleanPhone = clientPhone.replace(/\D/g, '');
  const ownerPhone = SALON_CONFIG.ownerPhone || '5521993826303';

  // 1. Se a cliente já estiver em conversa humana com a Janaína, repassa a mensagem em silêncio
  if (isClientInHandover(cleanPhone)) {
    console.log(`⏸️ [HANDOVER ATIVO] Janaína está conversando com ${cleanPhone}. Encaminhando mensagem em silêncio.`);
    if (ownerPhone && whatsappClient) {
      await sendHumanizedMessage(
        whatsappClient,
        ownerPhone,
        `💬 *Mensagem da Cliente (${cleanPhone}):*\n"${messageBody}"`,
        1000
      );
    }
    return {
      status: 'handover_active',
      reply: '',
      isTimeoutReset: false,
      isHandoverTriggered: true,
    };
  }

  // 2. Consulta se existe agendamento ativo e futuro ou de hoje para a cliente
  const tz = SALON_CONFIG.timezone || 'America/Sao_Paulo';
  const now = DateTime.now().setZone(tz);
  const todayStart = now.startOf('day').toJSDate();

  let upcomingAppointment: any = null;
  try {
    upcomingAppointment = await prisma.appointment.findFirst({
      where: {
        whatsappPhone: { contains: cleanPhone.slice(-8) },
        appointmentDate: { gte: todayStart },
        generalStatus: { not: 'CANCELLED' },
        service: { notIn: ['Cliente Cadastrada (Agenda do Telefone)', 'Cadastro de Contato', 'Importação de Contato'] },
      },
      orderBy: { appointmentDate: 'asc' },
    });

    if (upcomingAppointment && (upcomingAppointment.notes || '').includes('[Contato Importado]')) {
      upcomingAppointment = null;
    }
  } catch (err) {
    console.error('Erro ao consultar agendamento ativo da cliente:', err);
  }

  const clientName = upcomingAppointment?.clientName || 'Cliente';
  const norm = normalizeMessageText(messageBody);

  // 3. Classificação da Intenção da Cliente:
  // A: Confirmação ("1", "sim", "confirmo", "vou", "com certeza", "ok", "pode confirmar", "amanhã sim", etc.)
  const isConfirm =
    norm === '1' ||
    norm === 'sim' ||
    norm === 'sim!' ||
    norm === 'simm' ||
    norm === 'simmm' ||
    norm === 'confirmo' ||
    norm === 'confirmar' ||
    norm === 'confirmado' ||
    norm === 'confirmada' ||
    norm === 'vou' ||
    norm === 'vou sim' ||
    norm === 'com certeza' ||
    norm === 'ok' ||
    norm === 'certo' ||
    norm.startsWith('sim') ||
    norm.includes('pode confirmar') ||
    norm.includes('confirmo') ||
    norm.includes('amanha sim') ||
    norm.includes('amanhã sim') ||
    norm.includes('estarei ai') ||
    norm.includes('estarei aí');

  // B: Não comparecimento ou solicitação de remarcação ("2", "não", "nao", "remarcar", "cancelar", etc.)
  const isCancelOrReschedule =
    norm === '2' ||
    norm === 'nao' ||
    norm === 'não' ||
    norm === 'naoo' ||
    norm === 'nãoo' ||
    norm.startsWith('nao ') ||
    norm.startsWith('não ') ||
    norm.includes('remarcar') ||
    norm.includes('desmarcar') ||
    norm.includes('cancelar') ||
    norm.includes('nao vou') ||
    norm.includes('não vou') ||
    norm.includes('nao posso') ||
    norm.includes('não posso') ||
    norm.includes('imprevisto') ||
    norm.includes('mudar horario') ||
    norm.includes('mudar horário');

  // Ativa Handover imediatamente para que a Janaína assuma a conversa
  markClientHandover(cleanPhone);

  if (isConfirm) {
    if (upcomingAppointment) {
      try {
        await prisma.appointment.update({
          where: { id: upcomingAppointment.id },
          data: {
            confirmedAt: new Date(),
            confirmedBy: 'Cliente (WhatsApp)',
            generalStatus: 'CONFIRMED',
          },
        });
      } catch (e) {
        console.warn('Erro ao atualizar status de confirmação no banco:', e);
      }

      const aptDt = DateTime.fromJSDate(upcomingAppointment.appointmentDate, { zone: tz }).setLocale('pt-BR');
      const dateFormatted = aptDt.toFormat('dd/MM (cccc)');
      const timeFormatted = aptDt.toFormat('HH:mm');

      // 1. Encaminha para a Janaína
      const forwardToOwner =
        `✅ *Confirmação de Atendimento Recebida!*\n\n` +
        `👤 *Cliente:* ${upcomingAppointment.clientName}\n` +
        `📱 *WhatsApp:* ${cleanPhone}\n` +
        `🗓️ *Atendimento:* ${dateFormatted} às *${timeFormatted}*\n` +
        `💅 *Procedimento:* ${upcomingAppointment.service}\n` +
        `💬 *Resposta:* "${messageBody}"`;
      await sendHumanizedMessage(whatsappClient, ownerPhone, forwardToOwner, 1000);

      // 2. Responde para a cliente com carinho e objetividade
      const clientReply = `Perfeito, *${upcomingAppointment.clientName}*! ✨ Sua presença está confirmada com a Janaína. Estamos te esperando com muito carinho! 💕`;
      await sendHumanizedMessage(whatsappClient, cleanPhone, clientReply, 2500);

      return {
        status: 'confirmed_forwarded',
        reply: clientReply,
        isTimeoutReset: false,
        isHandoverTriggered: true,
      };
    } else {
      const forwardToOwner =
        `✅ *Confirmação de Presença de Cliente:*\n\n` +
        `📱 *WhatsApp:* ${cleanPhone}\n` +
        `💬 *Resposta:* "${messageBody}"`;
      await sendHumanizedMessage(whatsappClient, ownerPhone, forwardToOwner, 1000);

      const clientReply = `Obrigada por confirmar! ✨ Já avisei a Janaína. Qualquer dúvida, ela falará com você por aqui! 💕`;
      await sendHumanizedMessage(whatsappClient, cleanPhone, clientReply, 2500);

      return {
        status: 'confirmed_forwarded',
        reply: clientReply,
        isTimeoutReset: false,
        isHandoverTriggered: true,
      };
    }
  }

  if (isCancelOrReschedule) {
    if (upcomingAppointment) {
      const aptDt = DateTime.fromJSDate(upcomingAppointment.appointmentDate, { zone: tz }).setLocale('pt-BR');
      const dateFormatted = aptDt.toFormat('dd/MM (cccc)');
      const timeFormatted = aptDt.toFormat('HH:mm');

      // 1. Encaminha para a Janaína
      const forwardToOwner =
        `⚠️ *Aviso de Cliente — Remarcação / Não Comparecimento:*\n\n` +
        `👤 *Cliente:* ${upcomingAppointment.clientName}\n` +
        `📱 *WhatsApp:* ${cleanPhone}\n` +
        `🗓️ *Atendimento Agendado:* ${dateFormatted} às *${timeFormatted}*\n` +
        `💅 *Procedimento:* ${upcomingAppointment.service}\n` +
        `💬 *Mensagem da Cliente:* "${messageBody}"`;
      await sendHumanizedMessage(whatsappClient, ownerPhone, forwardToOwner, 1000);

      // 2. Responde para a cliente
      const clientReply = `Recebido, *${upcomingAppointment.clientName}*! Já avisei a Janaína sobre sua mensagem e ela entrará em contato com você por aqui em breve para alinhar. 💕`;
      await sendHumanizedMessage(whatsappClient, cleanPhone, clientReply, 2500);

      return {
        status: 'reschedule_forwarded',
        reply: clientReply,
        isTimeoutReset: false,
        isHandoverTriggered: true,
      };
    } else {
      const forwardToOwner =
        `⚠️ *Mensagem de Cliente (Remarcação / Aviso):*\n\n` +
        `📱 *WhatsApp:* ${cleanPhone}\n` +
        `💬 *Mensagem:* "${messageBody}"`;
      await sendHumanizedMessage(whatsappClient, ownerPhone, forwardToOwner, 1000);

      const clientReply = `Recebido! Já avisei a Janaína sobre sua mensagem e ela falará com você por aqui em breve. 💕`;
      await sendHumanizedMessage(whatsappClient, cleanPhone, clientReply, 2500);

      return {
        status: 'reschedule_forwarded',
        reply: clientReply,
        isTimeoutReset: false,
        isHandoverTriggered: true,
      };
    }
  }

  // C: Qualquer outra mensagem enviada pela cliente (dúvida, cumprimento, etc.)
  const forwardToOwner =
    `📩 *Nova Mensagem de Cliente no WhatsApp:*\n\n` +
    `👤 *Contato:* ${clientName}\n` +
    `📱 *WhatsApp:* ${cleanPhone}\n` +
    `💬 *Mensagem:* "${messageBody}"`;
  await sendHumanizedMessage(whatsappClient, ownerPhone, forwardToOwner, 1000);

  const clientReply = `Olá, *${clientName}*! ✨ Recebi sua mensagem e já encaminhei diretamente para a Janaína. Como ela atende com horário marcado, ela vai te responder por aqui assim que terminar o atendimento! 💕`;
  await sendHumanizedMessage(whatsappClient, cleanPhone, clientReply, 2500);

  return {
    status: 'message_forwarded',
    reply: clientReply,
    isTimeoutReset: false,
    isHandoverTriggered: true,
  };
}

export default {
  handleClientFlow,
  setClientFlowServices,
  markClientHandover,
  isClientInHandover,
  globalHandoverSessions,
  processClientBookingRules,
  checkReschedulePolicy,
};
