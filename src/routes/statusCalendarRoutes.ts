/**
 * src/routes/statusCalendarRoutes.ts
 * Rotas de API para o Calendário de Status do WhatsApp
 * Studio JF Lash e Designer
 */

import { Router, Request, Response } from 'express';
import { statusCalendarService } from '../services/statusCalendarService';

export const statusCalendarRouter = Router();

/**
 * GET /api/status-calendar?year=YYYY&month=M
 * Retorna os dados do calendário do mês especificado
 */
statusCalendarRouter.get('/', async (req: Request, res: Response) => {
  try {
    const now = new Date();
    const year = parseInt(req.query.year as string, 10) || now.getFullYear();
    const month = parseInt(req.query.month as string, 10) || (now.getMonth() + 1);

    const config = await statusCalendarService.getMonthConfig(year, month);
    return res.json({ success: true, data: config });
  } catch (error: any) {
    console.error('Erro ao obter calendário de status:', error);
    return res.status(500).json({ success: false, error: error?.message || 'Erro ao carregar calendário' });
  }
});

/**
 * POST /api/status-calendar
 * Salva as alterações feitas pela Janaína no calendário
 */
statusCalendarRouter.post('/', async (req: Request, res: Response) => {
  try {
    const config = req.body;
    if (!config || !config.year || !config.month || !config.days) {
      return res.status(400).json({ success: false, error: 'Dados do calendário inválidos' });
    }

    const saved = await statusCalendarService.saveMonthConfig(config);
    return res.json({ success: true, data: saved });
  } catch (error: any) {
    console.error('Erro ao salvar calendário de status:', error);
    return res.status(500).json({ success: false, error: error?.message || 'Erro ao salvar calendário' });
  }
});

/**
 * POST /api/status-calendar/sync
 * Sincroniza automaticamente com os agendamentos reais do salão no banco de dados
 */
statusCalendarRouter.post('/sync', async (req: Request, res: Response) => {
  try {
    const { year, month } = req.body;
    if (!year || !month) {
      return res.status(400).json({ success: false, error: 'Ano e mês são obrigatórios para sincronizar' });
    }

    const synced = await statusCalendarService.syncWithRealAppointments(Number(year), Number(month));
    return res.json({ success: true, data: synced });
  } catch (error: any) {
    console.error('Erro ao sincronizar com agendamentos reais:', error);
    return res.status(500).json({ success: false, error: error?.message || 'Erro na sincronização' });
  }
});
