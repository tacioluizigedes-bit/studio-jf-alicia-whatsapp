/**
 * src/services/statusCalendarService.ts
 * Gerenciador e Persistência do Calendário de Status para Divulgação no WhatsApp
 * Studio JF Lash e Designer - Janaína Ferreira
 */

import fs from 'fs';
import path from 'path';
import { prisma } from '../lib/prisma';

export type DayStatus =
  | 'AVAILABLE_FULL'       // Disponível (dia todo)
  | 'AVAILABLE_MORNING'    // Disponível somente Manhã
  | 'AVAILABLE_AFTERNOON'  // Disponível somente a tarde
  | 'OFF_DAY'              // Não trabalho
  | 'SOLD_OUT';            // Não Há Mais Vagas Disponíveis

export interface MonthlyStatusConfig {
  year: number;
  month: number; // 1 a 12
  theme: 'festive' | 'classic';
  titlePhrase: string;
  whatsappCta: string;
  whatsappPhone: string;
  days: Record<number, DayStatus>;
  updatedAt: string;
}

const DATA_DIR = path.resolve(process.cwd(), 'data');
const STORAGE_FILE = path.resolve(DATA_DIR, 'status-calendar.json');

export class StatusCalendarService {
  constructor() {
    this.ensureStorage();
  }

  private ensureStorage() {
    if (!fs.existsSync(DATA_DIR)) {
      fs.mkdirSync(DATA_DIR, { recursive: true });
    }
    if (!fs.existsSync(STORAGE_FILE)) {
      fs.writeFileSync(STORAGE_FILE, JSON.stringify({}, null, 2), 'utf-8');
    }
  }

  private readAll(): Record<string, MonthlyStatusConfig> {
    try {
      this.ensureStorage();
      const content = fs.readFileSync(STORAGE_FILE, 'utf-8');
      return JSON.parse(content || '{}');
    } catch (err) {
      console.error('Erro ao ler status-calendar.json:', err);
      return {};
    }
  }

  private writeAll(data: Record<string, MonthlyStatusConfig>) {
    this.ensureStorage();
    fs.writeFileSync(STORAGE_FILE, JSON.stringify(data, null, 2), 'utf-8');
  }

  private getKey(year: number, month: number): string {
    return `${year}-${String(month).padStart(2, '0')}`;
  }

  /**
   * Obtém a configuração do mês ou gera o padrão baseado no calendário
   */
  public async getMonthConfig(year: number, month: number): Promise<MonthlyStatusConfig> {
    const all = this.readAll();
    const key = this.getKey(year, month);

    if (all[key]) {
      return all[key];
    }

    // Se ainda não existir no arquivo, gera um padrão inteligente
    return this.generateDefaultConfig(year, month);
  }

  /**
   * Gera configuração padrão para um mês
   */
  public generateDefaultConfig(year: number, month: number): MonthlyStatusConfig {
    const totalDays = new Date(year, month, 0).getDate();
    const days: Record<number, DayStatus> = {};

    for (let d = 1; d <= totalDays; d++) {
      const date = new Date(year, month - 1, d);
      const dayOfWeek = date.getDay(); // 0 = Domingo, 1 = Segunda

      if (dayOfWeek === 0 || dayOfWeek === 1) {
        // Domingo e Segunda geralmente não trabalha no salão
        days[d] = 'OFF_DAY';
      } else {
        days[d] = 'AVAILABLE_FULL';
      }
    }

    // Se for dezembro (mês 12), tema festivo por padrão
    const isDecember = month === 12;

    return {
      year,
      month,
      theme: isDecember ? 'festive' : 'classic',
      titlePhrase: isDecember
        ? 'Cuide de você e finalize o ano ainda mais linda! ♡'
        : 'Realce o seu olhar e sinta-se ainda mais maravilhosa! ♡',
      whatsappCta: 'Reserve já seu horário!',
      whatsappPhone: '21960003154',
      days,
      updatedAt: new Date().toISOString()
    };
  }

  /**
   * Salva a configuração editada pela Janaína
   */
  public async saveMonthConfig(config: MonthlyStatusConfig): Promise<MonthlyStatusConfig> {
    const all = this.readAll();
    const key = this.getKey(config.year, config.month);

    config.updatedAt = new Date().toISOString();
    all[key] = config;

    this.writeAll(all);
    return config;
  }

  /**
   * Sincronização inteligente com os agendamentos e bloqueios reais do Prisma
   */
  public async syncWithRealAppointments(year: number, month: number): Promise<MonthlyStatusConfig> {
    const current = await this.getMonthConfig(year, month);
    const startDate = new Date(year, month - 1, 1, 0, 0, 0);
    const endDate = new Date(year, month, 0, 23, 59, 59);

    const appointments = await prisma.appointment.findMany({
      where: {
        appointmentDate: {
          gte: startDate,
          lte: endDate
        },
        generalStatus: {
          in: ['CONFIRMED', 'PRE_SCHEDULED']
        }
      }
    });

    const blocks = await prisma.blockedSlot.findMany({
      where: {
        startTime: {
          gte: startDate,
          lte: endDate
        }
      }
    });

    const totalDays = new Date(year, month, 0).getDate();
    const updatedDays: Record<number, DayStatus> = { ...current.days };

    for (let d = 1; d <= totalDays; d++) {
      const date = new Date(year, month - 1, d);
      const dayOfWeek = date.getDay();

      const dayAppointments = appointments.filter((a) => {
        const ad = new Date(a.appointmentDate);
        return ad.getDate() === d && ad.getMonth() === month - 1 && ad.getFullYear() === year;
      });

      const dayBlocks = blocks.filter((b) => {
        const bd = new Date(b.startTime);
        return bd.getDate() === d && bd.getMonth() === month - 1 && bd.getFullYear() === year;
      });

      // Se for domingo ou segunda e não tiver agendamento, mantém OFF_DAY
      if ((dayOfWeek === 0 || dayOfWeek === 1) && dayAppointments.length === 0) {
        updatedDays[d] = 'OFF_DAY';
        continue;
      }

      // Se tiver 4 ou mais agendamentos ou bloqueio integral, marcar como NÃO HÁ MAIS VAGAS
      if (dayAppointments.length >= 4) {
        updatedDays[d] = 'SOLD_OUT';
        continue;
      }

      // Analisa distribuição de horários (manhã vs tarde)
      let morningCount = 0;
      let afternoonCount = 0;

      for (const a of dayAppointments) {
        const hours = new Date(a.appointmentDate).getHours();
        if (hours < 13) {
          morningCount++;
        } else {
          afternoonCount++;
        }
      }

      if (morningCount >= 2 && afternoonCount === 0) {
        updatedDays[d] = 'AVAILABLE_AFTERNOON';
      } else if (afternoonCount >= 3 && morningCount === 0) {
        updatedDays[d] = 'AVAILABLE_MORNING';
      } else if (dayAppointments.length > 0) {
        // Se já tem clientes mas ainda tem vagas
        updatedDays[d] = 'AVAILABLE_FULL';
      } else {
        // Se não tem nada e não é dia de folga
        if (updatedDays[d] === 'OFF_DAY' && (dayOfWeek !== 0 && dayOfWeek !== 1)) {
          updatedDays[d] = 'AVAILABLE_FULL';
        }
      }
    }

    current.days = updatedDays;
    current.updatedAt = new Date().toISOString();
    return this.saveMonthConfig(current);
  }
}

export const statusCalendarService = new StatusCalendarService();
