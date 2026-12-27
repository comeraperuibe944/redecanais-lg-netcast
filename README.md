# RedeCanais LG NetCast

Ponte HTTP leve em Node.js (zero dependencias externas) para assistir ao RedeCanais em Smart TVs LG com **NetCast 2.0 / 3.0 / 4.0** (como a **47LA7400** de 2013) usando o **Media Station X (MSX)** com atualizacao automatica (OTA).

## Por que essa arquitetura?

1. **Zero risco de brick e 100% reversivel:** nao altera firmware nem menu de servico da TV. Usa o Media Station X oficial ja assinado pela LG para NetCast rodando direto do pendrive.
2. **Resolve o certificado SSL de 2013:** TVs NetCast 4.0 suportam apenas TLS 1.0/1.1 e nao reconhecem certificados modernos. A TV conversa em HTTP puro com esta ponte, e a ponte fala TLS 1.3 com o RedeCanais e com o GitHub.
3. **Atualizacao OTA automatica:** voce configura o pendrive na TV uma unica vez. Quando voce faz `git push` na branch `main` deste repositorio, o servidor se atualiza sozinho (a cada 6h ou pelo botao "Verificar atualizacao OTA agora" dentro da propria TV) e a interface da TV ja abre atualizada.
4. **Leve para VPS Free Tier:** sem `ffmpeg`, sem transcoding, cache de imagens limitado a 12 MB em memoria e servico systemd com trava `MemoryMax=128M` e `CPUQuota=25%`.

## Passo 1: Instalar o Media Station X na TV LG (uma unica vez)

1. Formate um pendrive em **FAT32**.
2. Baixe o pacote oficial do Media Station X para LG NetCast:
   https://msx.benzac.de/dist/netcast.zip
3. Crie no pendrive a estrutura de pastas `lgapps/installed/` e extraia a pasta `1084255` la dentro:
   ```
   PENDRIVE/lgapps/installed/1084255/...
   ```
4. Espete o pendrive na porta USB da TV (preferencialmente a porta `USB Apps`, se houver).
5. Abra **Meus Apps** na TV, clique no icone de **USB** no topo e abra o **Media Station X**.

## Passo 2: Subir a ponte (Oracle VPS ou rede local)

### Na Oracle VPS (1 comando, isolado dos seus outros servicos)

```bash
curl -fsSL https://raw.githubusercontent.com/comeraperuibe944/redecanais-lg-netcast/main/install.sh | bash
```

O script instala em `~/redecanais-lg-netcast`, cria o servico `redecanais-netcast.service` na porta **8740** e nao altera Nginx, Caddy nem outros servicos da maquina.

Se precisar liberar a porta 8740 no Ubuntu/Oracle Cloud:
- Na Oracle Cloud Console: **VCN -> Security Lists -> Ingress Rules -> TCP 8740**.
- Na VPS (se usar `iptables`/`ufw`): libere a porta TCP `8740` (ou faca proxy pelo seu Nginx existente na porta 80 em um caminho/subdominio HTTP).

### Na rede local (PC, notebook velho, Raspberry Pi ou celular com Termux)

```bash
git clone https://github.com/comeraperuibe944/redecanais-lg-netcast.git
cd redecanais-lg-netcast
node src/server.js
```

> Nota: se o Cloudflare bloquear o IP de datacenter da VPS nas paginas de player, rodar a ponte na sua rede residencial (ou passar `RC_COOKIE` no ambiente) resolve na hora.

## Passo 3: Configurar na TV (uma unica vez)

1. Abra o **Media Station X** na TV.
2. Va em **Settings -> Start Parameter -> Setup**.
3. Digite o endereco da ponte (sem `http://`), por exemplo:
   ```
   168.138.128.160:8740
   ```
   (ou o IP local do seu PC, ex: `192.168.1.50:8740`).
4. Confirme. O app recarrega ja com o menu do RedeCanais pronto e navegavel pelas setas do controle.

## Variaveis de ambiente opcionais

- `PORT`: porta HTTP (padrao `8740`).
- `PUBLIC_BASE_URL`: URL publica HTTP caso use proxy reverso na porta 80 (ex: `http://tv.seudominio.com`).
- `RC_BASE_URL`: fixa um espelho especifico do RedeCanais.
- `RC_COOKIE`: cookie opcional caso o IP precise de clearance do Cloudflare.
- `OTA_ENABLED`: `true` (padrao) ou `false` para desativar o `git pull` automatico.
