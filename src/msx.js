'use strict';

function imgProxyUrl(baseUrl, remoteImg) {
  if (!remoteImg) return undefined;
  return `${baseUrl}/img?u=${encodeURIComponent(remoteImg)}`;
}

function streamProxyUrl(baseUrl, mediaUrl, referer) {
  const qs = `u=${encodeURIComponent(mediaUrl)}&ref=${encodeURIComponent(referer || '')}`;
  return `${baseUrl}/stream?${qs}`;
}

function buildStartJson(baseUrl, version) {
  return {
    name: 'RedeCanais TV',
    version: String(version || '1.0.0'),
    parameter: `menu:${baseUrl}/msx/menu.json`,
    welcome: 'none',
    launcher: {
      icon: 'live-tv',
      color: 'msx-red'
    }
  };
}

function buildMenuJson(baseUrl, categories) {
  const menu = (categories || []).map((cat) => ({
    icon: cat.icon || 'movie',
    label: cat.label,
    data: `${baseUrl}/msx/category?path=${encodeURIComponent(cat.path)}&title=${encodeURIComponent(cat.label)}&page=1`
  }));

  menu.push({
    icon: 'search',
    label: 'Buscar',
    data: {
      type: 'pages',
      headline: 'Buscar no RedeCanais',
      template: {
        type: 'button',
        layout: '0,0,6,1',
        color: 'msx-glass'
      },
      items: [
        {
          label: 'Digitar busca...',
          icon: 'search',
          action: `input:search:Digite o nome do filme ou serie|${baseUrl}/msx/search?q={INPUT}`
        }
      ]
    }
  });

  menu.push({
    icon: 'info',
    label: 'Status e OTA',
    data: `${baseUrl}/msx/status`
  });

  return {
    logo: undefined,
    headline: 'RedeCanais',
    menu
  };
}

function buildCatalogContent(baseUrl, title, catalogRes, relPath) {
  if (!catalogRes.ok) {
    const msg = catalogRes.blocked
      ? 'Cloudflare bloqueou o IP do servidor nesta pagina. Veja o README para configurar RC_COOKIE ou rodar na rede local.'
      : `Nao foi possivel carregar (${catalogRes.status || 'erro de rede'}).`;
    return {
      type: 'pages',
      headline: title,
      template: { type: 'separate', layout: '0,0,12,2', color: 'msx-glass' },
      items: [
        {
          title: 'Aviso',
          text: msg,
          action: 'back'
        }
      ]
    };
  }

  const items = (catalogRes.items || []).map((item) => ({
    title: item.title,
    titleFooter: item.isSeries ? 'Serie / Episodios' : (item.isLive ? 'Ao Vivo' : 'Assistir'),
    image: imgProxyUrl(baseUrl, item.poster),
    imageFiller: 'cover',
    action: `content:${baseUrl}/msx/item?u=${encodeURIComponent(item.url)}&t=${encodeURIComponent(item.title)}`
  }));

  if (catalogRes.hasNext && relPath) {
    const nextPage = (catalogRes.page || 1) + 1;
    items.push({
      title: `Proxima pagina (${nextPage})`,
      icon: 'arrow-forward',
      action: `content:${baseUrl}/msx/category?path=${encodeURIComponent(relPath)}&title=${encodeURIComponent(title)}&page=${nextPage}`
    });
  }

  if (items.length === 0) {
    items.push({
      title: 'Nenhum item encontrado',
      text: 'Tente outra categoria ou termo de busca.',
      action: 'back'
    });
  }

  return {
    type: 'pages',
    headline: `${title}${catalogRes.page > 1 ? ` (Pag. ${catalogRes.page})` : ''}`,
    template: {
      type: 'separate',
      layout: '0,0,2,4',
      imageFiller: 'cover',
      color: 'msx-glass'
    },
    items
  };
}

function buildItemContent(baseUrl, fallbackTitle, itemRes) {
  const headline = itemRes.title || fallbackTitle || 'RedeCanais';

  if (!itemRes.ok) {
    const msg = itemRes.blocked
      ? 'Cloudflare bloqueou o acesso a pagina do player a partir deste IP.'
      : `Erro ao abrir item (${itemRes.status || 'rede'}).`;
    return {
      type: 'pages',
      headline,
      template: { type: 'separate', layout: '0,0,12,2', color: 'msx-glass' },
      items: [{ title: 'Erro ao carregar player', text: msg, action: 'back' }]
    };
  }

  const items = [];

  for (const s of itemRes.streams || []) {
    const proxied = streamProxyUrl(baseUrl, s.url, s.referer);
    items.push({
      title: s.label || 'Reproduzir Video',
      titleFooter: /\.m3u8/i.test(s.url) ? 'HLS HTTP Proxy' : 'MP4 H.264 HTTP Proxy',
      icon: 'play-arrow',
      action: `video:${proxied}`
    });
  }

  for (const ep of itemRes.episodes || []) {
    items.push({
      title: ep.title,
      titleFooter: 'Abrir episodio',
      icon: 'playlist-play',
      action: `content:${baseUrl}/msx/item?u=${encodeURIComponent(ep.url)}&t=${encodeURIComponent(ep.title)}`
    });
  }

  if (items.length === 0) {
    items.push({
      title: 'Nenhum stream direto encontrado',
      text: 'O player desta pagina pode usar ofuscacao nova. Atualize o extrator via OTA no GitHub.',
      action: 'back'
    });
  }

  return {
    type: 'pages',
    headline,
    template: {
      type: 'button',
      layout: '0,0,6,1',
      color: 'msx-glass'
    },
    items
  };
}

function buildStatusContent(baseUrl, info) {
  return {
    type: 'pages',
    headline: 'Status da Ponte e OTA',
    template: {
      type: 'separate',
      layout: '0,0,12,1',
      color: 'msx-glass'
    },
    items: [
      { title: `Versao: ${info.version} | Espelho ativo: ${info.activeMirror || 'detectando...'}`, action: 'none' },
      { title: `Memoria RSS: ${info.rssMb} MB | Cache: ${info.pageCacheEntries} paginas`, action: 'none' },
      { title: 'Verificar atualizacao OTA agora', icon: 'refresh', action: `request:interaction:${baseUrl}/ota/check` },
      { title: 'Limpar cache do catalogo', icon: 'delete', action: `request:interaction:${baseUrl}/msx/clear-cache` }
    ]
  };
}

module.exports = {
  buildStartJson,
  buildMenuJson,
  buildCatalogContent,
  buildItemContent,
  buildStatusContent
};
