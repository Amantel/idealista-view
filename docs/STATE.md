# idealista-view — состояние проекта

Обновлено: 2026-08-17 (ночь). Этапы 1 и 2 (кроме messaging) работают; идёт первичный бэкфилл.

## Этап 2 — сделано

- **Карта** `/map.html`: Carto Positron (light/dark), зоны, колледж, точки цветом по времени, попапы с фото/ценой/маршрутом, фильтры. Endpoint `GET /api/map-data`.
- **AI-обзор по клику**: кнопка-блок на карточке → `POST /api/listings/:id/ai-review` → headless `claude -p` (подписка юзера, без API-ключа) смотрит текст+фото → `{verdict good/ok/bad/suspicious, score, summary, redFlags}` по-русски → в `listings.ai` навсегда, «Обновить» перезаказывает. Очереди нет намеренно — юзер ждёт (пульс+счётчик+этапы). Промпт обязан оценивать цену против района. Профиль кейса редактируется в UI (`config/ai-profile.txt`, GET/PUT `/api/ai-profile`) — санитизации нет намеренно (локальный инструмент).
- **Оба варианта добирания**: пешком И транзит бейджами (`commute.alternatives`); ожидание посадки = медианный интервал маршрута из GTFS `frequencies.txt`/расписаний ÷ 2, кап 8 мин (см. память: считаем средний случай, не «выехать сейчас» как Google).
- **Синк с idealista**: Favourites→liked, Discarded→hidden (`sync-idealista-lists.js`, в `npm run daily`). ♥ в UI — индикатор, не кнопка.
- **UI**: вертикальные карточки фото-сверху 3:2, грид 1-3 колонки до 1480px, карусель фото стрелками, AI-панель «AI · наш обзор» с корешком, свёрнутые red flags, ужатая шапка, `content-visibility` для 600+ карточек.
- Тестов: 81.

## Этап 2 — не сделано

- **Messaging** (compose+send по клику, inbox переписок) — спека в specs/2026-08-17-stage2-*, нужен пробник контакт-формы и разметки /conversations.
- Map-pins bulk coords (`listingmapajaxgrouped.ajax`) — отдельная сессия, не завершена.

## Что сделано (этап 1 — весь конвейер)

| Компонент | Статус | Файлы |
|---|---|---|
| Mongo :27018 в Colima (отдельный от рабочего brside) | ✅ | docker-compose.yml |
| GTFS Мадрида в Mongo (метро 290 + EMT 4894 + cercanías 115 остановок, 2.4М stop_times) | ✅ | src/gtfs/load-gtfs.js |
| Кодек shape-ссылок idealista (encoded polyline, побайтовый round-trip) | ✅ | src/lib/shape.js |
| Гео-утилиты (haversine, круги, union, simplify) | ✅ | src/lib/geo.js |
| Zone-builder: изохроны ORS + RAPTOR-lite (0–1 пересадка) → 10 полигонов поиска | ✅ | src/zones/* |
| Превью зон на карте (Leaflet, слои, подписи остановок) | ✅ | src/zones/preview.js → data/zones-preview.html |
| Скрейпер: Playwright persistent profile + fetch-детали | ✅ | src/scraper/scrape.js, extract.js, parse-html.js |
| Enricher: время/маршрут до колледжа без внешних API | ✅ | src/enrich/* |
| Web UI :3333 «мадридская редакционка» | ✅ | src/web/* |
| Синк Favourites/Discarded с idealista → liked/hidden | ✅ (в очереди на первый прогон) | src/scraper/sync-idealista-lists.js |
| Тесты | ✅ 45/45 | test/*.test.js |

Цель: Colegio Santa María de Yermo FESD, C. de Gaztambide 91 → **40.4410303, -3.7165381** (точка OSM самой школы; юзерская точка была смещена на ~370 м).

## Ключевые решения (и почему)

- **Бесплатный стек маршрутов**: ORS (изохроны пешком) + GTFS + собственный RAPTOR-lite вместо Google API. Причина: $0, офлайн в ежедневном цикле, средние времена и нужны.
- **Предрасчётная таблица** `stop_college_times` (остановка → минуты до колледжа): считается раз при построении зон; enricher — чистый lookup + геометрия. Ежедневный цикл не ходит во внешние API вообще.
- **Реализм времени**: ожидание посадки (метро 3 / автобус 6 / rail 8 мин), штраф пересадки 2 мин, сервис-окно 07–21 (ночные N*/NC* выброшены; fallback на нефильтрованные рейсы — только для шаблонных фидов метро/rail). Эффект: достижимых остановок 1745 → 362, полигонов 21 → 10.
- **Скрейпинг деталей — same-origin fetch** из контекста страницы, не рендер: 2 лёгких GET на квартиру. Причина: DataDome забанил рендер в 3 вкладки; fetch-режим прошёл ~950 квартир без бана.
- **Идемпотентность**: upsert по idealistaId; повторный прогон качает только новых; пропавшие → `status: gone`.
- **Лайки**: источник истины — idealista, к нам one-way синком (♥ в UI — индикатор, не кнопка). Скрытие ✕ — локальное + синк discarded.
- **Автобус — царь**: 266 из 362 остановок заезжают автобусом (метро 96). EMT в расчётах обязателен.
- **Один браузерный профиль** `~/.idealista-view-profile` — все процессы с браузером (scrape, sync, пробники) строго по очереди (`pgrep -f scraper/scrape.js`).

## Реверс-инжиниринг idealista (проверено вживую, август 2026)

- **Поиск по области (список)**: `/en/areas/alquiler-viviendas/con-<фильтры>/?shape=((polyline))` — **слэш перед `?` обязателен**, иначе редирект на главную. Фильтры в path-сегменте `con-` через запятую: `alquiler-temporal`, `precio-hasta_2000`, `estudios`, `de-un-dormitorio`, `de-dos-dormitorios`, `un-bano`. Пагинация `pagina-N?shape=...` (shape сохраняется).
- **`/mapa-google`** — карта с JS-пинами, серверного списка нет, для скрейпа бесполезна.
- **Shape** = Google encoded polyline (precision 5) в `(( ))`, URL-энкодинг RFC 3986 strict (скобки тоже эскейпятся).
- **Координаты квартиры**: только на подстранице `/inmueble/<id>/mapa`, в сыром HTML — внутри URL статической карты Google: `center=<lat>%2C<lng>` + `zoom`. В HTML деталки координат нет. В списке — тоже нет.
- **Точность**: `mapConfig.markerVisible`: 2 = улица без номера (±100–200 м), 3 = только район. Точный маркер в аренде не встречен. Центры кругов проверены юзером: 3/3 совпали.
- **Данные деталки**: inline `var config` (propertyId, userAuthenticated) + `adMultimediasInfo` (title, price, features, фото). Описание — `<div class="comment">`.
- **Пины карты (все точки зоны разом)**: `GET /en/ajax/listingcontroller/listingmapajaxgrouped.ajax?...&northEast=..&southWest=..&zoom=..&shape=..&adfilter_*=..` — кластеризуется по зуму. В работе у фоновой задачи map-pins (пока не внедрено).
- **mt1.idealista.com** `/22/tiles/json/web/es/zoom{z}/{x}/{y}.json` — полигоны административных зон (id вида `0-EU-ES-28-07-001-079-...`, `shortUri`) — **без DataDome, голым curl**. Запасной путь: поиск нативными district-URL вместо shape.
- **Шум** (не трогать): `maps.googleapis.com/*`, `*.properties` (переводы UI), AB Tasty, Outbrain/FB/doubleclick, `col.idealista.com/toto`.
- **Чаты**: `/en/conversations/<id>` — есть у юзера, разметка не вскрыта (этап 2).
- **Контакт-форма**: `urlAddFavorite: '/add-favorite.htm'` в config; POST-цель формы сообщения не вскрыта (этап 2, один пробник).
- **DataDome**: банит быстрый рендер (3 вкладки ≈ 1 стр/сек — бан за ~10 мин), терпит вежливый fetch (пауза 4–9 с). Капча — слайдер, чистится вручную юзером в headed-окне. Профиль после чистки живёт.

## Анти-детект

- **patchright** (drop-in замена playwright) — убраны следы автоматизации. Стоит и используется.
- Запасной: **camoufox** (Firefox-форк, C++ стелс) — если DataDome снова начнёт кусаться.

## GTFS-фиды (проверенные URL, в config/default.json)

- metro: CRTM arcgis item `5c7f2951962540d69ffe8f640d94c246` (M4, 1.5 МБ, frequency-based шаблоны)
- emt: CRTM arcgis item `868df0e58fca47e79b942902dffd7da0` (M6, 18 МБ)
- cercanias: Renfe `fomento_transit.zip` (вся Испания → bbox-фильтр Мадрида). CRTM-овский «GTFS Cercanías» — заглушка 6 КБ, не использовать. ssl.renfe.com не отвечает Node-fetch — качается через curl-fallback.

## Операционка

```bash
docker compose up -d               # mongo :27018
npm run scrape -- --login          # первый вход (разово; куки живут в профиле)
npm run zones -- --search yermo    # пересчёт зон (при смене точки/лимитов)
node src/zones/preview.js          # data/zones-preview.html — зоны на карте
npm run daily                      # обход → синк лайков → маршруты
npm run web                        # UI на :3333
npm run ai-review                  # (этап 2, будет)
```

Конфиги: `config/default.json` (mongo, ORS-ключ из .env, паузы скрейпера, GTFS), `config/searches/yermo.json` (точка, лимиты, фильтры idealista). ORS-ключ в `.env` (gitignored).

## Текущие цифры (на момент записи)

- Основная зона поиска: 899 объектов под фильтрами (temporal, ≤2000€, студия/1/2, ≥1 ванная); всего live по 10 полигонам: 935.
- Бэкфилл идёт fetch-режимом (~270+ скачано на момент записи), автопилот энричит каждые 10 мин, финал — авточистка описаний.
- 45/45 тестов.

## Известные хвосты

- Фоновая задача **map-pins** (отдельная сессия): внедрить `listingmapajaxgrouped.ajax` — координаты зоны одним запросом, деталка тогда нужна только ради фото/описания.
- Обновление цены по карточке поиска без захода в деталь (дешёвый апдейт).
- Названия остановок капсом местами (частично причёсано titleCaseName).
- Этап 2 — спека написана: `docs/superpowers/specs/2026-08-17-stage2-map-ai-messages-design.md` (карта, AI-обзор, сообщения). Ждёт ревью юзера.
