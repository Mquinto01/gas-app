# Gás — App para Revenda de Gás de Cozinha

Aplicativo de pedidos para revendas de gás de cozinha (botijões P13/P45
e água mineral 20 L), multi-revenda: cada revenda tem conta própria,
link próprio de cliente e gestão isolada. O dono da plataforma (Master)
aprova revendas novas, bloqueia e exclui.

## Links (depois do deploy no Render)

- Página inicial: `https://gas-app.onrender.com`
- Cliente — Revenda Demo: `https://gas-app.onrender.com/#pedir-revenda-demo`
- Gestão — Revenda Demo: `https://gas-app.onrender.com/#gestao-revenda-demo`
- Cadastro de revenda: `https://gas-app.onrender.com/#cadastrar`
- Master: `https://gas-app.onrender.com/#master`

## O que o app faz

**Cliente** (`#pedir-<revenda>` — só a loja e o que comprar, sem
nenhum botão ou banner de cadastro de revenda):

- Pede botijão P13, P45 e água 20 L, na **troca** do vasilhame vazio ou
  **completo** (vasilhame novo), com entrega ou retirada e entrega
  agendada
- Aba **Gás do Povo** para o botijão de 13 kg (mesmo P13, preço e
  textos definidos pela revenda em Ajustes, pagamento com o cartão do
  governo, sem Pix; estoque baixa do mesmo P13 e o financeiro separa
  gás comum de Gás do Povo)
- Pix com a chave da revenda e botão copiar + anexo de comprovante
  (o pedido só é confirmado depois que o dono aprova o comprovante);
  dinheiro, cartão na maquininha ou pagamento na entrega/retirada
- Acompanhamento do pedido ao vivo, "Pedir novamente", fidelidade por
  selos com desconto automático e entregas programadas (recorrentes)

**Dono** (`#gestao-<revenda>`):

- Quadro de pedidos com status e entregador; aprovação/recusa de
  comprovante Pix; confirmação de pagamento na entrega/retirada
- Produtos e preços (troca e completo), estoque de botijões **cheios e
  vazios** com baixa automática na entrega (na troca, o vazio volta)
- Entregadores, clientes (alerta de 20+ dias sem pedir + botão de
  WhatsApp), financeiro com receita automática, entregas programadas
- **Compartilhar**: link do cliente + **QR code** do link, gerado no
  próprio app (biblioteca embutida `public/vendor/qrcode.min.js`, sem
  serviço externo), com baixar PNG e imprimir para colar no balcão
- **Ajustes**: nome, logo (upload), **cor de destaque própria**,
  textos da página, Pix, taxa de entrega, fidelidade e senha

**Master** (`#master`, senha criada no primeiro acesso): lista as
revendas (pendentes no topo), aprova, bloqueia, desbloqueia e exclui.
Revenda nova nasce **pendente** — login recusado até a aprovação.

## Contas seed

- **Revenda Demo** — `demo@revenda.demo` (senha: a `DEFAULT_PASSWORD`
  definida no Render). Nasce aprovada, com P13 (troca R$ 110 / completo
  R$ 310), P45 (troca R$ 320 / completo R$ 520) e água 20 L (troca R$
  12 / completo R$ 32).
- **O estoque da demo nasce COM estoque**: P13 com 20 cheios, P45 com
  10 cheios, água 20 L com 15 cheios (e 5 vazios de cada, para a troca)
  — dá para testar o pedido completo sem antes fazer contagem. O dono
  ainda pode ajustar a contagem em Produtos → Estoque depois.

## Implantação no Render

1. Crie o serviço web a partir deste repositório (Node, `npm install`,
   `npm start`, plano gratuito, auto-deploy desligado).
2. **Ligue o `DATABASE_URL` manualmente ao Postgres `barbearia-db`
   já existente** (o `render.yaml` não declara banco — a conta só
   permite um banco grátis). Use a string de conexão interna.
3. Defina `DEFAULT_PASSWORD` no Environment antes do primeiro uso
   (senha da Revenda Demo). `JWT_SECRET` é gerado pelo Render.
4. Faça o Manual Deploy e confira `/api/health`
   (`{"ok":true,"mode":"postgres"}`).

## Banco compartilhado

O app usa o Postgres `barbearia-db` junto com os outros apps. Todas
as tabelas usam o prefixo `gas_*` (barbearia e lanchonete sem prefixo,
segurança `sec_*`, bolos `brf_*`) — sem colisão. Migrações rodam
automaticamente no `init()` do servidor.

## Desenvolvimento local

```bash
npm install
npm start   # http://localhost:3000 (usa data/db.json sem DATABASE_URL)
```

Sem `DATABASE_URL`, o app usa `data/db.json` local. Para testar com a
conta demo local, defina `DEFAULT_PASSWORD` antes de iniciar.
