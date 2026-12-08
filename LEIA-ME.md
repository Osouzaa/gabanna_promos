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

## Instalação (uma vez)

1. Instale o Node.js 20 ou mais novo (você já tem o 24).
2. Nesta pasta, rode `npm install`.
3. Rode `npm start`. Na primeira vez ele cria o `config.json`.
4. Abra http://localhost:3000.
5. Em **Configurações → Conexão do WhatsApp**, leia o QR Code com o WhatsApp do número do robô (WhatsApp → Aparelhos conectados).
6. Clique em **Recarregar grupos**, marque os grupos e clique em **Salvar seleção**.

## Links oficiais do Mercado Livre (meli.la com "Indicado por")

O Gabanna Promos gera um **meli.la oficial** para cada oferta do ML, pelo Gerador de links do portal de afiliados, na hora de postar. O link abre o seu perfil de afiliado.

1. Entre no ML com **a conta que deve receber a comissão** e abra o Gerador de links do portal.
2. F12 → aba **Rede** → "Preservar log" → filtro **Fetch/XHR**. Gere um link qualquer.
3. Botão direito na linha **createLink** → Copiar → **Copiar como cURL (bash)**.
4. Cole em `data/ml-gerador.txt` e salve. O painel mostra "gerador conectado" e a conta.

⚠️ Esse arquivo contém o login da conta: não envie para ninguém. Na VPS, copie junto com a pasta `data/`.

**Etiqueta:** `mercadolivre.accountTag` no `config.json` diz qual etiqueta de afiliado recebe as comissões (ex.: `gabannapromo`). O robô sempre gera os links com essa etiqueta, não importa qual estava selecionada no gerador na hora da captura. Cada link gerado é conferido: se a sessão for de uma conta que não tem essa etiqueta, o post sai com o link padrão e o painel avisa.

Se o gerador falhar (sessão expirada, erro do portal, sem internet), **o post sai mesmo assim, com o link padrão**: o link direto do produto com a sua identificação (`matt_word`/`matt_tool`, aprendida do link em "Método antigo" no painel). O link padrão não mostra "Indicado por". O painel mostra quantos posts saíram assim, e o histórico marca cada post como "link oficial" ou "link padrão". Para voltar ao link oficial, capture de novo (passos 1 a 4).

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

## Configuração (`config.json`)

- `posting.instant` / `instantIntervalSeconds`: modo receber e já enviar, e a espera em segundos entre uma oferta e outra (padrão: ligado, 40).
- `posting.intervalMinutes`: fora desse modo, minutos entre um post e outro (o robô varia ±20%).
- `clone.maxAgeHours` / `couponMaxAgeHours`: validade na fila das copiadas de grupo e das ofertas com cupom (padrão: 6 e 3 horas).
- `posting.startHour` / `endHour`: horário em que ele pode postar (padrão: 8h às 22h).
- `posting.maxPerDay`: limite de posts por dia.
- `shopee.appId` / `secret`: pegue em affiliate.shopee.com.br > Open API. Depois coloque `"enabled": true`.
- `shopee.keywords`: palavras que ele busca.
- `shopee.minDiscount`, `minCommissionRate`, `minSales`, `minRating`: filtros para só postar ofertas boas.
- `amazon.tag`: sua tag de associado (ex.: `seunome-20`).

Depois de editar o `config.json`, reinicie com `Ctrl+C` e `npm start`.

- `timezone`: fuso do horário de postagem (padrão `America/Sao_Paulo`).
- `panel.host` / `panel.password`: veja "Produção" abaixo.
- `coupons.keepDays`: por quantos dias um cupom fica na lista sem aparecer de novo.
- `message.imageMode`: `preview` (padrão) manda a imagem como prévia do link, sem encher a galeria de quem recebe; `photo` manda como foto.
- `alerts.enabled` / `alerts.to`: avisos no WhatsApp quando algo precisa de atenção (gerador do ML caiu, fila vazia, post falhou, WhatsApp voltou depois de cair). `to` vazio = manda para o próprio número do robô ("Mensagem para você").

## Render (hospedagem com deploy pelo GitHub)

1. Plano **Starter** (o gratuito dorme e apaga o disco) com um **Disk** montado em `/var/data`.
2. Variáveis de ambiente: `STORAGE_DIR=/var/data` e `PANEL_PASSWORD=<senha forte>`. A porta (`PORT`) o Render já passa.
3. No primeiro deploy, abra o painel, leia o QR e configure tudo por lá. O gerador do ML se conecta colando o cURL em Configurações → Mercado Livre.
4. `config.json`, `data/` e `auth/` ficam no disco: sobrevivem a deploys e reinícios.

Sem disco (plano gratuito), dá para usar **Secret Files** `config.json` e `ml-gerador.txt`: o robô copia de `/etc/secrets` ao iniciar. Mudanças feitas no painel se perdem a cada reinício.

## Produção (VPS 24h)

1. Numa VPS Linux (1 GB de RAM basta), instale o Node.js 20+ e copie esta pasta **junto com `config.json`, `auth/` e `data/`** (assim não precisa ler o QR de novo).
2. `npm ci --omit=dev`
3. `npm i -g pm2`, depois `pm2 start ecosystem.config.cjs`, `pm2 save` e `pm2 startup`.
4. Logs: `pm2 logs gabanna-promo`. Reiniciar: `pm2 restart gabanna-promo`.
5. **Rode uma cópia só.** Desligue o robô do PC antes de ligar na VPS: duas cópias com a mesma sessão se derrubam.

Painel na VPS:
- **Mais seguro:** deixe `panel.host` em `127.0.0.1` e acesse por túnel SSH: `ssh -L 3000:localhost:3000 usuario@ip-da-vps`, depois abra http://localhost:3000 no seu PC.
- **Pela internet:** coloque `panel.host` como `0.0.0.0` **e** uma senha forte em `panel.password` (o robô se recusa a abrir para a rede sem senha). O navegador pede usuário e senha: o usuário pode ser qualquer um. Use HTTPS na frente (Caddy ou Nginx), senão a senha trafega aberta.
- `GET /health` responde sem senha, para monitoramento (ex.: UptimeRobot).

## Cuidados com o WhatsApp

- **Use um chip dedicado ao robô**, não o seu número pessoal. A biblioteca usada (Baileys) não é oficial, e enviar mensagens demais pode fazer o WhatsApp bloquear o número.
- Comece com um intervalo maior (20 a 30 min) e poucos grupos. O robô já espera alguns segundos entre um grupo e outro.
- O robô só funciona com o PC ligado e o `npm start` rodando. Para rodar 24h, coloque numa VPS.
- Se o celular desconectar o aparelho, o robô gera um QR Code novo sozinho. Se não conectar, use **Configurações → Conexão do WhatsApp → Desconectar e gerar QR novo**.
