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

- **Expediente útil:** segunda a sexta-feira, das `08:00` às `18:00` (`America/Sao_Paulo`).
- **Metas exibidas:** TME de **10 min** e SLA de **15 min úteis** por pedido.
- **Filtros de histórico e repasses:** mensagens internas (`internal_message: true`), robôs e encerramentos automáticos (`GESTTA_TASK_CLOSED`) são ignorados; a espera do cliente é preservada em transferências encadeadas comprovadas e omitida quando o início é ambíguo.
- **Somente leitura no Messenger:** o backend Rust (`src-tauri/src/session.rs`) libera exclusivamente rotas `GET` de leitura (`/messenger-admin/auth/me`, `/messenger-admin/company/department`, `/messenger-admin/company/user`, `/attendance-core/conversation/attendance/all` e `/attendance-core/conversation/{id}/message`), sem abrir conversas nem marcar notificações como lidas.
- **Autenticação e cofre local:** login via janela Onvio com troca em 3 etapas (`Onvio UDS` → `Gestta Core` → `Gestta Messenger`) e armazenamento local protegido por **DPAPI do Windows** ou permissão `0600` no perfil do usuário em **macOS/Unix** (`src-tauri/src/vault.rs`).
- **Privacidade no display:** o texto das mensagens é avaliado apenas em memória para classificar assuntos e nunca é exibido nem mantido no retrato da tela; telefones e credenciais também não são expostos.
- **CSP estrita:** `index.html` e o pacote empacotado operam sem scripts/estilos remotos ou inline (`style-src 'self'`).

---

## Estrutura do projeto

```text
├── index.html                  # Estrutura do Painel de Atendimento e do Modo TV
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
├── scripts/
│   ├── prepare-ui.mjs          # Monta dist/ui/ com bridge.js e CSP para o Tauri
│   └── tunnel.mjs              # Inicia o Cloudflare Tunnel com token protegido por DPAPI
└── src-tauri/
    ├── Cargo.toml
    ├── tauri.conf.json
    └── src/
        ├── main.rs             # Ponto de entrada do app desktop
        ├── session.rs          # SSO Onvio → Gestta → Messenger e proxy somente leitura
        ├── redirect.rs         # Extração e validação dos redirects HTTPS
        ├── vault.rs            # Criptografia da sessão com DPAPI (Windows)
        └── web.rs              # Servidor HTTP somente leitura em 127.0.0.1:4318
```

---

## Desenvolvimento, testes e build (Windows e macOS)

### Pré-requisitos
- **Node.js** (testado com v24+) e `npm install`
- **Rust** `1.94.0` (`rust-toolchain.toml`)
- **Windows:** **Visual Studio 2022 Build Tools** com a carga *Desenvolvimento para desktop com C++* (MSVC + Windows SDK) e **WebView2**
- **macOS:** **Xcode Command Line Tools** (`xcode-select --install`) e targets `aarch64-apple-darwin` + `x86_64-apple-darwin` para build Universal

### Comandos
```powershell
# Testes da camada de leitura e classificação (JavaScript)
npm test

# Testes de rotas, redirects e cofre local (Rust)
cargo test --manifest-path src-tauri/Cargo.toml

# Rodar em modo desenvolvimento (Tauri)
npm run dev

# Gerar instalador NSIS para Windows
npm run build:win

# Gerar pacote .app e imagem .dmg Universal (Apple Silicon + Intel) no macOS
npm run build:mac

# Expor o painel Web somente leitura via Cloudflare Tunnel (https://onvio.consultcontabil.com)
npm run tunnel
```

### Builds automáticos e instalação no macOS
- O workflow [`.github/workflows/build.yml`](.github/workflows/build.yml) gera automaticamente em **GitHub Actions** os artefatos `ContabilPulse-macOS-universal` (`.dmg` para Apple Silicon e Intel) e `ContabilPulse-Windows-x64` (instalador NSIS `.exe`) a cada push em `main`, execução manual ou tag `v*` (que também publica uma GitHub Release).
- **Primeira abertura no macOS (build interno sem notarização Apple):** após abrir o `.dmg` e arrastar `ContabilPulse Atendimento.app` para `Aplicativos`, execute uma única vez no Terminal (ou libere em *Ajustes do Sistema → Privacidade e Segurança*):
  ```bash
  xattr -cr "/Applications/ContabilPulse Atendimento.app"
  ```

### Acesso Web seguro (`https://onvio.consultcontabil.com`)
- Ao abrir o ContábilPulse no Windows, um servidor HTTP somente leitura sobe automaticamente em `http://127.0.0.1:4318` (porta ajustável via `CONTABILPULSE_WEB_PORT`) servindo apenas os ativos da interface e `GET /api/snapshot` (sem tokens, sem credenciais e sem texto bruto das mensagens).
- O comando `npm run tunnel` lê o token do túnel criptografado por **DPAPI do Windows** (`%LOCALAPPDATA%\ContabilPulse\tunnel-token.dpapi`) e conecta a origem local ao túnel `contabilpulse-onvio`, protegido pelo **Cloudflare Access** para e-mails `@consultcontabil.com`.

Os artefatos de produção são gerados em:
- Executável: `src-tauri/target/release/contabilpulse.exe`
- Instalador Windows (NSIS): `src-tauri/target/release/bundle/nsis/ContabilPulse Atendimento_0.3.0_x64-setup.exe`
