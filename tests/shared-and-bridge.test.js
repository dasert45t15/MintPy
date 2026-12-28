const test = require('node:test');
const assert = require('node:assert/strict');
const U = require('../shared/utils.js');
const EQ = require('../shared/eq.js');

test('esc() escapes HTML special characters safely', () => {
  assert.equal(U.esc('<script>"hi" & \'bye\'</script>'), '&lt;script&gt;&quot;hi&quot; &amp; &#39;bye&#39;&lt;/script&gt;');
  assert.equal(U.esc(null), '');
  assert.equal(U.esc(42), '42');
});

test('fmtTime() and parseDurationText() handle minutes and hours accurately', () => {
  assert.equal(U.fmtTime(0), '0:00');
  assert.equal(U.fmtTime(65.9), '1:05');
  assert.equal(U.fmtTime(3661), '1:01:01');
  assert.equal(U.fmtTime(-5), '0:00');
  assert.equal(U.fmtTime(NaN), '0:00');

  assert.equal(U.parseDurationText('3:45'), 225);
  assert.equal(U.parseDurationText('1:02:05'), 3725);
  assert.equal(U.parseDurationText('LIVE'), 0);
});

test('sanitizeLyricsQuery() strips video/remaster noise while preserving song titles', () => {
  assert.equal(
    U.sanitizeLyricsQuery('Nujabes - Feather (Official Audio) [Remastered 4K] | Chillhop'),
    'Nujabes - Feather'
  );
  assert.equal(
    U.sanitizeLyricsQuery('Midnight City feat. M83 (Visualizer)'),
    'Midnight City'
  );
});

test('parseLrc() parses multi-timestamp and millisecond LRC lines in sorted order', () => {
  const raw = [
    '[00:12.50] Second line',
    '[00:04.00][00:20.25] Chorus hook',
    '[00:08:10] Colon millis',
    '[00:16.00]   '
  ].join('\n');

  const parsed = U.parseLrc(raw);
  assert.equal(parsed.length, 5);
  assert.deepEqual(parsed[0], { time: 4, text: 'Chorus hook' });
  assert.deepEqual(parsed[1], { time: 8.1, text: 'Colon millis' });
  assert.deepEqual(parsed[2], { time: 12.5, text: 'Second line' });
  assert.deepEqual(parsed[3], { time: 16, text: '♪' });
  assert.deepEqual(parsed[4], { time: 20.25, text: 'Chorus hook' });
});

test('detectPlaylistProvider() routes Spotify, Yandex Music, and YouTube URLs accurately', () => {
  const sp = U.detectPlaylistProvider('open.spotify.com/intl-de/playlist/37i9dQZF1DXcBWIGoYBM5M');
  assert.equal(sp.provider, 'spotify');
  assert.equal(sp.embedUrl, 'https://open.spotify.com/embed/playlist/37i9dQZF1DXcBWIGoYBM5M');

  const ymPl = U.detectPlaylistProvider('https://music.yandex.ru/users/yamusic-chill/playlists/1005');
  assert.equal(ymPl.provider, 'yandex');
  assert.equal(ymPl.yandexUser, 'yamusic-chill');
  assert.equal(ymPl.yandexKind, '1005');

  const ymAlb = U.detectPlaylistProvider('https://music.yandex.ru/album/987654');
  assert.equal(ymAlb.provider, 'yandex');
  assert.equal(ymAlb.yandexAlbumId, '987654');

  const ytList = U.detectPlaylistProvider('https://www.youtube.com/watch?v=dQw4w9WgXcQ&list=PL12345_abc');
  assert.equal(ytList.provider, 'youtube');
  assert.equal(ytList.listId, 'PL12345_abc');
  assert.equal(ytList.videoId, 'dQw4w9WgXcQ');

  const ytShort = U.detectPlaylistProvider('https://youtu.be/dQw4w9WgXcQ');
  assert.equal(ytShort.provider, 'youtube');
  assert.equal(ytShort.videoId, 'dQw4w9WgXcQ');
});

test('parseInnertubeSearch() extracts deduplicated tracks cleanly', () => {
  const mock = {
    contents: {
      twoColumnSearchResultsRenderer: {
        primaryContents: {
          sectionListRenderer: {
            contents: [{
              itemSectionRenderer: {
                contents: [
                  {
                    videoRenderer: {
                      videoId: 'abc12345678',
                      title: { runs: [{ text: 'Lofi Study Beat' }] },
                      ownerText: { runs: [{ text: 'Chill Channel' }] },
                      thumbnail: { thumbnails: [{ url: 'https://img/low.jpg' }, { url: 'https://img/hq.jpg' }] },
                      lengthText: { simpleText: '2:30' }
                    }
                  },
                  {
                    videoRenderer: {
                      videoId: 'abc12345678',
                      title: { simpleText: 'Duplicate' }
                    }
                  }
                ]
              }
            }]
          }
        }
      }
    }
  };

  const tracks = U.parseInnertubeSearch(mock);
  assert.equal(tracks.length, 1);
  assert.deepEqual(tracks[0], {
    id: 'yt:abc12345678',
    title: 'Lofi Study Beat',
    artist: 'Chill Channel',
    artwork: 'https://img/hq.jpg',
    duration: 150,
    source: 'youtube'
  });
});

test('isLikelyMusicTrack() filters out shop videos, vlogs, podcasts, and shorts while keeping songs', () => {
  assert.equal(U.isLikelyMusicTrack({ title: 'Nujabes - Feather', artist: 'Nujabes', duration: 175 }), true);
  assert.equal(U.isLikelyMusicTrack({ title: 'Jujutsu Kaisen Opening - SPECIALZ', artist: 'King Gnu', duration: 239 }), true);
  assert.equal(U.isLikelyMusicTrack({ title: 'Обзор магазина электроники и распаковка покупок', artist: 'TechVlog', duration: 640 }), false);
  assert.equal(U.isLikelyMusicTrack({ title: 'Подкаст #12 — интервью о бизнесе', artist: 'TalkShow', duration: 2400 }), false);
  assert.equal(U.isLikelyMusicTrack({ title: 'Funny #shorts meme', artist: 'Clips', duration: 18 }), false);
  assert.equal(U.isLikelyMusicTrack({ title: '2 Hour Chillhop Mix', artist: 'Chillhop', duration: 7200 }, { allowLong: false }), false);
  assert.equal(U.isLikelyMusicTrack({ title: '2 Hour Chillhop Mix', artist: 'Chillhop', duration: 7200 }, { allowLong: true }), true);
});

test('parseWatchNextRelated() strictly requires YouTube MUSIC badge on lockupViewModel items', () => {
  const mockNext = {
    contents: {
      twoColumnWatchNextResults: {
        secondaryResults: {
          secondaryResults: {
            results: [
              {
                lockupViewModel: {
                  contentId: 'mus12345678',
                  metadata: {
                    lockupMetadataViewModel: {
                      title: { content: 'King Gnu - SPECIALZ' },
                      metadata: {
                        contentMetadataViewModel: {
                          metadataRows: [{ metadataParts: [{ text: { content: 'King Gnu' } }] }]
                        }
                      }
                    }
                  },
                  contentImage: {
                    thumbnailViewModel: {
                      image: { sources: [{ url: 'https://i.ytimg.com/vi/mus12345678/hqdefault.jpg' }] },
                      overlays: [
                        {
                          thumbnailBottomOverlayViewModel: {
                            badges: [
                              {
                                thumbnailBadgeViewModel: {
                                  text: '3:59',
                                  icon: { sources: [{ clientResource: { imageName: 'MUSIC' } }] }
                                }
                              }
                            ]
                          }
                        }
                      ]
                    }
                  }
                }
              },
              {
                lockupViewModel: {
                  contentId: 'vlg99999999',
                  metadata: {
                    lockupMetadataViewModel: {
                      title: { content: 'I Built A Giant Store!' },
                      metadata: {
                        contentMetadataViewModel: {
                          metadataRows: [{ metadataParts: [{ text: { content: 'Random Vlogger' } }] }]
                        }
                      }
                    }
                  },
                  contentImage: {
                    thumbnailViewModel: {
                      image: { sources: [{ url: 'https://i.ytimg.com/vi/vlg99999999/hqdefault.jpg' }] },
                      overlays: [
                        {
                          thumbnailBottomOverlayViewModel: {
                            badges: [{ thumbnailBadgeViewModel: { text: '12:10' } }]
                          }
                        }
                      ]
                    }
                  }
                }
              }
            ]
          }
        }
      }
    }
  };

  const related = U.parseWatchNextRelated(mockNext);
  assert.equal(related.length, 1);
  assert.equal(related[0].id, 'yt:mus12345678');
  assert.equal(related[0].duration, 239);
});

test('MintPyEQ provides 10-band graphic EQ presets and migrates legacy 3-band settings', () => {
  assert.equal(EQ.BANDS.length, 10);
  assert.equal(EQ.BANDS[0].freq, 32);
  assert.equal(EQ.BANDS[9].freq, 16000);
  assert.equal(EQ.PRESETS.bass.gains.length, 10);
  const migrated = EQ.normalizeBands10({ eqBands: { low: 6, mid: 0, high: -4 } });
  assert.equal(migrated.length, 10);
  assert.equal(migrated[0], 6);
  assert.equal(migrated[9], -4);
});

test('parseYouTubeMusicRadio() parses direct & wrapped RDAMVM items and skips non-music/seed tracks', () => {
  const mockRadio = {
    contents: {
      singleColumnMusicWatchNextResultsRenderer: {
        tabbedRenderer: {
          watchNextTabbedResultsRenderer: {
            tabs: [{
              tabRenderer: {
                content: {
                  musicQueueRenderer: {
                    content: {
                      playlistPanelRenderer: {
                        contents: [
                          {
                            playlistPanelVideoRenderer: {
                              videoId: 'seed0000001',
                              title: { runs: [{ text: 'Seed Song' }] },
                              longBylineText: { runs: [{ text: 'Seed Artist' }] },
                              lengthText: { runs: [{ text: '3:10' }] }
                            }
                          },
                          {
                            playlistPanelVideoRenderer: {
                              videoId: 'trk11111111',
                              title: { runs: [{ text: 'Blinding Lights' }] },
                              longBylineText: { runs: [{ text: 'The Weeknd' }, { text: ' • ' }, { text: 'After Hours' }, { text: ' • ' }, { text: '2020' }] },
                              lengthText: { runs: [{ text: '3:20' }] },
                              thumbnail: { thumbnails: [{ url: 'https://img/low.jpg' }, { url: 'https://img/hi.jpg' }] }
                            }
                          },
                          {
                            playlistPanelVideoWrapperRenderer: {
                              primaryRenderer: {
                                playlistPanelVideoRenderer: {
                                  videoId: 'trk22222222',
                                  title: { runs: [{ text: 'Starboy' }] },
                                  longBylineText: { runs: [{ text: 'The Weeknd' }] },
                                  lengthText: { simpleText: '3:50' },
                                  thumbnail: { thumbnails: [{ url: 'https://img/sb.jpg' }] }
                                }
                              }
                            }
                          },
                          {
                            playlistPanelVideoRenderer: {
                              videoId: 'mix99999999',
                              title: { runs: [{ text: '5 Hour Podcast Interview' }] },
                              longBylineText: { runs: [{ text: 'Talk Radio' }] },
                              lengthText: { runs: [{ text: '5:00:00' }] }
                            }
                          }
                        ]
                      }
                    }
                  }
                }
              }
            }]
          }
        }
      }
    }
  };

  const radio = U.parseYouTubeMusicRadio(mockRadio, 25, 'seed0000001');
  assert.equal(radio.length, 2);
  assert.deepEqual(radio[0], {
    id: 'yt:trk11111111',
    title: 'Blinding Lights',
    artist: 'The Weeknd',
    album: 'After Hours',
    artwork: 'https://img/hi.jpg',
    duration: 200,
    source: 'youtube'
  });
  assert.equal(radio[1].id, 'yt:trk22222222');
  assert.equal(radio[1].duration, 230);
});

test('normalizeTrackSignature() collapses official video/audio/remaster variants to a matching signature', () => {
  const s1 = U.normalizeTrackSignature({ artist: 'The Weeknd', title: 'Blinding Lights (Official Video)' });
  const s2 = U.normalizeTrackSignature({ artist: 'The Weeknd - Topic', title: 'Blinding Lights [Remastered 4K]' });
  assert.equal(s1, 'the weeknd::blinding lights');
  assert.equal(s1, s2);
});

test('rankWaveCandidates() excludes history/dislikes/duplicates, caps artist repetition, and applies wave mode scoring', () => {
  const candidates = [{
    reason: 'Similar',
    tracks: [
      { id: 'yt:hist1111111', title: 'Played Track', artist: 'Artist A', duration: 200 },
      { id: 'yt:dup22222222', title: 'Played Track (Official Audio)', artist: 'Artist A', duration: 205 },
      { id: 'yt:dis33333333', title: 'Blocked Song', artist: 'Artist B', duration: 190 },
      { id: 'yt:fam44444444', title: 'Known Artist Song', artist: 'Fav Artist', duration: 210 },
      { id: 'yt:new55555555', title: 'Fresh Discovery 1', artist: 'New Artist 1', duration: 195 },
      { id: 'yt:new66666666', title: 'Fresh Discovery 2', artist: 'New Artist 1', duration: 205 },
      { id: 'yt:new77777777', title: 'Fresh Discovery 3', artist: 'New Artist 1', duration: 215 }
    ]
  }];
  const taste = { artists: {}, dislikedIds: ['yt:dis33333333'], dislikedSigs: [] };
  const history = [{ id: 'yt:hist1111111', title: 'Played Track', artist: 'Artist A', duration: 200 }];
  const favorites = [{ id: 'yt:fav00000001', title: 'Old Hit', artist: 'Fav Artist', duration: 200 }];

  const discoverList = U.rankWaveCandidates(candidates, {
    mode: 'discover',
    context: 'wave',
    history,
    favorites,
    tasteProfile: taste,
    maxResults: 5,
    maxPerArtist: 2
  });
  assert.equal(discoverList.some((t) => t.id === 'yt:hist1111111'), false);
  assert.equal(discoverList.some((t) => t.id === 'yt:dup22222222'), false);
  assert.equal(discoverList.some((t) => t.id === 'yt:dis33333333'), false);
  // New Artist 1 capped at 2 tracks max, ranked above Fav Artist in discover mode
  assert.equal(discoverList[0].artist, 'New Artist 1');
  assert.equal(discoverList.filter((t) => t.artist === 'New Artist 1').length, 2);

  const familiarList = U.rankWaveCandidates(candidates, {
    mode: 'familiar',
    context: 'wave',
    history,
    favorites,
    tasteProfile: taste,
    maxResults: 5,
    maxPerArtist: 2
  });
  assert.equal(familiarList[0].id, 'yt:fam44444444');
});

test('isMixOrCompilationQuery() and scoreSearchRelevance() route playlist/sleep mixes accurately', () => {
  assert.equal(U.isMixOrCompilationQuery('плейлист для сна'), true);
  assert.equal(U.isMixOrCompilationQuery('утренний плейлист'), true);
  assert.equal(U.isMixOrCompilationQuery('slowed reverb mix'), true);
  assert.equal(U.isMixOrCompilationQuery('The Weeknd Blinding Lights'), false);

  assert.equal(U.isLikelyMusicTrack('ночной плейлист для сна', 'Channel', 2861, 'плейлист для сна'), true);
  assert.equal(U.isLikelyMusicTrack('Утренний плейлист || вайб', 'Author', 1983, 'утренний плейлист'), true);

  const exactRel = U.scoreSearchRelevance({ title: 'Утренний плейлист с вайбом', artist: 'Zen' }, 'утренний плейлист');
  const looseRel = U.scoreSearchRelevance({ title: 'Четыре тридцать', artist: 'Random' }, 'утренний плейлист');
  assert.equal(exactRel.isRelevant, true);
  assert.equal(looseRel.isRelevant, false);
  assert.ok(exactRel.score > looseRel.score);
});

test('rankWaveCandidates() rewards multi-seed consensus and avoids adjacent duplicate artists', () => {
  const seed1 = {
    reason: 'Seed 1',
    tracks: [
      { id: 'yt:aaa11111111', title: 'Alpha 1', artist: 'Artist Alpha', duration: 200 },
      { id: 'yt:aaa22222222', title: 'Alpha 2', artist: 'Artist Alpha', duration: 205 },
      { id: 'yt:bbb11111111', title: 'Beta 1', artist: 'Artist Beta', duration: 210 },
      { id: 'yt:con99999999', title: 'Shared Pick', artist: 'Artist Gamma', duration: 195 }
    ]
  };
  const seed2 = {
    reason: 'Seed 2',
    tracks: [
      { id: 'yt:ddd11111111', title: 'Delta 1', artist: 'Artist Delta', duration: 215 },
      { id: 'yt:con99999999', title: 'Shared Pick', artist: 'Artist Gamma', duration: 195 }
    ]
  };
  const ranked = U.rankWaveCandidates([seed1, seed2], {
    mode: 'all',
    context: 'wave',
    tasteProfile: { artists: {}, dislikedIds: [], dislikedSigs: [] },
    maxResults: 5,
    maxPerArtist: 2
  });
  // Consensus track from both seeds takes top rank
  assert.equal(ranked[0].id, 'yt:con99999999');
  // Artist Alpha's two tracks must not be placed back-to-back
  for (let i = 1; i < ranked.length; i++) {
    if (ranked[i - 1].artist === 'Artist Alpha') {
      assert.notEqual(ranked[i].artist, 'Artist Alpha');
    }
  }
});

test('detectPlaylistProvider() parses Spotify URLs, URIs, short links, and Yandex UUID vs legacy links', () => {
  const spPl = U.detectPlaylistProvider('https://open.spotify.com/intl-ru/playlist/37i9dQZF1DXcBWIGoYBM5M?si=abc');
  assert.equal(spPl.provider, 'spotify');
  assert.equal(spPl.spotifyType, 'playlist');
  assert.equal(spPl.spotifyId, '37i9dQZF1DXcBWIGoYBM5M');
  assert.equal(spPl.embedUrl, 'https://open.spotify.com/embed/playlist/37i9dQZF1DXcBWIGoYBM5M');
  assert.equal(spPl.needsResolve, false);

  const spUser = U.detectPlaylistProvider('https://play.spotify.com/user/alice/playlist/12345abcde');
  assert.equal(spUser.provider, 'spotify');
  assert.equal(spUser.embedUrl, 'https://open.spotify.com/embed/playlist/12345abcde');

  const spAlbum = U.detectPlaylistProvider('https://open.spotify.com/album/4aawyAB9vmqN3uQ7FjRGTy');
  assert.equal(spAlbum.spotifyType, 'album');
  assert.equal(spAlbum.embedUrl, 'https://open.spotify.com/embed/album/4aawyAB9vmqN3uQ7FjRGTy');

  const spTrack = U.detectPlaylistProvider('https://open.spotify.com/track/4cOdK2wGLETKBW3PvgPWqT');
  assert.equal(spTrack.spotifyType, 'track');
  assert.equal(spTrack.embedUrl, 'https://open.spotify.com/embed/track/4cOdK2wGLETKBW3PvgPWqT');

  const spUri = U.detectPlaylistProvider('spotify:playlist:37i9dQZF1DXcBWIGoYBM5M');
  assert.equal(spUri.provider, 'spotify');
  assert.equal(spUri.embedUrl, 'https://open.spotify.com/embed/playlist/37i9dQZF1DXcBWIGoYBM5M');

  const spLink = U.detectPlaylistProvider('https://spotify.link/xyz123');
  assert.equal(spLink.provider, 'spotify');
  assert.equal(spLink.needsResolve, true);

  const spShort = U.detectPlaylistProvider('https://spoti.fi/abc987');
  assert.equal(spShort.provider, 'spotify');
  assert.equal(spShort.needsResolve, true);

  const ymUuid = U.detectPlaylistProvider('https://music.yandex.ru/playlists/lk.123e4567-e89b-12d3-a456-426614174000');
  assert.equal(ymUuid.provider, 'yandex');
  assert.equal(ymUuid.yandexUuid, 'lk.123e4567-e89b-12d3-a456-426614174000');
  assert.equal(ymUuid.yandexKind, '');

  const ymLegacy = U.detectPlaylistProvider('https://music.yandex.ru/users/someuser/playlists/1000');
  assert.equal(ymLegacy.provider, 'yandex');
  assert.equal(ymLegacy.yandexUser, 'someuser');
  assert.equal(ymLegacy.yandexKind, '1000');
  assert.equal(ymLegacy.yandexUuid, '');
});

test('cleanImportedTrackQuery() strips NBSP, feat/remaster suffixes, and separates primary artist & bare title', () => {
  const c1 = U.cleanImportedTrackQuery('KAROL G,\u00A0Judeline,\u00A0rusowsky', 'BbY WOW (feat. Someone) (2024 Remaster)');
  assert.equal(c1.primaryArtist, 'KAROL G');
  assert.equal(c1.cleanArtist, 'KAROL G, Judeline, rusowsky');
  assert.equal(c1.bareTitle, 'BbY WOW');
  assert.equal(c1.simpleQuery, 'KAROL G BbY WOW');

  const c2 = U.cleanImportedTrackQuery('Король и Шут', 'Лесник (Remastered) - Live Edition');
  assert.equal(c2.primaryArtist, 'Король и Шут');
  assert.equal(c2.bareTitle, 'Лесник');
  assert.equal(c2.simpleQuery, 'Король и Шут Лесник');
});

test('scoreImportedCandidate() matches Cyrillic case-insensitively, rewards exact duration, and penalizes covers/slowed', () => {
  const orig = { title: 'Лесник', artist: 'Король и Шут - Topic', duration: 192 };
  const slowed = { title: 'Лесник (slowed + reverb)', artist: 'Random Edits', duration: 245 };
  const cover = { title: 'Лесник кавер на гитаре', artist: 'Cover Guy', duration: 190 };

  const sOrig = U.scoreImportedCandidate(orig, 'король и шут', 'лесник', 191);
  const sSlowed = U.scoreImportedCandidate(slowed, 'король и шут', 'лесник', 191);
  const sCover = U.scoreImportedCandidate(cover, 'король и шут', 'лесник', 191);

  assert.ok(sOrig > sSlowed, `expected ${sOrig} > ${sSlowed}`);
  assert.ok(sOrig > sCover, `expected ${sOrig} > ${sCover}`);
  assert.ok(sOrig > 100);
});

test('detectPlaylistProvider() extracts URLs/URIs from share text, /browse/VL..., and Yandex /track/', () => {
  const sharedSp = U.detectPlaylistProvider('Послушай мой плейлист https://open.spotify.com/playlist/37i9dQZF1DXcBWIGoYBM5M?si=123 — огонь!');
  assert.equal(sharedSp.provider, 'spotify');
  assert.equal(sharedSp.spotifyId, '37i9dQZF1DXcBWIGoYBM5M');

  const sharedUri = U.detectPlaylistProvider('Track: spotify:track:4cOdK2wGLETKBW3PvgPWqT');
  assert.equal(sharedUri.provider, 'spotify');
  assert.equal(sharedUri.spotifyType, 'track');
  assert.equal(sharedUri.embedUrl, 'https://open.spotify.com/embed/track/4cOdK2wGLETKBW3PvgPWqT');

  const ytmBrowse = U.detectPlaylistProvider('https://music.youtube.com/browse/VLPLFgquLnL59alCl_2TQvOiD5Vgm1hCaGSI');
  assert.equal(ytmBrowse.provider, 'youtube');
  assert.equal(ytmBrowse.listId, 'PLFgquLnL59alCl_2TQvOiD5Vgm1hCaGSI');

  const ymTrack = U.detectPlaylistProvider('https://music.yandex.ru/album/12345/track/67890');
  assert.equal(ymTrack.provider, 'yandex');
  assert.equal(ymTrack.yandexTrackId, '67890');
  assert.equal(ymTrack.yandexAlbumId, '12345');
});

test('parseLrc() supports long-track [MM:SS] >= 60m and [HH:MM:SS.xx] timestamps', () => {
  const parsed = U.parseLrc('[75:12.50] Long minute line\n[01:15:15.25] Hour format line\n[00:05.00] Intro');
  assert.equal(parsed.length, 3);
  assert.equal(parsed[0].time, 5);
  assert.equal(parsed[1].time, 4512.5);
  assert.equal(parsed[2].time, 4515.25);
});

test('parseYouTubeJson3Captions() merges fragmented ASR events across long durations', () => {
  const mockJson3 = JSON.stringify({
    events: [
      { tStartMs: 0, segs: [{ utf8: 'Привет,' }, { utf8: ' это' }] },
      { tStartMs: 600, segs: [{ utf8: 'длинный трек.' }] },
      { tStartMs: 3600000, segs: [{ utf8: 'Прошёл целый час' }] },
      { tStartMs: 3601000, segs: [{ utf8: 'и субтитры всё ещё синхронизированы!' }] }
    ]
  });
  const lines = U.parseYouTubeJson3Captions(mockJson3);
  assert.equal(lines.length, 2);
  assert.equal(lines[0].time, 0);
  assert.equal(lines[0].text, 'Привет, это длинный трек.');
  assert.equal(lines[1].time, 3600);
  assert.equal(lines[1].text, 'Прошёл целый час и субтитры всё ещё синхронизированы!');
});
