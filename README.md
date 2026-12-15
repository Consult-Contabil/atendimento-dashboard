# ContábilPulse · Atendimento

Aplicativo desktop em **Tauri 2** para monitoramento operacional do atendimento WhatsApp via **Gestta / Onvio Messenger**, projetado para uso diário de gestão e exibição contínua em **Modo TV** no escritório.

---

## Funcionalidades

### Painel de Atendimento
- **Indicadores principais (4 KPIs):**
  - *Sem resposta agora* (total pendente, acima de 15 min e maior espera útil)
  - *Em atendimento ativo* (conversas com troca na última hora e consultores ativos)
  - *1ª resposta média (TME)* (meta de 10 min úteis, acompanhada de mediana e volume do dia)
  - *SLA cumprido hoje* (percentual e contagem de pedidos respondidos em até 15 min úteis)
- **Sinais operacionais:** conversas sem atendente, aguardando retorno do cliente, contatos fora do expediente e pendências sem início conhecido.
- **Conversas deixando de ser atendidas:** tabela ordenável por espera útil, alternância entre *Pendentes* e *Todas*, paginação e filtro clicável por assunto.
- **Divisão por setor:** filtros no topo abastecidos pelos cadastros de departamentos e usuários do Messenger (com *fallback* para o padrão `"Nome - Setor"` e `"Recepção"`).
- **Equipe e disponibilidade:** carga atual, conversas paradas (`> 15 min`), TME de hoje, barra de capacidade (`8` chats como referência padrão) e lista **Sem atendimento ou baixa carga** (`Livre` ou até `2` chats).
- **Assuntos do momento:** nuvem de temas clicável e ranking Top 5 (janela das últimas 4h com *fallback* para 24h), classificados localmente por palavras-chave contábeis.
- **Modo claro e noturno:** acompanha o tema do sistema na primeira abertura e salva a preferência do usuário.

### Modo TV
Acessível pelo menu lateral esquerdo (inspirado no Gestta App), pensado para exibição em tela cheia sem rolagem:

1. **01 · Visão Geral** — 4 KPIs ampliados, indicador circular do SLA e faixa de sinais operacionais.
2. **02 · Fila de Atenção** — até 7 pendências mais críticas ordenadas por espera útil (ou aviso *"Fila em dia"* quando zerada).
3. **03 · Equipe e Setores** — resumo por setor, consultores com maior carga e grade de disponíveis agora.
4. **04 · Assuntos do Momento** — nuvem de temas em destaque e ranking Top 5 com tendência.

**Controles e atalhos no Modo TV:**
- Seletor de setor, velocidade dos slides (`8s`, `12s`, `15s`, `20s`, `30s`), intervalo de atualização (`1min`, `2min`, `5min`), atualização manual, alternância de tema e relógio ao vivo.
- Teclado: `Espaço` (pausar/continuar), `←` / `→` (trocar slide), `F` (tela cheia) e `Esc` (voltar ao painel).

### Modo demonstração (navegador)
Abrir [index.html](index.html) diretamente no navegador carrega dados fictícios em memória (`assets/demo.js`) para validação visual sem depender de login no Onvio.

---

## Regras de cálculo, segurança e privacidade

- **Expediente útil:** segunda a sexta-feira, das `07:30` às `17:30` (`America/Sao_Paulo`).
- **Metas exibidas:** TME de **10 min** e SLA de **15 min úteis** por pedido.
- **Filtros de histórico e repasses:** mensagens internas (`internal_message: true`), apagadas (`REVOKED`), listas de transmissão (`BROADCAST_LIST`), robôs e encerramentos automáticos (`GESTTA_TASK_CLOSED`) são ignorados; a espera do cliente é preservada em transferências encadeadas (incluindo raiz `TRANSFER` vinda da triagem) e sinalizada com `Transf. sem resposta` enquanto o novo responsável não responder, mantendo o limite mínimo comprovado (`≥ X min`) quando o início exato estiver fora do recorte carregado.
- **Somente leitura no Messenger:** o backend Rust (`src-tauri/src/session.rs`) libera exclusivamente rotas `GET` de leitura (`/messenger-admin/auth/me`, `/messenger-admin/company/department`, `/messenger-admin/company/user`, `/attendance-core/conversation/attendance/all` e `/attendance-core/conversation/{id}/message`), sem abrir conversas nem marcar notificações como lidas.
- **Autenticação e cofre local:** login via janela Onvio com troca em 3 etapas (`Onvio UDS` → `Gestta Core` → `Gestta Messenger`) e armazenamento local protegido por **DPAPI do Windows** (`src-tauri/src/vault.rs`).
- **Privacidade no display:** o texto das mensagens é avaliado apenas em memória para classificar assuntos e nunca é exibido nem mantido no retrato da tela; telefones e credenciais também não são expostos.
- **CSP estrita:** `index.html` e o pacote empacotado operam sem scripts/estilos remotos ou inline (`style-src 'self'`).

---

### Serviço Web 24/7 em Docker (VPS — modo principal)
- **Container isolado (`Dockerfile` + `docker-compose.yml`):** servidor Node.js 22 sem dependências externas que consome diretamente o `/var/lib/dominio/shared/uds.token` já mantido na VPS pelo `dominio-collector` / `refresh-uds.sh` (montado por diretório em `/run/onvio:ro`, `APP_UID=999` / `APP_GID=999` por padrão e configurável via `.env`, sem alterar `dominio-data-platform` e sem publicar portas para a internet).
- **Coleta centralizada:** único loop periódico em memória (`2 min` em horário comercial `7h30–17h30` seg.–sex. e `15 min` fora do expediente, com *backoff* exponencial em `429`/`5xx` e recarga horária de departamentos/usuários).
- **Camada de proteção web (3 camadas):** Cloudflare Access na borda (`@consultcontabil.com`), verificação Access no túnel `cloudflared` (`--token-file`) e validação obrigatória de assinatura RS256 do JWT `Cf-Access-Jwt-Assertion` / `CF_Authorization` (JWKS) em todas as rotas da aplicação (`/` , `/assets/*`, `/api/snapshot`). O *healthcheck* interno do Docker roda apenas no loopback `127.0.0.1:4319/health`.

### Estrutura do projeto

```text
├── index.html                  # Estrutura do Painel de Atendimento e do Modo TV
├── Dockerfile                  # Imagem Node 22 Alpine não-root (UID 10002)
├── docker-compose.yml          # Pilha VPS (app + cloudflared via --token-file, sem portas expostas)
├── docker-compose.local.yml    # Override para validação local em Docker (127.0.0.1:4318)
├── .env.example                # Variáveis de ambiente da VPS (CF_ACCESS_*, ONVIO_TOKEN_DIR, etc.)
├── assets/
│   ├── dashboard.css           # Tema claro/noturno, menu lateral, grade Stitch e Modo TV
│   ├── dashboard.js            # Estado, renderização demo e navegação lateral
│   ├── live.js                 # Integração ao vivo, atualização automática e modelo TV
│   ├── tv.js                   # Controlador dos 4 slides rotativos e atalhos
│   ├── metrics.js              # Cálculos de média, mediana e minutos úteis (demo)
│   ├── demo.js                 # Amostra fictícia para pré-visualização no navegador
│   ├── bridge.js               # Ponte IPC (Tauri) e leitor web (/api/snapshot)
│   ├── theme.js                # Persistência do tema claro/noturno
│   └── fonts/                  # Fontes locais (DM Sans, Instrument Sans, DM Mono, Symbols)
├── integration/
│   ├── messenger.mjs           # Leitor do Messenger, setores, transferências e assuntos
│   └── messenger.test.mjs      # Testes unitários da integração (node:test)
├── server/
│   ├── index.mjs               # Entrypoint do servidor web Docker 24/7
│   ├── config.mjs              # Carregamento e validação fail-closed de configuração
│   ├── access.mjs              # Verificação RS256/JWKS do Cloudflare Access JWT
│   ├── onvio.mjs               # Leitura de uds.token, troca UDS → Messenger JWT e allowlist GET
│   ├── poller.mjs              # Polling 2/15 min em cache, backoff exponencial e detecção de novo token
│   ├── app.mjs                 # Servidor HTTP principal + healthcheck loopback + headers/CSP
│   ├── healthcheck.mjs         # Sonda HTTP interna do Docker (/health em 127.0.0.1:4319)
│   └── server.test.mjs         # Testes automatizados do servidor web e auth
├── scripts/
│   ├── prepare-ui.mjs          # Monta dist/ui/ com bridge.js e CSP para o servidor web / Tauri
│   └── tunnel.mjs              # Túnel local legado para estação Windows
└── src-tauri/                  # Cliente desktop legado (Windows)
```

---

## Execução em Docker (VPS e local)

### Produção na VPS
1. Confirme no host que `/var/lib/dominio/shared/uds.token` existe (`0600` para `999:999`) e coloque o token do túnel `contabilpulse-onvio` em um arquivo protegido (ex.: `./secrets/tunnel.token`, `chmod 400`, fora do Git). Nenhuma alteração em `dominio-data-platform` é necessária.
2. Copie `.env.example` para `.env` e preencha `CF_ACCESS_TEAM_DOMAIN`, `CF_ACCESS_AUD`, `CLOUDFLARED_TOKEN_FILE` (e ajuste `ONVIO_TOKEN_DIR` / `APP_UID` / `APP_GID` apenas se quiser apontar para outro diretório).
3. Suba a pilha sem publicar nenhuma porta no host:
   ```bash
   docker compose up -d --build
   ```
4. No painel da Cloudflare Zero Trust (`contabilpulse-onvio`), altere a origem do hostname público `https://onvio.consultcontabil.com` de `http://127.0.0.1:4318` para `http://app:4318`, habilite *Protect with Access* com a AUD tag da aplicação e desligue o conector legado da estação Windows (em seguida, faça a rotação do token do túnel).
5. **Rollback rápido:** reaponte a origem do túnel para `http://127.0.0.1:4318` e reinicie o conector legado.

### Validação local em Docker
Para testar o container localmente em `http://127.0.0.1:4318` (sem túnel e com `DEV_DISABLE_AUTH=true`), coloque um `uds.token` de teste em `.local-onvio/uds.token` e rode:
```bash
docker compose -f docker-compose.yml -f docker-compose.local.yml up --build
```

---

## Desenvolvimento e testes (Node.js / cliente Windows legado)

### Pré-requisitos
- **Node.js** `22+` (testado com v26+)
- *(Opcional, apenas para o cliente desktop legado Windows)* **Rust** `1.94.0` (`rust-toolchain.toml`), **Visual Studio 2022 Build Tools** (C++ + Windows SDK) e **WebView2**

### Comandos
```powershell
# Testes unitários da integração Messenger e do servidor web Docker (Node.js)
npm test

# Gerar ativos web em dist/ui/ e iniciar o servidor Node localmente
npm run prepare:ui
npm start

# Testes do backend desktop legado (Rust)
cargo test --manifest-path src-tauri/Cargo.toml
```

### Acesso Web seguro (`https://onvio.consultcontabil.com`)
- Ao abrir o ContábilPulse no Windows, um servidor HTTP somente leitura sobe automaticamente em `http://127.0.0.1:4318` (porta ajustável via `CONTABILPULSE_WEB_PORT`) servindo apenas os ativos da interface e `GET /api/snapshot` (sem tokens, sem credenciais e sem texto bruto das mensagens).
- O comando `npm run tunnel` lê o token do túnel criptografado por **DPAPI do Windows** (`%LOCALAPPDATA%\ContabilPulse\tunnel-token.dpapi`) e conecta a origem local ao túnel `contabilpulse-onvio`, protegido pelo **Cloudflare Access** para e-mails `@consultcontabil.com`.

Os artefatos de produção são gerados em:
- Executável: `src-tauri/target/release/contabilpulse.exe`
- Instalador Windows (NSIS): `src-tauri/target/release/bundle/nsis/ContabilPulse Atendimento_0.3.0_x64-setup.exe`
