# idealista-view — состояние проекта

Обновлено: 2026-08-18 (ночь). Этапы 1 и 2 (кроме messaging) работают. Map-pins внедрён: обнаружение через пины карты, полный срез зоны одним ajax; фото-баг (потолок 3) починен и отрескрейплен.

## Map-pins + фото (2026-08-18)

- **Пины-first обнаружение** (`captureMapPins` в scrape.js + `map-pins.js`): одна map-страница → тычок колёсиком → перехват шаблона `drawsearchmapgrouped.ajax` (uid+фильтры) → прямой same-origin fetch на каждый полигон с подменой `shape` и bbox всего кольца. Все id+координаты+цены зоны одним ответом (846 маркеров для большого полигона). Пагинация списка — только фолбэк (и она врёт: при малом числе результатов idealista добивает страницу рекомендациями вне контура).
- **Деталка** только новым объявлениям и без `/mapa` (координаты уже есть из пина, `locPrecision: 'approx'`, `locPinType` = idealista type enum). Трафик на объявление: 1 GET вместо 2.
- **Координатный рефреш**: у известных объявлений (кроме `exact`) координаты обновляются из пинов каждый прогон + `$unset commute` (enrich пересчитает). Лечит уезжание размытых /mapa-координат из маленьких остров-полигонов.
- **Предохранитель gone**: живых < 50% известных → gone-пометка пропускается (уже спас базу: кривой прогон с viewport-обрезанными пинами похоронил 745 — восстановлены).
- **Фото-фикс**: галерея в сыром HTML — JS-литерал с ключами **без кавычек** (`imageDataService:"https://img…"`); старый regex видел только 3 квотированных `"src"`. Новый берёт все формы (голые/квотированные/эскейпнутые ключи), webp-дубли и размер-дубли отсекает (приоритет `WEB_DETAIL`). Рескрейп: 738 объявлений 3 → полные галереи (`rescrape-photos.js`).
- **Второй профиль**: `IDEALISTA_PROFILE=<dir>` перекрывает `config.scraper.profileDir` (env-хук в config.js). Основной профиль словил жёсткий IP/cookie-бан DataDome («uso indebido», без капчи) после бэкфилла — свежий профиль (`~/.idealista-view-profile-2`) прошёл без капчи.
- **Карта UI**: фильтр комнат (студия/1/2/3) + цена, преференсы общие со списком (один localStorage-ключ `idealista-view.filters.v1`).
- Тестов: 93 (map-pins.test.js, parse-html.test.js новые).

## Этап 2 — сделано

- **Карта** `/map.html`: Carto Positron (light/dark), зоны, колледж, точки цветом по времени, попапы с фото/ценой/маршрутом, фильтры. Endpoint `GET /api/map-data`.
- **AI-обзор по клику**: кнопка-блок на карточке → `POST /api/listings/:id/ai-review` → headless `claude -p` (подписка юзера, без API-ключа) смотрит текст+фото → `{verdict good/ok/bad/suspicious, score, summary, redFlags}` по-русски → в `listings.ai` навсегда, «Обновить» перезаказывает. Очереди нет намеренно — юзер ждёт (пульс+счётчик+этапы). Промпт обязан оценивать цену против района. Профиль кейса редактируется в UI (`config/ai-profile.txt`, GET/PUT `/api/ai-profile`) — санитизации нет намеренно (локальный инструмент).
- **Оба варианта добирания**: пешком И транзит бейджами (`commute.alternatives`); ожидание посадки = медианный интервал маршрута из GTFS `frequencies.txt`/расписаний ÷ 2, кап 8 мин (см. память: считаем средний случай, не «выехать сейчас» как Google).
- **Синк с idealista**: Favourites→liked, Discarded→hidden (`sync-idealista-lists.js`, в `npm run daily`). ♥ в UI — индикатор, не кнопка.
- **UI**: вертикальные карточки фото-сверху 3:2, грид 1-3 колонки до 1480px, карусель фото стрелками, AI-панель «AI · наш обзор» с корешком, свёрнутые red flags, ужатая шапка, `content-visibility` для 600+ карточек.
- Тестов: 81.

## Этап 2 — не сделано

- **Messaging** (compose+send по клику, inbox переписок) — спека в specs/2026-08-17-stage2-*, нужен пробник контакт-формы и разметки /conversations.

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
- **Один браузерный профиль на процесс** — все процессы с браузером (scrape, sync, пробники) строго по очереди (`pgrep -f scraper/scrape.js`). Основной `~/.idealista-view-profile` в бане DataDome (2026-08-18); рабочий — `~/.idealista-view-profile-2` через `IDEALISTA_PROFILE=~/.idealista-view-profile-2`.

## Реверс-инжиниринг idealista (проверено вживую, август 2026)

- **Поиск по области (список)**: `/en/areas/alquiler-viviendas/con-<фильтры>/?shape=((polyline))` — **слэш перед `?` обязателен**, иначе редирект на главную. Фильтры в path-сегменте `con-` через запятую: `alquiler-temporal`, `precio-hasta_2000`, `estudios`, `de-un-dormitorio`, `de-dos-dormitorios`, `un-bano`. Пагинация `pagina-N?shape=...` (shape сохраняется).
- **`/mapa-google`** — карта с JS-пинами, серверного списка нет; но её ajax — главный источник пинов (ниже).
- **Shape** = Google encoded polyline (precision 5) в `(( ))`, URL-энкодинг RFC 3986 strict (скобки тоже эскейпятся).
- **Координаты квартиры**: только на подстранице `/inmueble/<id>/mapa`, в сыром HTML — внутри URL статической карты Google: `center=<lat>%2C<lng>` + `zoom`. В HTML деталки координат нет. В списке — тоже нет.
- **Точность**: `mapConfig.markerVisible`: 2 = улица без номера (±100–200 м), 3 = только район. Точный маркер в аренде не встречен. Центры кругов проверены юзером: 3/3 совпали.
- **Данные деталки**: inline `var config` (propertyId, userAuthenticated) + `adMultimediasInfo` (title, price, features, фото). Описание — `<div class="comment">`.
- **Пины карты (все точки зоны разом, ВНЕДРЕНО)**: shape-поиски — `drawsearchmapgrouped.ajax`, location-поиски — `listingmapajaxgrouped.ajax` (`changeMode.ajax` — только бутстрап, отдаёт listingAjaxUrl). Параметры: `shape`, `northEast`/`southWest` («lat, lng»), `zoom`, `adfilter_*`, `uid`. Ответ = shape ∩ bbox: `data.map.items[] = {ads:[{adId,price…}], latitude, longitude, type}` — координаты на маркере, id в ads (группировка по зданию). **Кластеризации по зуму нет**, потолка нет (1097 одним ответом). Ajax стреляет только на зум/движение карты, не на загрузку. Требует живую сессию: same-origin fetch из browser-контекста; curl с куками — 403 (DataDome вяжет cookie к TLS-отпечатку). Пин type=1 бывает размыт и падает чуть вне полигона (~13%) — это предел точности самой idealista («Approximate location»).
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

## Текущие цифры (2026-08-18)

- 904 активных (пины: большой полигон 846 маркеров, острова 1–19); 168 добрано пинами, 46 gone (в осн. мусор-рекомендации вне контура из старой пагинации).
- Фото: 760 объявлений с 11+, 137 с 4–10, 7 с ≤3 (у них реально мало на idealista).
- commute: null у ~351 — «нет маршрута в лимитах», легитимно (серые точки).
- 93/93 тестов.

## Известные хвосты

- Обновление цены существующих объявлений из пинов (цена в ads[] уже приходит — осталось писать в базу).
- Поле `rooms` в базе не хранится — UI выводит из title/features (`listingRoomsKey`); можно материализовать при парсе деталки.
- Названия остановок капсом местами (частично причёсано titleCaseName).
- Этап 2 — спека написана: `docs/superpowers/specs/2026-08-17-stage2-map-ai-messages-design.md` (карта, AI-обзор, сообщения). Ждёт ревью юзера.
