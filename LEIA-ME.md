# Gabanna Promos

> Ofertas · cupons · achadinhos · descontos.

Este robô busca promoções, coloca o seu link de afiliado e posta sozinho nos seus grupos do WhatsApp.

## Como cada loja funciona

| Loja | Busca ofertas sozinho? | Link de afiliado |
|---|---|---|
| **Shopee** | ✅ Sim, pela API oficial de afiliados | Gerado automaticamente |
| **Mercado Livre** | ⚠️ Copiando de outros grupos (a API pública de busca do ML está fechada) | Automático depois de configurar seu link no painel |
| **Shein** | ❌ Não tem API pública | Gere no painel de afiliado e cole no painel |
| **Amazon** | ❌ A API exige um mínimo de vendas | Cole qualquer link da Amazon no painel: o robô coloca sua tag |
| **Magalu** | ❌ Pelo radar e pelos grupos copiados | Automático com o nome da sua loja do Parceiro Magalu (Conexões → Magalu) |

## A plataforma

| Endereço | Finalidade |
|---|---|
| `/` | Página pública de apresentação. O convite do grupo e o Instagram vêm de **Configurações → Plataforma e conta** |
| `/login` | Entrada da equipe |
| `/painel` | O painel, só com login |

Abra o painel no navegador. Tudo se configura por lá, sem editar arquivo:

| Página | Para quê |
|---|---|
| **Dashboard** | Postagens do dia, próximo envio, gráficos, saúde das conexões e o que está acontecendo ao vivo |
| **Aprovação** | Ofertas esperando o seu ok: aprovar, aprovar no topo, reprovar (uma a uma ou em lote) |
| **Sequência de lojas** | Quantas ofertas de cada loja saem por vez, ex.: 3 Shopee, depois 5 Mercado Livre |
| **Fila de envio** | O que vai sair: editar, fixar no topo, agendar, postar agora, trocar a foto |
| **Cupons** | Cupons puxados sozinhos do Pelando (Mercado Livre, Shopee, Amazon, Magalu), com o seu link: postar com um clique ou ligar a postagem automática. Também dá para montar um cupom à mão |
| **Radar de ofertas** | Busca promoções sozinho em sites de ofertas e manda para a fila com o seu link |
| **Produtos** | Tudo o que passou pela plataforma, com filtros. Clique num produto para ver **como a oferta foi feita**: de onde veio, as verificações, o que você mudou, o texto que saiu em cada grupo e a linha do tempo |
| **Atividade** | Tudo o que aconteceu. O filtro **Alterações** mostra cada mudança feita no painel (quem, quando e o quê) e cada entrada no painel |
| **Grupos** | Papel de cada grupo (copiar de / postar em) e mensagem própria por grupo (cabeçalho, rodapé, modelo, lojas aceitas) |
| **Mensagens** | Modelo do post por loja, rodapé, imagem (card ou foto) e prévia no celular |
| **Instagram** | O que foi publicado (com a legenda usada e o link), posts do perfil com curtidas, nova publicação e o diagnóstico da conexão com a Meta |
| **Conexões** | WhatsApp (QR), Mercado Livre, Shopee, Amazon, Magalu e Instagram |
| **Cliques** | Quantas vezes abriram os links das ofertas, por loja, grupo e produto. Fica desligado até você escolher os grupos |
| **Webhooks** | Receber ofertas de outros sistemas e avisar outros sistemas do que acontece |
| **Configurações** | Postagem, filtros, aparência (tema claro, escuro ou automático), senha, banco de dados e o JSON completo |

O painel antigo continua em `/classico` (regras de cupom, cupons vistos, testar mensagem).

## Instalação no PC (para testar)

1. Instale o Node.js 22.13 ou mais novo (você já tem o 24).
2. Nesta pasta, rode `npm install` e depois `npm start`.
3. Abra http://localhost:3000/painel. No PC, sem senha, o painel só abre neste computador.
4. Em **Conexões → WhatsApp**, leia o QR Code com o WhatsApp do número do robô (WhatsApp → Aparelhos conectados).
5. Em **Grupos**, escolha de onde copiar e onde postar.

Sem `DATABASE_URL`, os dados ficam num banco SQLite em `data/gabanna.db`. Na primeira vez, ele importa sozinho o `config.json`, o `data/db.json` e a sessão da pasta `auth/`.

## Links oficiais do Mercado Livre (meli.la com "Indicado por")

O Gabanna Promos gera um **meli.la oficial** para cada oferta do ML, pelo Gerador de links do portal de afiliados, na hora de postar. O link abre o seu perfil de afiliado.

1. Entre no ML com **a conta que deve receber a comissão** e abra o Gerador de links do portal.
2. F12 → aba **Rede** → "Preservar log" → filtro **Fetch/XHR**. Gere um link qualquer.
3. Botão direito na linha **createLink** → Copiar → **Copiar como cURL (bash)**.
4. Cole em `data/ml-gerador.txt` e salve. O painel mostra "gerador conectado" e a conta.

⚠️ Esse arquivo contém o login da conta: não envie para ninguém. Na VPS, copie junto com a pasta `data/`.

**Etiqueta:** `mercadolivre.accountTag` no `config.json` diz qual etiqueta de afiliado recebe as comissões (ex.: `gabannapromo`). O robô sempre gera os links com essa etiqueta, não importa qual estava selecionada no gerador na hora da captura. Cada link gerado é conferido: se a sessão for de uma conta que não tem essa etiqueta, o post sai com o link padrão e o painel avisa.

Se o gerador falhar (sessão expirada, erro do portal, sem internet), **o post sai com o link padrão**: o link direto do produto com a sua identificação (`matt_word`/`matt_tool`, aprendida do link em "Método antigo" no painel ou do último meli.la gerado). O link padrão não mostra "Indicado por". O painel mostra quantos posts saíram assim, e o histórico marca cada post como "link oficial" ou "link padrão". Para voltar ao link oficial, capture de novo (passos 1 a 4).

**Trava de comissão:** antes de cada envio o robô confere se todos os links de loja são seus (Mercado Livre, Shopee, Amazon e Magalu). Link sem a sua identificação, loja que o robô não converte ou produto que o Mercado Livre recusou (pausado, fora do programa) não é postado: vai para **Barradas**, com o motivo, e você recebe um aviso. "Postar mesmo assim" libera.

## Copiar promoções de outro grupo (Mercado Livre)

1. No portal de afiliados do ML (Ferramentas > Gerador de link), gere um link de qualquer produto.
2. No painel, cole esse link em **Mercado Livre: seu link de afiliado** e clique em **Salvar e testar**. Precisa aparecer "✅ Pronto".
3. Cole um link de promoção do outro grupo em **Teste** e confira se o link convertido abre o produto certo.
4. Em **Grupos**, marque o grupo de promoções na coluna **Copiar de** e os seus grupos na coluna **Postar**. Depois clique em **Salvar seleção**.

**Copiar só de uma pessoa do grupo:** no cartão **Copiar só de pessoas específicas**, coloque o número dela (com DDD) ou espere ela postar uma oferta e clique em **copiar só desta pessoa** na lista de quem postou. Com a lista vazia, o robô copia de todo mundo.

O que o robô faz com cada mensagem do grupo copiado:
- troca os links do Mercado Livre pelos seus (e os da Amazon e Shopee, se estiverem configuradas);
- apaga as linhas com convite de grupo e redes sociais, e as linhas com links que ele não conseguiu trocar;
- se nenhum link virou seu, ele não posta;
- mantém o texto e a foto originais;
- no modo **Receber e já enviar** (padrão), posta assim que a oferta chega; se chegarem várias, saem na ordem de chegada, com 40 segundos entre uma e outra;
- fora desse modo, usa o intervalo normal e a prioridade escolhida nos filtros;
- respeita o horário e o limite diário;
- ofertas vencidas são apagadas sem serem anunciadas: com cupom depois de 3 horas, sem cupom depois de 6 horas (ajuste em **Configurações → Validade das ofertas**);
- repete produto copiado sempre que ele chegar de novo (só não duplica o que já está na fila); para esperar um tempo, use clone.repeatHours no config.json;
- anota os **cupons** que aparecem na mensagem (ex.: "Use o Cupom: TODOSITE2111") no cartão **Cupons vistos** do painel.

## Aprovação dos posts

Em **Aprovação**, escolha o modo:
- **Desligada**: tudo vai direto para a fila.
- **Só automáticas**: o que vem dos grupos copiados, do radar e dos webhooks espera o seu ok. O que você adiciona no painel vai direto.
- **Todas**: tudo espera.

Oferta reprovada vai para o histórico como "reprovada", com o motivo. Ofertas esperando também vencem (a validade continua contando).

## Radar de ofertas

Lê as ofertas recentes do **Pelando** (pelando.com.br, a maior comunidade de promoções do Brasil) e de **qualquer feed RSS** que você cadastrar. Para cada oferta nova:
1. pega o link original da loja;
2. troca pelo seu link de afiliado (Mercado Livre, Shopee, Amazon, Magalu);
3. aplica os seus filtros, regras de cupom e a aprovação, como nas ofertas copiadas dos grupos.

Se o link não virar seu (loja sem conexão, AliExpress etc.), a oferta é ignorada e o motivo aparece na lista. Vai devagar de propósito: uma página por vez, com pausa, e no máximo o número escolhido por busca. Ofertas já vistas não voltam.

Configure em **Radar de ofertas**: buscar sozinho a cada X minutos, lojas aceitas, palavras obrigatórias e proibidas, temperatura mínima no Pelando (votos da comunidade).

## Webhooks

**Entrada** (outros sistemas mandam ofertas): em **Webhooks**, crie um endereço. Ele recebe `POST` com JSON:

```json
{ "link": "https://...", "title": "opcional", "price": 199.9, "oldPrice": 299.9, "coupon": "OPCIONAL", "imageUrl": "https://..." }
```

ou `{ "text": "a mensagem inteira da promoção" }`, ou uma lista `{ "offers": [...] }` (até 20). Cada endereço escolhe se respeita a aprovação, pula ou sempre exige.

**Saída** (a plataforma avisa outros sistemas): escolha os eventos (oferta postada, esperando aprovação, Instagram publicado, WhatsApp caiu...). Cada envio leva os cabeçalhos `x-gabanna-event` e `x-gabanna-signature` (HMAC-SHA256 do corpo com o segredo do webhook) e tenta de novo depois de 5 s, 30 s e 2 min se falhar. A página **Webhooks** tem exemplos prontos.

## Instagram (Meta)

Publica as ofertas no feed ou no story do perfil profissional pela API oficial da Meta (**API do Instagram com login do Instagram**: não precisa de Página do Facebook). A página **Instagram → Conexão com a Meta** confere tudo sozinha e mostra o passo a passo. Resumo:

1. A conta do Instagram precisa ser **profissional** (Empresa ou Criador).
2. Em developers.facebook.com/apps, crie um app com o caso de uso **Gerenciar mensagens e conteúdo no Instagram**.
3. Em **API com login do Instagram**, copie o **ID do app do Instagram** e a **chave secreta do app do Instagram** e cole em **Conexões → Instagram**.
4. Em **Configurar login comercial do Instagram**, cadastre a URI de redirecionamento que o painel mostra (`https://SEU-ENDERECO/oauth/instagram/callback`).
5. Em **Funções do app → Testadores do Instagram**, adicione a conta e aceite o convite em instagram.com → Configurações → Apps e sites.
6. Clique em **Conectar com o Instagram** e aceite todas as permissões.

Com só a sua conta como testadora, o app **não precisa passar pela revisão da Meta**. O token vale 60 dias e é renovado sozinho.

O Instagram baixa a imagem do post pelo endereço público da plataforma (https), então a publicação só funciona com a plataforma na internet, não no PC.

Cada publicação (automática ou feita por você) fica registrada com a legenda usada, quem publicou e o link do post.

**Limite diário.** A Meta limita os posts pela API (normalmente 100 a cada 24 h). Além disso, você define um teto para a publicação automática em **Conexões → Instagram → Limite de posts automáticos em 24 h** (padrão 20; 0 = sem limite). Passou do teto, a oferta sai só no WhatsApp, o painel registra o motivo em **Atividade** e você recebe um aviso. A página Instagram mostra a contagem das últimas 24 h e a cota que a Meta informa.

## Login e segurança

- **Não existe senha padrão nem senha única do painel.** Cada pessoa entra com o próprio e-mail e a própria senha. O primeiro administrador é criado no PowerShell, na pasta do projeto: `npm run admin` (pergunta o e-mail e a senha, que não aparece enquanto você digita). Para trocar a senha do administrador, rode o mesmo comando com o mesmo e-mail. Na hospedagem, rode-o no terminal do serviço (ou use `ADMIN_EMAIL` e `ADMIN_PASSWORD` uma vez, só para criar).
- O login usa sessão por cookie (30 dias). Trocar ou redefinir a senha derruba todas as sessões abertas daquela pessoa. Depois de 10 senhas erradas em 15 minutos, aquele IP espera (vale também para o acesso Basic de scripts).
- Cada entrada no painel e cada alteração fica em **Atividade → Alterações**, com o IP. Senhas, tokens e segredos nunca aparecem no histórico.
- **Equipe:** só administradores criam acessos. Em **Configurações → Plataforma e conta → Equipe** você digita o e-mail da pessoa e o papel, e o painel gera um link de uso único (vale 7 dias). A pessoa abre o link e escolhe a própria senha: ninguém, nem o administrador, conhece a senha dos outros. *Administrador* faz tudo; *operador* cuida da fila, aprovações, grupos e mensagens, mas não mexe em conexões, webhooks, backup nem equipe; *leitor* só consulta. **Redefinir senha** gera um link novo e derruba a senha e a sessão antigas. Mudar o papel ou remover a pessoa derruba a sessão na hora, o painel sempre mantém pelo menos um administrador, e o histórico de alterações mostra quem fez cada mudança.
- Abertos sem login: `/health` (monitoramento), os endereços de webhook de entrada (protegidos pelo token no endereço) e as imagens temporárias do Instagram.

## Avisos fora do painel

Em **Configurações → Plataforma e conta → Avisos para você**:

- **Seu WhatsApp:** o robô manda uma mensagem quando algo para (fila vazia, falha de envio, gerador do ML sem login, WhatsApp que voltou).
- **Endereço de aviso:** um endereço de Discord, Telegram, Slack ou ntfy. Ele funciona mesmo quando o WhatsApp caiu, que é justamente quando você mais precisa saber. Também recebe os avisos de login do Instagram perto de vencer, erro de gravação no banco, falha do radar e limite diário do Instagram. Use o botão **Testar**.

No Discord, crie um webhook no canal (Editar canal → Integrações). No Telegram, use `https://api.telegram.org/bot<token>/sendMessage?chat_id=<id>`. No ntfy, o endereço do seu tópico. O endereço contém uma chave: ele aparece mascarado no painel e fora do histórico.

## Backup e migração

**Configurações → Avançado → Backup e migração** baixa um arquivo com a configuração (com as chaves), ofertas, histórico e logins das lojas. Serve de cópia de segurança e para **levar tudo do PC para a hospedagem**: abra o painel da hospedagem, escolha **Restaurar de um arquivo** e reinicie. O arquivo tem segredos, então guarde com cuidado. A sessão do WhatsApp e a senha do painel **não** entram: no servidor novo, leia o QR de novo e defina a senha por lá.

## Horário por grupo

Em **Grupos → Personalizar** cada grupo pode ter um horário (das 8 às 22, ou virando a noite, das 20 às 6), além de aceitar só algumas lojas. Fora do horário o grupo é pulado e a oferta vai para outro grupo que esteja aberto ou espera. Exemplo: um grupo só de Amazon, aberto das 20h às 23h.

## Configuração avançada

Tudo fica no banco de dados. Para ajustes que não têm tela, use **Configurações → Avançado** (JSON completo, segredos mascarados). Os campos principais:

- `posting.instant` / `instantIntervalSeconds`: modo receber e já enviar, e a espera em segundos entre uma oferta e outra (padrão: ligado, 40).
- `posting.intervalMinutes`: fora desse modo, minutos entre um post e outro (o robô varia ±20%).
- `posting.startHour` / `endHour` / `maxPerDay`: horário e limite diário.
- `clone.maxAgeHours` / `couponMaxAgeHours`: validade na fila (padrão: 6 e 3 horas).
- `shopee.keywords`, `minDiscount`, `minCommissionRate`, `minSales`, `minRating`: busca da Shopee.
- `coupons.keepDays`, `alerts.enabled` / `alerts.to`, `timezone`.

## Hospedagem (Render + PostgreSQL)

O repositório já tem o `render.yaml` (Blueprint):

1. Suba o código para o GitHub (o `.gitignore` já deixa de fora `config.json`, `data/` e `auth/`).
2. No Render: **New → Blueprint** → escolha o repositório. Ele cria o robô (plano Starter, fica ligado 24h) e o banco Postgres. Depois do deploy, abra o terminal (Shell) do serviço e rode `npm run admin` para criar o administrador.
3. Abra o endereço `.onrender.com`, entre com a senha e leia o QR em **Conexões → WhatsApp**.
4. Configure lojas, grupos e Instagram pelo painel. Tudo fica no Postgres: deploys e reinícios não perdem nada, nem a sessão do WhatsApp.

**Levar a configuração do PC:** em **Configurações → Avançado**, copie o JSON do PC e cole no da hospedagem. Os segredos aparecem mascarados: cole de novo os que precisar (ou reconecte em Conexões).

Com domínio próprio, aponte o domínio para o Render e defina `PUBLIC_URL` (ou preencha **Configurações → Plataforma → Endereço público**). Depois troque a URI de redirecionamento do Instagram e do Mercado Livre para o domínio novo.

Outras hospedagens: há um `Dockerfile`. Defina `DATABASE_URL`, `SESSION_SECRET` e, se tiver, `PUBLIC_URL`. Depois crie o administrador com `npm run admin` no terminal do serviço.

**Rode uma cópia só.** Desligue o robô do PC antes de ligar na hospedagem: duas cópias com o mesmo número de WhatsApp se derrubam.

| Variável | Para quê |
|---|---|
| `DATABASE_URL` | Postgres. Sem ela, usa SQLite local |
| `SESSION_SECRET` | Assina o login (qualquer texto longo e aleatório) |
| `PUBLIC_URL` | Endereço público (domínio próprio). No Render e no Railway é detectado sozinho |
| `PGSSL=off` | Desliga SSL do Postgres (raro) |
| `ADMIN_INVITE` | Sem administrador ainda: escreve no log um link para ele criar a senha |
| `DISK_PERSISTS=1` | O disco sobrevive a deploys: as fotos não são copiadas para o banco (no Railway com volume é automático) |
| `TZ` | Fuso (padrão `America/Sao_Paulo`) |

Para rodar os testes também no PostgreSQL: `TEST_DATABASE_URL=postgres://usuario:senha@host:5432/banco npm test` (use um banco de teste: as tabelas são apagadas e recriadas).

## Hospedagem no Railway (PostgreSQL)

1. Crie um projeto com o **PostgreSQL** e um serviço vazio para o robô, os dois na mesma região.
2. No serviço, crie um **volume** em `/data` e as variáveis `DATABASE_URL=${{Postgres.DATABASE_URL}}`, `RAILWAY_RUN_UID=0` (o robô precisa gravar no volume) e `ADMIN_INVITE` (o e-mail ou nome de acesso do administrador).
3. Gere o domínio, defina `/health` como verificação de saúde e conecte o repositório. O `Dockerfile` é usado sozinho.
4. Nos logs aparece um link de uso único para o administrador criar a própria senha.

O volume guarda só as fotos das ofertas que ainda não saíram: cada foto entra reduzida (até 1280 px) e é apagada quando o post sai ou a oferta vence. O resto fica no PostgreSQL. O volume também impede duas versões do robô ligadas ao mesmo tempo durante um deploy. Não ligue o modo *serverless*: ele dorme e derruba o WhatsApp.


### Horário ligado (economia no Railway)

Com a variável `HORARIO_LIGADO=07:55-22:00`, o `src/janela.js` só deixa o robô rodar nesse horário (fuso do `TZ`): religa se ele cair ou for reiniciado pelo painel e, às 22h, desliga com calma e o container para. Quem liga de novo de manhã é o **Cron Schedule** do serviço, `55 10 * * *` (10h55 UTC = 7h55 em Brasília), com a política de reinício **On Failure**.

Para voltar a ficar 24h: apague `HORARIO_LIGADO`, tire o Cron Schedule e volte o reinício para **Always**.

## Produção numa VPS (alternativa)

1. Numa VPS Linux (1 GB de RAM basta), instale o Node.js 22.13+ e copie esta pasta.
2. `npm ci --omit=dev`, depois `npm i -g pm2`, `pm2 start ecosystem.config.cjs`, `pm2 save` e `pm2 startup`.
3. Crie o administrador com `npm run admin` e coloque HTTPS na frente (Caddy ou Nginx). Use `DATABASE_URL` se tiver um Postgres; senão os dados ficam no SQLite da pasta `data/`.

## Cuidados com o WhatsApp

- **Use um chip dedicado ao robô**, não o seu número pessoal. A biblioteca usada (Baileys) não é oficial, e enviar mensagens demais pode fazer o WhatsApp bloquear o número.
- Comece com um intervalo maior (20 a 30 min) e poucos grupos. O robô já espera alguns segundos entre um grupo e outro.
- O robô só funciona com o PC ligado e o `npm start` rodando. Para rodar 24h, coloque numa VPS.
- Se o celular desconectar o aparelho, o robô gera um QR Code novo sozinho. Se não conectar, use **Configurações → Conexão do WhatsApp → Desconectar e gerar QR novo**.
