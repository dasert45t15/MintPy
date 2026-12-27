// ============================================================================
// MintPy Mobile Playlist Importers (Spotify, YouTube / YT Music, Yandex Music)
// ============================================================================
(function () {
  'use strict';

  const U = window.MintPyUtils || {};

  function createPlaylistImporter(net) {
    async function importSpotify(route) {
      const spHeaders = {
        'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
        'Accept-Language': 'ru-RU,ru;q=0.9,en-US;q=0.8,en;q=0.7'
      };
      let embedUrl = route.embedUrl || '';
      if (route.needsResolve || !embedUrl) {
        const shortHtml = await net.getUrl(route.url, spHeaders);
        const match = String(shortHtml || '').match(/(?:open|play)\.spotify\.com\/(?:intl-[a-z0-9-]+\/)?(?:user\/[^/?#"'\\\s]+\/)?(playlist|album|track)\/([A-Za-z0-9]+)/i);
        if (match) {
          embedUrl = `https://open.spotify.com/embed/${match[1].toLowerCase()}/${match[2]}`;
        } else {
          throw new Error('Не удалось раскрыть короткую ссылку Spotify. Если вы в РФ, включите VPN или вставьте полную ссылку open.spotify.com.');
        }
      }

      const html = await net.getUrl(embedUrl, spHeaders);
      if (!html) {
        throw new Error('Не удалось загрузить Spotify. Если вы в РФ, включите VPN и проверьте, что плейлист публичный.');
      }

      let entity = null;
      const idx = html.indexOf('__NEXT_DATA__');
      if (idx !== -1) {
        const start = html.indexOf('>', idx) + 1;
        const end = html.indexOf('</script>', start);
        if (end > start) {
          try {
            const json = JSON.parse(html.slice(start, end));
            entity = json.props?.pageProps?.state?.data?.entity;
          } catch {}
        }
      }

      if (!entity) {
        throw new Error('Не удалось разобрать данные Spotify. Если вы в РФ, включите VPN и проверьте, что плейлист публичный.');
      }

      const cleanText = (s) => String(s || '').replace(/\u00A0/g, ' ').replace(/\s+/g, ' ').trim();
      const fallbackCover = entity.coverArt?.sources?.[0]?.url || entity.visualIdentity?.image?.[0]?.url || '';
      const mapSpotifyItem = (t) => {
        const trackTitle = cleanText(t?.title || t?.name || '');
        if (!trackTitle || trackTitle === 'Unknown' || trackTitle === 'Unknown Title') return null;
        let artist = cleanText(t?.subtitle || '');
        if (!artist && Array.isArray(t?.artists)) {
          artist = t.artists.map((a) => cleanText(a?.name || '')).filter(Boolean).join(', ');
        }
        if (!artist) artist = 'Unknown Artist';
        return {
          id: 'yt:ytsearch:' + encodeURIComponent(`${artist} - ${trackTitle}`),
          title: trackTitle,
          artist,
          album: '',
          artwork: fallbackCover,
          duration: Math.round((Number(t?.duration) || 0) / 1000),
          source: 'youtube'
        };
      };

      const title = cleanText(entity.name || entity.title || 'Spotify Playlist');
      let tracks = [];
      if (Array.isArray(entity.trackList)) {
        tracks = entity.trackList.map(mapSpotifyItem).filter(Boolean);
      } else if (entity.type === 'track' || route.spotifyType === 'track' || (!entity.trackList && entity.name)) {
        const single = mapSpotifyItem(entity);
        if (single) tracks = [single];
      }

      if (!tracks.length) {
        throw new Error('Не удалось найти треки в плейлисте Spotify. Убедитесь, что плейлист публичный.');
      }

      return { name: `Spotify: ${title}`, tracks };
    }

    async function importYouTube(route) {
      if (!route.listId) {
        if (route.videoId) {
          return {
            name: 'YouTube Track',
            tracks: [{
              id: 'yt:' + route.videoId,
              title: 'YouTube Track',
              artist: 'YouTube',
              artwork: `https://i.ytimg.com/vi/${route.videoId}/hqdefault.jpg`,
              duration: 0,
              source: 'youtube'
            }]
          };
        }
        throw new Error('В ссылке YouTube не найден идентификатор плейлиста (?list=...)');
      }

      const browseId = 'VL' + route.listId;
      const browseHosts = [
        'https://youtubei.googleapis.com/youtubei/v1/browse?prettyPrint=false',
        'https://music.youtube.com/youtubei/v1/browse?prettyPrint=false',
        'https://www.youtube.com/youtubei/v1/browse?prettyPrint=false'
      ];
      const tracks = [];
      const visitedIds = new Set();
      let title = 'YouTube Playlist';

      const runsText = (node) => {
        if (!node || typeof node !== 'object') return '';
        if (typeof node.simpleText === 'string') return node.simpleText;
        if (typeof node.content === 'string') return node.content;
        if (Array.isArray(node.runs)) return node.runs.map((r) => r?.text || '').join('');
        return '';
      };

      // 1. Try YouTube Music WEB_REMIX first (clean artist/title/duration)
      for (const ep of browseHosts) {
        try {
          const json = await net.postJson(ep, {
            context: { client: { clientName: 'WEB_REMIX', clientVersion: '1.20250317.01.00', hl: 'ru', gl: 'RU' } },
            browseId
          }, { Origin: 'https://music.youtube.com', Referer: 'https://music.youtube.com/' });
          const hdrTitle = runsText(json?.header?.musicResponsiveHeaderRenderer?.title)
            || runsText(json?.header?.musicDetailHeaderRenderer?.title)
            || runsText(json?.header?.musicEditablePlaylistDetailHeaderRenderer?.header?.musicResponsiveHeaderRenderer?.title)
            || String(json?.microformat?.microformatDataRenderer?.title || '').replace(/\s*-\s*YouTube Music\s*$/i, '');
          if (hdrTitle) title = hdrTitle.trim();

          const scanYtm = (obj) => {
            if (!obj || typeof obj !== 'object' || tracks.length >= 300) return;
            const m = obj.musicResponsiveListItemRenderer;
            if (m) {
              const vId = m?.playlistItemData?.videoId
                || m?.overlay?.musicItemThumbnailOverlayRenderer?.content?.musicPlayButtonRenderer?.playNavigationEndpoint?.watchEndpoint?.videoId
                || '';
              if (/^[A-Za-z0-9_-]{11}$/.test(vId) && !visitedIds.has(vId)) {
                const cols = Array.isArray(m.flexColumns) ? m.flexColumns : [];
                const tTitle = runsText(cols[0]?.musicResponsiveListItemFlexColumnRenderer?.text).trim();
                let artist = 'YouTube Music';
                if (cols[1]) {
                  const col1 = runsText(cols[1]?.musicResponsiveListItemFlexColumnRenderer?.text).trim();
                  const first = col1.split(' • ')[0].trim();
                  if (first) artist = first;
                }
                const durTxt = runsText(m?.fixedColumns?.[0]?.musicResponsiveListItemFixedColumnRenderer?.text);
                const duration = U.parseDurationText ? U.parseDurationText(durTxt) : 0;
                const thumbs = m?.thumbnail?.musicThumbnailRenderer?.thumbnail?.thumbnails || [];
                const artwork = thumbs.length ? thumbs[thumbs.length - 1].url : `https://i.ytimg.com/vi/${vId}/hqdefault.jpg`;
                if (tTitle) {
                  visitedIds.add(vId);
                  tracks.push({ id: 'yt:' + vId, title: tTitle, artist, album: '', artwork, duration, source: 'youtube' });
                }
              }
            }
            if (Array.isArray(obj)) obj.forEach(scanYtm);
            else Object.keys(obj).forEach((k) => scanYtm(obj[k]));
          };
          scanYtm(json);
          if (tracks.length) return { name: `YT Music: ${title}`, tracks };
        } catch {}
      }

      // 2. Fallback to standard WEB browse
      let json = null;
      for (const ep of ['https://youtubei.googleapis.com/youtubei/v1/browse?prettyPrint=false', 'https://www.youtube.com/youtubei/v1/browse?prettyPrint=false']) {
        try {
          json = await net.postJson(ep, {
            context: { client: { clientName: 'WEB', clientVersion: '2.20250317.00.00', hl: 'ru', gl: 'RU' } },
            browseId
          });
          if (json) break;
        } catch {}
      }

      title = json?.metadata?.playlistMetadataRenderer?.title
        || json?.header?.pageHeaderRenderer?.pageTitle
        || title;

      function scan(obj) {
        if (!obj || typeof obj !== 'object') return;

        if (obj.lockupViewModel && obj.lockupViewModel.contentId) {
          const l = obj.lockupViewModel;
          const vId = l.contentId;
          if (!visitedIds.has(vId)) {
            visitedIds.add(vId);
            const meta = l.metadata?.lockupMetadataViewModel;
            const tTitle = meta?.title?.content || 'YouTube Track';
            const rows = meta?.metadata?.contentMetadataViewModel?.metadataRows || [];
            const artist = rows[0]?.metadataParts?.[0]?.text?.content || 'YouTube';
            const thumbs = l.contentImage?.thumbnailViewModel?.image?.sources || [];
            const artwork = thumbs.length ? thumbs[thumbs.length - 1].url : '';
            tracks.push({
              id: 'yt:' + vId,
              title: tTitle.trim(),
              artist: artist.trim(),
              artwork,
              duration: 0,
              source: 'youtube'
            });
          }
        }

        if (obj.playlistVideoRenderer && obj.playlistVideoRenderer.videoId) {
          const v = obj.playlistVideoRenderer;
          const vId = v.videoId;
          if (!visitedIds.has(vId)) {
            visitedIds.add(vId);
            const tTitle = v.title?.runs?.[0]?.text || v.title?.simpleText || 'YouTube Track';
            const artist = v.shortBylineText?.runs?.[0]?.text || 'YouTube';
            const thumbs = v.thumbnail?.thumbnails || [];
            const artwork = thumbs.length ? thumbs[thumbs.length - 1].url : '';
            const duration = U.parseDurationText ? U.parseDurationText(v.lengthText?.simpleText || '') : 0;
            tracks.push({
              id: 'yt:' + vId,
              title: tTitle.trim(),
              artist: artist.trim(),
              artwork,
              duration,
              source: 'youtube'
            });
          }
        }

        if (Array.isArray(obj)) {
          for (const item of obj) scan(item);
        } else {
          for (const k of Object.keys(obj)) scan(obj[k]);
        }
      }

      scan(json);
      if (!tracks.length) {
        throw new Error('Не удалось извлечь треки из плейлиста YouTube. Убедитесь, что плейлист публичный.');
      }
      const filtered = typeof U.isLikelyMusicTrack === 'function'
        ? tracks.filter((t) => U.isLikelyMusicTrack(t, { allowLong: true }))
        : tracks;
      return { name: `YouTube: ${title}`, tracks: filtered.length ? filtered : tracks };
    }

    async function importYandexMusic(route) {
      const ymApiHeaders = {
        'Accept': 'application/json',
        'X-Yandex-Music-Client': 'YandexMusicAndroid/24023621'
      };
      let sawGeoBlock = false;
      const tryGetJson = async (url, headers) => {
        const raw = await net.getUrl(url, headers);
        if (!raw) return null;
        if (raw.includes('Unavailable For Legal Reasons')) {
          sawGeoBlock = true;
          return null;
        }
        try { return JSON.parse(raw); } catch { return null; }
      };

      const mapYandexTracks = (rawArr, fallbackCover = '', albumTitle = '') => {
        if (!Array.isArray(rawArr)) return [];
        return rawArr.map((rawItem) => {
          const t = (rawItem && typeof rawItem === 'object' && rawItem.track && typeof rawItem.track === 'object') ? rawItem.track : rawItem;
          if (!t || !t.title) return null;
          const artists = (t.artists || []).map((a) => a.name).filter(Boolean).join(', ') || 'Unknown Artist';
          const cov = t.coverUri || t.ogImage || fallbackCover || '';
          const art = cov ? (cov.startsWith('http') ? cov.replace('%%', '400x400') : ('https://' + cov.replace('%%', '400x400'))) : '';
          return {
            id: `yt:ytsearch:${encodeURIComponent(artists + ' - ' + t.title)}`,
            title: t.title,
            artist: artists,
            album: t.albums?.[0]?.title || albumTitle || '',
            artwork: art,
            duration: Math.round((t.durationMs || 0) / 1000),
            source: 'youtube'
          };
        }).filter(Boolean);
      };

      if (route.yandexKind) {
        for (const [ep, hdrs] of [
          [`https://api.music.yandex.net/users/${encodeURIComponent(route.yandexUser)}/playlists/${encodeURIComponent(route.yandexKind)}`, ymApiHeaders],
          [`https://music.yandex.ru/handlers/playlist.jsx?owner=${encodeURIComponent(route.yandexUser)}&kinds=${encodeURIComponent(route.yandexKind)}`, { 'X-Requested-With': 'XMLHttpRequest', 'Accept': 'application/json' }]
        ]) {
          try {
            const d = await tryGetJson(ep, hdrs);
            const root = (d?.result && typeof d.result === 'object') ? d.result : ((d?.playlist && typeof d.playlist === 'object') ? d.playlist : d);
            const tracks = mapYandexTracks(root?.tracks || []);
            if (tracks.length) {
              return { name: `Яндекс: ${root?.title || 'Плейлист'}`, tracks };
            }
          } catch {}
        }
      }

      if (route.yandexUuid) {
        const uuidEnc = encodeURIComponent(route.yandexUuid);
        for (const [ep, hdrs] of [
          [`https://api.music.yandex.net/playlist/${uuidEnc}`, ymApiHeaders],
          [`https://music.yandex.ru/handlers/playlist.jsx?uuid=${uuidEnc}`, { 'Accept': 'application/json', 'X-Retpath-Y': 'https://music.yandex.ru' }]
        ]) {
          try {
            const d = await tryGetJson(ep, hdrs);
            const root = (d?.result && typeof d.result === 'object') ? d.result : ((d?.playlist && typeof d.playlist === 'object') ? d.playlist : d);
            const tracks = mapYandexTracks(root?.tracks || []);
            if (tracks.length) {
              return { name: `Яндекс: ${root?.title || 'Плейлист'}`, tracks };
            }
          } catch {}
        }
      }

      if (route.yandexAlbumId) {
        for (const [ep, hdrs] of [
          [`https://api.music.yandex.net/albums/${encodeURIComponent(route.yandexAlbumId)}/with-tracks`, ymApiHeaders],
          [`https://music.yandex.ru/handlers/album.jsx?album=${encodeURIComponent(route.yandexAlbumId)}`, { 'X-Requested-With': 'XMLHttpRequest', 'Accept': 'application/json' }]
        ]) {
          try {
            const data = await tryGetJson(ep, hdrs);
            const root = (data?.result && typeof data.result === 'object') ? data.result : data;
            const title = root?.title || 'Альбом';
            const rawTracks = (root?.volumes || []).flat();
            const tracks = mapYandexTracks(rawTracks, root?.coverUri || '', title);
            if (tracks.length) {
              return { name: `Яндекс: ${title}`, tracks };
            }
          } catch {}
        }
      }

      if (route.yandexTrackId) {
        try {
          const data = await tryGetJson(`https://api.music.yandex.net/tracks/${encodeURIComponent(route.yandexTrackId)}`, ymApiHeaders);
          const tracks = mapYandexTracks(data?.result || []);
          if (tracks.length) {
            return { name: `Яндекс: ${tracks[0].title}`, tracks };
          }
        } catch {}
      }

      if (sawGeoBlock) {
        throw new Error('Яндекс Музыка недоступна (блокировка из-за VPN/региона). Отключите VPN для импорта из Яндекс Музыки.');
      }
      throw new Error('Яндекс Музыка недоступна (возможна блокировка из-за VPN/региона) или плейлист закрытый. Если включён VPN — отключите его для импорта из Яндекс Музыки.');
    }

    async function importFromUrl(rawUrl) {
      const route = U.detectPlaylistProvider ? U.detectPlaylistProvider(rawUrl) : null;
      if (!route) throw new Error('Введите ссылку на плейлист или альбом');

      let result = null;
      if (route.provider === 'spotify') result = await importSpotify(route);
      else if (route.provider === 'yandex') result = await importYandexMusic(route);
      else result = await importYouTube(route);

      if (!result || !Array.isArray(result.tracks) || !result.tracks.length) {
        throw new Error('В плейлисте не найдено треков');
      }
      return result;
    }

    return { importFromUrl };
  }

  window.MintPyMobileImporters = { createPlaylistImporter };
})();
