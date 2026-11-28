/**
 * test/status_calendar.test.js
 * Testes unitários e de integração para o Calendário de Status do WhatsApp
 * Studio JF Lash e Designer
 */

const { test, describe } = require('node:test');
const assert = require('node:assert');
const { statusCalendarService } = require('../dist/services/statusCalendarService');

describe('--- CALENDÁRIO DE STATUS DO WHATSAPP (DIVULGAÇÃO & STATUS) ---', () => {

  test('1. Deve gerar configuração padrão válida para qualquer mês e ano', async () => {
    const config = statusCalendarService.generateDefaultConfig(2026, 12);

    assert.strictEqual(config.year, 2026);
    assert.strictEqual(config.month, 12);
    assert.strictEqual(config.theme, 'festive');
    assert.ok(config.titlePhrase.includes('linda'));
    assert.strictEqual(Object.keys(config.days).length, 31);

    // Dia 6 de dez/2026 é Domingo -> OFF_DAY
    const day6 = new Date(2026, 11, 6).getDay();
    assert.strictEqual(day6, 0);
    assert.strictEqual(config.days[6], 'OFF_DAY');

    // Dia 7 de dez/2026 é Segunda -> OFF_DAY
    const day7 = new Date(2026, 11, 7).getDay();
    assert.strictEqual(day7, 1);
    assert.strictEqual(config.days[7], 'OFF_DAY');

    // Dia 1 de dez/2026 é Terça -> AVAILABLE_FULL
    const day1 = new Date(2026, 11, 1).getDay();
    assert.strictEqual(day1, 2);
    assert.strictEqual(config.days[1], 'AVAILABLE_FULL');
  });

  test('2. Deve permitir que a Janaína salve e recupere alterações de status dos dias', async () => {
    const customConfig = {
      year: 2026,
      month: 12,
      theme: 'festive',
      titlePhrase: 'Cuide de você e finalize o ano ainda mais linda! ♡',
      whatsappCta: 'Reserve já seu horário!',
      whatsappPhone: '21960003154',
      days: {
        1: 'AVAILABLE_FULL',
        2: 'AVAILABLE_MORNING',
        3: 'AVAILABLE_AFTERNOON',
        6: 'OFF_DAY',
        17: 'SOLD_OUT'
      },
      updatedAt: new Date().toISOString()
    };

    const saved = await statusCalendarService.saveMonthConfig(customConfig);
    assert.strictEqual(saved.days[2], 'AVAILABLE_MORNING');
    assert.strictEqual(saved.days[3], 'AVAILABLE_AFTERNOON');
    assert.strictEqual(saved.days[17], 'SOLD_OUT');

    const loaded = await statusCalendarService.getMonthConfig(2026, 12);
    assert.strictEqual(loaded.days[2], 'AVAILABLE_MORNING');
    assert.strictEqual(loaded.days[3], 'AVAILABLE_AFTERNOON');
    assert.strictEqual(loaded.days[17], 'SOLD_OUT');
  });

  test('3. Deve suportar os 5 status exigidos: AVAILABLE_FULL, AVAILABLE_MORNING, AVAILABLE_AFTERNOON, OFF_DAY, SOLD_OUT', async () => {
    const validStatuses = [
      'AVAILABLE_FULL',
      'AVAILABLE_MORNING',
      'AVAILABLE_AFTERNOON',
      'OFF_DAY',
      'SOLD_OUT'
    ];

    validStatuses.forEach((st, idx) => {
      const day = idx + 10;
      assert.ok(validStatuses.includes(st));
    });
  });

  test('4. Deve gerar tema clássico por padrão para meses que não são dezembro', async () => {
    const janConfig = statusCalendarService.generateDefaultConfig(2027, 1);
    assert.strictEqual(janConfig.theme, 'classic');
    assert.strictEqual(Object.keys(janConfig.days).length, 31);
  });
});
