import fs from 'node:fs';
import { expect, test, type Page } from '@playwright/test';
import { makePdf } from '../tests/helpers.js';

const shots = process.env.E2E_SHOTS;

test('do cadastro ao relatório', async ({ page }, info) => {
  const problems: string[] = [];
  page.on('pageerror', (e) => problems.push(e.message));
  page.on('console', (m) => { if (m.type() === 'error' && !/status of (401|409)/.test(m.text())) problems.push(m.text()); });
  const snap = async (name: string) => {
    // Nenhuma tela pode rolar na horizontal.
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
    expect(overflow, `rolagem horizontal em ${name}`).toBeLessThanOrEqual(1);
    if (shots) await page.screenshot({ path: `${shots}/${info.project.name}-${name}.png`, fullPage: true });
  };
  const dialog = () => page.getByRole('dialog');
  const nav = async (name: string) => {
    const menu = page.getByRole('navigation', { name: 'Principal' });
    const link = menu.getByRole('link', { name });
    if (!(await link.isVisible())) await menu.getByRole('button', { name: 'Mais' }).click();
    await link.click();
  };

  await page.goto('/');
  await snap('01-entrada');
  await page.getByRole('button', { name: 'Cadastrar instituição' }).click();
  await page.getByLabel('Nome da instituição').fill('Hospital de Teste');
  await page.getByLabel('Seu nome').fill('Ana Teste');
  await page.getByLabel('E-mail').fill(`e2e-${info.project.name}@teste.local`);
  await page.getByLabel('Senha').fill('senha-muito-segura');
  await page.getByRole('button', { name: 'Criar instituição' }).click();
  await expect(page.getByRole('heading', { name: 'Para começar' })).toBeVisible();

  await nav('Configurações');
  await page.getByLabel('Registro profissional').fill('CREA 000 (fictício)');
  await page.getByRole('button', { name: 'Salvar perfil' }).click();
  await expect(page.getByText('Perfil salvo.')).toBeVisible();

  await nav('Ambientes');
  await page.getByRole('button', { name: 'Nova unidade' }).click();
  await dialog().getByLabel('Nome').fill('Unidade Central');
  await dialog().getByRole('button', { name: 'Cadastrar' }).click();
  await page.getByRole('button', { name: 'Adicionar dentro de Unidade Central' }).click();
  await dialog().getByLabel('Tipo').selectOption('room');
  await dialog().getByLabel('Nome').fill('Sala CME 1');
  await dialog().getByRole('button', { name: 'Cadastrar' }).click();
  await expect(page.getByRole('link', { name: 'Sala CME 1' })).toBeVisible();

  await nav('Equipamentos');
  await page.getByRole('button', { name: 'Novo equipamento' }).click();
  await dialog().getByLabel('Fabricante').fill('Fictício');
  await dialog().getByLabel('Modelo').fill('AX-1');
  await dialog().getByRole('button', { name: 'Cadastrar equipamento' }).click();
  await expect(page.getByRole('heading', { name: 'Fictício AX-1' })).toBeVisible();

  await page.getByRole('button', { name: 'Enviar documento' }).click();
  await dialog().getByLabel('Arquivo').setInputFiles({ name: 'manual.pdf', mimeType: 'application/pdf', buffer: await makePdf([['Manual fictício de teste.', 'Alimentação elétrica: tensão de 380 V, trifásica.']]) });
  await dialog().getByLabel('Título').fill('Manual fictício AX-1');
  await dialog().getByRole('button', { name: 'Enviar documento' }).click();
  await page.getByRole('button', { name: 'Extrair localmente' }).click();
  await expect(page.getByText('2 candidato(s)')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Extrair com IA' })).toBeDisabled();

  const voltage = page.locator('[data-item="energia.tensao"]');
  await voltage.getByRole('button', { name: 'Revisar' }).click();
  await expect(dialog().getByText('Trecho localizado na página')).toBeVisible();
  await dialog().getByLabel('Criticidade').selectOption('critica');
  await snap('02-revisao');
  await dialog().getByRole('button', { name: 'Aprovar requisito' }).click();
  await expect(voltage.getByText('Revisado', { exact: true })).toBeVisible();
  await snap('03-equipamento');

  await nav('Ambientes');
  await page.getByRole('link', { name: 'Sala CME 1' }).click();
  await page.getByRole('button', { name: 'Registrar observação' }).click();
  await dialog().getByLabel('Valor encontrado').fill('220');
  await dialog().getByRole('button', { name: 'Salvar registro' }).click();
  await page.getByRole('button', { name: 'Confirmar verificação' }).click();
  await expect(page.getByText('Verificado por Ana Teste')).toBeVisible();
  await snap('04-sala');

  await nav('Aquisições');
  await page.getByRole('button', { name: 'Novo processo' }).click();
  await dialog().getByLabel('Título do processo').fill('Autoclave para a CME');
  await dialog().getByLabel('Preço unitário previsto (R$)').fill('250000');
  await dialog().getByRole('button', { name: 'Abrir processo' }).click();
  await page.getByRole('button', { name: 'Avaliar infraestrutura' }).first().click();

  const result = page.locator('article[data-item="energia.tensao"]');
  await expect(result.getByText('Divergência', { exact: true })).toBeVisible();
  await expect(result.getByText('380 V').first()).toBeVisible();
  await expect(result.getByText('220 V').first()).toBeVisible();
  await expect(result.getByText('página 1')).toBeVisible();
  await snap('05-confronto');

  await page.getByRole('button', { name: /^Pendências \(\d+\)/ }).click();
  const row = page.getByRole('row', { name: /Tensão de alimentação: divergência/ });
  await row.getByRole('button', { name: 'Atualizar' }).click();
  await dialog().getByLabel('Custo estimado (R$)').fill('18000');
  await dialog().getByLabel('Situação').selectOption('em_andamento');
  await dialog().getByRole('button', { name: 'Salvar pendência' }).click();
  await expect(row.getByText('R$ 18.000,00')).toBeVisible();
  await snap('06-pendencias');

  const download = page.waitForEvent('download');
  await page.getByRole('link', { name: 'Relatório técnico (PDF)' }).click();
  const file = await (await download).path();
  expect(fs.readFileSync(file).subarray(0, 5).toString()).toBe('%PDF-');
  if (shots) fs.copyFileSync(file, `${shots}/${info.project.name}-relatorio.pdf`);

  await page.getByRole('button', { name: 'Parecer e etapa' }).click();
  await page.getByRole('button', { name: 'Avançar para adequações' }).click();
  await expect(page.getByText('Ordem de fornecimento está bloqueada.')).toBeVisible();
  await snap('07-bloqueio');

  await nav('Painel');
  await expect(page.getByRole('heading', { name: 'Precisam de atenção' })).toBeVisible();
  await snap('08-painel');

  expect(problems).toEqual([]);
});
