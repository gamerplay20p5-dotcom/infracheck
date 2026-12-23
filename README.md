# InfraCheck

> **Proprietary software — all rights reserved.** Use requires a license bought from the owner: erickfelipedesouzasantana@gmail.com
> **Software proprietário — todos os direitos reservados.** O uso exige licença comprada do próprio dono.
>
> [License](LICENSE.md) · [Licença (PT-BR)](LICENCA.pt-BR.md) · [Commercial / Comercial](COMMERCIAL.md) · [Third-party notices](THIRD_PARTY_NOTICES.md)
>
> The instructions below are for licensed users. / As instruções abaixo valem para quem tem licença.

Confronta o que um equipamento de saúde **exige** para ser instalado com o que a sala de destino **oferece**, antes de a instituição comprometer recursos na compra. Esta primeira versão cobre **autoclaves** e **analisadores de laboratório**.

O InfraCheck é uma ferramenta de apoio à decisão. Não emite laudo, não certifica, não autoriza funcionamento nem decide compra. Requisitos críticos e adequações precisam ser validados por profissionais habilitados, pelo fabricante e pelas autoridades competentes. As listas de itens verificados e as regras **ainda não foram validadas por especialistas em engenharia clínica**.

## Requisitos

- Node.js 22.13 ou superior (desenvolvido e testado com 24.13)
- npm

Não é preciso instalar banco de dados: sem `DATABASE_URL`, o sistema usa um Postgres embutido (PGlite) gravado em `./data`.

## Instalar e executar

Todos os comandos são executados na pasta do projeto.

```bash
npm ci
npm run build
npm start
```

Abra <http://127.0.0.1:3000> e cadastre a instituição. Quem faz o cadastro vira administrador.

### Demonstração com dados fictícios

Com o servidor **parado**:

```bash
npm run seed:demo
```

O comando cria uma instituição de demonstração (equipamento, manual, sala e medições inventados) e mostra o e-mail e a senha gerados. Recusa-se a rodar com `NODE_ENV=production`.

### Desenvolvimento

```bash
npm run dev
```

A interface fica em <http://localhost:5173> e encaminha `/api` para o servidor na porta 3000. Se mudar a porta, defina `PORT` como variável de ambiente do terminal, e não apenas no `.env`.

## Fluxo de uso

1. Em **Configurações**, informe o registro profissional. Sem ele não é possível verificar medições, aprovar requisitos nem emitir parecer.
2. Em **Ambientes**, cadastre unidade, prédio, andar, setor e sala.
3. Em **Equipamentos**, cadastre família, fabricante, modelo e configuração.
4. Envie o manual ou a proposta (até 20 MB e 600 páginas) e extraia os requisitos de PDF ou TXT, ou registre-os à mão. Imagens servem apenas como apoio visual.
5. Revise cada requisito contra o documento original. Só requisitos aprovados entram no confronto.
6. Na sala, registre medições e observações, pelo computador ou celular, e verifique-as.
7. Em **Aquisições**, crie o processo e execute a avaliação.
8. Trate as pendências, registre o parecer e gere o relatório técnico ou administrativo em PDF.

### Como o confronto decide

O cálculo é feito por regras determinísticas, sem IA. Cada item recebe um estado:

| Estado | Quando |
|---|---|
| Consistente nas evidências revisadas | Requisito aprovado e condição verificada da sala o atende |
| Divergência | A condição verificada não atende ao requisito |
| Desconhecido | Falta requisito, medição, verificação ou a condição não se confirma |
| Informação conflitante | Fontes ou registros se contradizem |
| Evidência vencida | A validade do requisito ou da observação passou |
| Não aplicável | Marcado por profissional, com justificativa |

Item sem informação **nunca** conta como compatível. Fotografia não serve de evidência. O sistema não converte kW em kVA nem pressão manométrica em absoluta.

O avanço para ordem de fornecimento, recebimento, instalação ou conclusão fica bloqueado enquanto houver item impeditivo (criticidade crítica ou ainda a definir), pendência impeditiva ou falta de parecer favorável. Administrador ou engenharia podem registrar uma exceção justificada, que aparece no painel e nos relatórios.

## Configuração

Copie `.env.example` para `.env`.

| Variável | Padrão | Uso |
|---|---|---|
| `PORT` | `3000` | Porta HTTP |
| `HOST` | `127.0.0.1` | `0.0.0.0` aceita conexões da rede |
| `DATA_DIR` | `./data` | Banco embutido e arquivos originais |
| `DATABASE_URL` | vazio | PostgreSQL externo |
| `NODE_ENV` | vazio | `production` ativa cookies `Secure` |
| `COOKIE_SECURE` | conforme `NODE_ENV` | Força ou desativa cookies `Secure` |
| `TRUST_PROXY` | `false` | `true` atrás de proxy reverso (usa `X-Forwarded-For`) |
| `ALLOW_SIGNUP` | `true` | `false` impede o cadastro de novas instituições |
| Provedores de IA e OCR | vazio | Ver as seções abaixo e `.env.example` |

### Uso em celular ou tablet

Defina `HOST=0.0.0.0` e acesse `http://IP-DO-COMPUTADOR:3000` na mesma rede. Sem HTTPS, senhas trafegam em texto aberto: use assim apenas em teste, com dados fictícios. Não há modo offline.

### Extração com IA (opcional)

Sem IA, há a extração local por padrões (cobre só frases diretas) e o registro manual. É possível configurar um ou mais provedores; **o administrador escolhe qual usar**, por instituição, em **Configurações**. Nada é enviado antes dessa escolha, e o sistema nunca troca de provedor sozinho quando há falha.

| Provedor | Variáveis | O que é enviado |
|---|---|---|
| Anthropic | credencial (abaixo); `ANTHROPIC_MODEL` opcional | O PDF inteiro |
| OpenAI | `OPENAI_API_KEY`, `OPENAI_MODEL` | O PDF inteiro |
| Google Gemini | `GEMINI_API_KEY`, `GEMINI_MODEL` | O PDF inteiro |
| Modelo próprio | `LOCAL_AI_BASE_URL`, `LOCAL_AI_MODEL`, `LOCAL_AI_API_KEY` se houver | Só o texto, em blocos de páginas |

Para a Anthropic:

```bash
ant auth login   # or set ANTHROPIC_API_KEY, ant CLI: https://platform.claude.com/docs/en/cli-sdks-libraries/cli/quickstart
```

O servidor só ativa a Anthropic se encontrar `ANTHROPIC_API_KEY`, `ANTHROPIC_AUTH_TOKEN` ou `ANTHROPIC_PROFILE`; depois de `ant auth login`, defina `ANTHROPIC_PROFILE` no `.env` (normalmente `default`).

O modelo próprio usa `/v1/chat/completions` (Ollama, vLLM, LM Studio e compatíveis). Ajuste `LOCAL_AI_CHUNK_CHARS` (padrão 12000) ao contexto do modelo. Ele só é realmente interno se o endereço apontar para a sua rede.

Antes de ativar um provedor externo:

- Não envie documentos com dados pessoais ou de pacientes, nem material cuja licença proíba isso.
- Confira retenção de dados e contrato de cada provedor. O Claude Opus 5.6 exige retenção de 30 dias. Para a OpenAI, o pedido vai com `store: false`.
- Na Anthropic, o fallback está ligado: se o modelo recusar um pedido, outro modelo Claude pode atendê-lo.

**As integrações com OpenAI, Gemini e modelo próprio foram testadas apenas contra servidores falsos.** Faça um teste com um documento não sigiloso antes de usar. O mesmo vale para a Anthropic.

O que a IA devolve são apenas **candidatos**. O sistema procura o trecho citado na página, sinaliza o que não confere, e um profissional precisa revisar cada item.

### OCR

PDFs digitalizados e imagens podem ser lidos pelo botão **Ler com OCR**. O padrão é o Tesseract em português, executado no próprio servidor, sem enviar nada para fora (até 100 páginas, um documento por vez em cada instituição). Para um modelo especializado em documentos, defina `OCR_ENGINE=http` e `OCR_URL`: o serviço, na sua máquina ou rede interna, recebe o arquivo no corpo do POST e responde `{"pages": ["texto da página 1", "..."]}`. Nenhum serviço desse tipo vem integrado.

O OCR pode trocar números. Por isso, um requisito vindo de texto lido por OCR nunca conta como conferido: a aprovação exige conferência no documento original.

## Produção

- Coloque o sistema atrás de um proxy reverso com HTTPS e defina `NODE_ENV=production` e `TRUST_PROXY=true`.
- Defina `NODE_ENV=production` no `.env` ou só na hora de iniciar. Se a variável já estiver no terminal, `npm ci` não instala as ferramentas de compilação; nesse caso use `npm ci --include=dev`.
- Defina `ALLOW_SIGNUP=false` depois de criar as instituições.
- Os convites e as redefinições de senha são links de uso único que o administrador entrega à pessoa. O sistema não envia e-mail.
- Execute **uma única instância**: o limite de tentativas de login e os trabalhos de extração ficam em memória.

### PostgreSQL

Defina `DATABASE_URL`. As migrações rodam na inicialização. O usuário da conexão deve ser dono do banco e ter `CREATEROLE`, para criar o papel `infracheck_app`; não precisa ser superusuário. A aplicação foi verificada com PostgreSQL 19; outras versões não foram testadas. `npm test` usa sempre o PGlite.

## Backup e restauração

Com o banco embutido, pare o servidor e execute:

```bash
npm run backup
```

A cópia vai para `backups/<data-hora>/` (banco e arquivos originais). Para restaurar, aponte `DATA_DIR` para uma pasta **sem banco** e execute:

```bash
npm run backup -- restaurar backups/<data-hora>
```

Os backups **não são criptografados**: proteja a pasta e mantenha uma cópia fora do servidor.

Com PostgreSQL, use `pg_dump` e copie `DATA_DIR/files`.

## Segurança e LGPD

- Isolamento entre instituições por Row-Level Security no banco, além dos filtros da aplicação.
- Perfis de acesso: administrador, gestor, engenharia, vistoriador, compras e leitura.
- Senhas com scrypt, sessão em cookie `httpOnly`, proteção CSRF e política de conteúdo restritiva.
- Trilha de auditoria, avaliações, pareceres e histórico de etapas não podem ser alterados pela aplicação.
- O administrador pode exportar os dados da instituição em JSON.

O sistema não foi desenhado para dados de pacientes: não os cadastre. Trata dados de usuários (nome, e-mail, registro profissional). Criptografia em repouso, política de retenção, base legal e atendimento a titulares ficam a cargo de quem opera.

## Testes

```bash
npm run typecheck
npm test
```

Para o teste de ponta a ponta (computador e celular), compile antes:

```bash
npx playwright install chromium
npm run build
npm run e2e
```

Os testes usam documentos e medições fictícios. Os provedores de IA são testados contra servidores falsos locais, **não** contra as APIs reais.

## O que ainda não existe

- **Leitura automática das condições da sala.** A extração (com ou sem IA) só levanta as exigências do equipamento, a partir de manuais, propostas e outros textos ligados ao modelo. Plantas, documentos de engenharia, laudos e fotos ficam guardados como evidência; as medidas e condições do ambiente são registradas e verificadas por pessoas.
- Cobrança e assinaturas, login único (SSO), segundo fator (MFA), envio de e-mail.
- Integração ao vivo com CNES, PNCP, SIGEM, RENEM, SOMASUS, Compras.gov.br ou Anvisa. A tela **Referências** é uma lista de fontes localizadas, não verificadas.
- Leitura de CAD e DOCX, BIM; integração pronta com serviços comerciais de leitura de documentos.
- Regras para tomografia, ressonância, hemodiálise e outras famílias.
- Armazenamento de objetos, fila de tarefas e limite de requisições distribuídos.
- Validação do número de registro profissional informado.
- Teste de carga e auditoria de acessibilidade.

## Organização do código

| Pasta | Conteúdo |
|---|---|
| `src/shared` | Catálogo de atributos, listas por família, unidades e rótulos |
| `src/engine` | Motor de regras, puro e sem banco |
| `src/server` | API, autenticação, banco, extração e relatórios |
| `src/web` | Interface React |
| `tests`, `e2e` | Testes |
| `seed` | Catálogo de referências da pesquisa |

Para incluir uma família de equipamento, valide antes a lista de verificação com especialistas. Depois acrescente a família, os atributos e a lista em [src/shared/catalog.ts](src/shared/catalog.ts), e crie uma migração em [src/server/db/migrations.ts](src/server/db/migrations.ts) para ampliar a restrição da coluna `family`. Os documentos de pesquisa que fundamentam o projeto não fazem parte deste repositório.
