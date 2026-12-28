<div align="center">

<img src="assets/mintpy-logo.png" width="156" alt="MintPy logo">

# MintPy

### Атмосферный Zen-аудиоплеер для Windows и Android: нативный C++20/WebView2 движок, Dynamic Island, живые WebGL/видео-обои и 10-полосный Hi-Fi эквалайзер

[![Platform](https://img.shields.io/badge/platform-Windows%20%7C%20Android-0078D4?style=flat-square&logo=windows)](../../releases)
[![Desktop](https://img.shields.io/badge/Desktop-C%2B%2B20%20%2B%20WebView2-00599C?style=flat-square&logo=cplusplus)](native/CMakeLists.txt)
[![Android](https://img.shields.io/badge/Android-Java%20Service%20%2B%20IndexedDB-3DDC84?style=flat-square&logo=android)](android/AndroidManifest.xml)
[![Version](https://img.shields.io/badge/version-6.3.1-emerald?style=flat-square)](../../releases)
[![License](https://img.shields.io/badge/license-Non--Commercial-orange?style=flat-square)](LICENSE)

[Скачать релиз](../../releases) · [Возможности](#возможности) · [Архитектура проекта](#архитектура-и-структура-проекта) · [Сборка и тесты](#разработка-и-сборка)

</div>

---

**MintPy v6.3.1** — лёгкий модульный аудиоплеер с нулевыми внешними `npm`-зависимостями: нативный клиент для Windows (`~5.3 МБ` C++20 + WebView2) и приложение для Android (`~2.5 МБ` APK с фоновым `PlaybackService`, офлайн-кэшем и `IndexedDB`). Объединяет локальную фонотеку, музыкальный поиск и волну похожих треков YouTube Music без мусорных роликов, импорт плейлистов, Wi-Fi QR-синхронизацию, 10-полосный Hi-Fi эквалайзер, плавающий Dynamic Island и живые видео/WebGL-обои.

---

## Возможности

### 🎵 Звуковой движок, поиск и синхронизация
- **Локальная музыка**: поддержка `MP3`, `FLAC`, `OGG`, `M4A` и `WAV` с нативным C++ сканером тегов и SHA1-обложек (`native/src/tag_scanner.cpp`).
- **Устойчивый онлайн-поток и офлайн-кэш**: многоуровневый резолвер (`ANDROID_VR` → `IOS` → `ANDROID` → `WEB_REMIX` → `Piped` / `yt-dlp`), защищённый локальный loopback-прокси (`127.0.0.1`), **прямой поиск по ссылке YouTube / YouTube Music**, точная волна рекомендаций (`WatchNext`) и **офлайн-кэш треков на ПК** (`.m4a` с мгновенным стартом и HTTP `206 Range`).
- **Dual-Deck WebAudio**: бесшовный кроссфейд (`0–12 с`), RMS-нормализация громкости и **10-полосный Hi-Fi эквалайзер** с пресетами и живой SVG-кривой АЧХ (на Android — аппаратный `Equalizer` в `PlaybackService`).
- **Перенос плейлистов и Wi-Fi QR-синхронизация**: импорт плейлистов и альбомов из **Яндекс Музыки**, **Spotify** и **YouTube / YouTube Music**, локальный сервер `LanSyncServer` для быстрого обмена библиотекой с телефоном по QR-коду с одноразовым 6-значным PIN и JSON-бэкап.

### ✨ Визуальные миры, Dynamic Island и кастомизация
- **6 миров на ПК и 9 тем на Android** (в Dark и Light режимах): *Japanese Zen*, *Lo-Fi Chill*, *Deep Ocean*, *Synthwave 80s*, *Forest Zen*, *Glass Aurora* (+ мобильные *Sakura Night*, *Midnight Gold*, *Cyberpunk*).
- **Коллекционные виниловые диски (`1024×1024`)**: уникальная пластинка для каждой темы с регулировкой прозрачности (`0–100%`) на главном экране.
- **Живые WebGL-обои и галерея своих фонов**: шейдеры `wallpaper-shader.js`, аппаратное воспроизведение загруженных видео/фото-обоев (`.mp4`, `.webm`, `.jpg`, `.png`, `.webp`, `.gif`) с мини-превью — пользовательские видео продолжают работать независимо от тумблера погодных/световых эффектов.
- **Читаемость поверх видео-обоев**: 3 уровня выделения кнопок интерфейса, выбор шрифта и настраиваемый цвет текста.
- **Плавающий Dynamic Island («Мини-островок»)** на ПК: 2 сменных стиля (**Cinema** и **Vinyl Deck**) с точной OS-обрезкой `SetWindowRgn`, кастомными фото/видео-обоями и адаптивной палитрой FFT-визуализатора, физическими portal/spring переходами, **120fps jelly-перетаскиванием** к верхнему или боковым краям, бегущей строкой, скрытием в полноэкранных играх/видео, глобальной горячей клавишей (`Alt+I`) и автозапуском с Windows (обычное окно / `--start-mini` / `--start-tray`).
- **Дополнительно**: тактильные анимации (`ui-fx.js`), Discord Rich Presence, караоке-тексты `LRCLIB`, 5 слоёв звуков природы, таймер сна и двуязычный интерфейс (`RU` / `EN`).

---

## Установка

Готовые сборки на странице [Releases](../../releases):

- **`MintPy-Setup.exe`** — компактный установщик Windows x64.
- **`MintPy-Portable-v6.3.1-win64.zip`** — портативная версия для Windows x64 без установки.
- **`MintPy-v6.3.1.apk`** — подписанный APK для Android 7.0+ (схемы подписи `v2/v3`).

> [!NOTE]
> **Про предупреждение Windows SmartScreen при первом запуске**
> Поскольку MintPy — независимый open-source проект без платного коммерческого EV-сертификата подписи, Windows при первом открытии скачанного из браузера `.exe` может показать окно «Система Windows защитила ваш компьютер». Это стандартное поведение для всех новых неподписанных сборок: нажмите **«Подробнее» → «Выполнить в любом случае»**. Все релизы автоматически собираются из открытого кода прямо на серверах GitHub Actions.

---

## Архитектура и структура проекта

Проект разделён на компактные модули без внешних `npm`-зависимостей, с единым источником версии в [`package.json`](package.json):

```text
mintpy/
├── native/                     # Нативный Windows-хост (C++20, Win32, WebView2, WinHTTP, Winsock2)
│   ├── include/                # Заголовки, JS-мост (js_bridge.h), MiniIslandController, LanSyncServer
│   ├── src/                    # main.cpp, mini_island.cpp, lan_sync.cpp, http_client.cpp,
│   │                           # audio_proxy.cpp, data_store.cpp, tag_scanner.cpp, discord_ipc.cpp
│   └── res/                    # Ресурсы и иконка приложения
├── android/                    # Standalone Android-проект (Java + XML)
│   ├── AndroidManifest.xml     # Манифест (версия подставляется при сборке)
│   ├── res/values/             # Строки и системная тема
│   └── java/com/mintpy/app/    # MainActivity.java, PlaybackService.java, LocalAudioProxy.java
├── shared/                     # Общие модули для ПК, Android и Node-тестов
│   ├── utils.js                # Версия, экранирование, парсер LRC, роутер импорта, парсер поиска
│   ├── eq.js                   # 10-полосный эквалайзер и пресеты (MintPyEQ)
│   ├── lyrics.js               # Синхронизированные тексты LRCLIB
│   ├── ambient.js              # WebAudio-синтезатор звуков природы
│   └── sleep-timer.js          # Таймер сна с плавным затуханием
├── src/                        # Десктопный фронтенд
│   ├── css/                    # base.css, themes.css, features.css, mini-player.css, animations.css
│   ├── i18n.js                 # Локализация RU / EN
│   ├── themes-config.js        # Палитры и фразы 6 миров
│   ├── mini-island.js          # Контроллер Dynamic Island (FFT, marquee, жесты)
│   ├── qr-mini.js              # Автономный QR-генератор на canvas
│   ├── ui-fx.js                # Микро-хореография, искры и рипплы
│   ├── wallpaper-shader.js     # WebGL-шейдеры и двухдековый видеоплеер обоев
│   ├── sakura.js               # Атмосферные частицы
│   └── main.js                 # Контроллер десктопного плеера
├── src_mobile/                 # Мобильный фронтенд для Android WebView
│   ├── css/                    # base.css, themes.css, player.css, animations.css
│   ├── bridge/                 # storage.js (IndexedDB), youtube.js, importers.js, mobile-bridge.js
│   ├── themes-config.js        # Конфигурация мобильных тем и пресетов
│   ├── ui-fx.js                # Свайп треков и тач-эффекты
│   ├── wallpaper-shader.js     # Шейдеры и пользовательские обои
│   └── main.js                 # Контроллер мобильного плеера
├── scripts/                    # check-syntax.js, build-cpp.ps1, build-installer.ps1, build-android-apk.py
└── tests/                      # Тесты архитектуры, CSS-лимита, путей и общих модулей
```

---

## Разработка и сборка

Внешние `npm`-пакеты не требуются (`node_modules` отсутствует). Основные команды:

```powershell
# Проверка синтаксиса всех JS-модулей
npm run check

# Запуск архитектурных и модульных тестов
npm test

# Сборка отдельных платформ
npm run build:native      # -> releases/MintPy-Native.exe
npm run build:installer   # -> releases/MintPy-Setup.exe + releases/MintPy-Portable-v6.3.1-win64.zip
npm run build:apk         # -> releases/MintPy-v6.3.1.apk

# Полная проверка и сборка всех релизов одной командой
npm run build:all
```

---

## Автор и Лицензия

- **Автор и владелец проекта**: **Иван** ([Dasert](https://github.com/dasert45t15) / **Волтер**).
- Лицензия: **MintPy Non-Commercial Public License** ([LICENSE](LICENSE)) — свободное бесплатное использование; продажа, выдача изменённого кода за собственный продукт и любое коммерческое использование без письменного согласования с владельцем проекта запрещены.
